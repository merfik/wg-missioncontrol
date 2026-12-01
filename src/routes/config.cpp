#include "../core/router.hpp"
#include "../core/db.hpp"
#include "../core/wg_helper.hpp"
#include "../json.hpp"


// Download full client config or device-held-key template
auto client_config = [](const std::string& path, const nlohmann::json& body,
                                                  nlohmann::json& response, int& status) {
    (void)body;
    // Check if it's /config or /template endpoint
    if (path.find("/config") != std::string::npos) {
        std::string id_str = path.substr(strlen("/api/clients/"));
        id_str = id_str.substr(0, id_str.find('/'));
        int id = std::stoi(id_str);

        auto client_opt = Database::instance().get_client(id);
        if (!client_opt) {
            response = {{"error", "Client not found"}};
            status = 404;
            return;
        }

        if (client_opt->private_key.empty()) {
            response = {{"error", "Cannot generate full config: private key not stored (device-held key)"}};
            status = 400;
            return;
        }

        std::string config = WgHelper::instance().generate_client_config(*client_opt);
        std::string filename = "wg-" + client_opt->name + ".conf";

        response = {
            {"config", config},
            {"filename", filename}
        };
        status = 200;
        return;
    }

    if (path.find("/template") != std::string::npos) {
        std::string id_str = path.substr(strlen("/api/clients/"));
        id_str = id_str.substr(0, id_str.find('/'));
        int id = std::stoi(id_str);

        auto client_opt = Database::instance().get_client(id);
        if (!client_opt) {
            response = {{"error", "Client not found"}};
            status = 404;
            return;
        }

        std::string config = WgHelper::instance().generate_client_template(*client_opt);
        std::string filename = "wg-" + client_opt->name + "-template.conf";

        response = {
            {"config", config},
            {"filename", filename}
        };
        status = 200;
        return;
    }

    status = 404;
};
REGISTER_ROUTES("GET", "/api/clients/:id/config", AuthRole::Admin, client_config);
REGISTER_ROUTES("GET", "/api/clients/:id/template", AuthRole::Admin, client_config);