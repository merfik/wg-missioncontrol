#pragma once

#include <mariadb/mysql.h>
#include <string>
#include <vector>
#include <mutex>
#include <queue>
#include <memory>
#include <optional>
#include <utility>
#include "../json.hpp"

class Database {
public:
    static Database& instance() {
        static Database db;
        return db;
    }

    bool connect(const std::string& socket = "/run/mysqld/mysqld.sock",
                 const std::string& user = "wg-web",
                 const std::string& database = "wg_web",
                 int pool_size = 10);

    void disconnect();

    // Prepared statement execution
    bool execute(const std::string& query, const std::vector<std::string>& params);
    bool execute_simple(const std::string& query);  // For simple queries without prepared statements
    std::optional<nlohmann::json> query_one(const std::string& query, const std::vector<std::string>& params);
    std::vector<nlohmann::json> query_all(const std::string& query, const std::vector<std::string>& params);
    int64_t last_insert_id();

    // Settings
    std::string get_setting(const std::string& key, const std::string& default_value = "");
    bool set_setting(const std::string& key, const std::string& value);

    // Authentication
    std::string get_admin_password_hash();
    bool set_admin_password_hash(const std::string& hash);

    struct ClientUser {
        int id = 0;
        std::string username;
        std::string password_hash;
        std::string display_name;
        bool enabled = true;
        bool mfa_enabled = false;
        std::string mfa_secret;
        int failed_attempts = 0;
        std::string locked_until;     // empty means not locked
        std::string last_login_at;    // empty means never
    };
    std::optional<ClientUser> get_client_user_by_username(const std::string& username);
    std::optional<ClientUser> get_client_user_by_id(int id);
    int create_client_user(const std::string& username, const std::string& password_hash,
                           const std::string& display_name);
    bool update_client_user_password(int id, const std::string& password_hash);
    bool is_client_user_locked(int id);
    void record_client_login_failure(int id);
    void clear_client_login_failure(int id);

    // Client-account management (admin console).
    std::vector<nlohmann::json> list_client_users();
    std::optional<nlohmann::json> get_client_user_detail(int id);
    bool update_client_user(int id, const std::string& display_name, bool enabled);
    bool unlock_client_user(int id);
    bool touch_client_user_login(int id);
    bool delete_client_user(int id);
    int count_clients_for_user(int id);
    bool delete_sessions_for_principal(const std::string& principal_type, int principal_id);

    // Audit log.
    bool log_audit(const std::string& actor_type, int actor_id, const std::string& actor_label,
                   const std::string& action, const std::string& target, int status,
                   const std::string& remote_addr, const std::string& details);
    std::vector<nlohmann::json> get_audit_log(int limit, int offset, const std::string& action,
                                              const std::string& actor_type,
                                              const std::string& since);
    bool prune_audit_log(int days);

    struct Session {
        std::string token_hash;
        std::string principal_type;
        int principal_id = 0;
        std::string csrf_token;
        std::string expires_at;
    };
    bool create_session(const std::string& token_hash, const std::string& principal_type,
                        int principal_id, const std::string& csrf_token, int lifetime_seconds);
    std::optional<Session> get_session(const std::string& token_hash);
    bool delete_session(const std::string& token_hash);
    bool purge_expired_sessions();

    // Remember-me (persistent) tokens.
    bool store_remember_token(const std::string& token_hash,
                              const std::string& principal_type,
                              int principal_id,
                              const std::string& expires_at);
    struct RememberToken {
        std::string token_hash;
        std::string principal_type;
        int principal_id = 0;
        std::string expires_at;
        bool remember_me = true;
    };
    std::optional<RememberToken> get_remember_token(const std::string& token_hash);
    bool delete_remember_token(const std::string& token_hash);
    bool purge_expired_remember_tokens();

    // MFA
    struct MfaRow {
        bool mfa_enabled = false;
        std::string mfa_secret;
    };
    std::optional<MfaRow> get_admin_mfa();
    bool set_admin_mfa_secret(const std::string& secret);
    bool set_admin_mfa_enabled(bool enabled);
    bool set_client_mfa_secret(int user_id, const std::string& secret);
    bool set_client_mfa_enabled(int user_id, bool enabled);

