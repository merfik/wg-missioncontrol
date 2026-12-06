#include "../core/auth.hpp"
#include "../core/router.hpp"
#include "../core/db.hpp"
#include "../core/wg_helper.hpp"

#include <algorithm>
#include <cctype>
#include <ctime>
#include <map>
#include <mutex>
#include <random>
#include <sstream>

namespace {

constexpr int kSessionShortTtl = 8 * 60 * 60;   // 8 hours
constexpr int kSessionLongTtl = 30 * 86400;     // 30 days

bool valid_username(const std::string& username) {
    if (username.size() < 3 || username.size() > 64) return false;
    return std::all_of(username.begin(), username.end(), [](unsigned char c) {
        return std::isalnum(c) || c == '_' || c == '.' || c == '-';
    });
}

bool valid_display_name(const std::string& name) {
    return name.size() <= 128;
}

// ----------------------------------------------------------------- cookie helpers (role-specific)

void set_session_cookie(HttpResponse& response, const std::string& role,
                        const std::string& token, const std::string& csrf,
                        int ttl_seconds, bool remember_me) {
    const std::string session_name = (role == "admin")
        ? Auth::COOKIE_SESSION_ADMIN : Auth::COOKIE_SESSION_CLIENT;
    const std::string csrf_name = (role == "admin")
        ? Auth::COOKIE_CSRF_ADMIN : Auth::COOKIE_CSRF_CLIENT;
    const std::string common = "; Path=/; SameSite=Strict; Max-Age=" +
                               std::to_string(ttl_seconds);
    response.headers.emplace_back("Set-Cookie",
        session_name + "=" + token + common + "; HttpOnly");
    response.headers.emplace_back("Set-Cookie",
        csrf_name + "=" + csrf + common);
    if (remember_me) {
        const std::string rm_name = "wg_remember";
        response.headers.emplace_back("Set-Cookie",
            rm_name + "=" + token + common);
    }
}

void clear_session_cookies(HttpResponse& response) {
    for (const char* name : {"wg_session_admin", "wg_csrf_admin",
                             "wg_session_client", "wg_csrf_client",
                             "wg_remember"}) {
        response.headers.emplace_back("Set-Cookie",
            std::string(name) + "=; Path=/; SameSite=Strict; Max-Age=0" +
            (std::string(name) == "wg_session_admin" || std::string(name) == "wg_session_client"
             ? "; HttpOnly" : ""));
    }
}

bool create_session(const std::string& principal_type, int principal_id,
                    std::string& token, std::string& csrf,
                    int ttl_seconds, bool remember_me = false) {
    token = Auth::random_token();
    csrf = Auth::random_token();
    if (token.empty() || csrf.empty()) return false;
    if (!Database::instance().create_session(Auth::sha256_hex(token), principal_type,
                                             principal_id, csrf, ttl_seconds)) {
        return false;
    }
    if (remember_me) {
        time_t now = std::time(nullptr);
        time_t exp = now + ttl_seconds;
        std::tm* tm = std::gmtime(&exp);
        char buf[32];
        std::strftime(buf, sizeof(buf), "%Y-%m-%d %H:%M:%S", tm);
        auto pt = (principal_type == "admin")
            ? RequestContext::PrincipalType::Admin
            : RequestContext::PrincipalType::Client;
        Auth::store_remember_token(Auth::sha256_hex(token), pt,
                                   principal_id, ttl_seconds);
    }
    return true;
}

// ----------------------------------------------------------------- rate limiter

struct LoginLimiter {
    std::mutex mutex;
    std::map<std::string, std::pair<int, std::time_t>> attempts;

