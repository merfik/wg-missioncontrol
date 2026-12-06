#include "router.hpp"

#include "auth.hpp"
#include "context.hpp"
#include "db.hpp"

#include <algorithm>
#include <cerrno>
#include <cctype>
#include <cstring>
#include <iostream>
#include <optional>
#include <arpa/inet.h>
#include <grp.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>
#include <utility>
#include <vector>

namespace {

void split_path(const std::string& path, std::vector<std::string>& segments) {
    segments.clear();
    std::string current;
    for (char c : path) {
        if (c == '/') {
            if (!current.empty()) segments.push_back(current);
            current.clear();
        } else {
            current.push_back(c);
        }
    }
    if (!current.empty()) segments.push_back(current);
}

// Returns true when the registered pattern matches the request path. Literal
// segment counts are used to prefer more specific routes.
bool match_pattern(const std::string& pattern, const std::string& path,
                   std::map<std::string, std::string>& params, int& literal_count) {
    std::vector<std::string> route_segments;
    std::vector<std::string> path_segments;
    split_path(pattern, route_segments);
    split_path(path, path_segments);

    if (route_segments.size() != path_segments.size()) return false;

    literal_count = 0;
    for (size_t i = 0; i < route_segments.size(); ++i) {
        const std::string& route_part = route_segments[i];
        const std::string& path_part = path_segments[i];
        if (!route_part.empty() && route_part[0] == ':') {
            if (path_part.empty()) return false;
            params[route_part.substr(1)] = Context::url_decode(path_part);
        } else {
            if (route_part != path_part) return false;
            ++literal_count;
        }
    }
    return true;
}

void add_common_headers(MHD_Response* response, const std::string& content_type,
                        const std::vector<std::pair<std::string, std::string>>& extra_headers) {
    MHD_add_response_header(response, "Content-Type", content_type.c_str());
    MHD_add_response_header(response, "Access-Control-Allow-Origin", "*");
    MHD_add_response_header(response, "Access-Control-Allow-Methods",
                            "GET, POST, PUT, DELETE, OPTIONS");
    MHD_add_response_header(response, "Access-Control-Allow-Headers",
                            "Content-Type, X-CSRF-Token, X-Forwarded-For");
    MHD_add_response_header(response, "Cache-Control", "no-store");
    MHD_add_response_header(response, "X-Content-Type-Options", "nosniff");
    for (const auto& [name, value] : extra_headers) {
        MHD_add_response_header(response, name.c_str(), value.c_str());
    }
}

MHD_Result send_response(MHD_Connection* connection, const HttpResponse& response) {
    std::string payload;
    if (response.is_raw) {
        payload = response.raw_body;
    } else {
        nlohmann::json body = response.json_body;
        if (body.is_null()) body = nlohmann::json::object();
        payload = body.dump();
    }

    MHD_Response* mhd_response = MHD_create_response_from_buffer(
        payload.size(), const_cast<char*>(payload.data()), MHD_RESPMEM_MUST_COPY);
    if (!mhd_response) return MHD_NO;
    add_common_headers(mhd_response, response.content_type, response.headers);
    const MHD_Result result = MHD_queue_response(connection, response.status, mhd_response);
    MHD_destroy_response(mhd_response);
    return result;
}

MHD_Result send_json_error(MHD_Connection* connection, int status, const std::string& error) {
    return send_response(connection, HttpResponse::json(status, {{"error", error}}));
}

// The runtime directory is normally created by systemd (RuntimeDirectory=wg-web,
// RuntimeDirectoryMode=0750). The fallback keeps manual runs working without
// ever widening permissions.
void prepare_runtime_directory(const std::string& socket_path) {
    const size_t slash = socket_path.find_last_of('/');
    if (slash == std::string::npos) return;

    const std::string directory = socket_path.substr(0, slash);
    struct stat info {};
    if (stat(directory.c_str(), &info) != 0) {
        mkdir(directory.c_str(), 0750);
    }

    if (const struct group* web = getgrnam("www-data")) {
        const int changed = chown(directory.c_str(), getuid(), web->gr_gid);
        (void)changed;
    }
    const int mode_changed = chmod(directory.c_str(), 0750);
    (void)mode_changed;
}

void secure_socket(const std::string& socket_path) {
    if (const struct group* web = getgrnam("www-data")) {
        const int changed = chown(socket_path.c_str(), getuid(), web->gr_gid);
        (void)changed;
    }
    const int mode_changed = chmod(socket_path.c_str(), 0660);
    (void)mode_changed;
}

} // namespace

Router& Router::instance() {
    static Router router;
    return router;
}

Router::~Router() {
    stop();
}

