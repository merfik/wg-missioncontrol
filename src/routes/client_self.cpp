#include "../core/router.hpp"
#include "../core/db.hpp"
#include "../core/wg_helper.hpp"

#include <optional>

namespace {

// Parses the :id route parameter and verifies the client belongs to this user.
std::optional<Database::Client> owned_client(const RequestContext& context,
                                             HttpResponse& response) {
    int id = -1;
    try {
        id = std::stoi(context.params.at("id"));
    } catch (const std::exception&) {
        response = HttpResponse::json(MHD_HTTP_BAD_REQUEST, {{"error", "Invalid client id"}});
        return std::nullopt;
    }

    auto client = Database::instance().get_client(id);
    if (!client || client->user_id != context.principal_id) {
        response = HttpResponse::json(MHD_HTTP_NOT_FOUND, {{"error", "Client not found"}});
        return std::nullopt;
    }
    return client;
}

nlohmann::json client_summary(const Database::Client& c) {
    std::string interface_name = "wg0";
    auto iface = Database::instance().get_interface(c.interface_id);
    if (iface) interface_name = iface->name;

    return {
        {"id", c.id},
        {"name", c.name},
        {"public_key", c.public_key},
        {"address", c.address},
        {"dns", c.dns},
        {"allowed_ips", c.allowed_ips},
        {"endpoint", c.endpoint},
        {"persistent_keepalive", c.persistent_keepalive},
        {"enabled", c.enabled},
        {"has_private_key", !c.private_key.empty()},
        {"interface_id", c.interface_id},
        {"interface_name", interface_name},
        {"expires_at", c.expires_at},
        {"last_handshake", c.last_handshake},
        {"rx_bytes", c.rx_bytes},
        {"tx_bytes", c.tx_bytes},
        {"created_at", c.created_at}
    };
}

} // namespace


REGISTER_ROUTES("GET", "/api/client/clients", AuthRole::Client,
    [](const RequestContext& context, HttpResponse& response) {
        auto clients = Database::instance().get_clients_for_user(context.principal_id);
        nlohmann::json items = nlohmann::json::array();
        for (const auto& c : clients) items.push_back(client_summary(c));
        response = HttpResponse::json(MHD_HTTP_OK,
            {{"clients", items}, {"total", static_cast<int>(items.size())}});
    });

REGISTER_ROUTES("POST", "/api/client/clients", AuthRole::Client,
    [](const RequestContext& context, HttpResponse& response) {
        if (!context.body.contains("name") || !context.body["name"].is_string() ||
            context.body["name"].get<std::string>().empty()) {
            response = HttpResponse::json(MHD_HTTP_BAD_REQUEST, {{"error", "Name is required"}});
            return;
        }
        if (!context.body.contains("public_key") || !context.body["public_key"].is_string()) {
            response = HttpResponse::json(MHD_HTTP_BAD_REQUEST,
                {{"error", "public_key is required for device-held keys"}});
            return;
        }
        const std::string public_key = context.body["public_key"].get<std::string>();
        if (public_key.size() != 44) {
            response = HttpResponse::json(MHD_HTTP_BAD_REQUEST,
                {{"error", "Invalid public key format"}});
            return;
        }

        if (Database::instance().query_one(
                "SELECT id FROM clients WHERE public_key = ?", {public_key})) {
            response = HttpResponse::json(MHD_HTTP_CONFLICT,
                {{"error", "Client with this public key already exists"}});
            return;
        }

        int interface_id = 1;
        try {
            interface_id = std::stoi(Database::instance().get_setting("default_interface_id", "1"));
        } catch (const std::exception&) {}
        auto target = Database::instance().get_interface(interface_id);
        if (!target || !target->enabled) {
            target = Database::instance().get_interface(1);
            interface_id = 1;
        }
        std::string address = Database::instance().get_next_available_ip(
            target ? target->subnet : "10.8.0.0/24", interface_id);
        if (address.empty()) {
            response = HttpResponse::json(MHD_HTTP_BAD_REQUEST,
                {{"error", "No available IP addresses in subnet"}});
            return;
        }

        Database::Client client;
        client.user_id = context.principal_id;
        client.name = context.body["name"].get<std::string>().substr(0, 255);
        client.public_key = public_key;
        if (context.body.contains("preshared_key") && context.body["preshared_key"].is_string()) {
            client.preshared_key = context.body["preshared_key"].get<std::string>();
        }
        client.address = address;
        client.interface_id = interface_id;
        client.dns = target ? target->dns_servers
                            : Database::instance().get_setting("dns_servers", "1.1.1.1,8.8.8.8");
        client.allowed_ips = target ? target->allowed_ips_default
                                    : Database::instance().get_setting("allowed_ips_default", "0.0.0.0/0,::/0");
        client.persistent_keepalive = target ? target->persistent_keepalive_default
            : std::stoi(Database::instance().get_setting("persistent_keepalive_default", "25"));
        client.endpoint = target ? target->endpoint : "";
        client.enabled = true;

        const int id = Database::instance().create_client(client);
        if (id < 0) {
            response = HttpResponse::json(MHD_HTTP_INTERNAL_SERVER_ERROR,
                                          {{"error", "Failed to register client"}});
            return;
        }
        client.id = id;
        WgHelper::instance().sync_client(client);

        response = HttpResponse::json(MHD_HTTP_CREATED, {{"client", client_summary(client)}});
    });

REGISTER_ROUTES("GET", "/api/client/clients/:id", AuthRole::Client,
    [](const RequestContext& context, HttpResponse& response) {
        auto client = owned_client(context, response);
        if (!client) return;
        response = HttpResponse::json(MHD_HTTP_OK, client_summary(*client));
    });

REGISTER_ROUTES("GET", "/api/client/clients/:id/config", AuthRole::Client,
    [](const RequestContext& context, HttpResponse& response) {
        auto client = owned_client(context, response);
        if (!client) return;
        if (client->private_key.empty()) {
            response = HttpResponse::json(MHD_HTTP_BAD_REQUEST,
                {{"error", "Cannot generate full config: private key not stored (device-held key)"}});
            return;
        }
        response = HttpResponse::json(MHD_HTTP_OK,
            {{"config", WgHelper::instance().generate_client_config(*client)},
             {"filename", "wg-" + client->name + ".conf"}});
    });

REGISTER_ROUTES("GET", "/api/client/clients/:id/template", AuthRole::Client,
    [](const RequestContext& context, HttpResponse& response) {
        auto client = owned_client(context, response);
        if (!client) return;
        response = HttpResponse::json(MHD_HTTP_OK,
            {{"config", WgHelper::instance().generate_client_template(*client)},
             {"filename", "wg-" + client->name + "-template.conf"}});
    });