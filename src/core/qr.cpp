#include "qr.hpp"

#include <sodium.h>
#include <qrencode.h>

#include <cstring>
#include <sstream>

namespace QrCode {

std::string wg_uri(const std::string& config) {
    if (sodium_init() < 0) return {};
    const size_t encoded_len = sodium_base64_ENCODED_LEN(
        config.size(), sodium_base64_VARIANT_URLSAFE_NO_PADDING);
    std::string encoded(encoded_len, '\0');
    sodium_bin2base64(encoded.data(), encoded.size(),
                      reinterpret_cast<const unsigned char*>(config.data()), config.size(),
                      sodium_base64_VARIANT_URLSAFE_NO_PADDING);
    encoded.resize(std::strlen(encoded.c_str()));
    return "wg://" + encoded;
}

std::string render_svg(const std::string& text) {
    if (text.empty()) return {};

    QRcode* qr = QRcode_encodeString(text.c_str(), 0, QR_ECLEVEL_M, QR_MODE_8, 1);
    if (!qr) return {};

    constexpr int kQuietZone = 4;
    const int modules = qr->width;
    const int dimension = modules + 2 * kQuietZone;

    std::ostringstream svg;
    // Include intrinsic dimensions: without them Chromium renders the SVG at
    // 0x0 when used in an <img> with only max-width and height:auto.
    svg << "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"260\" height=\"260\" "
           "viewBox=\"0 0 "
        << dimension << " " << dimension
        << "\" shape-rendering=\"crispEdges\" role=\"img\" "
           "aria-label=\"WireGuard QR code\">";
    svg << "<rect width=\"" << dimension << "\" height=\"" << dimension
        << "\" fill=\"#ffffff\"/>";
    svg << "<path fill=\"#000000\" d=\"";

    for (int y = 0; y < modules; ++y) {
        for (int x = 0; x < modules; ++x) {
            if (qr->data[y * modules + x] & 1) {
                svg << "M" << (x + kQuietZone) << " " << (y + kQuietZone)
                    << "h1v1h-1z";
            }
        }
    }

    svg << "\"/></svg>";
    QRcode_free(qr);
    return svg.str();
}

} // namespace QrCode