bool Router::start(const std::string& socket_path) {
    std::cerr << "Router::start() - socket=" << socket_path
              << " routes=" << size() << std::endl;

    prepare_runtime_directory(socket_path);
    unlink(socket_path.c_str());

    struct sockaddr_un address {};
    address.sun_family = AF_UNIX;
    if (socket_path.size() >= sizeof(address.sun_path)) {
        std::cerr << "Socket path is too long" << std::endl;
        return false;
    }
    std::strncpy(address.sun_path, socket_path.c_str(), sizeof(address.sun_path) - 1);

    // MHD_OPTION_SOCK_ADDR binds the AF_UNIX address directly. The explicit
    // length option is passed as well so the full sun_path is used.
#if defined(__GNUC__)
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wdeprecated-declarations"
#endif
    m_daemon = MHD_start_daemon(
        MHD_USE_SELECT_INTERNALLY | MHD_USE_DEBUG,
        0, nullptr, nullptr,
        &Router::request_handler, this,
        MHD_OPTION_SOCK_ADDR, reinterpret_cast<struct sockaddr*>(&address),
        MHD_OPTION_SOCK_ADDR_LEN, static_cast<socklen_t>(sizeof(address)),
        reinterpret_cast<const struct sockaddr*>(&address),
        MHD_OPTION_NOTIFY_COMPLETED,
        reinterpret_cast<MHD_RequestCompletedCallback>(&Router::request_completed),
        nullptr,
        MHD_OPTION_END);
#if defined(__GNUC__)
#pragma GCC diagnostic pop
#endif

    if (!m_daemon) {
        std::cerr << "MHD_start_daemon failed: " << strerror(errno) << std::endl;
        return false;
    }

    m_socket_path = socket_path;
    secure_socket(m_socket_path);
    std::cerr << "HTTP server listening on " << m_socket_path << std::endl;
    return true;
}

void Router::stop() {
    if (m_daemon) {
        MHD_stop_daemon(m_daemon);
        m_daemon = nullptr;
    }
    if (!m_socket_path.empty()) {
        unlink(m_socket_path.c_str());
        m_socket_path.clear();
    }
}

void Router::add(const std::string& method, const std::string& pattern,
                 AuthRole role, HandlerFn handler) {
    std::lock_guard<std::mutex> lock(m_routes_mutex);
    m_routes[method][pattern] = Route{std::move(handler), role};
}

void Router::add_legacy(const std::string& method, const std::string& pattern,
                        AuthRole role, LegacyHandler handler) {
    HandlerFn adapted = [handler = std::move(handler)](const RequestContext& context,
                                                       HttpResponse& response) {
        int status = MHD_HTTP_OK;
        handler(context.path, context.body, response.json_body, status);
        response.status = status;
    };
    add(method, pattern, role, std::move(adapted));
}

std::size_t Router::size() const {
    std::lock_guard<std::mutex> lock(m_routes_mutex);
    std::size_t count = 0;
    for (const auto& [method, routes] : m_routes) {
        (void)method;
        count += routes.size();
    }
    return count;
}

bool Router::match_route_unlocked(const std::string& method, const std::string& path,
                                  Route& route,
                                  std::map<std::string, std::string>& params) const {
    const auto method_it = m_routes.find(method);
    if (method_it == m_routes.end()) return false;

    int best_literal_count = -1;
    size_t best_pattern_length = 0;
    bool found = false;

    for (const auto& [pattern, candidate_route] : method_it->second) {
        std::map<std::string, std::string> candidate_params;
        int literal_count = 0;
        if (!match_pattern(pattern, path, candidate_params, literal_count)) continue;

        if (literal_count > best_literal_count ||
            (literal_count == best_literal_count && pattern.size() > best_pattern_length)) {
            best_literal_count = literal_count;
            best_pattern_length = pattern.size();
            route = candidate_route;
            params = candidate_params;
            found = true;
        }
    }
    return found;
}

void Router::request_completed(void*, MHD_Connection*, void** con_cls,
                               enum MHD_RequestTerminationCode) {
    auto* context = static_cast<ConnectionContext*>(*con_cls);
    delete context;
    *con_cls = nullptr;
}

