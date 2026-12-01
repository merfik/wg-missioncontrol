#include "../core/qr.hpp"
#include "../core/router.hpp"
#include "../core/db.hpp"
#include "../core/wg_helper.hpp"

#include <optional>

namespace {

std::optional<Database::Client> find_client(const RequestContext& context,
                                            HttpResponse& response,
                                            bool require_ownership) {
    int id = -1;
    try {
        id = std::stoi(context.params.at("id"));
    } catch (const std::exception&) {
        response = HttpResponse::json(MHD_HTTP_BAD_REQUEST, {{"error", "Invalid client id"}});
        return std::nullopt;
    }

    auto client = Database::instance().get_client(id);
    if (!client || (require_ownership && client->user_id != context.principal_id)) {
        response = HttpResponse::json(MHD_HTTP_NOT_FOUND, {{"error", "Client not found"}});
        return std::nullopt;
    }
    return client;
}

HttpResponse generate_qr(const Database::Client& client) {
    if (client.private_key.empty()) {
        return HttpResponse::json(MHD_HTTP_BAD_REQUEST,
            {{"error", "QR code unavailable for device-held keys"}});
    }
    const std::string config = WgHelper::instance().generate_client_config(client);
    const std::string uri = QrCode::wg_uri(config);
    const std::string svg = QrCode::render_svg(uri);
    if (uri.empty() || svg.empty()) {
        return HttpResponse::json(MHD_HTTP_INTERNAL_SERVER_ERROR,
                                  {{"error", "Failed to generate QR code"}});
    }
    return HttpResponse::raw(MHD_HTTP_OK, svg, "image/svg+xml");
}

} // namespace


REGISTER_ROUTES("GET", "/api/clients/:id/qr", AuthRole::Admin,
    [](const RequestContext& context, HttpResponse& response) {
        auto client = find_client(context, response, false);
        if (!client) return;
        response = generate_qr(*client);
    });

REGISTER_ROUTES("GET", "/api/client/clients/:id/qr", AuthRole::Client,
    [](const RequestContext& context, HttpResponse& response) {
        auto client = find_client(context, response, true);
        if (!client) return;
        response = generate_qr(*client);
    });