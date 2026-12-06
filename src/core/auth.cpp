#include "auth.hpp"

#include "context.hpp"
#include "db.hpp"

#include <sodium.h>

#include <ctime>
#include <iomanip>
#include <sstream>
#include <cstring>
#include <array>

// ----------------------------------------------------------------- cookie names

const char* Auth::COOKIE_SESSION_ADMIN = "wg_session_admin";
const char* Auth::COOKIE_CSRF_ADMIN = "wg_csrf_admin";
const char* Auth::COOKIE_SESSION_CLIENT = "wg_session_client";
const char* Auth::COOKIE_CSRF_CLIENT = "wg_csrf_client";

// ----------------------------------------------------------------- session TTLs

const int Auth::SESSION_TTL_SHORT = 8 * 3600;   // 8 hours
const int Auth::SESSION_TTL_LONG = 30 * 86400;  // 30 days

// ----------------------------------------------------------------- password hashing

std::string Auth::hash_password(const std::string& password) {
    if (sodium_init() < 0) return {};
    char output[crypto_pwhash_STRBYTES];
    if (crypto_pwhash_str(output, password.c_str(), password.size(),
                          crypto_pwhash_OPSLIMIT_MODERATE,
                          crypto_pwhash_MEMLIMIT_MODERATE) != 0) {
        return {};
    }
    return std::string(output);
}

bool Auth::verify_password(const std::string& stored_hash, const std::string& password) {
    if (stored_hash.empty()) return false;
    return crypto_pwhash_str_verify(stored_hash.c_str(), password.c_str(), password.size()) == 0;
}

// ----------------------------------------------------------------- password complexity

std::string Auth::validate_password_complexity(const std::string& password) {
    std::string missing;
    if (password.size() < 8) missing += "at least 8 characters; ";
    if (!std::any_of(password.begin(), password.end(), [](unsigned char c) { return std::islower(c); }))
        missing += "one lowercase letter; ";
    if (!std::any_of(password.begin(), password.end(), [](unsigned char c) { return std::isupper(c); }))
        missing += "one uppercase letter; ";
    if (!std::any_of(password.begin(), password.end(), [](unsigned char c) { return std::isdigit(c); }))
        missing += "one number; ";
    if (!missing.empty()) missing.pop_back();  // remove trailing "; "
    if (!missing.empty() && missing.back() == ';') missing.pop_back();
    return missing;
}

// ----------------------------------------------------------------- random tokens

std::string Auth::random_token() {
    if (sodium_init() < 0) return {};
    unsigned char bytes[32];
    randombytes_buf(bytes, sizeof(bytes));
    char encoded[45];
    sodium_bin2base64(encoded, sizeof(encoded), bytes, sizeof(bytes),
                      sodium_base64_VARIANT_URLSAFE_NO_PADDING);
    return std::string(encoded);
}

std::string Auth::sha256_hex(const std::string& input) {
    if (sodium_init() < 0) return {};
    unsigned char digest[crypto_hash_sha256_BYTES];
    crypto_hash_sha256(digest, reinterpret_cast<const unsigned char*>(input.data()), input.size());

    std::ostringstream stream;
    stream << std::hex << std::setfill('0');
    for (unsigned char byte : digest) {
        stream << std::setw(2) << static_cast<int>(byte);
    }
    return stream.str();
}

// ----------------------------------------------------------------- SHA1 + HMAC-SHA1 (self-contained, for TOTP RFC 6238)

namespace {

// SHA-1 implementation (FIPS 180-1).
class Sha1 {
public:
    Sha1() { reset(); }

    void update(const uint8_t* data, size_t len) {
        while (len--) {
            m_buffer[m_index++] = *data++;
            if (m_index == 64) transform();
        }
        m_count += static_cast<uint64_t>(m_index * 8);
    }

    void update(const std::string& s) {
        update(reinterpret_cast<const uint8_t*>(s.data()), s.size());
    }

    std::array<uint8_t, 20> final() {
        uint64_t bits = m_count + (m_index * 8);
        uint8_t pad = (m_index < 56) ? (56 - m_index) : (120 - m_index);
        uint8_t padding[120];
        std::memset(padding, 0, sizeof(padding));
        padding[0] = 0x80;
        for (int i = 0; i < 8; i++)
            padding[pad + i] = static_cast<uint8_t>((bits >> (56 - i * 8)) & 0xff);
        update(padding, pad + 8);

        std::array<uint8_t, 20> out;
        for (int i = 0; i < 5; i++) {
            out[i * 4]     = static_cast<uint8_t>((m_state[i] >> 24) & 0xff);
            out[i * 4 + 1] = static_cast<uint8_t>((m_state[i] >> 16) & 0xff);
            out[i * 4 + 2] = static_cast<uint8_t>((m_state[i] >> 8) & 0xff);
            out[i * 4 + 3] = static_cast<uint8_t>(m_state[i] & 0xff);
        }
        return out;
    }

private:
    void reset() {
        m_state[0] = 0x67452301;
        m_state[1] = 0xEFCDAB89;
        m_state[2] = 0x98BADCFE;
        m_state[3] = 0x10325476;
        m_state[4] = 0xC3D2E1F0;
        m_count = 0;
        m_index = 0;
        std::memset(m_buffer, 0, sizeof(m_buffer));
    }

