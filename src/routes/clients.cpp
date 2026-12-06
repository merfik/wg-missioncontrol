#include "../core/router.hpp"
#include "../core/db.hpp"
#include "../core/wg_helper.hpp"
#include "../json.hpp"
#include <sstream>
#include <algorithm>
#include <map>
#include <optional>

namespace {

std::string clean_line(const std::string& value) {
    std::string out;
    for (const char c : value) {
        if (c == '\n' || c == '\r' || c == '\0') break;
        out.push_back(c);
    }
    return out;
}

std::map<int, std::string> interface_names() {
    std::map<int, std::string> names;
    for (const auto& iface : Database::instance().get_interfaces()) {
        names[iface.id] = iface.name;
    }
    return names;
}

std::string interface_name_for(const std::map<int, std::string>& names, int id) {
    auto it = names.find(id);
    return it == names.end() ? "" : it->second;
}

std::string string_field(const nlohmann::json& body, const char* key) {
    if (!body.contains(key) || body[key].is_null()) return "";
    return body[key].get<std::string>();
}

bool apply_extras(const nlohmann::json& body, Database::Client& client,
                  std::string& error, bool creating) {
    Database& db = Database::instance();

    if (creating || body.contains("interface_id")) {
        int interface_id = 1;
        if (body.contains("interface_id") && body["interface_id"].is_number_integer()) {
            interface_id = body["interface_id"].get<int>();
        }
        auto iface = db.get_interface(interface_id);
        if (!iface || !iface->enabled) { error = "Interface not found or disabled"; return false; }
        client.interface_id = interface_id;

        if (creating) {
            if (client.dns.empty()) client.dns = iface->dns_servers;
            if (client.allowed_ips.empty()) client.allowed_ips = iface->allowed_ips_default;
            if (client.persistent_keepalive == 0) {
                client.persistent_keepalive = iface->persistent_keepalive_default;
            }
            client.endpoint = iface->endpoint;
        }
    }

    if (body.contains("expires_at")) {
        const std::string value = clean_line(string_field(body, "expires_at"));
        if (value.size() > 19) { error = "Invalid expiry"; return false; }
        client.expires_at = value;
    }

    if (body.contains("route_overrides")) {
        const std::string raw = string_field(body, "route_overrides");
        if (raw.empty()) {
            client.route_overrides = "{}";
        } else {
            try {
                auto parsed = nlohmann::json::parse(raw);
                if (!parsed.is_object()) { error = "route_overrides must be a JSON object"; return false; }
                client.route_overrides = parsed.dump();
            } catch (const std::exception&) { error = "Invalid route_overrides JSON"; return false; }
        }
    }
    return true;
}

nlohmann::json client_json(const Database::Client& c,
                           const std::map<int, std::string>& names) {
    return {
        {"id", c.id},
        {"name", c.name},
        {"public_key", c.public_key},
        {"has_private_key", !c.private_key.empty()},
        {"address", c.address},
        {"dns", c.dns},
        {"allowed_ips", c.allowed_ips},
        {"endpoint", c.endpoint},
        {"persistent_keepalive", c.persistent_keepalive},
        {"enabled", c.enabled},
        {"interface_id", c.interface_id},
        {"interface_name", interface_name_for(names, c.interface_id)},
        {"expires_at", c.expires_at},
        {"auto_expire_at", c.auto_expire_at},
        {"last_handshake", c.last_handshake},
        {"rx_bytes", c.rx_bytes},
        {"tx_bytes", c.tx_bytes},
        {"created_at", c.created_at},
        {"updated_at", c.updated_at}
    };
}

} // namespace


