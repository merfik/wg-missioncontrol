#pragma once

#include <microhttpd.h>

#include <map>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "../json.hpp"

// Route-level authorization requirement. Middleware evaluates this before a
// handler is invoked.
enum class AuthRole {
    Public,
    Client,
    Admin,
};

// Everything a route handler needs to know about the incoming request.
struct RequestContext {
    std::string method;
    std::string path;
    std::map<std::string, std::string> params;   // dynamic route segments (:id)
    std::map<std::string, std::string> query;
    std::map<std::string, std::string> cookies;
    std::map<std::string, std::string> headers;
    nlohmann::json body;

    enum class PrincipalType { None, Admin, Client };
    PrincipalType principal_type = PrincipalType::None;
    int principal_id = 0;
    std::string csrf_token;          // token bound to the current session
    std::string session_token_hash;  // hashed cookie value, for logout
    bool remember_me = false;        // persistent session (remember-me)
    std::string client_address;      // for rate limiting and audit

    // Optional human-readable detail attached by a handler to the generic
    // audit-log entry written for state-changing requests.
    mutable std::string audit_detail;
};

// Response produced by a route handler. Defaults to a JSON response.
struct HttpResponse {
    int status = MHD_HTTP_OK;
    nlohmann::json json_body;
    std::string content_type = "application/json";
    std::string raw_body;
    bool is_raw = false;
    std::vector<std::pair<std::string, std::string>> headers;  // extra headers

    static HttpResponse json(int status, nlohmann::json body) {
        HttpResponse response;
        response.status = status;
        response.json_body = std::move(body);
        return response;
    }

    static HttpResponse raw(int status, std::string body, std::string type) {
        HttpResponse response;
        response.status = status;
        response.is_raw = true;
        response.raw_body = std::move(body);
        response.content_type = std::move(type);
        return response;
    }
};

// Parsing helpers shared by middleware and route modules.
namespace Context {

std::string url_decode(const std::string& value);
void parse_cookies(const std::string& header, std::map<std::string, std::string>& cookies);
void parse_query(const std::string& query, std::map<std::string, std::string>& params);
void collect_get_arguments(MHD_Connection* connection,
                           std::map<std::string, std::string>& params);
std::string client_address(MHD_Connection* connection);

std::optional<std::string> cookie(const RequestContext& context, const std::string& name);
std::optional<std::string> header(const RequestContext& context, const std::string& name);
bool is_state_changing(const std::string& method);

} // namespace Context
