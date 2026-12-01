#include "auth.hpp"

#include "context.hpp"
#include "db.hpp"

#include <sodium.h>

#include <iomanip>
#include <sstream>

namespace Auth {

std::string hash_password(const std::string& password) {
    if (sodium_init() < 0) return {};
    char output[crypto_pwhash_STRBYTES];
    if (crypto_pwhash_str(output, password.c_str(), password.size(),
                          crypto_pwhash_OPSLIMIT_MODERATE,
                          crypto_pwhash_MEMLIMIT_MODERATE) != 0) {
        return {};
    }
    return std::string(output);
}

bool verify_password(const std::string& stored_hash, const std::string& password) {
    if (stored_hash.empty()) return false;
    return crypto_pwhash_str_verify(stored_hash.c_str(), password.c_str(), password.size()) == 0;
}

std::string random_token() {
    if (sodium_init() < 0) return {};
    unsigned char bytes[32];
    randombytes_buf(bytes, sizeof(bytes));
    char encoded[45];
    sodium_bin2base64(encoded, sizeof(encoded), bytes, sizeof(bytes),
                      sodium_base64_VARIANT_URLSAFE_NO_PADDING);
    return std::string(encoded);
}

std::string sha256_hex(const std::string& input) {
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

std::optional<SessionIdentity> session_from_cookie(const std::string& session_cookie) {
    if (session_cookie.empty()) return std::nullopt;

    const std::string token_hash = sha256_hex(session_cookie);
    auto record = Database::instance().get_session(token_hash);
    if (!record) return std::nullopt;

    RequestContext::PrincipalType type = RequestContext::PrincipalType::None;
    if (record->principal_type == "admin") {
        type = RequestContext::PrincipalType::Admin;
    } else if (record->principal_type == "client") {
        type = RequestContext::PrincipalType::Client;
    } else {
        return std::nullopt;
    }

    return SessionIdentity{type, record->principal_id, record->csrf_token, token_hash};
}

bool csrf_matches(const RequestContext& context, const SessionIdentity& session) {
    const auto supplied = Context::header(context, "X-CSRF-Token");
    return supplied && !supplied->empty() && *supplied == session.csrf_token;
}

bool role_allows(AuthRole required, RequestContext::PrincipalType principal) {
    switch (required) {
        case AuthRole::Public:
            return true;
        case AuthRole::Admin:
            return principal == RequestContext::PrincipalType::Admin;
        case AuthRole::Client:
            return principal == RequestContext::PrincipalType::Client;
    }
    return false;
}

} // namespace Auth