    // Short-lived MFA pending tokens.
    struct MfaPending {
        std::string token;
        std::string principal_type;
        int principal_id = 0;
    };
    bool store_mfa_pending(const std::string& principal_type,
                           int principal_id, const std::string& token);
    std::optional<MfaPending> get_mfa_pending_full(const std::string& token);
    bool delete_mfa_pending(const std::string& token);
    bool purge_expired_mfa_pending();

    struct Interface {
        int id = 0;
        std::string name;
        std::string display_name;
        int listen_port = 51820;
        std::string subnet;
        std::string server_address;
        std::string server_public_key;
        std::string server_private_key;
        std::string endpoint;
        std::string dns_servers;
        std::string allowed_ips_default;
        int persistent_keepalive_default = 25;
        std::string route_settings = "{}";
        bool enabled = true;
        std::string created_at;
        std::string updated_at;
    };

    std::optional<Interface> get_interface(int id);
    std::optional<Interface> get_interface_by_name(const std::string& name);
    std::vector<Interface> get_interfaces(bool enabled_only = false);
    int create_interface(const Interface& iface);
    bool update_interface(int id, const Interface& iface);
    bool delete_interface(int id);
    bool interface_has_clients(int id);
    static nlohmann::json interface_to_json(const Interface& iface);

    // Client operations
    struct Client {
        int id = 0;
        int user_id = 0;  // 0 means admin-owned
        int interface_id = 1;
        std::string name;
        std::string public_key;
        std::string private_key;
        std::string preshared_key;
        std::string address;
        std::string dns;
        std::string allowed_ips;
        std::string endpoint;
        int persistent_keepalive = 25;
        std::string route_overrides = "{}";
        std::string expires_at;             // empty means no expiry
        std::string expiry_notified_at;
        std::string auto_expire_at;         // auto-expiry from self-registration (48h)
        std::string last_handshake;
        long long rx_bytes = 0;
        long long tx_bytes = 0;
        bool enabled = true;
        std::string created_at;
        std::string updated_at;
    };

    std::optional<Client> get_client(int id);
    std::vector<Client> get_clients(bool enabled_only = false, int limit = 100, int offset = 0);
    std::vector<Client> get_clients_for_user(int user_id, int limit = 100, int offset = 0);
    std::vector<Client> get_clients_for_interface(int interface_id, bool enabled_only = true);
    int create_client(const Client& client);
    bool update_client(int id, const Client& client);
    bool delete_client(int id);
    bool set_client_enabled(int id, bool enabled);
    bool update_client_extend(int id, const std::string& auto_expire_at, bool enabled);
    std::vector<int> get_enabled_client_ids();

    // IP pool management
    std::string get_next_available_ip(const std::string& subnet, int interface_id = 1);
    bool is_ip_allocated(const std::string& ip, int interface_id = 1);

    // Monitoring
    bool insert_metric(int interface_id, int client_id, long long rx_bytes, long long tx_bytes,
                       const std::string& last_handshake, int handshake_age_seconds);
    std::vector<nlohmann::json> get_metrics(int interface_id, int client_id, int hours);
    bool prune_metrics(int days);
    bool update_client_runtime_stats(int client_id, const std::string& last_handshake,
                                     long long rx_bytes, long long tx_bytes);

    bool create_alert(const std::string& severity, const std::string& kind,
                      const std::string& message, int interface_id, int client_id);
    bool recent_alert_exists(const std::string& kind, int interface_id, int client_id, int minutes);
    std::vector<nlohmann::json> get_alerts(bool unacknowledged_only);
    bool ack_alert(int id);
    bool ack_all_alerts();
    std::vector<std::pair<int, int>> expire_enabled_clients(); // pair(client_id, interface_id)
    std::vector<nlohmann::json> get_expiring_clients(int days);

private:
    Database() = default;
    ~Database() { disconnect(); }
    Database(const Database&) = delete;
    Database& operator=(const Database&) = delete;

    struct PooledConnection {
        MYSQL* conn = nullptr;
        bool in_use = false;
    };

    std::vector<std::unique_ptr<PooledConnection>> m_pool;
    std::mutex m_pool_mutex;
    std::string m_socket;
    std::string m_user;
    std::string m_database;

    MYSQL* get_connection();
    void release_connection(MYSQL* conn);
    bool ensure_connected(MYSQL* conn);
};
