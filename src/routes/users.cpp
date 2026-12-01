#include "../core/router.hpp"
#include "../core/db.hpp"
#include "../core/auth.hpp"

#include <algorithm>
#include <cctype>
#include <string>

namespace {

constexpr int kOk = MHD_HTTP_OK;
constexpr int kCreated = MHD_HTTP_CREATED;
constexpr int kBadRequest = MHD_HTTP_BAD_REQUEST;
constexpr int kNotFound = MHD_HTTP_NOT_FOUND;
constexpr int kConflict = MHD_HTTP_CONFLICT;

bool valid_username(const std::string& username) {
    if (username.size() < 3 || username.size() > 32) return false;
    return std::all_of(username.begin(), username.end(), [](unsigned char c) {
        return std::isalnum(c) || c == '_' || c == '.' || c == '-';
    });
}

std::string clean_line(const std::string& value) {
    std::string out;
    out.reserve(value.size());
    for (const char c : value) {
        if (c == '\n' || c == '\r' || c == '\0') break;
        out.push_back(c);
    }
    return out;
}

int parse_id(const RequestContext& context, std::string& error) {
    try {
        const int id = std::stoi(context.params.at("id"));
        if (id <= 0) { error = "Invalid id"; return -1; }
        return id;
    } catch (const std::exception&) {
        error = "Invalid id";
        return -1;
    }
}

} // namespace


// List client accounts with peer counts and status.
REGISTER_ROUTES("GET", "/api/users", AuthRole::Admin, [](const RequestContext&, HttpResponse& response) {
    auto users = Database::instance().list_client_users();
    response = HttpResponse::json(kOk,
        {{"users", users}, {"total", static_cast<int>(users.size())}});
});

// Create a client account.
REGISTER_ROUTES("POST", "/api/users", AuthRole::Admin, [](const RequestContext& context, HttpResponse& response) {
    if (!context.body.contains("username") || !context.body["username"].is_string()) {
        response = HttpResponse::json(kBadRequest, {{"error", "Username is required"}});
        return;
    }
    const std::string username = context.body["username"].get<std::string>();
    if (!valid_username(username)) {
        response = HttpResponse::json(kBadRequest,
            {{"error", "Username must be 3-32 characters (letters, numbers, _, ., -)"}});
        return;
    }
    if (!context.body.contains("password") || !context.body["password"].is_string() ||
        context.body["password"].get<std::string>().size() < 12) {
        response = HttpResponse::json(kBadRequest,
            {{"error", "Password must be at least 12 characters"}});
        return;
    }
    const std::string password = context.body["password"].get<std::string>();
    std::string display_name = username;
    if (context.body.contains("display_name") && context.body["display_name"].is_string()) {
        display_name = clean_line(context.body["display_name"].get<std::string>()).substr(0, 128);
        if (display_name.empty()) display_name = username;
    }

    const std::string hash = Auth::hash_password(password);
    if (hash.empty()) {
        response = HttpResponse::json(500, {{"error", "Failed to hash password"}});
        return;
    }
    const int id = Database::instance().create_client_user(username, hash, display_name);
    if (id < 0) {
        response = HttpResponse::json(kConflict, {{"error", "Username already exists"}});
        return;
    }
    auto detail = Database::instance().get_client_user_detail(id);
    response = HttpResponse::json(kCreated, {{"user", detail ? *detail : nlohmann::json::object()}});
});

// Account detail with owned peers.
REGISTER_ROUTES("GET", "/api/users/:id", AuthRole::Admin, [](const RequestContext& context, HttpResponse& response) {
    std::string error;
    const int id = parse_id(context, error);
    if (id < 0) { response = HttpResponse::json(kBadRequest, {{"error", error}}); return; }
    auto detail = Database::instance().get_client_user_detail(id);
    if (!detail) { response = HttpResponse::json(kNotFound, {{"error", "User not found"}}); return; }
    response = HttpResponse::json(kOk, *detail);
});

// Update display name / enabled state.
REGISTER_ROUTES("PUT", "/api/users/:id", AuthRole::Admin, [](const RequestContext& context, HttpResponse& response) {
    std::string error;
    const int id = parse_id(context, error);
    if (id < 0) { response = HttpResponse::json(kBadRequest, {{"error", error}}); return; }
    auto existing = Database::instance().get_client_user_by_id(id);
    if (!existing) { response = HttpResponse::json(kNotFound, {{"error", "User not found"}}); return; }

    std::string display_name = existing->display_name;
    bool enabled = existing->enabled;
    if (context.body.contains("display_name") && context.body["display_name"].is_string()) {
        display_name = clean_line(context.body["display_name"].get<std::string>()).substr(0, 128);
    }
    if (context.body.contains("enabled") && context.body["enabled"].is_boolean()) {
        enabled = context.body["enabled"].get<bool>();
    }
    if (!Database::instance().update_client_user(id, display_name, enabled)) {
        response = HttpResponse::json(500, {{"error", "Failed to update user"}});
        return;
    }
    // Disabling an account revokes its active sessions.
    if (existing->enabled && !enabled) {
        Database::instance().delete_sessions_for_principal("client", id);
        context.audit_detail = "disabled account; sessions revoked";
    } else {
        context.audit_detail = "updated account";
    }
    auto detail = Database::instance().get_client_user_detail(id);
    response = HttpResponse::json(kOk, detail ? *detail : nlohmann::json::object());
});

