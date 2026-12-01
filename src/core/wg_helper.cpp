#include "wg_helper.hpp"

#include "db.hpp"

#include <sodium.h>

#include <algorithm>
#include <array>
#include <cctype>
#include <cstdio>
#include <ctime>
#include <fstream>
#include <iostream>
#include <memory>
#include <sstream>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
#include <vector>

namespace {

constexpr const char* kWgRunDir = "/run/wg-web";
constexpr const char* kHelperPath = "/opt/wg-web/bin/wg-web-helper";

bool valid_interface_name(const std::string& name) {
    if (name.empty() || name.size() > 15) return false;
    return std::all_of(name.begin(), name.end(), [](unsigned char c) {
        return std::isalnum(c) || c == '_' || c == '-';
    });
}

// Structured override values may be a scalar string or an array; wg-quick
// expects comma-separated values. Never interpolate raw shell directives.
std::string setting_list(const nlohmann::json& obj, const char* key,
                         const std::string& fallback) {
    if (!obj.is_object() || !obj.contains(key) || obj[key].is_null()) return fallback;
    if (obj[key].is_string()) {
        const std::string value = obj[key].get<std::string>();
        return value.empty() ? fallback : value;
    }
    if (obj[key].is_array()) {
        std::vector<std::string> parts;
        for (const auto& item : obj[key]) {
            if (item.is_string() && !item.get<std::string>().empty()) {
                parts.push_back(item.get<std::string>());
            }
        }
        if (parts.empty()) return fallback;
        std::string joined;
        for (const auto& part : parts) {
            if (!joined.empty()) joined += ", ";
            joined += part;
        }
        return joined;
    }
    return fallback;
}

nlohmann::json parse_settings_json(const std::string& text) {
    if (text.empty()) return nlohmann::json::object();
    try {
        auto parsed = nlohmann::json::parse(text);
        return parsed.is_object() ? parsed : nlohmann::json::object();
    } catch (const std::exception&) {
        return nlohmann::json::object();
    }
}

bool write_private_file(const std::string& path, const std::string& content) {
    std::ofstream file(path, std::ios::trunc);
    if (!file) {
        std::cerr << "Cannot write " << path << std::endl;
        return false;
    }
    file << content;
    file.close();
    chmod(path.c_str(), 0600);
    return true;
}

// Execute argv directly (never through a shell). Optionally feed stdin and
// capture the child's combined stdout/stderr.
bool exec_command(const std::vector<std::string>& argv,
                  const std::string& stdin_data,
                  std::string* output,
                  int* exit_code) {
    if (argv.empty()) return false;

    int in_pipe[2] = {-1, -1};
    int out_pipe[2] = {-1, -1};
    if (pipe(in_pipe) != 0) return false;
    if (pipe(out_pipe) != 0) {
        close(in_pipe[0]);
        close(in_pipe[1]);
        return false;
    }

    const pid_t pid = fork();
    if (pid < 0) {
        close(in_pipe[0]); close(in_pipe[1]);
        close(out_pipe[0]); close(out_pipe[1]);
        return false;
    }

    if (pid == 0) {
        dup2(in_pipe[0], STDIN_FILENO);
        dup2(out_pipe[1], STDOUT_FILENO);
        dup2(out_pipe[1], STDERR_FILENO);
        close(in_pipe[0]); close(in_pipe[1]);
        close(out_pipe[0]); close(out_pipe[1]);

        std::vector<char*> args;
        args.reserve(argv.size() + 1);
        for (const auto& arg : argv) args.push_back(const_cast<char*>(arg.c_str()));
        args.push_back(nullptr);
        execvp(args[0], args.data());
        _exit(127);
    }

    close(in_pipe[0]);
    close(out_pipe[1]);

    if (!stdin_data.empty()) {
        size_t written = 0;
        while (written < stdin_data.size()) {
            const ssize_t count = write(in_pipe[1], stdin_data.data() + written,
                                        stdin_data.size() - written);
            if (count <= 0) break;
            written += static_cast<size_t>(count);
        }
    }
    close(in_pipe[1]);

    if (output != nullptr) {
        std::array<char, 512> buffer;
        ssize_t count = 0;
        while ((count = read(out_pipe[0], buffer.data(), buffer.size())) > 0) {
            output->append(buffer.data(), static_cast<size_t>(count));
        }
    }
    close(out_pipe[0]);

    int status = 0;
    waitpid(pid, &status, 0);
    const int code = WIFEXITED(status) ? WEXITSTATUS(status) : -1;
    if (exit_code != nullptr) *exit_code = code;
    return code == 0;
}

struct PeerDumpRow {
    std::string public_key;
    long long rx_bytes = 0;
    long long tx_bytes = 0;
    long long handshake_unix = 0;
};

std::vector<PeerDumpRow> parse_peer_dump(const std::string& output) {
    std::vector<PeerDumpRow> rows;
    std::istringstream stream(output);
    std::string line;
    bool header = true;
    while (std::getline(stream, line)) {
        if (line.empty()) continue;
        if (header) { header = false; continue; }

        std::vector<std::string> fields;
        std::istringstream fields_stream(line);
        std::string field;
        while (std::getline(fields_stream, field, '\t')) fields.push_back(field);
        if (fields.size() < 7) continue;

        // wg dump peer line:
        // public-key, preshared-key, endpoint, allowed-ips,
        // latest-handshake, rx, tx, persistent-keepalive.
        PeerDumpRow row;
        row.public_key = fields[0];
        try { row.handshake_unix = std::stoll(fields[4]); } catch (const std::exception&) {}
        try { row.rx_bytes = std::stoll(fields[5]); } catch (const std::exception&) {}
        try { row.tx_bytes = std::stoll(fields[6]); } catch (const std::exception&) {}
        if (!row.public_key.empty()) rows.push_back(row);
    }
    return rows;
}

std::string format_timestamp(time_t value) {
    if (value <= 0) return "";
    std::array<char, 32> buffer{};
    std::tm tm_value{};
    localtime_r(&value, &tm_value);
    const size_t length = std::strftime(buffer.data(), buffer.size(), "%Y-%m-%d %H:%M:%S", &tm_value);
    return length == 0 ? "" : std::string(buffer.data(), length);
}

} // namespace