// List clients with pagination
REGISTER_ROUTES("GET", "/api/clients", AuthRole::Admin, [](const std::string& path, const nlohmann::json& body,
                                                  nlohmann::json& response, int& status) {
    (void)path;
    (void)body;
    int limit = 100;
    int offset = 0;
    bool enabled_only = false;

    auto clients = Database::instance().get_clients(enabled_only, limit, offset);
    const auto names = interface_names();
    nlohmann::json clients_json = nlohmann::json::array();

    for (const auto& c : clients) {
        clients_json.push_back(client_json(c, names));
    }

    response = {{"clients", clients_json}, {"total", static_cast<int>(clients_json.size())}};
    status = 200;
});

// Create client
REGISTER_ROUTES("POST", "/api/clients", AuthRole::Admin, [](const std::string& path, const nlohmann::json& body,
                                                  nlohmann::json& response, int& status) {
    (void)path;
    // Validate required fields
    if (!body.contains("name") || body["name"].get<std::string>().empty()) {
        response = {{"error", "Name is required"}};
        status = 400;
        return;
    }

    std::string name = body["name"].get<std::string>();
    std::string public_key;
    std::string private_key;
    std::string preshared_key;
    bool generate_keys = true;

    // Check key mode
    if (body.contains("public_key") && !body["public_key"].is_null() &&
        !body["public_key"].get<std::string>().empty()) {
        // Register device-held key
        public_key = body["public_key"].get<std::string>();
        // Validate public key format (base64, 32 bytes = 44 chars)
        if (public_key.length() != 44) {
            response = {{"error", "Invalid public key format"}};
            status = 400;
            return;
        }
        generate_keys = false;

        if (body.contains("preshared_key") && !body["preshared_key"].is_null()) {
            preshared_key = body["preshared_key"].get<std::string>();
        }
    } else {
        // Generate keys
        auto priv = WgHelper::generate_private_key();
        if (!priv) {
            response = {{"error", "Failed to generate private key"}};
            status = 500;
            return;
        }
        private_key = *priv;

        auto pub = WgHelper::public_key_from_private(private_key);
        if (!pub) {
            response = {{"error", "Failed to derive public key"}};
            status = 500;
            return;
        }
        public_key = *pub;

        auto psk = WgHelper::generate_preshared_key();
        if (psk) preshared_key = *psk;
    }

    // Check for duplicate public key
    auto existing = Database::instance().query_one(
        "SELECT id FROM clients WHERE public_key = ?", {public_key});
    if (existing) {
        response = {{"error", "Client with this public key already exists"}};
        status = 409;
        return;
    }

    // Resolve the interface first so its pool and defaults are used.
    int interface_id = 1;
    if (body.contains("interface_id") && body["interface_id"].is_number_integer()) {
        interface_id = body["interface_id"].get<int>();
    }
    auto iface = Database::instance().get_interface(interface_id);
    if (!iface || !iface->enabled) {
        response = {{"error", "Interface not found or disabled"}};
        status = 400;
        return;
    }

    // Get IP address from this interface's pool.
    std::string address;
    if (body.contains("address") && !body["address"].is_null() &&
        !body["address"].get<std::string>().empty()) {
        address = body["address"].get<std::string>();
    } else {
        address = Database::instance().get_next_available_ip(iface->subnet, interface_id);
        if (address.empty()) {
            response = {{"error", "No available IP addresses in interface subnet"}};
            status = 400;
            return;
        }
    }

    // Validate IP not in use on this interface.
    if (Database::instance().is_ip_allocated(address, interface_id)) {
        response = {{"error", "IP address already allocated"}};
        status = 409;
        return;
    }

    // Get other settings with interface defaults.
    std::string dns = body.contains("dns") && !body["dns"].is_null()
        ? body["dns"].get<std::string>()
        : iface->dns_servers;

    std::string allowed_ips = body.contains("allowed_ips") && !body["allowed_ips"].is_null()
        ? body["allowed_ips"].get<std::string>()
        : iface->allowed_ips_default;

    std::string endpoint = body.contains("endpoint") && !body["endpoint"].is_null()
        ? body["endpoint"].get<std::string>()
        : iface->endpoint;

    int persistent_keepalive = body.contains("persistent_keepalive") && !body["persistent_keepalive"].is_null()
        ? body["persistent_keepalive"].get<int>()
        : iface->persistent_keepalive_default;

    bool enabled = body.contains("enabled") ? body["enabled"].get<bool>() : true;

    // Create client
    Database::Client client;
    client.name = name;
    client.public_key = public_key;
    client.private_key = generate_keys ? private_key : "";
    client.preshared_key = preshared_key;
    client.address = address;
    client.dns = dns;
    client.allowed_ips = allowed_ips;
    client.endpoint = endpoint;
    client.persistent_keepalive = persistent_keepalive;
    client.enabled = enabled;
    client.interface_id = interface_id;

    std::string extra_error;
    if (!apply_extras(body, client, extra_error, false)) {
        response = {{"error", extra_error}};
        status = 400;
        return;
    }

    int id = Database::instance().create_client(client);
    if (id < 0) {
        response = {{"error", "Failed to create client"}};
        status = 500;
        return;
    }

    client.id = id;

    // Sync to WireGuard if enabled
    if (enabled) {
        WgHelper::instance().sync_client(client);
    }

    // Return created client
    nlohmann::json client_json = {
        {"id", client.id},
        {"name", client.name},
        {"public_key", client.public_key},
        {"private_key", generate_keys ? nlohmann::json(private_key) : nlohmann::json(nullptr)}, // Only return once!
        {"preshared_key", preshared_key.empty() ? nlohmann::json(nullptr) : nlohmann::json(preshared_key)},
        {"address", client.address},
        {"dns", client.dns},
        {"allowed_ips", client.allowed_ips},
        {"endpoint", client.endpoint},
        {"persistent_keepalive", client.persistent_keepalive},
        {"enabled", client.enabled},
        {"interface_id", client.interface_id},
        {"expires_at", client.expires_at}
    };

    response = {{"client", client_json}};
    status = 201;
});

