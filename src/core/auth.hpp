#pragma once

#include <optional>
#include <string>

#include "context.hpp"

namespace Auth {

// Cookie names separated by role so one browser can hold both admin and
// client sessions simultaneously.
extern const char* COOKIE_SESSION_ADMIN;   // "wg_session_admin"
extern const char* COOKIE_CSRF_ADMIN;      // "wg_csrf_admin"
extern const char* COOKIE_SESSION_CLIENT;  // "wg_session_client"
extern const char* COOKIE_CSRF_CLIENT;     // "wg_csrf_client"

// Session lifetime in seconds.
extern const int SESSION_TTL_SHORT;   // 8 hours (no remember-me)
extern const int SESSION_TTL_LONG;    // 30 days (remember-me)

// Argon2id hash string (self-describing, suitable for storage).
std::string hash_password(const std::string& password);
bool verify_password(const std::string& stored_hash, const std::string& password);

// Password complexity: min 8 chars, at least one uppercase, one lowercase,
// one digit. Returns empty string when valid, otherwise a human-readable
// list of missing requirements.
std::string validate_password_complexity(const std::string& password);

// Random token and CSRF token helpers.
std::string random_token();
std::string sha256_hex(const std::string& input);

// TOTP (RFC 6238) helpers.
std::string totp_generate_secret();  // base32 secret, 160-bit
bool totp_verify(const std::string& secret_b32, const std::string& token_6);

// Validated session resolved from a role-specific cookie.
struct SessionIdentity {
    RequestContext::PrincipalType type = RequestContext::PrincipalType::None;
    int principal_id = 0;
    std::string csrf_token;
    std::string token_hash;
    bool remember_me = false;
};

// Session lookup by cookie name (role-specific).
std::optional<SessionIdentity> session_from_cookie(const std::string& cookie_name,
                                                   const std::string& session_cookie);
bool csrf_matches(const RequestContext& context, const SessionIdentity& session);
bool role_allows(AuthRole required, RequestContext::PrincipalType principal);

// Remember-me token management.
std::string make_remember_token();
bool store_remember_token(const std::string& token_hash,
                          RequestContext::PrincipalType type,
                          int principal_id,
                          int ttl_seconds);
std::optional<SessionIdentity> validate_remember_token(const std::string& token_hash);
bool delete_remember_token(const std::string& token_hash);

} // namespace Auth
