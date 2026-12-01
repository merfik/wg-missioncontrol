#include "context.hpp"

#include <algorithm>
#include <arpa/inet.h>
#include <cctype>
#include <cstring>
#include <sys/socket.h>

namespace {

MHD_Result collect_get_argument(void* cls, enum MHD_ValueKind,
                                const char* key, const char* value) {
    auto* params = static_cast<std::map<std::string, std::string>*>(cls);
    if (params != nullptr && key != nullptr) {
        (*params)[key] = value == nullptr ? "" : value;
    }
    return MHD_YES;
}

std::string ascii_lower(std::string value) {
    std::transform(value.begin(), value.end(), value.begin(), [](unsigned char c) {
        return static_cast<char>(std::tolower(c));
    });
    return value;
}

} // namespace

namespace Context {

std::string url_decode(const std::string& value) {
    std::string result;
    result.reserve(value.size());
    for (size_t i = 0; i < value.size(); ++i) {
        if (value[i] == '%' && i + 2 < value.size()) {
            auto hex = [](char c) -> int {
                if (c >= '0' && c <= '9') return c - '0';
                if (c >= 'a' && c <= 'f') return c - 'a' + 10;
                if (c >= 'A' && c <= 'F') return c - 'A' + 10;
                return -1;
            };
            const int high = hex(value[i + 1]);
            const int low = hex(value[i + 2]);
            if (high >= 0 && low >= 0) {
                result.push_back(static_cast<char>(high * 16 + low));
                i += 2;
                continue;
            }
        }
        if (value[i] == '+') result.push_back(' ');
        else result.push_back(value[i]);
    }
    return result;
}

void parse_cookies(const std::string& header, std::map<std::string, std::string>& cookies) {
    size_t start = 0;
    while (start <= header.size()) {
        const size_t end = header.find(';', start);
        const std::string part = header.substr(
            start, end == std::string::npos ? std::string::npos : end - start);
        const size_t equals = part.find('=');
        if (equals != std::string::npos) {
            std::string key = part.substr(0, equals);
            std::string value = part.substr(equals + 1);
            key.erase(std::remove_if(key.begin(), key.end(),
                                     [](unsigned char c) { return std::isspace(c); }),
                      key.end());
            value.erase(std::remove_if(value.begin(), value.end(),
                                       [](unsigned char c) { return std::isspace(c); }),
                        value.end());
            if (!key.empty()) cookies[key] = url_decode(value);
        }
        if (end == std::string::npos) break;
        start = end + 1;
    }
}

void parse_query(const std::string& query, std::map<std::string, std::string>& params) {
    size_t start = 0;
    while (start <= query.size()) {
        const size_t end = query.find('&', start);
        const std::string part = query.substr(
            start, end == std::string::npos ? std::string::npos : end - start);
        const size_t equals = part.find('=');
        if (equals != std::string::npos) {
            params[url_decode(part.substr(0, equals))] = url_decode(part.substr(equals + 1));
        }
        if (end == std::string::npos) break;
        start = end + 1;
    }
}

void collect_get_arguments(MHD_Connection* connection,
                           std::map<std::string, std::string>& params) {
    MHD_get_connection_values(connection, MHD_GET_ARGUMENT_KIND,
                              collect_get_argument, &params);
}

std::string client_address(MHD_Connection* connection) {
    if (const char* forwarded = MHD_lookup_connection_value(
            connection, MHD_HEADER_KIND, "X-Forwarded-For")) {
        std::string value(forwarded);
        const size_t comma = value.find(',');
        if (comma != std::string::npos) value = value.substr(0, comma);
        const auto first = value.find_first_not_of(" \t");
        if (first == std::string::npos) return "unknown";
        const auto last = value.find_last_not_of(" \t");
        return value.substr(first, last - first + 1);
    }

    const MHD_ConnectionInfo* info =
        MHD_get_connection_info(connection, MHD_CONNECTION_INFO_CLIENT_ADDRESS);
    if (info && info->client_addr && info->client_addr->sa_family == AF_INET) {
        char buffer[INET_ADDRSTRLEN];
        const auto* addr = reinterpret_cast<const sockaddr_in*>(info->client_addr);
        if (inet_ntop(AF_INET, &addr->sin_addr, buffer, sizeof(buffer))) return buffer;
    }
    return "local";
}

std::optional<std::string> cookie(const RequestContext& context, const std::string& name) {
    const auto it = context.cookies.find(name);
    if (it == context.cookies.end() || it->second.empty()) return std::nullopt;
    return it->second;
}

std::optional<std::string> header(const RequestContext& context, const std::string& name) {
    const std::string wanted = ascii_lower(name);
    for (const auto& [key, value] : context.headers) {
        if (ascii_lower(key) == wanted) return value;
    }
    return std::nullopt;
}

bool is_state_changing(const std::string& method) {
    return method == "POST" || method == "PUT" ||
           method == "DELETE" || method == "PATCH";
}

} // namespace Context