// Get single client
REGISTER_ROUTES("GET", "/api/clients/:id", AuthRole::Admin, [](const std::string& path, const nlohmann::json& body,
                                                  nlohmann::json& response, int& status) {
    (void)body;
    // Extract ID from path like /api/clients/123
    std::string id_str = path.substr(strlen("/api/clients/"));
    int id = std::stoi(id_str);

    auto client_opt = Database::instance().get_client(id);
    if (!client_opt) {
        response = {{"error", "Client not found"}};
        status = 404;
        return;
    }

    const auto& c = *client_opt;
    response = client_json(c, interface_names());
    response["preshared_key"] = c.preshared_key.empty()
        ? nlohmann::json(nullptr) : nlohmann::json(c.preshared_key);
    response["route_overrides"] = nlohmann::json::parse(
        c.route_overrides.empty() ? "{}" : c.route_overrides);
    status = 200;
});

// Update client
REGISTER_ROUTES("PUT", "/api/clients/:id", AuthRole::Admin, [](const std::string& path, const nlohmann::json& body,
                                                  nlohmann::json& response, int& status) {
    std::string id_str = path.substr(strlen("/api/clients/"));
    int id = std::stoi(id_str);

    auto client_opt = Database::instance().get_client(id);
    if (!client_opt) {
        response = {{"error", "Client not found"}};
        status = 404;
        return;
    }

    Database::Client client = *client_opt;
    bool was_enabled = client.enabled;

    if (body.contains("name")) client.name = body["name"].get<std::string>();
    if (body.contains("dns")) client.dns = body["dns"].get<std::string>();
    if (body.contains("allowed_ips")) client.allowed_ips = body["allowed_ips"].get<std::string>();
    if (body.contains("endpoint")) {
        std::string ep = body["endpoint"].get<std::string>();
        client.endpoint = ep;
    }
    if (body.contains("persistent_keepalive")) client.persistent_keepalive = body["persistent_keepalive"].get<int>();
    if (body.contains("enabled")) client.enabled = body["enabled"].get<bool>();

    std::string extra_error;
    const int previous_interface = client.interface_id;
    if (!apply_extras(body, client, extra_error, false)) {
        response = {{"error", extra_error}};
        status = 400;
        return;
    }
    if (client.interface_id != previous_interface &&
        !body.contains("address")) {
        auto target = Database::instance().get_interface(client.interface_id);
        client.address = Database::instance().get_next_available_ip(
            target ? target->subnet : "10.8.0.0/24", client.interface_id);
        if (client.address.empty()) {
            response = {{"error", "No available IP addresses in target interface"}};
            status = 400;
            return;
        }
    }

    // Address change requires re-allocation check
    if (body.contains("address") && !body["address"].is_null()) {
        std::string new_addr = body["address"].get<std::string>();
        if (new_addr != client.address) {
            if (Database::instance().is_ip_allocated(new_addr, client.interface_id)) {
                response = {{"error", "IP address already allocated"}};
                status = 409;
                return;
            }
            client.address = new_addr;
        }
    }

    if (!Database::instance().update_client(id, client)) {
        response = {{"error", "Failed to update client"}};
        status = 500;
        return;
    }

    // Sync WireGuard if enabled state changed or client is enabled
    if (client.enabled) {
        WgHelper::instance().sync_client(client);
    } else if (was_enabled && !client.enabled) {
        WgHelper::instance().remove_client(client.public_key);
    }

    response = {{"success", true}, {"message", "Client updated"}};
    status = 200;
});