bool WgHelper::initialize() {
    m_server_private_key = load_key_from_db("server_private_key");
    m_server_public_key = load_key_from_db("server_public_key");
    m_interface = Database::instance().get_setting("interface", "wg0");
    if (!valid_interface_name(m_interface)) {
        std::cerr << "Invalid interface name in settings; falling back to wg0" << std::endl;
        m_interface = "wg0";
    }

    if (m_server_private_key.empty() || m_server_public_key.empty()) {
        return initialize_server_keys();
    }
    return true;
}

void WgHelper::shutdown() {}

std::string WgHelper::run_readonly(const std::vector<std::string>& argv) const {
    std::string output;
    exec_command(argv, "", &output, nullptr);
    return output;
}

bool WgHelper::run_privileged(const std::vector<std::string>& lines, std::string& output) const {
    std::string input;
    for (const auto& line : lines) input += line + "\n";

    int code = -1;
    const bool ok = exec_command(
        {"sudo", "-n", kHelperPath}, input, &output, &code);
    if (!ok) {
        std::cerr << "Privileged helper failed (exit " << code << "): " << output << std::endl;
    }
    return ok;
}

bool WgHelper::run_privileged(const std::vector<std::string>& lines) const {
    std::string output;
    return run_privileged(lines, output);
}

std::string WgHelper::load_key_from_db(const std::string& key_name) {
    return Database::instance().get_setting(key_name, "");
}

bool WgHelper::save_key_to_db(const std::string& key_name, const std::string& key) {
    return Database::instance().set_setting(key_name, key);
}

std::optional<std::string> WgHelper::generate_private_key() {
    if (sodium_init() < 0) return std::nullopt;

    unsigned char private_key[32];
    randombytes_buf(private_key, 32);
    private_key[0] &= 248;
    private_key[31] &= 127;
    private_key[31] |= 64;

    char encoded[45];
    sodium_bin2base64(encoded, sizeof(encoded), private_key, 32, sodium_base64_VARIANT_ORIGINAL);
    return std::string(encoded);
}

std::optional<std::string> WgHelper::public_key_from_private(const std::string& private_key_b64) {
    if (sodium_init() < 0) return std::nullopt;

    unsigned char private_key[32];
    unsigned char public_key[32];
    size_t bin_len = 0;

    if (sodium_base642bin(private_key, sizeof(private_key), private_key_b64.c_str(),
                          private_key_b64.length(), nullptr, &bin_len, nullptr,
                          sodium_base64_VARIANT_ORIGINAL) != 0 || bin_len != 32) {
        return std::nullopt;
    }

    crypto_scalarmult_base(public_key, private_key);

    char encoded[45];
    sodium_bin2base64(encoded, sizeof(encoded), public_key, 32, sodium_base64_VARIANT_ORIGINAL);
    return std::string(encoded);
}