    bool allowed(const std::string& address) {
        std::lock_guard<std::mutex> lock(mutex);
        auto& entry = attempts[address];
        if (std::time(nullptr) - entry.second > 15 * 60) entry = {0, std::time(nullptr)};
        return entry.first < 5;
    }
    void fail(const std::string& address) {
        std::lock_guard<std::mutex> lock(mutex);
        auto& entry = attempts[address];
        ++entry.first;
        entry.second = std::time(nullptr);
    }
    void clear(const std::string& address) {
        std::lock_guard<std::mutex> lock(mutex);
        attempts.erase(address);
    }
};

LoginLimiter admin_limiter;
LoginLimiter client_limiter;

// ----------------------------------------------------------------- audit

void audit(const std::string& actor_type, int actor_id, const std::string& actor_label,
           const std::string& action, int status, const std::string& remote_addr,
           const std::string& details = "") {
    Database::instance().log_audit(actor_type, actor_id, actor_label, action, "",
                                   status, remote_addr, details);
}

bool registration_enabled() {
    const std::string value = Database::instance().get_setting("registration_enabled", "true");
    return value != "false" && value != "0";
}

// ----------------------------------------------------------------- field validation helpers

std::string required_field(const nlohmann::json& body, const char* field) {
    if (!body.contains(field) || !body[field].is_string() ||
        body[field].get<std::string>().empty()) {
        std::string label = field;
        std::replace(label.begin(), label.end(), '_', ' ');
        label[0] = static_cast<char>(std::toupper(static_cast<unsigned char>(label[0])));
        return label + " is required";
    }
    return {};
}

// Build a field-specific error response: {"error": {"field": "message"}}
void field_error(HttpResponse& response, int status,
                 const std::map<std::string, std::string>& errors) {
    nlohmann::json error_obj = nlohmann::json::object();
    for (const auto& [k, v] : errors) {
        error_obj[k] = v;
    }
    response = HttpResponse::json(status, {{"error", error_obj}});
}

// -----------------------------------------------------------------
// Admin authentication
// -----------------------------------------------------------------
REGISTER_ROUTES("POST", "/api/auth/login", AuthRole::Public,
    [](const RequestContext& context, HttpResponse& response) {
        if (!admin_limiter.allowed(context.client_address)) {
            response = HttpResponse::json(429,
                {{"error", "Too many login attempts. Try again in 15 minutes."}});
            return;
        }

        const std::string password_err = required_field(context.body, "password");
        if (!password_err.empty()) {
            field_error(response, MHD_HTTP_BAD_REQUEST, {{"password", password_err}});
            return;
        }
        const std::string password = context.body["password"].get<std::string>();
        const bool remember = context.body.contains("remember") &&
                              context.body["remember"].is_boolean() &&
                              context.body["remember"].get<bool>();

        const std::string stored_hash = Database::instance().get_admin_password_hash();
        if (stored_hash.empty()) {
            response = HttpResponse::json(MHD_HTTP_SERVICE_UNAVAILABLE,
                {{"error", "Admin password is not configured"}});
            return;
        }
        if (!Auth::verify_password(stored_hash, password)) {
            admin_limiter.fail(context.client_address);
            audit("admin", 1, "admin", "admin.login", MHD_HTTP_UNAUTHORIZED,
                  context.client_address, "invalid credentials");
            field_error(response, MHD_HTTP_UNAUTHORIZED,
                        {{"password", "Invalid credentials"}});
            return;
        }

        // Check MFA
        auto admin_row = Database::instance().get_admin_mfa();
        bool mfa_enabled = false;
        std::string mfa_secret;
        if (admin_row) {
            mfa_enabled = admin_row->mfa_enabled;
            mfa_secret = admin_row->mfa_secret;
        }

        if (mfa_enabled && !mfa_secret.empty()) {
            // Require MFA verification. Issue a short-lived MFA token.
            std::string mfa_token = Auth::random_token();
            // Store MFA pending token (5 min TTL)
            Database::instance().store_mfa_pending("admin", 1, mfa_token);
            admin_limiter.clear(context.client_address);
            audit("admin", 1, "admin", "admin.login", MHD_HTTP_OK,
                  context.client_address, "mfa required");
            response = HttpResponse::json(MHD_HTTP_OK,
                {{"mfa_required", true}, {"mfa_token", mfa_token}});
            return;
        }

        int ttl = remember ? kSessionLongTtl : kSessionShortTtl;
        std::string token, csrf;
        if (!create_session("admin", 1, token, csrf, ttl, remember)) {
            response = HttpResponse::json(MHD_HTTP_INTERNAL_SERVER_ERROR,
                                          {{"error", "Failed to create session"}});
            return;
        }
        Database::instance().purge_expired_sessions();
        admin_limiter.clear(context.client_address);
        audit("admin", 1, "admin", "admin.login", MHD_HTTP_OK, context.client_address, "login");
        response = HttpResponse::json(MHD_HTTP_OK,
            {{"csrf_token", csrf}, {"role", "admin"}});
        set_session_cookie(response, "admin", token, csrf, ttl, remember);
    });

REGISTER_ROUTES("POST", "/api/auth/logout", AuthRole::Admin,
    [](const RequestContext& context, HttpResponse& response) {
        if (!context.session_token_hash.empty()) {
            Database::instance().delete_session(context.session_token_hash);
        }
        // Also clear remember-me token if present
        if (context.remember_me) {
            // The remember token is the session token hash itself in this flow;
            // clearing the cookie on the client is sufficient. Also purge server-side.
            Database::instance().delete_remember_token(context.session_token_hash);
        }
        audit("admin", 1, "admin", "admin.logout", MHD_HTTP_OK, context.client_address);
        response = HttpResponse::json(MHD_HTTP_OK, {{"success", true}});
        clear_session_cookies(response);
    });

REGISTER_ROUTES("GET", "/api/auth/me", AuthRole::Admin,
    [](const RequestContext&, HttpResponse& response) {
        response = HttpResponse::json(MHD_HTTP_OK, {{"role", "admin"}});
    });

REGISTER_ROUTES("POST", "/api/auth/change-password", AuthRole::Admin,
    [](const RequestContext& context, HttpResponse& response) {
        const std::string current_err = required_field(context.body, "current_password");
        if (!current_err.empty()) {
            field_error(response, MHD_HTTP_BAD_REQUEST, {{"current_password", current_err}});
            return;
        }
        const std::string next_err = required_field(context.body, "new_password");
        if (!next_err.empty()) {
            field_error(response, MHD_HTTP_BAD_REQUEST, {{"new_password", next_err}});
            return;
        }
        const std::string current = context.body["current_password"].get<std::string>();
        const std::string next = context.body["new_password"].get<std::string>();

        const std::string complexity = Auth::validate_password_complexity(next);
        if (!complexity.empty()) {
            field_error(response, MHD_HTTP_BAD_REQUEST,
                        {{"new_password", "Password must include " + complexity}});
            return;
        }

        const std::string stored_hash = Database::instance().get_admin_password_hash();
        if (!Auth::verify_password(stored_hash, current)) {
            response = HttpResponse::json(MHD_HTTP_UNAUTHORIZED,
                                          {{"error", "Current password is incorrect"}});
            return;
        }
        const std::string new_hash = Auth::hash_password(next);
        if (new_hash.empty() || !Database::instance().set_admin_password_hash(new_hash)) {
            response = HttpResponse::json(MHD_HTTP_INTERNAL_SERVER_ERROR,
                                          {{"error", "Failed to update password"}});
            return;
        }
        audit("admin", 1, "admin", "admin.change-password", MHD_HTTP_OK,
              context.client_address, "admin password changed");
        response = HttpResponse::json(MHD_HTTP_OK,
            {{"success", true}, {"message", "Admin password updated"}});
    });

// -----------------------------------------------------------------
// Admin MFA
// -----------------------------------------------------------------
REGISTER_ROUTES("GET", "/api/auth/mfa/status", AuthRole::Admin,
    [](const RequestContext&, HttpResponse& response) {
        auto row = Database::instance().get_admin_mfa();
        bool enabled = row ? row->mfa_enabled : false;
        response = HttpResponse::json(MHD_HTTP_OK,
            {{"enabled", enabled}});
    });

REGISTER_ROUTES("POST", "/api/auth/mfa/enroll", AuthRole::Admin,
    [](const RequestContext& context, HttpResponse& response) {
        const std::string password_err = required_field(context.body, "password");
        if (!password_err.empty()) {
            field_error(response, MHD_HTTP_BAD_REQUEST, {{"password", password_err}});
            return;
        }
        const std::string password = context.body["password"].get<std::string>();
        const std::string stored_hash = Database::instance().get_admin_password_hash();
        if (!Auth::verify_password(stored_hash, password)) {
            field_error(response, MHD_HTTP_UNAUTHORIZED,
                        {{"password", "Current password is incorrect"}});
            return;
        }
        const std::string secret = Auth::totp_generate_secret();
        if (secret.empty()) {
            response = HttpResponse::json(MHD_HTTP_INTERNAL_SERVER_ERROR,
                                          {{"error", "Failed to generate secret"}});
            return;
        }
        // Store secret but don't enable until verified
        if (!Database::instance().set_admin_mfa_secret(secret)) {
            response = HttpResponse::json(MHD_HTTP_INTERNAL_SERVER_ERROR,
                                          {{"error", "Failed to store secret"}});
            return;
        }
        std::string uri = "otpauth://totp/wg-missioncontrol:admin?secret=" + secret +
                          "&issuer=wg-missioncontrol";
        response = HttpResponse::json(MHD_HTTP_OK,
            {{"secret", secret}, {"uri", uri}});
    });

REGISTER_ROUTES("POST", "/api/auth/mfa/verify", AuthRole::Admin,
    [](const RequestContext& context, HttpResponse& response) {
        const std::string token_err = required_field(context.body, "token");
        if (!token_err.empty()) {
            field_error(response, MHD_HTTP_BAD_REQUEST, {{"token", token_err}});
            return;
        }
        const std::string token = context.body["token"].get<std::string>();
        auto row = Database::instance().get_admin_mfa();
        if (!row || row->mfa_secret.empty()) {
            field_error(response, MHD_HTTP_BAD_REQUEST,
                        {{"token", "MFA not enrolled"}});
            return;
        }
        if (!Auth::totp_verify(row->mfa_secret, token)) {
            field_error(response, MHD_HTTP_UNAUTHORIZED,
                        {{"token", "Invalid verification code"}});
            return;
        }
        if (!Database::instance().set_admin_mfa_enabled(true)) {
            response = HttpResponse::json(MHD_HTTP_INTERNAL_SERVER_ERROR,
                                          {{"error", "Failed to enable MFA"}});
            return;
        }
        audit("admin", 1, "admin", "admin.mfa.enable", MHD_HTTP_OK,
              context.client_address, "admin MFA enabled");
        response = HttpResponse::json(MHD_HTTP_OK, {{"success", true}});
    });

REGISTER_ROUTES("POST", "/api/auth/mfa/disable", AuthRole::Admin,
    [](const RequestContext& context, HttpResponse& response) {
        const std::string password_err = required_field(context.body, "password");
        if (!password_err.empty()) {
            field_error(response, MHD_HTTP_BAD_REQUEST, {{"password", password_err}});
            return;
        }
        const std::string password = context.body["password"].get<std::string>();
        const std::string stored_hash = Database::instance().get_admin_password_hash();
        if (!Auth::verify_password(stored_hash, password)) {
            field_error(response, MHD_HTTP_UNAUTHORIZED,
                        {{"password", "Current password is incorrect"}});
            return;
        }
        if (!Database::instance().set_admin_mfa_enabled(false)) {
            response = HttpResponse::json(MHD_HTTP_INTERNAL_SERVER_ERROR,
                                          {{"error", "Failed to disable MFA"}});
            return;
        }
        audit("admin", 1, "admin", "admin.mfa.disable", MHD_HTTP_OK,
              context.client_address, "admin MFA disabled");
        response = HttpResponse::json(MHD_HTTP_OK, {{"success", true}});
    });

REGISTER_ROUTES("POST", "/api/auth/mfa/confirm", AuthRole::Public,
    [](const RequestContext& context, HttpResponse& response) {
        const std::string token_err = required_field(context.body, "mfa_token");
        if (!token_err.empty()) {
            field_error(response, MHD_HTTP_BAD_REQUEST, {{"mfa_token", token_err}});
            return;
        }
        const std::string code_err = required_field(context.body, "code");
        if (!code_err.empty()) {
            field_error(response, MHD_HTTP_BAD_REQUEST, {{"code", code_err}});
            return;
        }
        const std::string mfa_token = context.body["mfa_token"].get<std::string>();
        const std::string code = context.body["code"].get<std::string>();
        const bool remember = context.body.contains("remember") &&
                              context.body["remember"].is_boolean() &&
                              context.body["remember"].get<bool>();

        auto pending = Database::instance().get_mfa_pending_full(mfa_token);
        if (!pending) {
            field_error(response, MHD_HTTP_UNAUTHORIZED,
                        {{"mfa_token", "Invalid or expired MFA token"}});
            return;
        }
        Database::instance().delete_mfa_pending(mfa_token);

        auto row = Database::instance().get_admin_mfa();
        if (!row || row->mfa_secret.empty() ||
            !Auth::totp_verify(row->mfa_secret, code)) {
            field_error(response, MHD_HTTP_UNAUTHORIZED,
                        {{"code", "Invalid verification code"}});
            return;
        }

        int ttl = remember ? kSessionLongTtl : kSessionShortTtl;
        std::string token, csrf;
        if (!create_session("admin", 1, token, csrf, ttl, remember)) {
            response = HttpResponse::json(MHD_HTTP_INTERNAL_SERVER_ERROR,
                                          {{"error", "Failed to create session"}});
            return;
        }
        admin_limiter.clear(context.client_address);
        audit("admin", 1, "admin", "admin.login", MHD_HTTP_OK,
              context.client_address, "login with MFA");
        response = HttpResponse::json(MHD_HTTP_OK,
            {{"csrf_token", csrf}, {"role", "admin"}});
        set_session_cookie(response, "admin", token, csrf, ttl, remember);
    });

// -----------------------------------------------------------------
// Client user authentication
// -----------------------------------------------------------------
REGISTER_ROUTES("POST", "/api/client-auth/register", AuthRole::Public,
    [](const RequestContext& context, HttpResponse& response) {
        if (!registration_enabled()) {
            response = HttpResponse::json(MHD_HTTP_FORBIDDEN,
                {{"error", "Registration is disabled"}});
            return;
        }

        std::map<std::string, std::string> errors;

        if (!context.body.contains("username") || !context.body["username"].is_string()) {
            errors["username"] = "Username is required";
        } else {
            const std::string username = context.body["username"].get<std::string>();
            if (!valid_username(username)) {
                errors["username"] = "Username must be 3-64 characters (letters, numbers, _, ., -)";
            }
        }

        if (!context.body.contains("password") || !context.body["password"].is_string()) {
            errors["password"] = "Password is required";
        } else {
            const std::string password = context.body["password"].get<std::string>();
            const std::string complexity = Auth::validate_password_complexity(password);
            if (!complexity.empty()) {
                errors["password"] = "Password must include " + complexity;
            }
        }

        if (!context.body.contains("password2") ||
            !context.body["password2"].is_string() ||
            context.body["password2"].get<std::string>().empty()) {
            errors["password2"] = "Confirm password is required";
        } else if (context.body.contains("password") && context.body["password"].is_string() &&
                   context.body["password"].get<std::string>() !=
                   context.body["password2"].get<std::string>()) {
            errors["password2"] = "Passwords do not match";
        }

        std::string display_name;
        if (context.body.contains("display_name") && context.body["display_name"].is_string()) {
            display_name = context.body["display_name"].get<std::string>().substr(0, 128);
            if (!valid_display_name(display_name)) {
                errors["display_name"] = "Display name too long";
            }
        }

        if (!errors.empty()) {
            field_error(response, MHD_HTTP_BAD_REQUEST, errors);
            return;
        }

        const std::string username = context.body["username"].get<std::string>();
        const std::string password = context.body["password"].get<std::string>();
        if (display_name.empty()) display_name = username;

        const std::string hash = Auth::hash_password(password);
        if (hash.empty()) {
            response = HttpResponse::json(MHD_HTTP_INTERNAL_SERVER_ERROR,
                                          {{"error", "Failed to hash password"}});
            return;
        }
        const int user_id = Database::instance().create_client_user(username, hash, display_name);
        if (user_id < 0) {
            field_error(response, MHD_HTTP_CONFLICT,
                        {{"username", "Username already exists"}});
            return;
        }

        // Auto-create a WireGuard peer for the new client (server-generated keys).
        // Enabled for 48 hours, then auto-disabled; admin can extend.
        auto priv = WgHelper::generate_private_key();
        auto pub = WgHelper::public_key_from_private(*priv);
        auto psk = WgHelper::generate_preshared_key();

        Database::Client client;
        client.user_id = user_id;
        client.name = username + "'s device";
        client.public_key = *pub;
        client.private_key = *priv;
        client.preshared_key = psk ? *psk : "";
        client.interface_id = 1;
        client.dns = "1.1.1.1,8.8.8.8";
        client.allowed_ips = "0.0.0.0/0,::/0";
        client.persistent_keepalive = 25;
        client.enabled = true;
        client.expires_at = "";
        // Auto-expire in 48 hours
        time_t now = std::time(nullptr);
        time_t exp = now + 48 * 3600;
        std::tm* tm = std::gmtime(&exp);
        char buf[32];
        std::strftime(buf, sizeof(buf), "%Y-%m-%d %H:%M:%S", tm);
        client.auto_expire_at = buf;

        int client_id = Database::instance().create_client(client);
        if (client_id < 0) {
            // Peer creation failed; roll back user
            Database::instance().delete_client_user(user_id);
            response = HttpResponse::json(MHD_HTTP_INTERNAL_SERVER_ERROR,
                                          {{"error", "Failed to create peer"}});
            return;
        }

        // Sync to WireGuard
        WgHelper::instance().sync_client(client);

        // Create session (short-lived, no remember-me on registration)
        std::string token, csrf;
        if (!create_session("client", user_id, token, csrf, kSessionShortTtl, false)) {
            response = HttpResponse::json(MHD_HTTP_INTERNAL_SERVER_ERROR,
                                          {{"error", "Failed to create session"}});
            return;
        }
        Database::instance().purge_expired_sessions();
        audit("client", user_id, username, "client.register", MHD_HTTP_CREATED,
              context.client_address, "self-registration with peer");
        response = HttpResponse::json(MHD_HTTP_CREATED,
            {{"csrf_token", csrf}, {"role", "client"},
             {"username", username}, {"id", user_id},
             {"client_id", client_id},
             {"private_key", *priv},
             {"peer_expires_at", buf}});
        set_session_cookie(response, "client", token, csrf, kSessionShortTtl, false);
    });

REGISTER_ROUTES("POST", "/api/client-auth/login", AuthRole::Public,
    [](const RequestContext& context, HttpResponse& response) {
        if (!context.body.contains("username") || !context.body["username"].is_string()) {
            field_error(response, MHD_HTTP_BAD_REQUEST,
                        {{"username", "Username is required"}});
            return;
        }
        const std::string username = context.body["username"].get<std::string>();
        const std::string password_err = required_field(context.body, "password");
        if (!password_err.empty()) {
            field_error(response, MHD_HTTP_BAD_REQUEST, {{"password", password_err}});
            return;
        }
        const std::string password = context.body["password"].get<std::string>();
        const bool remember = context.body.contains("remember") &&
                              context.body["remember"].is_boolean() &&
                              context.body["remember"].get<bool>();

        auto user = Database::instance().get_client_user_by_username(username);
        if (!user) {
            client_limiter.fail(context.client_address);
            audit("client", 0, username, "client.login", MHD_HTTP_UNAUTHORIZED,
                  context.client_address, "unknown account");
            field_error(response, MHD_HTTP_UNAUTHORIZED,
                        {{"password", "Invalid credentials"}});
            return;
        }
        if (!user->enabled) {
            field_error(response, MHD_HTTP_UNAUTHORIZED,
                        {{"password", "Account is disabled"}});
            return;
        }
        if (Database::instance().is_client_user_locked(user->id)) {
            field_error(response, MHD_HTTP_UNAUTHORIZED,
                        {{"password", "Account is locked"}});
            return;
        }
        if (!Auth::verify_password(user->password_hash, password)) {
            Database::instance().record_client_login_failure(user->id);
            client_limiter.fail(context.client_address);
            audit("client", user->id, username, "client.login", MHD_HTTP_UNAUTHORIZED,
                  context.client_address, "invalid credentials");
            field_error(response, MHD_HTTP_UNAUTHORIZED,
                        {{"password", "Invalid credentials"}});
            return;
        }
        Database::instance().clear_client_login_failure(user->id);
        Database::instance().touch_client_user_login(user->id);

        // Check MFA
        if (user->mfa_enabled && !user->mfa_secret.empty()) {
            std::string mfa_token = Auth::random_token();
            Database::instance().store_mfa_pending("client", user->id, mfa_token);
            audit("client", user->id, username, "client.login", MHD_HTTP_OK,
                  context.client_address, "mfa required");
            response = HttpResponse::json(MHD_HTTP_OK,
                {{"mfa_required", true}, {"mfa_token", mfa_token}});
            return;
        }

        int ttl = remember ? kSessionLongTtl : kSessionShortTtl;
        std::string token, csrf;
        if (!create_session("client", user->id, token, csrf, ttl, remember)) {
            response = HttpResponse::json(MHD_HTTP_INTERNAL_SERVER_ERROR,
                                          {{"error", "Failed to create session"}});
            return;
        }
        Database::instance().purge_expired_sessions();
        client_limiter.clear(context.client_address);
        audit("client", user->id, username, "client.login", MHD_HTTP_OK,
              context.client_address, "login");
        response = HttpResponse::json(MHD_HTTP_OK,
            {{"csrf_token", csrf}, {"role", "client"},
             {"username", user->username}, {"id", user->id}});
        set_session_cookie(response, "client", token, csrf, ttl, remember);
    });

REGISTER_ROUTES("POST", "/api/client-auth/logout", AuthRole::Client,
    [](const RequestContext& context, HttpResponse& response) {
        if (!context.session_token_hash.empty()) {
            Database::instance().delete_session(context.session_token_hash);
        }
        if (context.remember_me) {
            Database::instance().delete_remember_token(context.session_token_hash);
        }
        auto user = Database::instance().get_client_user_by_id(context.principal_id);
        audit("client", context.principal_id, user ? user->username : "",
              "client.logout", MHD_HTTP_OK, context.client_address);
        response = HttpResponse::json(MHD_HTTP_OK, {{"success", true}});
        clear_session_cookies(response);
    });

REGISTER_ROUTES("GET", "/api/client-auth/me", AuthRole::Client,
    [](const RequestContext& context, HttpResponse& response) {
        auto user = Database::instance().get_client_user_by_id(context.principal_id);
        response = HttpResponse::json(MHD_HTTP_OK,
            {{"role", "client"},
             {"username", user ? user->username : ""},
             {"id", context.principal_id}});
    });

REGISTER_ROUTES("POST", "/api/client-auth/change-password", AuthRole::Client,
    [](const RequestContext& context, HttpResponse& response) {
        const std::string current_err = required_field(context.body, "current_password");
        if (!current_err.empty()) {
            field_error(response, MHD_HTTP_BAD_REQUEST, {{"current_password", current_err}});
            return;
        }
        const std::string next_err = required_field(context.body, "new_password");
        if (!next_err.empty()) {
            field_error(response, MHD_HTTP_BAD_REQUEST, {{"new_password", next_err}});
            return;
        }
        const std::string current = context.body["current_password"].get<std::string>();
        const std::string next = context.body["new_password"].get<std::string>();

        const std::string complexity = Auth::validate_password_complexity(next);
        if (!complexity.empty()) {
            field_error(response, MHD_HTTP_BAD_REQUEST,
                        {{"new_password", "Password must include " + complexity}});
            return;
        }

        auto user = Database::instance().get_client_user_by_id(context.principal_id);
        if (!user || !Auth::verify_password(user->password_hash, current)) {
            response = HttpResponse::json(MHD_HTTP_UNAUTHORIZED,
                                          {{"error", "Current password is incorrect"}});
            return;
        }
        const std::string new_hash = Auth::hash_password(next);
        if (new_hash.empty() ||
            !Database::instance().update_client_user_password(context.principal_id, new_hash)) {
            response = HttpResponse::json(MHD_HTTP_INTERNAL_SERVER_ERROR,
                                          {{"error", "Failed to update password"}});
            return;
        }
        audit("client", context.principal_id, user->username, "client.change-password",
              MHD_HTTP_OK, context.client_address, "password changed");
        response = HttpResponse::json(MHD_HTTP_OK,
            {{"success", true}, {"message", "Password updated"}});
    });

// -----------------------------------------------------------------
// Client MFA
// -----------------------------------------------------------------
REGISTER_ROUTES("GET", "/api/client-auth/mfa/status", AuthRole::Client,
    [](const RequestContext& context, HttpResponse& response) {
        auto user = Database::instance().get_client_user_by_id(context.principal_id);
        bool enabled = user ? user->mfa_enabled : false;
        response = HttpResponse::json(MHD_HTTP_OK, {{"enabled", enabled}});
    });

REGISTER_ROUTES("POST", "/api/client-auth/mfa/enroll", AuthRole::Client,
    [](const RequestContext& context, HttpResponse& response) {
        const std::string password_err = required_field(context.body, "password");
        if (!password_err.empty()) {
            field_error(response, MHD_HTTP_BAD_REQUEST, {{"password", password_err}});
            return;
        }
        const std::string password = context.body["password"].get<std::string>();
        auto user = Database::instance().get_client_user_by_id(context.principal_id);
        if (!user || !Auth::verify_password(user->password_hash, password)) {
            field_error(response, MHD_HTTP_UNAUTHORIZED,
                        {{"password", "Current password is incorrect"}});
            return;
        }
        const std::string secret = Auth::totp_generate_secret();
        if (secret.empty()) {
            response = HttpResponse::json(MHD_HTTP_INTERNAL_SERVER_ERROR,
                                          {{"error", "Failed to generate secret"}});
            return;
        }
        if (!Database::instance().set_client_mfa_secret(context.principal_id, secret)) {
            response = HttpResponse::json(MHD_HTTP_INTERNAL_SERVER_ERROR,
                                          {{"error", "Failed to store secret"}});
            return;
        }
        std::string uri = "otpauth://totp/wg-missioncontrol:" + user->username +
                          "?secret=" + secret + "&issuer=wg-missioncontrol";
        response = HttpResponse::json(MHD_HTTP_OK,
            {{"secret", secret}, {"uri", uri}});
    });

REGISTER_ROUTES("POST", "/api/client-auth/mfa/verify", AuthRole::Client,
    [](const RequestContext& context, HttpResponse& response) {
        const std::string token_err = required_field(context.body, "token");
        if (!token_err.empty()) {
            field_error(response, MHD_HTTP_BAD_REQUEST, {{"token", token_err}});
            return;
        }
        const std::string token = context.body["token"].get<std::string>();
        auto user = Database::instance().get_client_user_by_id(context.principal_id);
        if (!user || user->mfa_secret.empty()) {
            field_error(response, MHD_HTTP_BAD_REQUEST,
                        {{"token", "MFA not enrolled"}});
            return;
        }
        if (!Auth::totp_verify(user->mfa_secret, token)) {
            field_error(response, MHD_HTTP_UNAUTHORIZED,
                        {{"token", "Invalid verification code"}});
            return;
        }
        if (!Database::instance().set_client_mfa_enabled(context.principal_id, true)) {
            response = HttpResponse::json(MHD_HTTP_INTERNAL_SERVER_ERROR,
                                          {{"error", "Failed to enable MFA"}});
            return;
        }
        audit("client", context.principal_id, user->username, "client.mfa.enable",
              MHD_HTTP_OK, context.client_address, "client MFA enabled");
        response = HttpResponse::json(MHD_HTTP_OK, {{"success", true}});
    });

REGISTER_ROUTES("POST", "/api/client-auth/mfa/disable", AuthRole::Client,
    [](const RequestContext& context, HttpResponse& response) {
        const std::string password_err = required_field(context.body, "password");
        if (!password_err.empty()) {
            field_error(response, MHD_HTTP_BAD_REQUEST, {{"password", password_err}});
            return;
        }
        const std::string password = context.body["password"].get<std::string>();
        auto user = Database::instance().get_client_user_by_id(context.principal_id);
        if (!user || !Auth::verify_password(user->password_hash, password)) {
            field_error(response, MHD_HTTP_UNAUTHORIZED,
                        {{"password", "Current password is incorrect"}});
            return;
        }
        if (!Database::instance().set_client_mfa_enabled(context.principal_id, false)) {
            response = HttpResponse::json(MHD_HTTP_INTERNAL_SERVER_ERROR,
                                          {{"error", "Failed to disable MFA"}});
            return;
        }
        audit("client", context.principal_id, user->username, "client.mfa.disable",
              MHD_HTTP_OK, context.client_address, "client MFA disabled");
        response = HttpResponse::json(MHD_HTTP_OK, {{"success", true}});
    });

REGISTER_ROUTES("POST", "/api/client-auth/mfa/confirm", AuthRole::Public,
    [](const RequestContext& context, HttpResponse& response) {
        const std::string token_err = required_field(context.body, "mfa_token");
        if (!token_err.empty()) {
            field_error(response, MHD_HTTP_BAD_REQUEST, {{"mfa_token", token_err}});
            return;
        }
        const std::string code_err = required_field(context.body, "code");
        if (!code_err.empty()) {
            field_error(response, MHD_HTTP_BAD_REQUEST, {{"code", code_err}});
            return;
        }
        const std::string mfa_token = context.body["mfa_token"].get<std::string>();
        const std::string code = context.body["code"].get<std::string>();
        const bool remember = context.body.contains("remember") &&
                              context.body["remember"].is_boolean() &&
                              context.body["remember"].get<bool>();

        auto pending = Database::instance().get_mfa_pending_full(mfa_token);
        if (!pending) {
            field_error(response, MHD_HTTP_UNAUTHORIZED,
                        {{"mfa_token", "Invalid or expired MFA token"}});
            return;
        }
        Database::instance().delete_mfa_pending(mfa_token);

        auto user = Database::instance().get_client_user_by_id(pending->principal_id);
        if (!user || user->mfa_secret.empty() ||
            !Auth::totp_verify(user->mfa_secret, code)) {
            field_error(response, MHD_HTTP_UNAUTHORIZED,
                        {{"code", "Invalid verification code"}});
            return;
        }

        int ttl = remember ? kSessionLongTtl : kSessionShortTtl;
        std::string token, csrf;
        if (!create_session("client", pending->principal_id, token, csrf, ttl, remember)) {
            response = HttpResponse::json(MHD_HTTP_INTERNAL_SERVER_ERROR,
                                          {{"error", "Failed to create session"}});
            return;
        }
        client_limiter.clear(context.client_address);
        audit("client", pending->principal_id, user->username, "client.login",
              MHD_HTTP_OK, context.client_address, "login with MFA");
        response = HttpResponse::json(MHD_HTTP_OK,
            {{"csrf_token", csrf}, {"role", "client"},
             {"username", user->username}, {"id", pending->principal_id}});
        set_session_cookie(response, "client", token, csrf, ttl, remember);
    });
} // namespace