// Delete client
REGISTER_ROUTES("DELETE", "/api/clients/:id", AuthRole::Admin, [](const std::string& path, const nlohmann::json& body,
                                                     nlohmann::json& response, int& status) {
    (void)body;
    std::string id_str = path.substr(strlen("/api/clients/"));
    int id = std::stoi(id_str);

    auto client_opt = Database::instance().get_client(id);
    if (!client_opt) {
        response = {{"error", "Client not found"}};
        status = 404;
        return;
    }

    // Delete from database first so the interface rebuild reflects the change.
    if (!Database::instance().delete_client(id)) {
        response = {{"error", "Failed to delete client"}};
        status = 500;
        return;
    }
    WgHelper::instance().remove_client(client_opt->public_key);

    response = {{"success", true}, {"message", "Client deleted"}};
    status = 200;
});

// Enable / disable client
auto toggle_client = [](const std::string& path, const nlohmann::json& body,
                        nlohmann::json& response, int& status) {
    (void)body;
    std::string id_str = path.substr(strlen("/api/clients/"));
    id_str = id_str.substr(0, id_str.find('/'));
    int id = -1;
    try {
        id = std::stoi(id_str);
    } catch (const std::exception&) {
        response = {{"error", "Invalid client id"}};
        status = 400;
        return;
    }

    bool enable = path.find("/enable") != std::string::npos;

    auto client_opt = Database::instance().get_client(id);
    if (!client_opt) {
        response = {{"error", "Client not found"}};
        status = 404;
        return;
    }

    Database::Client client = *client_opt;
    client.enabled = enable;

    if (!Database::instance().update_client(id, client)) {
        response = {{"error", "Failed to update client"}};
        status = 500;
        return;
    }

    if (enable) {
        WgHelper::instance().sync_client(client);
    } else {
        WgHelper::instance().remove_client(client.public_key);
    }

    response = {{"success", true}, {"enabled", enable}};
    status = 200;
};
REGISTER_ROUTES("POST", "/api/clients/:id/enable", AuthRole::Admin, toggle_client);
REGISTER_ROUTES("POST", "/api/clients/:id/disable", AuthRole::Admin, toggle_client);