    static uint32_t rotl(uint32_t x, int n) { return (x << n) | (x >> (32 - n)); }

    void transform() {
        uint32_t w[80];
        for (int i = 0; i < 16; i++) {
            w[i] = (static_cast<uint32_t>(m_buffer[i * 4]) << 24) |
                   (static_cast<uint32_t>(m_buffer[i * 4 + 1]) << 16) |
                   (static_cast<uint32_t>(m_buffer[i * 4 + 2]) << 8) |
                   static_cast<uint32_t>(m_buffer[i * 4 + 3]);
        }
        for (int i = 16; i < 80; i++) {
            w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
        }

        uint32_t a = m_state[0], b = m_state[1], c = m_state[2], d = m_state[3], e = m_state[4];

        for (int i = 0; i < 80; i++) {
            uint32_t f, k;
            if (i < 20) { f = (b & c) | ((~b) & d); k = 0x5A827999; }
            else if (i < 40) { f = b ^ c ^ d; k = 0x6ED9EBA1; }
            else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8F1BBCDC; }
            else { f = b ^ c ^ d; k = 0xCA62C1D6; }

            uint32_t temp = rotl(a, 5) + f + e + k + w[i];
            e = d;
            d = c;
            c = rotl(b, 30);
            b = a;
            a = temp;
        }

        m_state[0] += a;
        m_state[1] += b;
        m_state[2] += c;
        m_state[3] += d;
        m_state[4] += e;
        m_index = 0;
    }

    uint32_t m_state[5];
    uint8_t m_buffer[64];
    size_t m_index;
    uint64_t m_count;
};

// HMAC-SHA1 per RFC 2104.
std::array<uint8_t, 20> hmac_sha1(const uint8_t* key, size_t key_len,
                                  const uint8_t* data, size_t data_len) {
    uint8_t k_block[64];
    std::memset(k_block, 0, sizeof(k_block));
    if (key_len > 64) {
        Sha1 s;
        s.update(key, key_len);
        auto digest = s.final();
        std::memcpy(k_block, digest.data(), 20);
        key_len = 20;
    } else {
        std::memcpy(k_block, key, key_len);
    }

    uint8_t ipad[64], opad[64];
    for (int i = 0; i < 64; i++) {
        ipad[i] = k_block[i] ^ 0x36;
        opad[i] = k_block[i] ^ 0x5c;
    }

    Sha1 inner;
    inner.update(ipad, 64);
    inner.update(data, data_len);
    auto inner_digest = inner.final();

    Sha1 outer;
    outer.update(opad, 64);
    outer.update(inner_digest.data(), inner_digest.size());
    return outer.final();
}

// Base32 decode (RFC 4648).
std::vector<uint8_t> base32_decode(const std::string& s) {
    static const char* ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    std::vector<uint8_t> out;
    uint32_t buffer = 0;
    int bits = 0;
    for (char c : s) {
        const char* p = std::strchr(ALPHABET, c);
        if (!p) continue;
        int val = static_cast<int>(p - ALPHABET);
        buffer = (buffer << 5) | val;
        bits += 5;
        if (bits >= 8) {
            bits -= 8;
            out.push_back(static_cast<uint8_t>((buffer >> bits) & 0xff));
        }
    }
    return out;
}

} // namespace

// ----------------------------------------------------------------- TOTP

std::string Auth::totp_generate_secret() {
    if (sodium_init() < 0) return {};
    unsigned char bytes[20];
    randombytes_buf(bytes, sizeof(bytes));

    // Base32 encode
    static const char* ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    std::string result;
    uint32_t buffer = 0;
    int bits = 0;
    for (int i = 0; i < 20; i++) {
        buffer = (buffer << 8) | bytes[i];
        bits += 8;
        while (bits >= 5) {
            bits -= 5;
            result.push_back(ALPHABET[(buffer >> bits) & 0x1f]);
        }
    }
    if (bits > 0) {
        result.push_back(ALPHABET[(buffer << (5 - bits)) & 0x1f]);
    }
    return result;
}