MHD_Result Router::request_handler(void* cls, MHD_Connection* connection,
                                   const char* url, const char* method,
                                   const char* version, const char* upload_data,
                                   size_t* upload_data_size, void** con_cls) {
    (void)version;
    auto* self = static_cast<Router*>(cls);

    // First callback for this connection: create the per-request body buffer.
    if (*con_cls == nullptr) {
        *con_cls = new ConnectionContext();
        return MHD_YES;
    }

    // Accumulate request body chunks (POST/PUT).
    if (*upload_data_size != 0) {
        auto* context = static_cast<ConnectionContext*>(*con_cls);
        context->body.append(upload_data, *upload_data_size);
        *upload_data_size = 0;
        return MHD_YES;
    }

    std::string path(url);
    std::string raw_query;
    const size_t query_pos = path.find('?');
    if (query_pos != std::string::npos) {
        raw_query = path.substr(query_pos + 1);
        path = path.substr(0, query_pos);
    }
    const std::string method_str(method);

    // CORS preflight needs no authentication.
    if (method_str == "OPTIONS") {
        const std::string empty = "{}";
        MHD_Response* response = MHD_create_response_from_buffer(
            empty.size(), const_cast<char*>(empty.data()), MHD_RESPMEM_MUST_COPY);
        if (!response) return MHD_NO;
        add_common_headers(response, "application/json", {});
        const MHD_Result result = MHD_queue_response(connection, MHD_HTTP_OK, response);
        MHD_destroy_response(response);
        return result;
    }

    Route route;
    std::map<std::string, std::string> params;
    {
        std::lock_guard<std::mutex> lock(self->m_routes_mutex);
        if (!self->match_route_unlocked(method_str, path, route, params)) {
            return send_json_error(connection, MHD_HTTP_NOT_FOUND, "Not found");
        }
    }

    RequestContext context;
    context.method = method_str;
    context.path = path;
    context.params = std::move(params);
    Context::parse_query(raw_query, context.query);
    Context::collect_get_arguments(connection, context.query);
    context.client_address = Context::client_address(connection);

    const char* const header_names[] = {
        "X-CSRF-Token", "X-Forwarded-For", "Content-Type", "Host"
    };
    for (const char* name : header_names) {
        if (const char* value = MHD_lookup_connection_value(connection, MHD_HEADER_KIND, name)) {
            context.headers[name] = value;
        }
    }
    if (const char* cookie_header =
            MHD_lookup_connection_value(connection, MHD_HEADER_KIND, "Cookie")) {
        Context::parse_cookies(cookie_header, context.cookies);
    }

    // Middleware: resolve and validate role-specific session cookies.
    // Admin and client use separate cookie namespaces so one browser can
    // hold both roles simultaneously.
    std::optional<Auth::SessionIdentity> identity;

    // Try admin session first, then client session.
    if (const auto admin_cookie = Context::cookie(context, Auth::COOKIE_SESSION_ADMIN)) {
        identity = Auth::session_from_cookie(Auth::COOKIE_SESSION_ADMIN, *admin_cookie);
    }
    if (!identity) {
        if (const auto client_cookie = Context::cookie(context, Auth::COOKIE_SESSION_CLIENT)) {
            identity = Auth::session_from_cookie(Auth::COOKIE_SESSION_CLIENT, *client_cookie);
        }
    }

    // Try remember-me token if no active session.
    if (!identity) {
        if (const auto rm_cookie = Context::cookie(context, "wg_remember")) {
            identity = Auth::validate_remember_token(Auth::sha256_hex(*rm_cookie));
        }
    }

    if (identity) {
        context.principal_type = identity->type;
        context.principal_id = identity->principal_id;
        context.csrf_token = identity->csrf_token;
        context.session_token_hash = identity->token_hash;
        context.remember_me = identity->remember_me;
    }

    const bool requires_session = route.role != AuthRole::Public;
    if (requires_session && !identity) {
        return send_json_error(connection, MHD_HTTP_UNAUTHORIZED, "Authentication required");
    }
    if (!Auth::role_allows(route.role, context.principal_type)) {
        return send_json_error(connection, MHD_HTTP_FORBIDDEN, "Forbidden");
    }
    if (requires_session && Context::is_state_changing(method_str) &&
        !Auth::csrf_matches(context, *identity)) {
        return send_json_error(connection, 419, "CSRF token mismatch");
    }

    const auto* body_context = static_cast<const ConnectionContext*>(*con_cls);
    if (!body_context->body.empty()) {
        try {
            context.body = nlohmann::json::parse(body_context->body);
        } catch (const std::exception& e) {
            std::cerr << "Invalid JSON body: " << e.what() << std::endl;
            return send_json_error(connection, MHD_HTTP_BAD_REQUEST,
                                   std::string("Invalid JSON: ") + e.what());
        }
    }

    HttpResponse response;
    try {
        route.handler(context, response);
    } catch (const std::exception& e) {
        std::cerr << "Handler exception: " << e.what() << std::endl;
        response = HttpResponse::json(MHD_HTTP_INTERNAL_SERVER_ERROR, {{"error", e.what()}});
    }

    // Generic audit hook: authenticated state-changing requests outside the
    // auth endpoints get one consistent entry. Auth handlers write richer
    // entries themselves.
    if (context.principal_type != RequestContext::PrincipalType::None &&
        Context::is_state_changing(method_str) &&
        path.rfind("/api/auth/", 0) != 0 && path.rfind("/api/client-auth/", 0) != 0) {
        const bool is_admin = context.principal_type == RequestContext::PrincipalType::Admin;
        const std::string actor_type = is_admin ? "admin" : "client";
        const std::string actor_label = is_admin
            ? "admin"
            : ("client:" + std::to_string(context.principal_id));
        Database::instance().log_audit(actor_type, context.principal_id, actor_label,
                                       method_str + " " + path, path, response.status,
                                       context.client_address, context.audit_detail);
    }

    return send_response(connection, response);
}
