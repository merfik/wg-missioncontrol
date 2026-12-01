#include "../core/router.hpp"
#include "../core/db.hpp"
#include "../core/wg_helper.hpp"

#include <mutex>
#include <ctime>

namespace {

constexpr int kOk = MHD_HTTP_OK;

// Short in-process cache so multiple polling tabs do not multiply the number
// of privileged helper `stats` invocations.
struct TrafficCache {
    std::mutex mutex;
    nlohmann::json payload;
    std::time_t generated = 0;
};

TrafficCache g_traffic_cache;
constexpr std::time_t kCacheSeconds = 2;

} // namespace


// Public, secret-free configuration for the login page.
REGISTER_ROUTES("GET", "/api/public-config", AuthRole::Public,
    [](const RequestContext&, HttpResponse& response) {
        const std::string enabled =
            Database::instance().get_setting("registration_enabled", "true");
        response = HttpResponse::json(kOk, {
            {"registration_enabled", enabled != "false" && enabled != "0"},
            {"version", "1.1.0"}
        });
    });

// Current per-interface and per-peer counters (cumulative; the frontend
// derives rates from successive samples).
REGISTER_ROUTES("GET", "/api/traffic/live", AuthRole::Admin,
    [](const RequestContext&, HttpResponse& response) {
        const std::time_t now = std::time(nullptr);
        {
            std::lock_guard<std::mutex> lock(g_traffic_cache.mutex);
            if (g_traffic_cache.generated != 0 &&
                now - g_traffic_cache.generated < kCacheSeconds) {
                response = HttpResponse::json(kOk, g_traffic_cache.payload);
                return;
            }
        }

        nlohmann::json payload = WgHelper::instance().get_live_traffic();
        {
            std::lock_guard<std::mutex> lock(g_traffic_cache.mutex);
            g_traffic_cache.payload = payload;
            g_traffic_cache.generated = now;
        }
        response = HttpResponse::json(kOk, payload);
    });