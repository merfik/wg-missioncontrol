#pragma once

#include <optional>
#include <string>

#include "context.hpp"

namespace Auth {

// Argon2id hash string (self-describing, suitable for storage).
std::string hash_password(const std::string& password);
bool verify_password(const std::string& stored_hash, const std::string& password);

// Random token and CSRF token helpers.
std::string random_token();
std::string sha256_hex(const std::string& input);

// Validated session resolved from the `wg_session` cookie.
struct SessionIdentity {
    RequestContext::PrincipalType type = RequestContext::PrincipalType::None;
    int principal_id = 0;
    std::string csrf_token;
    std::string token_hash;
};

std::optional<SessionIdentity> session_from_cookie(const std::string& session_cookie);
bool csrf_matches(const RequestContext& context, const SessionIdentity& session);
bool role_allows(AuthRole required, RequestContext::PrincipalType principal);

} // namespace Auth
