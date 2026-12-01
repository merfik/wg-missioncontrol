#pragma once

#include <cstddef>
#include <functional>
#include <map>
#include <mutex>
#include <string>

#include <microhttpd.h>

#include "context.hpp"

// Route handler contract. Every route receives a parsed RequestContext and
// fills in an HttpResponse; authorization and CSRF are handled by middleware.
using HandlerFn = std::function<void(const RequestContext&, HttpResponse&)>;

// Compatibility adapter for the original (path, body, json, status) handlers.
using LegacyHandler = std::function<void(const std::string&, const nlohmann::json&,
                                         nlohmann::json&, int&)>;

class Router {
public:
    static Router& instance();

    Router(const Router&) = delete;
    Router& operator=(const Router&) = delete;

    // Binds only the Unix socket; no TCP port is ever opened.
    bool start(const std::string& socket_path = "/run/wg-web/wg-web.sock");
    void stop();

    void add(const std::string& method, const std::string& pattern,
             AuthRole role, HandlerFn handler);
    void add_legacy(const std::string& method, const std::string& pattern,
                    AuthRole role, LegacyHandler handler);

    std::size_t size() const;

private:
    struct Route {
        HandlerFn handler;
        AuthRole role = AuthRole::Admin;
    };

    struct ConnectionContext {
        std::string body;
    };

    Router() = default;
    ~Router();

    static MHD_Result request_handler(void* cls, MHD_Connection* connection,
                                      const char* url, const char* method,
                                      const char* version, const char* upload_data,
                                      size_t* upload_data_size, void** con_cls);
    static void request_completed(void* cls, MHD_Connection* connection,
                                  void** con_cls, enum MHD_RequestTerminationCode toe);

    bool match_route_unlocked(const std::string& method, const std::string& path,
                              Route& route,
                              std::map<std::string, std::string>& params) const;

    std::string m_socket_path;
    MHD_Daemon* m_daemon = nullptr;
    std::map<std::string, std::map<std::string, Route>> m_routes;
    mutable std::mutex m_routes_mutex;
};

// Drop-in route registration. A routes/*.cpp translation unit only needs:
//   REGISTER_ROUTES("GET", "/api/example", AuthRole::Admin, handler);
// Static initialization registers the route before main() runs.
class RouteRegistrar {
public:
    RouteRegistrar(const std::string& method, const std::string& pattern,
                   AuthRole role, HandlerFn handler) {
        Router::instance().add(method, pattern, role, std::move(handler));
    }

    RouteRegistrar(const std::string& method, const std::string& pattern,
                   AuthRole role, LegacyHandler handler) {
        Router::instance().add_legacy(method, pattern, role, std::move(handler));
    }
};

#define WGWEB_CONCAT_IMPL(a, b) a##b
#define WGWEB_CONCAT(a, b) WGWEB_CONCAT_IMPL(a, b)
// Variadic so handler bodies may contain commas in initializer lists.
#define REGISTER_ROUTES(method, pattern, role, ...) \
    [[maybe_unused]] static const ::RouteRegistrar WGWEB_CONCAT(wgweb_route_, __LINE__)( \
        method, pattern, role, __VA_ARGS__)
