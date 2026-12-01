#include "../core/auth.hpp"
#include "../core/router.hpp"
#include "../core/db.hpp"

#include <algorithm>
#include <cctype>
#include <ctime>
#include <map>
#include <mutex>

namespace {

constexpr int kSessionLifetime = 8 * 60 * 60;  // 8 hours

bool valid_username(const std::string& username) {
    if (username.size() < 3 || username.size() > 32) return false;
    return std::all_of(username.begin(), username.end(), [](unsigned char c) {
        return std::isalnum(c) || c == '_' || c == '.' || c == '-';
    });
}

void set_session_cookies(HttpResponse& response, const std::string& token,
                         const std::string& csrf) {
    const std::string common = "; Path=/; SameSite=Strict; Max-Age=" + std::to_string(kSessionLifetime);
    response.headers.emplace_back("Set-Cookie", "wg_session=" + token + common + "; HttpOnly");
    response.headers.emplace_back("Set-Cookie", "wg_csrf=" + csrf + common);
}

void clear_session_cookies(HttpResponse& response) {
    response.headers.emplace_back("Set-Cookie",
        "wg_session=; Path=/; SameSite=Strict; Max-Age=0; HttpOnly");
    response.headers.emplace_back("Set-Cookie",
        "wg_csrf=; Path=/; SameSite=Strict; Max-Age=0");
}

bool create_session(const std::string& principal_type, int principal_id,
                    std::string& token, std::string& csrf) {
    token = Auth::random_token();
    csrf = Auth::random_token();
    if (token.empty() || csrf.empty()) return false;
    return Database::instance().create_session(Auth::sha256_hex(token), principal_type,
                                               principal_id, csrf, kSessionLifetime);
}

// Shared in-memory rate limiter for admin login attempts.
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

std::string required_string(const RequestContext& context, HttpResponse& response,
                            const char* field) {
    if (!context.body.contains(field) || !context.body[field].is_string() ||
        context.body[field].get<std::string>().empty()) {
        std::string label = field;
        std::replace(label.begin(), label.end(), '_', ' ');
        label[0] = static_cast<char>(std::toupper(static_cast<unsigned char>(label[0])));
        response = HttpResponse::json(MHD_HTTP_BAD_REQUEST, {{"error", label + " is required"}});
        return {};
    }
    return context.body[field].get<std::string>();
}

} // namespace


// ---------------------------------------------------------------------
// Admin authentication
// ---------------------------------------------------------------------
REGISTER_ROUTES("POST", "/api/auth/login", AuthRole::Public,
    [](const RequestContext& context, HttpResponse& response) {
        if (!admin_limiter.allowed(context.client_address)) {
            response = HttpResponse::json(429,
                {{"error", "Too many login attempts. Try again in 15 minutes."}});
            return;
        }

        const std::string password = required_string(context, response, "password");
        if (response.status != MHD_HTTP_OK) return;

        const std::string stored_hash = Database::instance().get_admin_password_hash();
        if (stored_hash.empty()) {
            response = HttpResponse::json(MHD_HTTP_SERVICE_UNAVAILABLE,
                {{"error", "Admin password is not configured. Run "
                           "wg-web-api --set-admin-password 'PASSWORD'"}});
            return;
        }
        if (!Auth::verify_password(stored_hash, password)) {
            admin_limiter.fail(context.client_address);
            audit("admin", 1, "admin", "admin.login", MHD_HTTP_UNAUTHORIZED,
                  context.client_address, "invalid credentials");
            response = HttpResponse::json(MHD_HTTP_UNAUTHORIZED, {{"error", "Invalid credentials"}});
            return;
        }

        std::string token, csrf;
        if (!create_session("admin", 1, token, csrf)) {
            response = HttpResponse::json(MHD_HTTP_INTERNAL_SERVER_ERROR,
                                          {{"error", "Failed to create session"}});
            return;
        }
        Database::instance().purge_expired_sessions();
        admin_limiter.clear(context.client_address);
        audit("admin", 1, "admin", "admin.login", MHD_HTTP_OK, context.client_address, "login");
        response = HttpResponse::json(MHD_HTTP_OK,
            {{"csrf_token", csrf}, {"role", "admin"}});
        set_session_cookies(response, token, csrf);
    });

