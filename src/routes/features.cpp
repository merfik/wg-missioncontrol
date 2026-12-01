#include "../core/router.hpp"
#include "../core/db.hpp"
#include "../core/wg_helper.hpp"
#include "../json.hpp"

#include <algorithm>
#include <cctype>
#include <cstdint>
#include <iostream>
#include <optional>
#include <string>

namespace {

constexpr int kBadRequest = MHD_HTTP_BAD_REQUEST;
constexpr int kNotFound = MHD_HTTP_NOT_FOUND;
constexpr int kConflict = MHD_HTTP_CONFLICT;
constexpr int kOk = MHD_HTTP_OK;
constexpr int kCreated = MHD_HTTP_CREATED;

bool valid_name(const std::string& value) {
    if (value.empty() || value.size() > 15) return false;
    return std::all_of(value.begin(), value.end(), [](unsigned char c) {
        return std::isalnum(c) || c == '_' || c == '-';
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

// Interface names, endpoints and route values go into generated wg-quick
// files. Reject anything that could inject a new directive or shell text.
bool safe_config_value(const std::string& value) {
    return value.find('\n') == std::string::npos &&
           value.find('\r') == std::string::npos &&
           value.find(';') == std::string::npos &&
           value.find('#') == std::string::npos;
}

bool valid_endpoint(const std::string& value) {
    if (value.empty() || !safe_config_value(value)) return false;
    return std::all_of(value.begin(), value.end(), [](unsigned char c) {
        return std::isalnum(c) || c == '.' || c == ':' || c == '-' || c == '[' || c == ']';
    });
}

bool valid_cidr(const std::string& value) {
    const size_t slash = value.find('/');
    if (slash == std::string::npos || slash == 0 || slash + 1 >= value.size()) return false;
    int prefix = -1;
    try { prefix = std::stoi(value.substr(slash + 1)); } catch (const std::exception&) { return false; }
    if (prefix < 8 || prefix > 30) return false;

    int parts = 0;
    std::string octet;
    bool ok = true;
    for (size_t i = 0; i < slash; ++i) {
        if (value[i] == '.') {
            if (octet.empty() || std::stoi(octet) > 255) { ok = false; break; }
            ++parts;
            octet.clear();
        } else if (std::isdigit(static_cast<unsigned char>(value[i]))) {
            octet.push_back(value[i]);
        } else {
            ok = false;
            break;
        }
    }
    if (!ok || octet.empty() || std::stoi(octet) > 255 || parts != 3) return false;
    return true;
}

std::string json_string(const nlohmann::json& body, const char* key,
                        const std::string& fallback = "") {
    if (!body.contains(key) || !body[key].is_string()) return fallback;
    return body[key].get<std::string>();
}

int json_int(const nlohmann::json& body, const char* key, int fallback) {
    if (!body.contains(key) || !body[key].is_number_integer()) return fallback;
    return body[key].get<int>();
}

bool json_bool(const nlohmann::json& body, const char* key, bool fallback) {
    if (!body.contains(key) || !body[key].is_boolean()) return fallback;
    return body[key].get<bool>();
}

bool parse_interface_input(const nlohmann::json& body, Database::Interface& iface,
                           std::string& error, bool creating) {
    if (creating || body.contains("name")) {
        const std::string name = json_string(body, "name", iface.name);
        if (!valid_name(name)) { error = "Invalid interface name"; return false; }
        iface.name = name;
    }
    if (body.contains("display_name")) iface.display_name = clean_line(json_string(body, "display_name")).substr(0, 128);
    if (creating || body.contains("listen_port")) {
        iface.listen_port = json_int(body, "listen_port", iface.listen_port);
        if (iface.listen_port < 1 || iface.listen_port > 65535) { error = "Invalid listen port"; return false; }
    }
    if (creating || body.contains("subnet")) {
        iface.subnet = json_string(body, "subnet", iface.subnet);
        if (!valid_cidr(iface.subnet)) { error = "Invalid subnet (expected IPv4 CIDR)"; return false; }
    }
    if (creating || body.contains("server_address")) {
        iface.server_address = json_string(body, "server_address", iface.server_address);
        if (!valid_cidr(iface.server_address)) { error = "Invalid server address (expected IPv4 CIDR)"; return false; }
    }
    if (body.contains("endpoint")) {
        iface.endpoint = json_string(body, "endpoint", iface.endpoint);
        if (!iface.endpoint.empty() && !valid_endpoint(iface.endpoint)) { error = "Invalid endpoint"; return false; }
    }
    if (body.contains("dns_servers")) {
        iface.dns_servers = clean_line(json_string(body, "dns_servers", iface.dns_servers)).substr(0, 255);
        if (!safe_config_value(iface.dns_servers)) { error = "Invalid DNS value"; return false; }
    }
    if (body.contains("allowed_ips_default")) {
        iface.allowed_ips_default = clean_line(json_string(body, "allowed_ips_default", iface.allowed_ips_default)).substr(0, 255);
        if (!safe_config_value(iface.allowed_ips_default)) { error = "Invalid AllowedIPs value"; return false; }
    }
    if (body.contains("persistent_keepalive_default")) {
        iface.persistent_keepalive_default = json_int(body, "persistent_keepalive_default",
                                                     iface.persistent_keepalive_default);
        if (iface.persistent_keepalive_default < 0 || iface.persistent_keepalive_default > 300) {
            error = "Invalid keepalive"; return false;
        }
    }
    if (body.contains("route_settings")) {
        if (!body["route_settings"].is_string()) { error = "route_settings must be a JSON string"; return false; }
        const std::string raw = body["route_settings"].get<std::string>();
        if (raw.empty()) {
            iface.route_settings = "{}";
        } else {
            try {
                auto parsed = nlohmann::json::parse(raw);
                if (!parsed.is_object()) { error = "route_settings must be a JSON object"; return false; }
                iface.route_settings = parsed.dump();
            } catch (const std::exception&) { error = "Invalid route_settings JSON"; return false; }
        }
    }
    if (body.contains("enabled")) iface.enabled = json_bool(body, "enabled", iface.enabled);
    return true;
}

void sync_legacy_settings(const Database::Interface& iface) {
    if (iface.id != 1) return;
    Database& db = Database::instance();
    db.set_setting("interface", iface.name);
    db.set_setting("port", std::to_string(iface.listen_port));
    db.set_setting("client_subnet", iface.subnet);
    db.set_setting("dns_servers", iface.dns_servers);
    db.set_setting("allowed_ips_default", iface.allowed_ips_default);
    db.set_setting("persistent_keepalive_default", std::to_string(iface.persistent_keepalive_default));
    if (!iface.endpoint.empty()) db.set_setting("server_endpoint", iface.endpoint);
    if (!iface.server_private_key.empty()) db.set_setting("server_private_key", iface.server_private_key);
    if (!iface.server_public_key.empty()) db.set_setting("server_public_key", iface.server_public_key);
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

int range_hours(const std::string& value) {
    if (value.empty()) return 24;
    if (value.back() == 'd') {
        try { return std::stoi(value.substr(0, value.size() - 1)) * 24; } catch (const std::exception&) { return 24; }
    }
    if (value.back() == 'h') {
        try { return std::stoi(value.substr(0, value.size() - 1)); } catch (const std::exception&) { return 24; }
    }
    try { return std::stoi(value); } catch (const std::exception&) { return 24; }
}

} // namespace


// ---------------------------------------------------------------- overview
REGISTER_ROUTES("GET", "/api/overview", AuthRole::Admin, [](const RequestContext&, HttpResponse& response) {
    Database& db = Database::instance();
    const auto clients = db.get_clients(false, 100000, 0);
    const auto expiring = db.get_expiring_clients(7);

    int enabled = 0;
    for (const auto& client : clients) if (client.enabled) ++enabled;

    nlohmann::json interfaces = nlohmann::json::array();
    for (const auto& iface : db.get_interfaces()) {
        auto item = Database::interface_to_json(iface);
        item["status"] = WgHelper::instance().get_interface_stats(iface.id);
        interfaces.push_back(item);
    }

    response = HttpResponse::json(kOk, {
        {"overview", {
            {"totals", {
                {"peers", static_cast<int>(clients.size())},
                {"enabled", enabled},
                {"disabled", static_cast<int>(clients.size()) - enabled},
                {"expiring_soon", static_cast<int>(expiring.size())}
            }},
            {"interfaces", interfaces},
            {"alerts", db.get_alerts(false)},
            {"expiring", expiring}
        }}
    });
});

// --------------------------------------------------------------- interfaces
REGISTER_ROUTES("GET", "/api/interfaces", AuthRole::Admin, [](const RequestContext&, HttpResponse& response) {
    nlohmann::json items = nlohmann::json::array();
    for (const auto& iface : Database::instance().get_interfaces()) {
        items.push_back(Database::interface_to_json(iface));
    }
    response = HttpResponse::json(kOk, {{"interfaces", items}});
});

REGISTER_ROUTES("POST", "/api/interfaces", AuthRole::Admin, [](const RequestContext& context, HttpResponse& response) {
    Database::Interface iface;
    iface.dns_servers = Database::instance().get_setting("dns_servers", "1.1.1.1,8.8.8.8");
    iface.allowed_ips_default = Database::instance().get_setting("allowed_ips_default", "0.0.0.0/0,::/0");
    std::string error;
    if (!parse_interface_input(context.body, iface, error, true)) {
        response = HttpResponse::json(kBadRequest, {{"error", error}});
        return;
    }

    auto existing = Database::instance().get_interface_by_name(iface.name);
    if (existing) {
        response = HttpResponse::json(kConflict, {{"error", "Interface name already exists"}});
        return;
    }
    for (const auto& other : Database::instance().get_interfaces()) {
        if (other.listen_port == iface.listen_port) {
            response = HttpResponse::json(kConflict, {{"error", "Listen port already in use"}});
            return;
        }
    }

    if (iface.server_private_key.empty()) {
        auto key = WgHelper::generate_private_key();
        auto public_key = key ? WgHelper::public_key_from_private(*key) : std::nullopt;
        if (!key || !public_key) {
            response = HttpResponse::json(500, {{"error", "Failed to generate interface keys"}});
            return;
        }
        iface.server_private_key = *key;
        iface.server_public_key = *public_key;
    }

    const int id = Database::instance().create_interface(iface);
    if (id <= 0) {
        response = HttpResponse::json(500, {{"error", "Failed to create interface"}});
        return;
    }
    iface.id = id;
    sync_legacy_settings(iface);
    const bool synced = iface.enabled ? WgHelper::instance().sync_interface(id) : true;
    if (!synced) {
        Database::instance().create_alert("critical", "interface_down",
            "Failed to start interface " + iface.name, id, 0);
    }
    response = HttpResponse::json(kCreated, {
        {"success", true}, {"synced", synced},
        {"interface", Database::interface_to_json(iface)}
    });
});

REGISTER_ROUTES("GET", "/api/interfaces/:id", AuthRole::Admin, [](const RequestContext& context, HttpResponse& response) {
    std::string error;
    const int id = parse_id(context, error);
    if (id < 0) { response = HttpResponse::json(kBadRequest, {{"error", error}}); return; }
    auto iface = Database::instance().get_interface(id);
    if (!iface) { response = HttpResponse::json(kNotFound, {{"error", "Interface not found"}}); return; }
    auto item = Database::interface_to_json(*iface);
    item["status"] = WgHelper::instance().get_interface_stats(id);
    item["raw_status"] = WgHelper::instance().get_interface_status(id);
    response = HttpResponse::json(kOk, item);
});

REGISTER_ROUTES("PUT", "/api/interfaces/:id", AuthRole::Admin, [](const RequestContext& context, HttpResponse& response) {
    std::string error;
    const int id = parse_id(context, error);
    if (id < 0) { response = HttpResponse::json(kBadRequest, {{"error", error}}); return; }
    auto current = Database::instance().get_interface(id);
    if (!current) { response = HttpResponse::json(kNotFound, {{"error", "Interface not found"}}); return; }

    Database::Interface updated = *current;
    if (!parse_interface_input(context.body, updated, error, false)) {
        response = HttpResponse::json(kBadRequest, {{"error", error}});
        return;
    }

    for (const auto& other : Database::instance().get_interfaces()) {
        if (other.id == id) continue;
        if (other.name == updated.name) { response = HttpResponse::json(kConflict, {{"error", "Interface name already exists"}}); return; }
        if (other.listen_port == updated.listen_port) { response = HttpResponse::json(kConflict, {{"error", "Listen port already in use"}}); return; }
    }

    const bool needs_restart = current->listen_port != updated.listen_port ||
                               current->server_address != updated.server_address ||
                               current->subnet != updated.subnet ||
                               current->name != updated.name ||
                               current->enabled != updated.enabled;

    if (!Database::instance().update_interface(id, updated)) {
        response = HttpResponse::json(500, {{"error", "Failed to update interface"}});
        return;
    }
    sync_legacy_settings(updated);

    bool synced = true;
    if (needs_restart && !updated.enabled) {
        synced = WgHelper::instance().down_interface(id);
    } else if (needs_restart && current->enabled) {
        WgHelper::instance().down_interface(id);
        synced = WgHelper::instance().sync_interface(id);
    } else if (updated.enabled) {
        synced = WgHelper::instance().sync_interface(id);
    }

    response = HttpResponse::json(kOk, {
        {"success", true}, {"synced", synced},
        {"interface", Database::interface_to_json(updated)}
    });
});

REGISTER_ROUTES("DELETE", "/api/interfaces/:id", AuthRole::Admin, [](const RequestContext& context, HttpResponse& response) {
    std::string error;
    const int id = parse_id(context, error);
    if (id < 0) { response = HttpResponse::json(kBadRequest, {{"error", error}}); return; }
    auto iface = Database::instance().get_interface(id);
    if (!iface) { response = HttpResponse::json(kNotFound, {{"error", "Interface not found"}}); return; }
    if (id == 1) { response = HttpResponse::json(kConflict, {{"error", "The primary interface cannot be deleted"}}); return; }
    if (Database::instance().interface_has_clients(id)) {
        response = HttpResponse::json(kConflict, {{"error", "Move or delete its clients first"}});
        return;
    }
    WgHelper::instance().down_interface(id);
    if (!Database::instance().delete_interface(id)) {
        response = HttpResponse::json(500, {{"error", "Failed to delete interface"}});
        return;
    }
    response = HttpResponse::json(kOk, {{"success", true}});
});

REGISTER_ROUTES("POST", "/api/interfaces/:id/regenerate-keys", AuthRole::Admin,
    [](const RequestContext& context, HttpResponse& response) {
        std::string error;
        const int id = parse_id(context, error);
        if (id < 0) { response = HttpResponse::json(kBadRequest, {{"error", error}}); return; }
        if (!Database::instance().get_interface(id)) {
            response = HttpResponse::json(kNotFound, {{"error", "Interface not found"}}); return;
        }
        if (!WgHelper::instance().regenerate_interface_keys(id)) {
            response = HttpResponse::json(500, {{"error", "Failed to regenerate keys"}}); return;
        }
        Database::instance().create_alert("warning", "keys_regenerated",
            "Keys regenerated for interface #" + std::to_string(id) +
            "; all existing peers must update their configuration", id, 0);
        WgHelper::instance().sync_interface(id);
        auto iface = Database::instance().get_interface(id);
        response = HttpResponse::json(kOk, {
            {"success", true},
            {"server_public_key", iface ? iface->server_public_key : ""},
            {"message", "Keys regenerated; existing peers need new configs"}
        });
    });

REGISTER_ROUTES("POST", "/api/interfaces/:id/up", AuthRole::Admin, [](const RequestContext& context, HttpResponse& response) {
    std::string error;
    const int id = parse_id(context, error);
    if (id < 0) { response = HttpResponse::json(kBadRequest, {{"error", error}}); return; }
    auto iface = Database::instance().get_interface(id);
    if (!iface) { response = HttpResponse::json(kNotFound, {{"error", "Interface not found"}}); return; }
    const bool ok = WgHelper::instance().up_interface(id);
    response = HttpResponse::json(ok ? kOk : 500,
        ok ? nlohmann::json{{"success", true}} : nlohmann::json{{"error", "Failed to start interface"}});
});

REGISTER_ROUTES("POST", "/api/interfaces/:id/down", AuthRole::Admin, [](const RequestContext& context, HttpResponse& response) {
    std::string error;
    const int id = parse_id(context, error);
    if (id < 0) { response = HttpResponse::json(kBadRequest, {{"error", error}}); return; }
    auto iface = Database::instance().get_interface(id);
    if (!iface) { response = HttpResponse::json(kNotFound, {{"error", "Interface not found"}}); return; }
    const bool ok = WgHelper::instance().down_interface(id);
    response = HttpResponse::json(ok ? kOk : 500,
        ok ? nlohmann::json{{"success", true}} : nlohmann::json{{"error", "Failed to stop interface"}});
});

REGISTER_ROUTES("GET", "/api/interfaces/:id/config", AuthRole::Admin,
    [](const RequestContext& context, HttpResponse& response) {
        std::string error;
        const int id = parse_id(context, error);
        if (id < 0) { response = HttpResponse::json(kBadRequest, {{"error", error}}); return; }
        auto iface = Database::instance().get_interface(id);
        if (!iface) { response = HttpResponse::json(kNotFound, {{"error", "Interface not found"}}); return; }
        const std::string config = WgHelper::instance().generate_server_config(id);
        response = HttpResponse::json(kOk, {
            {"filename", iface->name + ".conf"}, {"config", config}
        });
    });

REGISTER_ROUTES("GET", "/api/interfaces/:id/status", AuthRole::Admin,
    [](const RequestContext& context, HttpResponse& response) {
        std::string error;
        const int id = parse_id(context, error);
        if (id < 0) { response = HttpResponse::json(kBadRequest, {{"error", error}}); return; }
        if (!Database::instance().get_interface(id)) {
            response = HttpResponse::json(kNotFound, {{"error", "Interface not found"}}); return;
        }
        response = HttpResponse::json(kOk, {
            {"stats", WgHelper::instance().get_interface_stats(id)},
            {"status", WgHelper::instance().get_interface_status(id)}
        });
    });

// ------------------------------------------------------------------ metrics
REGISTER_ROUTES("GET", "/api/metrics", AuthRole::Admin, [](const RequestContext& context, HttpResponse& response) {
    const int hours = std::max(1, std::min(24 * 30,
        range_hours(context.query.count("range") ? context.query.at("range") : "")));
    int interface_id = 0;
    int client_id = 0;
    try {
        if (context.query.count("interface_id")) interface_id = std::stoi(context.query.at("interface_id"));
        if (context.query.count("client_id")) client_id = std::stoi(context.query.at("client_id"));
    } catch (const std::exception&) {
        response = HttpResponse::json(kBadRequest, {{"error", "Invalid filter"}});
        return;
    }
    response = HttpResponse::json(kOk, {
        {"metrics", Database::instance().get_metrics(interface_id, client_id, hours)},
        {"hours", hours}
    });
});

// ------------------------------------------------------------------- alerts
REGISTER_ROUTES("GET", "/api/alerts", AuthRole::Admin, [](const RequestContext& context, HttpResponse& response) {
    bool unacknowledged_only = false;
    auto it = context.query.find("unacknowledged");
    if (it != context.query.end()) {
        unacknowledged_only = it->second == "true" || it->second == "1";
    }
    response = HttpResponse::json(kOk, {{"alerts", Database::instance().get_alerts(unacknowledged_only)}});
});

REGISTER_ROUTES("POST", "/api/alerts/ack-all", AuthRole::Admin, [](const RequestContext&, HttpResponse& response) {
    response = HttpResponse::json(kOk, {{"success", Database::instance().ack_all_alerts()}});
});

REGISTER_ROUTES("POST", "/api/alerts/:id/ack", AuthRole::Admin, [](const RequestContext& context, HttpResponse& response) {
    std::string error;
    const int id = parse_id(context, error);
    if (id < 0) { response = HttpResponse::json(kBadRequest, {{"error", error}}); return; }
    response = HttpResponse::json(kOk, {{"success", Database::instance().ack_alert(id)}});
});