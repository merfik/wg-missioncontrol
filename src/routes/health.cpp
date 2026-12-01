#include "../core/router.hpp"
#include "../core/db.hpp"
#include "../core/wg_helper.hpp"
#include "../json.hpp"


REGISTER_ROUTES("GET", "/api/health", AuthRole::Public, [](const std::string&, const nlohmann::json&,
                                                nlohmann::json& response, int& status) {
    response = {
        {"status", "ok"},
        {"service", "wg-web-api"},
        {"version", "1.1.0"}
    };
    status = 200;
});

REGISTER_ROUTES("GET", "/api/wg/status", AuthRole::Admin, [](const std::string&, const nlohmann::json&,
                                                   nlohmann::json& response, int& status) {
    std::string wg_status = WgHelper::instance().get_interface_status();
    response = {
        {"interface", Database::instance().get_setting("interface", "wg0")},
        {"status", wg_status.empty() ? "down" : "up"},
        {"details", wg_status}
    };
    status = 200;
});