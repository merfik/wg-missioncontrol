#include "../core/router.hpp"
#include "../core/db.hpp"
#include "../core/wg_helper.hpp"
#include "../json.hpp"

#include <algorithm>
#include <cctype>


REGISTER_ROUTES("GET", "/api/settings", AuthRole::Admin, [](const std::string&, const nlohmann::json&,
                                                  nlohmann::json& response, int& status) {
    response = {
        {"interface", Database::instance().get_setting("interface", "wg0")},
        {"server_endpoint", Database::instance().get_setting("server_endpoint", "192.168.122.213:51820")},
        {"server_public_key", WgHelper::instance().get_server_public_key()},
        {"client_subnet", Database::instance().get_setting("client_subnet", "10.8.0.0/24")},
        {"dns_servers", Database::instance().get_setting("dns_servers", "1.1.1.1,8.8.8.8")},
        {"allowed_ips_default", Database::instance().get_setting("allowed_ips_default", "0.0.0.0/0,::/0")},
        {"persistent_keepalive_default", Database::instance().get_setting("persistent_keepalive_default", "25")},
        {"port", Database::instance().get_setting("port", "51820")},
        {"registration_enabled", Database::instance().get_setting("registration_enabled", "true")}
    };
    status = 200;
});

REGISTER_ROUTES("PUT", "/api/settings", AuthRole::Admin, [](const std::string&, const nlohmann::json& body,
                                                  nlohmann::json& response, int& status) {
    bool changed = false;

    if (body.contains("interface")) {
        std::string interface_name = body["interface"].get<std::string>();
        if (interface_name.empty() || interface_name.size() > 15 ||
            !std::all_of(interface_name.begin(), interface_name.end(), [](unsigned char c) {
                return std::isalnum(c) || c == '_' || c == '-';
            })) {
            response = {{"error", "Invalid interface name"}};
            status = 400;
            return;
        }
        changed |= Database::instance().set_setting("interface", interface_name);
    }
    if (body.contains("server_endpoint")) {
        changed |= Database::instance().set_setting("server_endpoint", body["server_endpoint"].get<std::string>());
    }
    if (body.contains("client_subnet")) {
        changed |= Database::instance().set_setting("client_subnet", body["client_subnet"].get<std::string>());
    }
    if (body.contains("dns_servers")) {
        changed |= Database::instance().set_setting("dns_servers", body["dns_servers"].get<std::string>());
    }
    if (body.contains("allowed_ips_default")) {
        changed |= Database::instance().set_setting("allowed_ips_default", body["allowed_ips_default"].get<std::string>());
    }
    if (body.contains("persistent_keepalive_default")) {
        changed |= Database::instance().set_setting("persistent_keepalive_default", body["persistent_keepalive_default"].get<std::string>());
    }
    if (body.contains("port")) {
        changed |= Database::instance().set_setting("port", body["port"].get<std::string>());
    }
    if (body.contains("registration_enabled")) {
        const bool enabled = body["registration_enabled"].get<bool>();
        changed |= Database::instance().set_setting("registration_enabled",
                                                    enabled ? "true" : "false");
    }
    if (body.contains("server_private_key")) {
        std::string private_key = body["server_private_key"].get<std::string>();
        auto public_key = WgHelper::public_key_from_private(private_key);
        if (!public_key) {
            response = {{"error", "Invalid server private key"}};
            status = 400;
            return;
        }
        changed |= Database::instance().set_setting("server_private_key", private_key);
        changed |= Database::instance().set_setting("server_public_key", *public_key);
    }

    // Reload settings/keys and reapply the interface configuration.
    WgHelper::instance().initialize();
    WgHelper::instance().sync_all_clients();

    response = {{"success", changed}, {"message", changed ? "Settings updated" : "No changes"}};
    status = changed ? 200 : 400;
});

REGISTER_ROUTES("POST", "/api/settings/regenerate-keys", AuthRole::Admin, [](const std::string&, const nlohmann::json&,
                                                                    nlohmann::json& response, int& status) {
    if (WgHelper::initialize_server_keys()) {
        response = {
            {"success", true},
            {"server_public_key", WgHelper::instance().get_server_public_key()},
            {"message", "Server keys regenerated"}
        };
        status = 200;
    } else {
        response = {{"success", false}, {"error", "Failed to generate keys"}};
        status = 500;
    }
});

REGISTER_ROUTES("GET", "/api/settings/setup-complete", AuthRole::Admin, [](const std::string&, const nlohmann::json&,
                                                                  nlohmann::json& response, int& status) {
    const std::string value = Database::instance().get_setting("setup_complete", "false");
    response = {{"complete", value == "true" || value == "1"}};
    status = 200;
});

REGISTER_ROUTES("POST", "/api/settings/setup-complete", AuthRole::Admin, [](const std::string&, const nlohmann::json& body,
                                                                   nlohmann::json& response, int& status) {
    bool complete = false;
    if (body.contains("complete") && body["complete"].is_boolean()) {
        complete = body["complete"].get<bool>();
    }
    Database::instance().set_setting("setup_complete", complete ? "true" : "false");
    response = {{"success", true}, {"complete", complete}};
    status = 200;
});