std::optional<std::string> WgHelper::generate_preshared_key() {
    if (sodium_init() < 0) return std::nullopt;

    unsigned char psk[32];
    randombytes_buf(psk, 32);

    char encoded[45];
    sodium_bin2base64(encoded, sizeof(encoded), psk, 32, sodium_base64_VARIANT_ORIGINAL);
    return std::string(encoded);
}

bool WgHelper::initialize_server_keys() {
    auto private_key = generate_private_key();
    if (!private_key) return false;

    auto public_key = public_key_from_private(*private_key);
    if (!public_key) return false;

    WgHelper& wg = instance();
    wg.m_server_private_key = *private_key;
    wg.m_server_public_key = *public_key;
    wg.save_key_to_db("server_private_key", wg.m_server_private_key);
    wg.save_key_to_db("server_public_key", wg.m_server_public_key);

    // Seed the primary interface with the same keys so legacy clients work.
    auto primary = Database::instance().get_interface(1);
    if (primary && primary->server_private_key.empty()) {
        Database::Interface updated = *primary;
        updated.server_private_key = wg.m_server_private_key;
        updated.server_public_key = wg.m_server_public_key;
        Database::instance().update_interface(1, updated);
    }

    wg.sync_all_interfaces();
    return true;
}

std::string WgHelper::get_server_private_key() const {
    return m_server_private_key;
}

std::string WgHelper::get_server_public_key() const {
    return m_server_public_key;
}

std::string WgHelper::build_server_config(const Database::Interface& iface, bool for_wg_quick) const {
    const auto clients = Database::instance().get_clients_for_interface(iface.id, true);
    const auto routes = parse_settings_json(iface.route_settings);

    std::stringstream config;
    config << "[Interface]\n";
    config << "PrivateKey = " << iface.server_private_key << "\n";
    config << "ListenPort = " << iface.listen_port << "\n";
    if (for_wg_quick) {
        const std::string address = setting_list(routes, "address", iface.server_address);
        config << "Address = " << address << "\n";
        config << "SaveConfig = false\n";
        // DNS is opt-in on the server interface: wg-quick would otherwise
        // touch the host resolver, which can fail in restricted deployments.
        const std::string dns = setting_list(routes, "dns", "");
        if (!dns.empty()) config << "DNS = " << dns << "\n";
        const std::string table = setting_list(routes, "table", "");
        if (!table.empty()) config << "Table = " << table << "\n";
        const std::string mtu = setting_list(routes, "mtu", "");
        if (!mtu.empty()) config << "MTU = " << mtu << "\n";
        const std::string fwmark = setting_list(routes, "fwmark", "");
        if (!fwmark.empty()) config << "FwMark = " << fwmark << "\n";
    }

    for (const auto& client : clients) {
        config << "\n[Peer]\n";
        config << "PublicKey = " << client.public_key << "\n";
        config << "AllowedIPs = " << client.address << "\n";
        if (!client.preshared_key.empty()) {
            config << "PresharedKey = " << client.preshared_key << "\n";
        }
    }
    return config.str();
}

std::string WgHelper::generate_server_config(int interface_id) const {
    auto iface = Database::instance().get_interface(interface_id);
    if (!iface) return "";
    return build_server_config(*iface, true);
}

bool WgHelper::sync_interface(int interface_id) {
    auto iface = Database::instance().get_interface(interface_id);
    if (!iface || !valid_interface_name(iface->name)) return false;

    mkdir(kWgRunDir, 0755);

    const std::string quick_config_path = std::string(kWgRunDir) + "/" + iface->name + ".conf";
    const std::string setconf_path = std::string(kWgRunDir) + "/" + iface->name + ".setconf";

    if (!write_private_file(quick_config_path, build_server_config(*iface, true)) ||
        !write_private_file(setconf_path, build_server_config(*iface, false))) {
        return false;
    }

    // The helper validates inputs and decides whether to run wg-quick or
    // wg syncconf based on whether the interface already exists.
    return run_privileged({"sync", iface->name, quick_config_path, setconf_path});
}

bool WgHelper::sync_all_interfaces() {
    bool ok = true;
    for (const auto& iface : Database::instance().get_interfaces()) {
        if (!iface.enabled) {
            down_interface(iface.id);
            continue;
        }
        if (!sync_interface(iface.id)) ok = false;
    }
    return ok;
}

bool WgHelper::up_interface(int interface_id) {
    return sync_interface(interface_id);
}

bool WgHelper::down_interface(int interface_id) {
    auto iface = Database::instance().get_interface(interface_id);
    if (!iface || !valid_interface_name(iface->name)) return false;
    return run_privileged({"down", iface->name});
}

