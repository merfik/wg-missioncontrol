#pragma once

#include <string>
#include <optional>
#include <vector>
#include "db.hpp"
#include "../json.hpp"

class WgHelper {
public:
    static WgHelper& instance() {
        static WgHelper helper;
        return helper;
    }

    bool initialize();
    void shutdown();

    // Key generation
    static std::optional<std::string> generate_private_key();
    static std::optional<std::string> public_key_from_private(const std::string& private_key);
    static std::optional<std::string> generate_preshared_key();

    // Legacy settings-compatible server keys (interface 1 / wg0).
    static bool initialize_server_keys();
    std::string get_server_private_key() const;
    std::string get_server_public_key() const;

    // Multi-interface operations.
    bool sync_interface(int interface_id);
    bool sync_all_interfaces();
    bool up_interface(int interface_id);
    bool down_interface(int interface_id);
    bool regenerate_interface_keys(int interface_id);
    std::string generate_server_config(int interface_id) const;
    std::string get_interface_status(int interface_id) const;
    nlohmann::json get_interface_stats(int interface_id) const;

    // Live per-interface and per-peer counters from the helper `stats` output.
    nlohmann::json get_live_traffic() const;

    // Metrics collection. Returns the number of peer samples written.
    int collect_metrics();

    // Legacy compatibility wrappers.
    bool sync_client(const Database::Client& client);
    bool remove_client(const std::string& public_key);
    bool sync_all_clients();
    std::string get_interface_status() const;

    // Config generation
    std::string generate_client_config(const Database::Client& client) const;
    std::string generate_client_template(const Database::Client& client) const;

private:
    WgHelper() = default;
    ~WgHelper() { shutdown(); }
    WgHelper(const WgHelper&) = delete;
    WgHelper& operator=(const WgHelper&) = delete;

    std::string m_interface = "wg0";
    std::string m_server_private_key;
    std::string m_server_public_key;

    std::string build_server_config(const Database::Interface& iface, bool for_wg_quick) const;
    std::string run_readonly(const std::vector<std::string>& argv) const;
    bool run_privileged(const std::vector<std::string>& lines) const;
    bool run_privileged(const std::vector<std::string>& lines, std::string& output) const;
    std::string load_key_from_db(const std::string& key_name);
    bool save_key_to_db(const std::string& key_name, const std::string& key);
};
