#pragma once
#include <string>

namespace QrCode {

// Renders text as a standalone SVG image.
std::string render_svg(const std::string& text);

// Builds the standard wg://<base64url(config)> mobile URI.
std::string wg_uri(const std::string& config);

} // namespace QrCode