REGISTER_ROUTES("POST", "/api/auth/logout", AuthRole::Admin,
    [](const RequestContext& context, HttpResponse& response) {
        if (!context.session_token_hash.empty()) {
            Database::instance().delete_session(context.session_token_hash);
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
        const std::string current = required_string(context, response, "current_password");
        if (response.status != MHD_HTTP_OK) return;
        const std::string next = required_string(context, response, "new_password");
        if (response.status != MHD_HTTP_OK) return;
        if (next.size() < 12) {
            response = HttpResponse::json(MHD_HTTP_BAD_REQUEST,
                {{"error", "New password must be at least 12 characters"}});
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

// ---------------------------------------------------------------------
// Client user authentication
// ---------------------------------------------------------------------
REGISTER_ROUTES("POST", "/api/client-auth/register", AuthRole::Public,
    [](const RequestContext& context, HttpResponse& response) {
        if (!registration_enabled()) {
            response = HttpResponse::json(MHD_HTTP_FORBIDDEN,
                {{"error", "Registration is disabled"}});
            return;
        }
        if (!context.body.contains("username") || !context.body["username"].is_string()) {
            response = HttpResponse::json(MHD_HTTP_BAD_REQUEST, {{"error", "Username is required"}});
            return;
        }
        const std::string username = context.body["username"].get<std::string>();
        if (!valid_username(username)) {
            response = HttpResponse::json(MHD_HTTP_BAD_REQUEST,
                {{"error", "Username must be 3-32 characters (letters, numbers, _, ., -)"}});
            return;
        }
        const std::string password = required_string(context, response, "password");
        if (response.status != MHD_HTTP_OK) return;
        if (password.size() < 12) {
            response = HttpResponse::json(MHD_HTTP_BAD_REQUEST,
                {{"error", "Password must be at least 12 characters"}});
            return;
        }
        std::string display_name = username;
        if (context.body.contains("display_name") && context.body["display_name"].is_string() &&
            !context.body["display_name"].get<std::string>().empty()) {
            display_name = context.body["display_name"].get<std::string>().substr(0, 128);
        }

        const std::string hash = Auth::hash_password(password);
        if (hash.empty()) {
            response = HttpResponse::json(MHD_HTTP_INTERNAL_SERVER_ERROR,
                                          {{"error", "Failed to hash password"}});
            return;
        }
        const int user_id = Database::instance().create_client_user(username, hash, display_name);
        if (user_id < 0) {
            response = HttpResponse::json(MHD_HTTP_CONFLICT, {{"error", "Username already exists"}});
            return;
        }

        std::string token, csrf;
        if (!create_session("client", user_id, token, csrf)) {
            response = HttpResponse::json(MHD_HTTP_INTERNAL_SERVER_ERROR,
                                          {{"error", "Failed to create session"}});
            return;
        }
        Database::instance().purge_expired_sessions();
        audit("client", user_id, username, "client.register", MHD_HTTP_CREATED,
              context.client_address, "self-registration");
        response = HttpResponse::json(MHD_HTTP_CREATED,
            {{"csrf_token", csrf}, {"role", "client"},
             {"username", username}, {"id", user_id}});
        set_session_cookies(response, token, csrf);
    });

REGISTER_ROUTES("POST", "/api/client-auth/login", AuthRole::Public,
    [](const RequestContext& context, HttpResponse& response) {
        if (!context.body.contains("username") || !context.body["username"].is_string()) {
            response = HttpResponse::json(MHD_HTTP_BAD_REQUEST, {{"error", "Username is required"}});
            return;
        }
        const std::string username = context.body["username"].get<std::string>();
        const std::string password = required_string(context, response, "password");
        if (response.status != MHD_HTTP_OK) return;

        auto user = Database::instance().get_client_user_by_username(username);
        if (!user) {
            audit("client", 0, username, "client.login", MHD_HTTP_UNAUTHORIZED,
                  context.client_address, "unknown account");
            response = HttpResponse::json(MHD_HTTP_UNAUTHORIZED, {{"error", "Invalid credentials"}});
            return;
        }
        if (!user->enabled) {
            audit("client", user->id, username, "client.login", MHD_HTTP_UNAUTHORIZED,
                  context.client_address, "account disabled");
            response = HttpResponse::json(MHD_HTTP_UNAUTHORIZED,
                {{"error", "Account is disabled"}});
            return;
        }
        if (Database::instance().is_client_user_locked(user->id)) {
            audit("client", user->id, username, "client.login", MHD_HTTP_UNAUTHORIZED,
                  context.client_address, "account locked");
            response = HttpResponse::json(MHD_HTTP_UNAUTHORIZED,
                {{"error", "Invalid credentials or account locked"}});
            return;
        }
        if (!Auth::verify_password(user->password_hash, password)) {
            Database::instance().record_client_login_failure(user->id);
            audit("client", user->id, username, "client.login", MHD_HTTP_UNAUTHORIZED,
                  context.client_address, "invalid credentials");
            response = HttpResponse::json(MHD_HTTP_UNAUTHORIZED, {{"error", "Invalid credentials"}});
            return;
        }
        Database::instance().clear_client_login_failure(user->id);
        Database::instance().touch_client_user_login(user->id);

        std::string token, csrf;
        if (!create_session("client", user->id, token, csrf)) {
            response = HttpResponse::json(MHD_HTTP_INTERNAL_SERVER_ERROR,
                                          {{"error", "Failed to create session"}});
            return;
        }
        Database::instance().purge_expired_sessions();
        audit("client", user->id, username, "client.login", MHD_HTTP_OK,
              context.client_address, "login");
        response = HttpResponse::json(MHD_HTTP_OK,
            {{"csrf_token", csrf}, {"role", "client"},
             {"username", user->username}, {"id", user->id}});
        set_session_cookies(response, token, csrf);
    });

REGISTER_ROUTES("POST", "/api/client-auth/logout", AuthRole::Client,
    [](const RequestContext& context, HttpResponse& response) {
        if (!context.session_token_hash.empty()) {
            Database::instance().delete_session(context.session_token_hash);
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
        const std::string current = required_string(context, response, "current_password");
        if (response.status != MHD_HTTP_OK) return;
        const std::string next = required_string(context, response, "new_password");
        if (response.status != MHD_HTTP_OK) return;
        if (next.size() < 12) {
            response = HttpResponse::json(MHD_HTTP_BAD_REQUEST,
                {{"error", "New password must be at least 12 characters"}});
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