// Bulk enable
REGISTER_ROUTES("POST", "/api/clients/bulk-enable", AuthRole::Admin, [](const std::string& path, const nlohmann::json& body,
                                                              nlohmann::json& response, int& status) {
    (void)path;
    if (!body.contains("ids") || !body["ids"].is_array()) {
        response = {{"error", "ids array required"}};
        status = 400;
        return;
    }

    int success_count = 0;
    for (const auto& id_val : body["ids"]) {
        int id = id_val.get<int>();
        auto client_opt = Database::instance().get_client(id);
        if (client_opt) {
            Database::Client client = *client_opt;
            client.enabled = true;
            if (Database::instance().update_client(id, client)) {
                WgHelper::instance().sync_client(client);
                success_count++;
            }
        }
    }

    response = {{"success", true}, {"updated", success_count}};
    status = 200;
});

// Bulk disable
REGISTER_ROUTES("POST", "/api/clients/bulk-disable", AuthRole::Admin, [](const std::string& path, const nlohmann::json& body,
                                                               nlohmann::json& response, int& status) {
    (void)path;
    if (!body.contains("ids") || !body["ids"].is_array()) {
        response = {{"error", "ids array required"}};
        status = 400;
        return;
    }

    int success_count = 0;
    for (const auto& id_val : body["ids"]) {
        int id = id_val.get<int>();
        auto client_opt = Database::instance().get_client(id);
        if (client_opt) {
            Database::Client client = *client_opt;
            client.enabled = false;
            if (Database::instance().update_client(id, client)) {
                WgHelper::instance().remove_client(client.public_key);
                success_count++;
            }
        }
    }

    response = {{"success", true}, {"updated", success_count}};
    status = 200;
});

// Bulk delete
REGISTER_ROUTES("POST", "/api/clients/bulk-delete", AuthRole::Admin, [](const std::string& path, const nlohmann::json& body,
                                                              nlohmann::json& response, int& status) {
    (void)path;
    if (!body.contains("ids") || !body["ids"].is_array()) {
        response = {{"error", "ids array required"}};
        status = 400;
        return;
    }

    int success_count = 0;
    for (const auto& id_val : body["ids"]) {
        int id = id_val.get<int>();
        if (Database::instance().delete_client(id)) {
            success_count++;
        }
    }
    if (success_count > 0) {
        WgHelper::instance().sync_all_clients();
    }

    response = {{"success", true}, {"deleted", success_count}};
    status = 200;
});

// Extend peer expiry (clear auto-expiry or set new expiry)
REGISTER_ROUTES("POST", "/api/clients/:id/extend", AuthRole::Admin,
    [](const std::string& path, const nlohmann::json& body,
                                                  nlohmann::json& response, int& status) {
    std::string id_str = path.substr(strlen("/api/clients/"));
    id_str = id_str.substr(0, id_str.find('/'));
    int id = -1;
    try {
        id = std::stoi(id_str);
    } catch (const std::exception&) {
        response = {{"error", "Invalid client id"}};
        status = 400;
        return;
    }

    auto client_opt = Database::instance().get_client(id);
    if (!client_opt) {
        response = {{"error", "Client not found"}};
        status = 404;
        return;
    }

    // Extend by 48 hours from now, or clear auto-expiry if "clear" is requested
    bool clear_auto = body.contains("clear_auto") && body["clear_auto"].get<bool>();
    std::string new_auto_expire;

    if (clear_auto) {
        new_auto_expire = ""; // clear
    } else {
        time_t now = std::time(nullptr);
        time_t exp = now + 48 * 3600;
        std::tm* tm = std::gmtime(&exp);
        char buf[32];
        std::strftime(buf, sizeof(buf), "%Y-%m-%d %H:%M:%S", tm);
        new_auto_expire = buf;
    }

    Database::Client client = *client_opt;
    client.auto_expire_at = new_auto_expire;
    client.enabled = true;

    if (!Database::instance().update_client_extend(id, new_auto_expire, true)) {
        response = {{"error", "Failed to extend peer"}};
        status = 500;
        return;
    }

    WgHelper::instance().sync_client(client);

    response = {{"success", true}, {"auto_expire_at", new_auto_expire}};
    status = 200;
});