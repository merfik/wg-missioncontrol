#include "../core/router.hpp"
#include "../core/db.hpp"
#include "../core/wg_helper.hpp"

#include <algorithm>
#include <cctype>
#include <set>
#include <string>

namespace {

constexpr int kOk = MHD_HTTP_OK;
constexpr int kBadRequest = MHD_HTTP_BAD_REQUEST;
constexpr int kMaxImport = 500;

std::string string_field(const nlohmann::json& body, const char* key) {
    if (!body.contains(key) || body[key].is_null() || !body[key].is_string()) return "";
    return body[key].get<std::string>();
}

bool valid_key(const std::string& key) {
    if (key.size() != 44 || key.back() != '=') return false;
    for (size_t i = 0; i + 1 < key.size(); ++i) {
        const char c = key[i];
        const bool ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') ||
                        (c >= '0' && c <= '9') || c == '+' || c == '/';
        if (!ok) return false;
    }
    return true;
}

} // namespace


// Metadata-only export: never includes private_key or preshared_key.
REGISTER_ROUTES("GET", "/api/clients/export", AuthRole::Admin,
    [](const RequestContext&, HttpResponse& response) {
        nlohmann::json peers = nlohmann::json::array();
        for (const auto& c : Database::instance().get_clients(false, 100000, 0)) {
            std::string iface_name;
            auto iface = Database::instance().get_interface(c.interface_id);
            if (iface) iface_name = iface->name;
            peers.push_back({
                {"name", c.name},
                {"public_key", c.public_key},
                {"address", c.address},
                {"dns", c.dns},
                {"allowed_ips", c.allowed_ips},
                {"endpoint", c.endpoint},
                {"persistent_keepalive", c.persistent_keepalive},
                {"enabled", c.enabled},
                {"interface_id", c.interface_id},
                {"interface_name", iface_name},
                {"expires_at", c.expires_at},
                {"route_overrides", c.route_overrides}
            });
        }
        response = HttpResponse::json(kOk, {
            {"version", "1.1.0"},
            {"exported_at", static_cast<long long>(std::time(nullptr))},
            {"peers", peers}
        });
    });

// Import BYOK peers. Metadata only; skips duplicate public keys.
REGISTER_ROUTES("POST", "/api/clients/import", AuthRole::Admin,
    [](const RequestContext& context, HttpResponse& response) {
        if (!context.body.contains("peers") || !context.body["peers"].is_array()) {
            response = HttpResponse::json(kBadRequest, {{"error", "peers array is required"}});
            return;
        }
        const auto& incoming = context.body["peers"];
        if (incoming.size() > static_cast<size_t>(kMaxImport)) {
            response = HttpResponse::json(kBadRequest,
                {{"error", "Too many peers (max " + std::to_string(kMaxImport) + ")"}});
            return;
        }
        const bool dry_run = context.body.value("dry_run", false);

        int default_interface = 1;
        try {
            default_interface = std::stoi(
                Database::instance().get_setting("default_interface_id", "1"));
        } catch (const std::exception&) {}

        int created = 0;
        int skipped = 0;
        nlohmann::json errors = nlohmann::json::array();
        std::set<std::string> reserved_addresses;

        for (size_t i = 0; i < incoming.size(); ++i) {
            const auto& entry = incoming[i];
            if (!entry.is_object()) {
                errors.push_back({{"index", i}, {"error", "entry is not an object"}});
                continue;
            }
            const std::string name = string_field(entry, "name");
            if (name.empty() || name.size() > 255) {
                errors.push_back({{"index", i}, {"error", "invalid name"}});
                continue;
            }
            const std::string public_key = string_field(entry, "public_key");
            if (!valid_key(public_key)) {
                errors.push_back({{"index", i}, {"error", "invalid public_key"}});
                continue;
            }
            if (Database::instance().query_one(
                    "SELECT id FROM clients WHERE public_key = ? LIMIT 1", {public_key})) {
                ++skipped;
                continue;
            }

            int interface_id = default_interface;
            if (entry.contains("interface_id") && entry["interface_id"].is_number_integer()) {
                interface_id = entry["interface_id"].get<int>();
            }
            auto iface = Database::instance().get_interface(interface_id);
            if (!iface || !iface->enabled) {
                errors.push_back({{"index", i}, {"error", "interface not found or disabled"}});
                continue;
            }

            std::string route_overrides = "{}";
            if (entry.contains("route_overrides")) {
                if (entry["route_overrides"].is_string()) {
                    const std::string raw = string_field(entry, "route_overrides");
                    if (!raw.empty()) {
                        try {
                            auto parsed = nlohmann::json::parse(raw);
                            if (!parsed.is_object()) {
                                errors.push_back({{"index", i}, {"error", "route_overrides must be an object"}});
                                continue;
                            }
                            route_overrides = parsed.dump();
                        } catch (const std::exception&) {
                            errors.push_back({{"index", i}, {"error", "invalid route_overrides JSON"}});
                            continue;
                        }
                    }
                } else if (entry["route_overrides"].is_object()) {
                    route_overrides = entry["route_overrides"].dump();
                } else {
                    errors.push_back({{"index", i}, {"error", "invalid route_overrides"}});
                    continue;
                }
            }

            std::string expires_at = string_field(entry, "expires_at");
            if (expires_at.size() > 19) {
                errors.push_back({{"index", i}, {"error", "invalid expires_at"}});
                continue;
            }

            Database::Client client;
            client.user_id = 0;
            client.interface_id = interface_id;
            client.name = name;
            client.public_key = public_key;
            client.dns = iface->dns_servers;
            client.allowed_ips = iface->allowed_ips_default;
            client.endpoint = iface->endpoint;
            client.persistent_keepalive = iface->persistent_keepalive_default;
            client.route_overrides = route_overrides;
            client.expires_at = expires_at;
            client.enabled = entry.value("enabled", true);

            std::string address = string_field(entry, "address");
            if (address.empty()) {
                address = Database::instance().get_next_available_ip(iface->subnet, interface_id);
                if (address.empty()) {
                    errors.push_back({{"index", i}, {"error", "no available IP addresses"}});
                    continue;
                }
                // Avoid handing out the same address twice within a dry run.
                while (reserved_addresses.count(address)) {
                    address = Database::instance().get_next_available_ip(iface->subnet, interface_id);
                    if (address.empty()) break;
                }
                reserved_addresses.insert(address);
            } else {
                std::string check = address;
                if (check.find('/') == std::string::npos) check += "/32";
                if (Database::instance().is_ip_allocated(check, interface_id) ||
                    reserved_addresses.count(check)) {
                    errors.push_back({{"index", i}, {"error", "IP address already allocated"}});
                    continue;
                }
                reserved_addresses.insert(check);
            }
            client.address = address;

            if (dry_run) {
                ++created;
                continue;
            }
            const int id = Database::instance().create_client(client);
            if (id < 0) {
                errors.push_back({{"index", i}, {"error", "failed to create peer"}});
                continue;
            }
            client.id = id;
            if (client.enabled) WgHelper::instance().sync_client(client);
            ++created;
        }

        if (!dry_run && created > 0) {
            WgHelper::instance().sync_all_clients();
        }
        context.audit_detail = dry_run
            ? ("dry run: " + std::to_string(created) + " would be created, " +
               std::to_string(skipped) + " skipped")
            : ("imported " + std::to_string(created) + " peers, " +
               std::to_string(skipped) + " skipped");

        response = HttpResponse::json(kOk, {
            {"dry_run", dry_run},
            {"created", created},
            {"skipped", skipped},
            {"errors", errors}
        });
    });