bool Auth::totp_verify(const std::string& secret_b32, const std::string& token_6) {
    if (token_6.size() != 6) return false;
    for (char c : token_6) {
        if (c < '0' || c > '9') return false;
    }

    auto key = base32_decode(secret_b32);
    if (key.empty()) return false;

    // TOTP time step: current time / 30 seconds
    time_t now = std::time(nullptr);
    uint64_t t = static_cast<uint64_t>(now) / 30;

    // Check current and adjacent time steps (±1) for clock drift
    for (int offset = -1; offset <= 1; offset++) {
        uint64_t step = t + static_cast<uint64_t>(offset);
        uint8_t msg[8];
        for (int i = 7; i >= 0; i--) {
            msg[i] = static_cast<uint8_t>(step & 0xff);
            step >>= 8;
        }

        auto digest = hmac_sha1(key.data(), key.size(), msg, 8);

        // Dynamic truncation (RFC 4226)
        int offset_bytes = digest.back() & 0x0f;
        uint32_t truncated = (static_cast<uint32_t>(digest[offset_bytes] & 0x7f) << 24) |
                             (static_cast<uint32_t>(digest[offset_bytes + 1]) << 16) |
                             (static_cast<uint32_t>(digest[offset_bytes + 2]) << 8) |
                             static_cast<uint32_t>(digest[offset_bytes + 3]);
        int code = truncated % 1000000;

        char buf[7];
        std::snprintf(buf, sizeof(buf), "%06d", code);
        if (token_6 == buf) return true;
    }
    return false;
}

// ----------------------------------------------------------------- session resolution (role-specific cookie)

std::optional<Auth::SessionIdentity> Auth::session_from_cookie(const std::string& /*cookie_name*/,
                                                               const std::string& session_cookie) {
    if (session_cookie.empty()) return std::nullopt;

    const std::string token_hash = sha256_hex(session_cookie);
    auto record = Database::instance().get_session(token_hash);
    if (!record) return std::nullopt;

    // Check expiry
    std::tm tm = {};
    std::istringstream ss(record->expires_at);
    ss >> std::get_time(&tm, "%Y-%m-%d %H:%M:%S");
    time_t expiry = std::mktime(&tm);
    if (expiry != -1 && expiry <= std::time(nullptr)) return std::nullopt;

    RequestContext::PrincipalType type = RequestContext::PrincipalType::None;
    if (record->principal_type == "admin") {
        type = RequestContext::PrincipalType::Admin;
    } else if (record->principal_type == "client") {
        type = RequestContext::PrincipalType::Client;
    } else {
        return std::nullopt;
    }

    return SessionIdentity{type, record->principal_id, record->csrf_token, token_hash, false};
}

// ----------------------------------------------------------------- CSRF

bool Auth::csrf_matches(const RequestContext& context, const SessionIdentity& session) {
    const auto supplied = Context::header(context, "X-CSRF-Token");
    return supplied && !supplied->empty() && *supplied == session.csrf_token;
}

bool Auth::role_allows(AuthRole required, RequestContext::PrincipalType principal) {
    switch (required) {
        case AuthRole::Public: return true;
        case AuthRole::Admin: return principal == RequestContext::PrincipalType::Admin;
        case AuthRole::Client: return principal == RequestContext::PrincipalType::Client;
    }
    return false;
}

// ----------------------------------------------------------------- remember-me tokens

std::string Auth::make_remember_token() {
    return random_token();
}

bool Auth::store_remember_token(const std::string& token_hash,
                                RequestContext::PrincipalType type,
                                int principal_id,
                                int ttl_seconds) {
    std::string type_str = (type == RequestContext::PrincipalType::Admin) ? "admin" : "client";
    // Calculate expiry
    time_t now = std::time(nullptr);
    time_t exp = now + ttl_seconds;
    std::tm* tm = std::gmtime(&exp);
    char buf[32];
    std::strftime(buf, sizeof(buf), "%Y-%m-%d %H:%M:%S", tm);
    return Database::instance().store_remember_token(token_hash, type_str, principal_id, buf);
}

std::optional<Auth::SessionIdentity> Auth::validate_remember_token(const std::string& token_hash) {
    auto record = Database::instance().get_remember_token(token_hash);
    if (!record) return std::nullopt;

    // Check expiry
    std::tm tm = {};
    std::istringstream ss(record->expires_at);
    ss >> std::get_time(&tm, "%Y-%m-%d %H:%M:%S");
    time_t expiry = std::mktime(&tm);
    if (expiry != -1 && expiry <= std::time(nullptr)) return std::nullopt;

    RequestContext::PrincipalType type = RequestContext::PrincipalType::None;
    if (record->principal_type == "admin") {
        type = RequestContext::PrincipalType::Admin;
    } else if (record->principal_type == "client") {
        type = RequestContext::PrincipalType::Client;
    } else {
        return std::nullopt;
    }

    // Generate a new session for this principal
    std::string csrf = random_token();
    std::string session_token = random_token();
    std::string session_hash = sha256_hex(session_token);

    int ttl = (record->remember_me) ? SESSION_TTL_LONG : SESSION_TTL_SHORT;
    time_t now = std::time(nullptr);
    time_t sess_exp = now + ttl;
    std::tm* stm = std::gmtime(&sess_exp);
    char sbuf[32];
    std::strftime(sbuf, sizeof(sbuf), "%Y-%m-%d %H:%M:%S", stm);

    if (!Database::instance().create_session(session_hash, record->principal_type,
                                              record->principal_id, csrf, ttl)) {
        return std::nullopt;
    }

    return SessionIdentity{type, record->principal_id, csrf, session_hash, record->remember_me};
}

bool Auth::delete_remember_token(const std::string& token_hash) {
    return Database::instance().delete_remember_token(token_hash);
}