// Reset password (min 12) and revoke sessions.
REGISTER_ROUTES("POST", "/api/users/:id/reset-password", AuthRole::Admin,
    [](const RequestContext& context, HttpResponse& response) {
        std::string error;
        const int id = parse_id(context, error);
        if (id < 0) { response = HttpResponse::json(kBadRequest, {{"error", error}}); return; }
        if (!Database::instance().get_client_user_by_id(id)) {
            response = HttpResponse::json(kNotFound, {{"error", "User not found"}}); return;
        }
        if (!context.body.contains("password") || !context.body["password"].is_string() ||
            context.body["password"].get<std::string>().size() < 12) {
            response = HttpResponse::json(kBadRequest,
                {{"error", "Password must be at least 12 characters"}});
            return;
        }
        const std::string hash = Auth::hash_password(context.body["password"].get<std::string>());
        if (hash.empty() ||
            !Database::instance().update_client_user_password(id, hash)) {
            response = HttpResponse::json(500, {{"error", "Failed to update password"}});
            return;
        }
        Database::instance().unlock_client_user(id);
        Database::instance().delete_sessions_for_principal("client", id);
        context.audit_detail = "password reset; sessions revoked";
        response = HttpResponse::json(kOk,
            {{"success", true}, {"message", "Password updated; sessions revoked"}});
    });

// Clear lockout / failed attempts.
REGISTER_ROUTES("POST", "/api/users/:id/unlock", AuthRole::Admin,
    [](const RequestContext& context, HttpResponse& response) {
        std::string error;
        const int id = parse_id(context, error);
        if (id < 0) { response = HttpResponse::json(kBadRequest, {{"error", error}}); return; }
        if (!Database::instance().get_client_user_by_id(id)) {
            response = HttpResponse::json(kNotFound, {{"error", "User not found"}}); return;
        }
        Database::instance().unlock_client_user(id);
        context.audit_detail = "cleared lockout";
        response = HttpResponse::json(kOk, {{"success", true}});
    });

// Revoke all sessions for the account.
REGISTER_ROUTES("POST", "/api/users/:id/revoke-sessions", AuthRole::Admin,
    [](const RequestContext& context, HttpResponse& response) {
        std::string error;
        const int id = parse_id(context, error);
        if (id < 0) { response = HttpResponse::json(kBadRequest, {{"error", error}}); return; }
        if (!Database::instance().get_client_user_by_id(id)) {
            response = HttpResponse::json(kNotFound, {{"error", "User not found"}}); return;
        }
        Database::instance().delete_sessions_for_principal("client", id);
        context.audit_detail = "revoked all sessions";
        response = HttpResponse::json(kOk, {{"success", true}});
    });

// Delete account; blocked while it still owns peers.
REGISTER_ROUTES("DELETE", "/api/users/:id", AuthRole::Admin, [](const RequestContext& context, HttpResponse& response) {
    std::string error;
    const int id = parse_id(context, error);
    if (id < 0) { response = HttpResponse::json(kBadRequest, {{"error", error}}); return; }
    if (!Database::instance().get_client_user_by_id(id)) {
        response = HttpResponse::json(kNotFound, {{"error", "User not found"}}); return;
    }
    const int owned = Database::instance().count_clients_for_user(id);
    if (owned > 0) {
        response = HttpResponse::json(kConflict,
            {{"error", "Account still owns " + std::to_string(owned) +
                        " peer(s); reassign or delete them first"}});
        return;
    }
    Database::instance().delete_sessions_for_principal("client", id);
    if (!Database::instance().delete_client_user(id)) {
        response = HttpResponse::json(500, {{"error", "Failed to delete user"}});
        return;
    }
    context.audit_detail = "deleted account";
    response = HttpResponse::json(kOk, {{"success", true}});
});

// Paginated audit log with optional filters.
REGISTER_ROUTES("GET", "/api/audit", AuthRole::Admin, [](const RequestContext& context, HttpResponse& response) {
    int limit = 50;
    int offset = 0;
    try {
        if (context.query.count("limit")) limit = std::stoi(context.query.at("limit"));
        if (context.query.count("offset")) offset = std::stoi(context.query.at("offset"));
    } catch (const std::exception&) {
        response = HttpResponse::json(kBadRequest, {{"error", "Invalid pagination"}});
        return;
    }
    limit = std::max(1, std::min(500, limit));
    offset = std::max(0, offset);

    std::string action = context.query.count("action") ? context.query.at("action") : "";
    std::string actor_type = context.query.count("actor_type") ? context.query.at("actor_type") : "";
    std::string since = context.query.count("since") ? context.query.at("since") : "";

    auto entries = Database::instance().get_audit_log(limit, offset, action, actor_type, since);
    response = HttpResponse::json(kOk,
        {{"entries", entries}, {"total", static_cast<int>(entries.size())},
         {"limit", limit}, {"offset", offset}});
});