bool WgHelper::regenerate_interface_keys(int interface_id) {
    auto iface = Database::instance().get_interface(interface_id);
    if (!iface) return false;

    auto private_key = generate_private_key();
    if (!private_key) return false;
    auto public_key = public_key_from_private(*private_key);
    if (!public_key) return false;

    iface->server_private_key = *private_key;
    iface->server_public_key = *public_key;
    if (!Database::instance().update_interface(interface_id, *iface)) return false;

    if (interface_id == 1) {
        save_key_to_db("server_private_key", *private_key);
        save_key_to_db("server_public_key", *public_key);
        m_server_private_key = *private_key;
        m_server_public_key = *public_key;
    }
    return true;
}

bool WgHelper::sync_client(const Database::Client&) {
    return sync_all_interfaces();
}

bool WgHelper::remove_client(const std::string&) {
    return sync_all_interfaces();
}

bool WgHelper::sync_all_clients() {
    return sync_all_interfaces();
}

std::string WgHelper::generate_client_config(const Database::Client& client) const {
    std::string endpoint = client.endpoint;
    auto iface = Database::instance().get_interface(client.interface_id);
    if (endpoint.empty() && iface) endpoint = iface->endpoint;
    if (endpoint.empty()) {
        endpoint = Database::instance().get_setting("server_endpoint", "192.168.122.213:51820");
    }

    const auto overrides = parse_settings_json(client.route_overrides);
    const std::string dns = setting_list(overrides, "dns", client.dns);
    const std::string allowed_ips = setting_list(overrides, "allowed_ips", client.allowed_ips);
    const std::string address = setting_list(overrides, "address", client.address);

    std::stringstream config;
    config << "[Interface]\n";
    config << "PrivateKey = " << client.private_key << "\n";
    config << "Address = " << address << "\n";
    if (!dns.empty()) config << "DNS = " << dns << "\n";
    const std::string mtu = setting_list(overrides, "mtu", "");
    if (!mtu.empty()) config << "MTU = " << mtu << "\n\n";

    config << "[Peer]\n";
    config << "PublicKey = " << (iface ? iface->server_public_key : m_server_public_key) << "\n";
    if (!client.preshared_key.empty()) {
        config << "PresharedKey = " << client.preshared_key << "\n";
    }
    config << "AllowedIPs = " << allowed_ips << "\n";
    config << "Endpoint = " << endpoint << "\n";
    if (client.persistent_keepalive > 0) {
        config << "PersistentKeepalive = " << client.persistent_keepalive << "\n";
    }
    return config.str();
}

std::string WgHelper::generate_client_template(const Database::Client& client) const {
    std::string endpoint = client.endpoint;
    auto iface = Database::instance().get_interface(client.interface_id);
    if (endpoint.empty() && iface) endpoint = iface->endpoint;
    if (endpoint.empty()) {
        endpoint = Database::instance().get_setting("server_endpoint", "192.168.122.213:51820");
    }

    const auto overrides = parse_settings_json(client.route_overrides);
    const std::string allowed_ips = setting_list(overrides, "allowed_ips", client.allowed_ips);

    std::stringstream config;
    config << "# WireGuard Peer Template\n";
    config << "# Add your own [Interface] section with PrivateKey and Address\n\n";
    config << "[Peer]\n";
    config << "PublicKey = " << (iface ? iface->server_public_key : m_server_public_key) << "\n";
    if (!client.preshared_key.empty()) {
        config << "PresharedKey = " << client.preshared_key << "\n";
    }
    config << "AllowedIPs = " << allowed_ips << "\n";
    config << "Endpoint = " << endpoint << "\n";
    if (client.persistent_keepalive > 0) {
        config << "PersistentKeepalive = " << client.persistent_keepalive << "\n";
    }
    return config.str();
}

std::string WgHelper::get_interface_status(int interface_id) const {
    auto iface = Database::instance().get_interface(interface_id);
    if (!iface || !valid_interface_name(iface->name)) return "";
    std::string output;
    run_privileged({"status", iface->name}, output);
    return output;
}

std::string WgHelper::get_interface_status() const {
    return get_interface_status(1);
}

nlohmann::json WgHelper::get_interface_stats(int interface_id) const {
    nlohmann::json result = {
        {"peers", 0}, {"rx_bytes", 0}, {"tx_bytes", 0},
        {"last_handshake", nullptr}, {"up", false}
    };
    auto iface = Database::instance().get_interface(interface_id);
    if (!iface || !valid_interface_name(iface->name)) return result;

    std::string dump;
    run_privileged({"stats", iface->name}, dump);
    if (dump.empty()) return result;

    result["up"] = true;
    long long rx = 0;
    long long tx = 0;
    long long latest = 0;
    int peers = 0;
    for (const auto& row : parse_peer_dump(dump)) {
        ++peers;
        rx += row.rx_bytes;
        tx += row.tx_bytes;
        if (row.handshake_unix > latest) latest = row.handshake_unix;
    }
    result["peers"] = peers;
    result["rx_bytes"] = rx;
    result["tx_bytes"] = tx;
    if (latest > 0) result["last_handshake"] = latest;
    return result;
}

nlohmann::json WgHelper::get_live_traffic() const {
    nlohmann::json interfaces = nlohmann::json::array();
    nlohmann::json peers = nlohmann::json::array();

    for (const auto& iface : Database::instance().get_interfaces()) {
        nlohmann::json iface_entry = {
            {"interface_id", iface.id},
            {"name", iface.name},
            {"enabled", iface.enabled},
            {"up", false},
            {"peers", 0},
            {"rx_bytes", 0},
            {"tx_bytes", 0}
        };

        if (valid_interface_name(iface.name)) {
            std::string dump;
            run_privileged({"stats", iface.name}, dump);
            if (!dump.empty()) {
                iface_entry["up"] = true;
                long long rx = 0;
                long long tx = 0;
                int count = 0;
                for (const auto& row : parse_peer_dump(dump)) {
                    ++count;
                    rx += row.rx_bytes;
                    tx += row.tx_bytes;

                    int client_id = 0;
                    std::string name;
                    auto match = Database::instance().query_one(
                        "SELECT id, name FROM clients WHERE public_key = ? LIMIT 1", {row.public_key});
                    if (match && match->contains("id")) {
                        try { client_id = std::stoi((*match)["id"].get<std::string>()); }
                        catch (const std::exception&) {}
                        if (match->contains("name") && !(*match)["name"].is_null())
                            name = (*match)["name"].get<std::string>();
                    }

                    const std::string handshake =
                        format_timestamp(static_cast<time_t>(row.handshake_unix));
                    peers.push_back({
                        {"client_id", client_id},
                        {"name", name},
                        {"public_key", row.public_key},
                        {"interface_id", iface.id},
                        {"rx_bytes", row.rx_bytes},
                        {"tx_bytes", row.tx_bytes},
                        {"last_handshake", handshake},
                        {"last_handshake_unix", row.handshake_unix}
                    });
                }
                iface_entry["peers"] = count;
                iface_entry["rx_bytes"] = rx;
                iface_entry["tx_bytes"] = tx;
            }
        }
        interfaces.push_back(iface_entry);
    }

    return {
        {"generated_at", static_cast<long long>(time(nullptr))},
        {"interfaces", interfaces},
        {"peers", peers}
    };
}

int WgHelper::collect_metrics() {
    int samples = 0;
    for (const auto& iface : Database::instance().get_interfaces(true)) {
        if (!valid_interface_name(iface.name)) continue;
        std::string dump;
        run_privileged({"stats", iface.name}, dump);
        if (dump.empty()) {
            if (!Database::instance().recent_alert_exists("interface_down", iface.id, 0, 10)) {
                Database::instance().create_alert("critical", "interface_down",
                    "Interface " + iface.name + " has no live WireGuard state", iface.id, 0);
            }
            continue;
        }

        for (const auto& row : parse_peer_dump(dump)) {
            int client_id = 0;
            auto match = Database::instance().query_one(
                "SELECT id FROM clients WHERE public_key = ? LIMIT 1", {row.public_key});
            if (match && match->contains("id")) {
                try { client_id = std::stoi((*match)["id"].get<std::string>()); } catch (const std::exception&) {}
            }

            const std::string handshake = format_timestamp(static_cast<time_t>(row.handshake_unix));
            const time_t now = time(nullptr);
            const long long age = row.handshake_unix > 0 && now >= row.handshake_unix
                ? static_cast<long long>(now - row.handshake_unix) : -1;

            Database::instance().insert_metric(iface.id, client_id, row.rx_bytes, row.tx_bytes,
                                               handshake, static_cast<int>(std::min<long long>(age, 2147483647LL)));
            if (client_id > 0) {
                Database::instance().update_client_runtime_stats(client_id, handshake,
                                                                 row.rx_bytes, row.tx_bytes);
            }

            // Alert on peers that have never handshaken or have gone stale.
            if (client_id > 0 && (age < 0 || age > 300)) {
                if (!Database::instance().recent_alert_exists("handshake_stale", iface.id, client_id, 30)) {
                    Database::instance().create_alert("warning", "handshake_stale",
                        "Peer #" + std::to_string(client_id) + " handshake is stale on " + iface.name,
                        iface.id, client_id);
                }
            }
            ++samples;
        }
    }
    return samples;
}
