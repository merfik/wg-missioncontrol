#include "db.hpp"

#include <cstdint>
#include <iostream>
#include <sstream>

namespace {

// All values are bound as strings; MariaDB converts them to the target column
// type. Keeping bound buffers alive until execute/fetch is essential.
constexpr unsigned long kMaxColumnBytes = 65535;

bool bind_params(MYSQL_STMT* stmt, const std::vector<std::string>& params,
                 std::vector<MYSQL_BIND>& binds, std::vector<unsigned long>& lengths) {
    binds.resize(params.size());
    lengths.resize(params.size());
    for (size_t i = 0; i < params.size(); ++i) {
        lengths[i] = params[i].size();
        binds[i].buffer_type = MYSQL_TYPE_STRING;
        binds[i].buffer = const_cast<char*>(params[i].data());
        binds[i].buffer_length = params[i].size();
        binds[i].length = &lengths[i];
        binds[i].is_null = nullptr;
    }
    return params.empty() || mysql_stmt_bind_param(stmt, binds.data()) == 0;
}

std::string cell(const nlohmann::json& row, const char* key, const std::string& fallback = "") {
    if (!row.contains(key) || row[key].is_null()) return fallback;
    return row[key].get<std::string>();
}

int int_cell(const nlohmann::json& row, const char* key, int fallback = 0) {
    const std::string value = cell(row, key);
    if (value.empty()) return fallback;
    try { return std::stoi(value); } catch (const std::exception&) { return fallback; }
}

long long ll_cell(const nlohmann::json& row, const char* key, long long fallback = 0) {
    const std::string value = cell(row, key);
    if (value.empty()) return fallback;
    try { return std::stoll(value); } catch (const std::exception&) { return fallback; }
}

bool bool_cell(const nlohmann::json& row, const char* key, bool fallback = false) {
    const std::string value = cell(row, key);
    if (value.empty()) return fallback;
    return value == "1" || value == "true" || value == "TRUE";
}

nlohmann::json json_cell(const std::string& text) {
    if (text.empty()) return nlohmann::json::object();
    try { return nlohmann::json::parse(text); }
    catch (const std::exception&) { return nlohmann::json::object(); }
}

} // namespace

bool Database::connect(const std::string& socket, const std::string& user,
                       const std::string& database, int pool_size) {
    m_socket = socket;
    m_user = user;
    m_database = database;

    mysql_library_init(0, nullptr, nullptr);

    m_pool.reserve(pool_size);
    for (int i = 0; i < pool_size; ++i) {
        auto pooled = std::make_unique<PooledConnection>();
        pooled->conn = mysql_init(nullptr);
        if (!pooled->conn) {
            std::cerr << "Failed to initialize MySQL connection" << std::endl;
            return false;
        }

        if (!mysql_real_connect(pooled->conn, nullptr, user.c_str(), nullptr,
                                database.c_str(), 0, socket.c_str(), 0)) {
            std::cerr << "MySQL connection failed: " << mysql_error(pooled->conn) << std::endl;
            return false;
        }
        m_pool.push_back(std::move(pooled));
    }

    std::cout << "Database pool initialized with " << pool_size << " connections" << std::endl;
    return true;
}

void Database::disconnect() {
    std::lock_guard<std::mutex> lock(m_pool_mutex);
    for (auto& pooled : m_pool) {
        if (pooled->conn) {
            mysql_close(pooled->conn);
            pooled->conn = nullptr;
        }
    }
    m_pool.clear();
    mysql_library_end();
}

MYSQL* Database::get_connection() {
    std::lock_guard<std::mutex> lock(m_pool_mutex);
    for (auto& pooled : m_pool) {
        if (!pooled->in_use && ensure_connected(pooled->conn)) {
            pooled->in_use = true;
            return pooled->conn;
        }
    }
    return nullptr;
}

void Database::release_connection(MYSQL* conn) {
    std::lock_guard<std::mutex> lock(m_pool_mutex);
    for (auto& pooled : m_pool) {
        if (pooled->conn == conn) {
            pooled->in_use = false;
            break;
        }
    }
}

bool Database::ensure_connected(MYSQL* conn) {
    if (conn && mysql_ping(conn) == 0) return true;
    if (!conn) return false;
    return mysql_real_connect(conn, nullptr, m_user.c_str(), nullptr,
                              m_database.c_str(), 0, m_socket.c_str(), 0) != nullptr;
}

bool Database::execute(const std::string& query, const std::vector<std::string>& params) {
    MYSQL* conn = get_connection();
    if (!conn) return false;

    MYSQL_STMT* stmt = mysql_stmt_init(conn);
    if (!stmt) {
        release_connection(conn);
        return false;
    }

    bool success = false;
    do {
        if (mysql_stmt_prepare(stmt, query.c_str(), static_cast<unsigned long>(query.size())) != 0) {
            std::cerr << "Prepare failed: " << mysql_stmt_error(stmt) << " | " << query << std::endl;
            break;
        }
        std::vector<MYSQL_BIND> binds;
        std::vector<unsigned long> lengths;
        if (!bind_params(stmt, params, binds, lengths)) {
            std::cerr << "Bind failed: " << mysql_stmt_error(stmt) << std::endl;
            break;
        }
        if (mysql_stmt_execute(stmt) != 0) {
            std::cerr << "Execute failed: " << mysql_stmt_error(stmt) << " | " << query << std::endl;
            break;
        }
        success = true;
    } while (false);

    mysql_stmt_close(stmt);
    release_connection(conn);
    return success;
}

bool Database::execute_simple(const std::string& query) {
    return execute(query, {});
}

std::optional<nlohmann::json> Database::query_one(const std::string& query,
                                                   const std::vector<std::string>& params) {
    auto results = query_all(query, params);
    if (results.empty()) return std::nullopt;
    return results.front();
}

std::vector<nlohmann::json> Database::query_all(const std::string& query,
                                                  const std::vector<std::string>& params) {
    std::vector<nlohmann::json> results;
    MYSQL* conn = get_connection();
    if (!conn) return results;

    MYSQL_STMT* stmt = mysql_stmt_init(conn);
    if (!stmt) {
        release_connection(conn);
        return results;
    }

    do {
        if (mysql_stmt_prepare(stmt, query.c_str(), static_cast<unsigned long>(query.size())) != 0) {
            std::cerr << "Prepare failed: " << mysql_stmt_error(stmt) << " | " << query << std::endl;
            break;
        }
        std::vector<MYSQL_BIND> param_binds;
        std::vector<unsigned long> param_lengths;
        if (!bind_params(stmt, params, param_binds, param_lengths)) {
            std::cerr << "Bind failed: " << mysql_stmt_error(stmt) << std::endl;
            break;
        }
        if (mysql_stmt_execute(stmt) != 0) {
            std::cerr << "Execute failed: " << mysql_stmt_error(stmt) << " | " << query << std::endl;
            break;
        }

        MYSQL_RES* metadata = mysql_stmt_result_metadata(stmt);
        if (!metadata) {
            std::cerr << "No result metadata: " << mysql_stmt_error(stmt) << std::endl;
            break;
        }
        const unsigned int field_count = mysql_num_fields(metadata);
        MYSQL_FIELD* fields = mysql_fetch_fields(metadata);

        std::vector<std::vector<char>> buffers(field_count, std::vector<char>(kMaxColumnBytes + 1));
        std::vector<unsigned long> lengths(field_count, 0);
        std::vector<my_bool> is_null(field_count, 0);
        std::vector<MYSQL_BIND> result_binds(field_count);
        for (unsigned int i = 0; i < field_count; ++i) {
            result_binds[i].buffer_type = MYSQL_TYPE_STRING;
            result_binds[i].buffer = buffers[i].data();
            result_binds[i].buffer_length = kMaxColumnBytes;
            result_binds[i].length = &lengths[i];
            result_binds[i].is_null = &is_null[i];
        }
        if (mysql_stmt_bind_result(stmt, result_binds.data()) != 0) {
            std::cerr << "Bind result failed: " << mysql_stmt_error(stmt) << std::endl;
            mysql_free_result(metadata);
            break;
        }
        if (mysql_stmt_store_result(stmt) != 0) {
            std::cerr << "Store result failed: " << mysql_stmt_error(stmt) << std::endl;
            mysql_free_result(metadata);
            break;
        }

        int status = 0;
        while ((status = mysql_stmt_fetch(stmt)) != MYSQL_NO_DATA) {
            if (status != 0 && status != MYSQL_DATA_TRUNCATED) {
                std::cerr << "Fetch failed: " << mysql_stmt_error(stmt) << std::endl;
                break;
            }
            nlohmann::json object;
            for (unsigned int i = 0; i < field_count; ++i) {
                if (is_null[i]) {
                    object[fields[i].name] = nullptr;
                } else {
                    object[fields[i].name] = std::string(buffers[i].data(), lengths[i]);
                }
            }
            results.push_back(std::move(object));
        }

        mysql_stmt_free_result(stmt);
        mysql_free_result(metadata);
    } while (false);

    mysql_stmt_close(stmt);
    release_connection(conn);
    return results;
}

int64_t Database::last_insert_id() {
    // Deprecated: use create_client(), which reads the id from the same connection.
    return -1;
}

std::string Database::get_setting(const std::string& key, const std::string& default_value) {
    auto result = query_one("SELECT value FROM settings WHERE `key` = ?", {key});
    if (result && result->contains("value") && !(*result)["value"].is_null()) {
        return (*result)["value"].get<std::string>();
    }
    return default_value;
}

bool Database::set_setting(const std::string& key, const std::string& value) {
    return execute(
        "INSERT INTO settings (`key`, value) VALUES (?, ?) "
        "ON DUPLICATE KEY UPDATE value = VALUES(value)", {key, value});
}

namespace {

constexpr const char* kInterfaceColumns =
    "id, name, display_name, listen_port, subnet, server_address, "
    "server_public_key, server_private_key, endpoint, dns_servers, "
    "allowed_ips_default, persistent_keepalive_default, route_settings, enabled, "
    "created_at, updated_at";

constexpr const char* kClientColumns =
    "id, user_id, interface_id, name, public_key, private_key, preshared_key, "
    "address, dns, allowed_ips, endpoint, persistent_keepalive, route_overrides, "
    "IFNULL(DATE_FORMAT(expires_at, '%Y-%m-%d %H:%i:%s'), '') AS expires_at, "
    "IFNULL(DATE_FORMAT(expiry_notified_at, '%Y-%m-%d %H:%i:%s'), '') AS expiry_notified_at, "
    "IFNULL(DATE_FORMAT(auto_expire_at, '%Y-%m-%d %H:%i:%s'), '') AS auto_expire_at, "
    "IFNULL(DATE_FORMAT(last_handshake, '%Y-%m-%d %H:%i:%s'), '') AS last_handshake, "
    "rx_bytes, tx_bytes, enabled, created_at, updated_at";

Database::Interface interface_from_row(const nlohmann::json& r) {
    Database::Interface i;
    i.id = int_cell(r, "id");
    i.name = cell(r, "name");
    i.display_name = cell(r, "display_name");
    i.listen_port = int_cell(r, "listen_port", 51820);
    i.subnet = cell(r, "subnet", "10.8.0.0/24");
    i.server_address = cell(r, "server_address", "10.8.0.1/24");
    i.server_public_key = cell(r, "server_public_key");
    i.server_private_key = cell(r, "server_private_key");
    i.endpoint = cell(r, "endpoint");
    i.dns_servers = cell(r, "dns_servers", "1.1.1.1,8.8.8.8");
    i.allowed_ips_default = cell(r, "allowed_ips_default", "0.0.0.0/0,::/0");
    i.persistent_keepalive_default = int_cell(r, "persistent_keepalive_default", 25);
    i.route_settings = cell(r, "route_settings", "{}");
    i.enabled = bool_cell(r, "enabled", true);
    i.created_at = cell(r, "created_at");
    i.updated_at = cell(r, "updated_at");
    return i;
}

Database::Client client_from_row(const nlohmann::json& r) {
    Database::Client c;
    c.id = int_cell(r, "id");
    c.user_id = int_cell(r, "user_id");
    c.interface_id = int_cell(r, "interface_id", 1);
    c.name = cell(r, "name");
    c.public_key = cell(r, "public_key");
    c.private_key = cell(r, "private_key");
    c.preshared_key = cell(r, "preshared_key");
    c.address = cell(r, "address");
    c.dns = cell(r, "dns");
    c.allowed_ips = cell(r, "allowed_ips");
    c.endpoint = cell(r, "endpoint");
    c.persistent_keepalive = int_cell(r, "persistent_keepalive", 25);
    c.route_overrides = cell(r, "route_overrides", "{}");
    c.expires_at = cell(r, "expires_at");
    c.expiry_notified_at = cell(r, "expiry_notified_at");
    c.auto_expire_at = cell(r, "auto_expire_at");
    c.last_handshake = cell(r, "last_handshake");
    c.rx_bytes = ll_cell(r, "rx_bytes");
    c.tx_bytes = ll_cell(r, "tx_bytes");
    c.enabled = bool_cell(r, "enabled", true);
    c.created_at = cell(r, "created_at");
    c.updated_at = cell(r, "updated_at");
    return c;
}

Database::ClientUser client_user_from_row(const nlohmann::json& r) {
    Database::ClientUser u;
    u.id = int_cell(r, "id");
    u.username = cell(r, "username");
    u.password_hash = cell(r, "password_hash");
    u.display_name = cell(r, "display_name");
    u.enabled = bool_cell(r, "enabled", true);
    u.failed_attempts = int_cell(r, "failed_attempts");
    u.locked_until = cell(r, "locked_until");
    u.last_login_at = cell(r, "last_login_at");
    u.mfa_enabled = bool_cell(r, "mfa_enabled", false);
    u.mfa_secret = cell(r, "mfa_secret");
    return u;
}

constexpr const char* kClientUserColumns =
    "id, username, password_hash, display_name, enabled, mfa_enabled, mfa_secret, "
    "failed_attempts, "
    "IFNULL(DATE_FORMAT(locked_until, '%Y-%m-%d %H:%i:%s'), '') AS locked_until, "
    "IFNULL(DATE_FORMAT(last_login_at, '%Y-%m-%d %H:%i:%s'), '') AS last_login_at";

} // namespace

nlohmann::json Database::interface_to_json(const Interface& i) {
    return {
        {"id", i.id},
        {"name", i.name},
        {"display_name", i.display_name},
        {"listen_port", i.listen_port},
        {"subnet", i.subnet},
        {"server_address", i.server_address},
        {"server_public_key", i.server_public_key},
        {"endpoint", i.endpoint},
        {"dns_servers", i.dns_servers},
        {"allowed_ips_default", i.allowed_ips_default},
        {"persistent_keepalive_default", i.persistent_keepalive_default},
        {"route_settings", json_cell(i.route_settings)},
        {"enabled", i.enabled},
        {"created_at", i.created_at},
        {"updated_at", i.updated_at}
    };
}

std::optional<Database::Interface> Database::get_interface(int id) {
    auto row = query_one(std::string("SELECT ") + kInterfaceColumns + " FROM interfaces WHERE id = ?",
                         {std::to_string(id)});
    if (!row) return std::nullopt;
    return interface_from_row(*row);
}

std::optional<Database::Interface> Database::get_interface_by_name(const std::string& name) {
    auto row = query_one(std::string("SELECT ") + kInterfaceColumns + " FROM interfaces WHERE name = ?",
                         {name});
    if (!row) return std::nullopt;
    return interface_from_row(*row);
}

std::vector<Database::Interface> Database::get_interfaces(bool enabled_only) {
    std::string sql = std::string("SELECT ") + kInterfaceColumns + " FROM interfaces";
    if (enabled_only) sql += " WHERE enabled = TRUE";
    sql += " ORDER BY id";

    std::vector<Interface> result;
    for (const auto& row : query_all(sql, {})) result.push_back(interface_from_row(row));
    return result;
}

int Database::create_interface(const Interface& iface) {
    static const std::string query =
        "INSERT INTO interfaces (name, display_name, listen_port, subnet, server_address, "
        "server_public_key, server_private_key, endpoint, dns_servers, allowed_ips_default, "
        "persistent_keepalive_default, route_settings, enabled) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";

    MYSQL* conn = get_connection();
    if (!conn) return -1;
    MYSQL_STMT* stmt = mysql_stmt_init(conn);
    if (!stmt) { release_connection(conn); return -1; }

    const std::vector<std::string> params = {
        iface.name, iface.display_name, std::to_string(iface.listen_port), iface.subnet,
        iface.server_address, iface.server_public_key, iface.server_private_key, iface.endpoint,
        iface.dns_servers, iface.allowed_ips_default,
        std::to_string(iface.persistent_keepalive_default), iface.route_settings,
        iface.enabled ? "1" : "0"
    };

    int id = -1;
    do {
        if (mysql_stmt_prepare(stmt, query.c_str(), static_cast<unsigned long>(query.size())) != 0) break;
        std::vector<MYSQL_BIND> binds;
        std::vector<unsigned long> lengths;
        if (!bind_params(stmt, params, binds, lengths)) break;
        if (mysql_stmt_execute(stmt) != 0) break;
        id = static_cast<int>(mysql_insert_id(conn));
    } while (false);

    mysql_stmt_close(stmt);
    release_connection(conn);
    return id;
}

bool Database::update_interface(int id, const Interface& iface) {
    return execute(
        "UPDATE interfaces SET name = ?, display_name = ?, listen_port = ?, subnet = ?, "
        "server_address = ?, server_public_key = ?, server_private_key = ?, endpoint = ?, "
        "dns_servers = ?, allowed_ips_default = ?, persistent_keepalive_default = ?, "
        "route_settings = ?, enabled = ? WHERE id = ?",
        {iface.name, iface.display_name, std::to_string(iface.listen_port), iface.subnet,
         iface.server_address, iface.server_public_key, iface.server_private_key, iface.endpoint,
         iface.dns_servers, iface.allowed_ips_default,
         std::to_string(iface.persistent_keepalive_default), iface.route_settings,
         iface.enabled ? "1" : "0", std::to_string(id)});
}

bool Database::delete_interface(int id) {
    return execute("DELETE FROM interfaces WHERE id = ?", {std::to_string(id)});
}

bool Database::interface_has_clients(int id) {
    return query_one("SELECT id FROM clients WHERE interface_id = ? LIMIT 1", {std::to_string(id)}).has_value();
}

std::optional<Database::Client> Database::get_client(int id) {
    auto result = query_one(std::string("SELECT ") + kClientColumns + " FROM clients WHERE id = ?",
                            {std::to_string(id)});
    if (!result) return std::nullopt;
    return client_from_row(*result);
}

std::vector<Database::Client> Database::get_clients(bool enabled_only, int limit, int offset) {
    std::string query = std::string("SELECT ") + kClientColumns + " FROM clients";
    if (enabled_only) query += " WHERE enabled = TRUE";
    query += " ORDER BY id LIMIT ? OFFSET ?";
    auto results = query_all(query, {std::to_string(limit), std::to_string(offset)});
    std::vector<Client> clients;
    for (const auto& r : results) clients.push_back(client_from_row(r));
    return clients;
}

std::vector<Database::Client> Database::get_clients_for_user(int user_id, int limit, int offset) {
    auto results = query_all(std::string("SELECT ") + kClientColumns +
        " FROM clients WHERE user_id = ? ORDER BY id LIMIT ? OFFSET ?",
        {std::to_string(user_id), std::to_string(limit), std::to_string(offset)});
    std::vector<Client> clients;
    for (const auto& r : results) clients.push_back(client_from_row(r));
    return clients;
}

std::vector<Database::Client> Database::get_clients_for_interface(int interface_id, bool enabled_only) {
    std::string query = std::string("SELECT ") + kClientColumns + " FROM clients WHERE interface_id = ?";
    if (enabled_only) query += " AND enabled = TRUE";
    query += " ORDER BY id";
    auto results = query_all(query, {std::to_string(interface_id)});
    std::vector<Client> clients;
    for (const auto& r : results) clients.push_back(client_from_row(r));
    return clients;
}

int Database::create_client(const Client& client) {
    static const std::string query =
        "INSERT INTO clients (user_id, interface_id, name, public_key, private_key, preshared_key, "
        "address, dns, allowed_ips, endpoint, persistent_keepalive, route_overrides, expires_at, enabled) "
        "VALUES (IF(? = 0, NULL, ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULLIF(?, ''), ?)";

    MYSQL* conn = get_connection();
    if (!conn) return -1;
    MYSQL_STMT* stmt = mysql_stmt_init(conn);
    if (!stmt) { release_connection(conn); return -1; }

    const std::string user_id = std::to_string(client.user_id);
    const std::vector<std::string> params = {
        user_id, user_id, std::to_string(client.interface_id), client.name, client.public_key,
        client.private_key, client.preshared_key, client.address, client.dns, client.allowed_ips,
        client.endpoint, std::to_string(client.persistent_keepalive), client.route_overrides,
        client.expires_at, client.enabled ? "1" : "0"
    };

    int id = -1;
    do {
        if (mysql_stmt_prepare(stmt, query.c_str(), static_cast<unsigned long>(query.size())) != 0) {
            std::cerr << "Prepare failed: " << mysql_stmt_error(stmt) << std::endl; break;
        }
        std::vector<MYSQL_BIND> binds;
        std::vector<unsigned long> lengths;
        if (!bind_params(stmt, params, binds, lengths)) break;
        if (mysql_stmt_execute(stmt) != 0) {
            std::cerr << "Create client failed: " << mysql_stmt_error(stmt) << std::endl; break;
        }
        id = static_cast<int>(mysql_insert_id(conn));
    } while (false);

    mysql_stmt_close(stmt);
    release_connection(conn);
    return id;
}

bool Database::update_client(int id, const Client& client) {
    const std::string user_id = std::to_string(client.user_id);
    return execute(
        "UPDATE clients SET user_id = IF(? = 0, NULL, ?), interface_id = ?, name = ?, "
        "public_key = ?, private_key = ?, preshared_key = ?, address = ?, dns = ?, "
        "allowed_ips = ?, endpoint = ?, persistent_keepalive = ?, route_overrides = ?, "
        "expires_at = NULLIF(?, ''), enabled = ? WHERE id = ?",
        {user_id, user_id, std::to_string(client.interface_id), client.name, client.public_key,
         client.private_key, client.preshared_key, client.address, client.dns, client.allowed_ips,
         client.endpoint, std::to_string(client.persistent_keepalive), client.route_overrides,
         client.expires_at, client.enabled ? "1" : "0", std::to_string(id)});
}

bool Database::delete_client(int id) {
    return execute("DELETE FROM clients WHERE id = ?", {std::to_string(id)});
}

bool Database::set_client_enabled(int id, bool enabled) {
    return execute("UPDATE clients SET enabled = ? WHERE id = ?",
                   {enabled ? "1" : "0", std::to_string(id)});
}

bool Database::update_client_extend(int id, const std::string& auto_expire_at, bool enabled) {
    return execute(
        "UPDATE clients SET auto_expire_at = ?, enabled = ? WHERE id = ?",
        {auto_expire_at, enabled ? "1" : "0", std::to_string(id)});
}

std::vector<int> Database::get_enabled_client_ids() {
    auto results = query_all("SELECT id FROM clients WHERE enabled = TRUE", {});
    std::vector<int> ids;
    for (const auto& r : results) ids.push_back(int_cell(r, "id"));
    return ids;
}

std::string Database::get_next_available_ip(const std::string& subnet, int interface_id) {
    const size_t slash = subnet.find('/');
    const std::string base = slash == std::string::npos ? subnet : subnet.substr(0, slash);
    std::vector<std::string> parts;
    std::stringstream ss(base);
    std::string part;
    while (std::getline(ss, part, '.')) parts.push_back(part);
    if (parts.size() != 4) return "";

    const std::string prefix = parts[0] + "." + parts[1] + "." + parts[2] + ".";
    for (int i = 2; i < 255; ++i) {
        const std::string ip = prefix + std::to_string(i) + "/32";
        if (!is_ip_allocated(ip, interface_id)) return ip;
    }
    return "";
}

bool Database::is_ip_allocated(const std::string& ip, int interface_id) {
    std::string check_ip = ip;
    if (check_ip.find('/') == std::string::npos) check_ip += "/32";
    return query_one("SELECT id FROM clients WHERE address = ? AND interface_id = ? LIMIT 1",
                     {check_ip, std::to_string(interface_id)}).has_value();
}

bool Database::insert_metric(int interface_id, int client_id, long long rx_bytes, long long tx_bytes,
                             const std::string& last_handshake, int handshake_age_seconds) {
    return execute(
        "INSERT INTO metrics (interface_id, client_id, rx_bytes, tx_bytes, last_handshake, handshake_age_seconds) "
        "VALUES (?, IF(? = 0, NULL, ?), ?, ?, NULLIF(?, ''), ?)",
        {std::to_string(interface_id), std::to_string(client_id), std::to_string(client_id),
         std::to_string(rx_bytes), std::to_string(tx_bytes), last_handshake,
         std::to_string(handshake_age_seconds)});
}

std::vector<nlohmann::json> Database::get_metrics(int interface_id, int client_id, int hours) {
    std::string query =
        "SELECT UNIX_TIMESTAMP(ts) AS ts, interface_id, "
        "IFNULL(client_id, 0) AS client_id, rx_bytes, tx_bytes, "
        "IFNULL(DATE_FORMAT(last_handshake, '%Y-%m-%d %H:%i:%s'), '') AS last_handshake, "
        "IFNULL(handshake_age_seconds, -1) AS handshake_age_seconds "
        "FROM metrics WHERE ts >= DATE_SUB(NOW(), INTERVAL ? HOUR)";
    std::vector<std::string> params = {std::to_string(hours)};
    if (interface_id > 0) { query += " AND interface_id = ?"; params.push_back(std::to_string(interface_id)); }
    if (client_id > 0) { query += " AND client_id = ?"; params.push_back(std::to_string(client_id)); }
    query += " ORDER BY ts DESC LIMIT 2000";

    std::vector<nlohmann::json> out;
    for (const auto& r : query_all(query, params)) {
        out.push_back({
            {"ts", ll_cell(r, "ts")},
            {"interface_id", int_cell(r, "interface_id")},
            {"client_id", int_cell(r, "client_id")},
            {"rx_bytes", ll_cell(r, "rx_bytes")},
            {"tx_bytes", ll_cell(r, "tx_bytes")},
            {"last_handshake", cell(r, "last_handshake")},
            {"handshake_age_seconds", int_cell(r, "handshake_age_seconds", -1)}
        });
    }
    return out;
}

bool Database::prune_metrics(int days) {
    return execute("DELETE FROM metrics WHERE ts < DATE_SUB(NOW(), INTERVAL ? DAY)",
                   {std::to_string(days)});
}

bool Database::update_client_runtime_stats(int client_id, const std::string& last_handshake,
                                           long long rx_bytes, long long tx_bytes) {
    return execute(
        "UPDATE clients SET last_handshake = NULLIF(?, ''), rx_bytes = ?, tx_bytes = ? WHERE id = ?",
        {last_handshake, std::to_string(rx_bytes), std::to_string(tx_bytes), std::to_string(client_id)});
}

bool Database::create_alert(const std::string& severity, const std::string& kind,
                            const std::string& message, int interface_id, int client_id) {
    return execute(
        "INSERT INTO alerts (severity, kind, message, interface_id, client_id) "
        "VALUES (?, ?, ?, IF(? = 0, NULL, ?), IF(? = 0, NULL, ?))",
        {severity, kind, message, std::to_string(interface_id), std::to_string(interface_id),
         std::to_string(client_id), std::to_string(client_id)});
}

bool Database::recent_alert_exists(const std::string& kind, int interface_id, int client_id, int minutes) {
    return query_one(
        "SELECT id FROM alerts WHERE kind = ? AND COALESCE(interface_id, 0) = ? "
        "AND COALESCE(client_id, 0) = ? AND ts >= DATE_SUB(NOW(), INTERVAL ? MINUTE) LIMIT 1",
        {kind, std::to_string(interface_id), std::to_string(client_id), std::to_string(minutes)}).has_value();
}

std::vector<nlohmann::json> Database::get_alerts(bool unacknowledged_only) {
    std::string query =
        "SELECT id, UNIX_TIMESTAMP(ts) AS ts, severity, kind, message, "
        "IFNULL(interface_id, 0) AS interface_id, IFNULL(client_id, 0) AS client_id, acknowledged "
        "FROM alerts";
    if (unacknowledged_only) query += " WHERE acknowledged = FALSE";
    query += " ORDER BY ts DESC LIMIT 100";

    std::vector<nlohmann::json> out;
    for (const auto& r : query_all(query, {})) {
        out.push_back({
            {"id", int_cell(r, "id")},
            {"ts", ll_cell(r, "ts")},
            {"severity", cell(r, "severity")},
            {"kind", cell(r, "kind")},
            {"message", cell(r, "message")},
            {"interface_id", int_cell(r, "interface_id")},
            {"client_id", int_cell(r, "client_id")},
            {"acknowledged", bool_cell(r, "acknowledged")}
        });
    }
    return out;
}

bool Database::ack_alert(int id) {
    return execute("UPDATE alerts SET acknowledged = TRUE WHERE id = ?", {std::to_string(id)});
}

bool Database::ack_all_alerts() {
    return execute("UPDATE alerts SET acknowledged = TRUE WHERE acknowledged = FALSE", {});
}

std::vector<std::pair<int, int>> Database::expire_enabled_clients() {
    auto rows = query_all(
        "SELECT id, interface_id FROM clients WHERE enabled = TRUE AND "
        "( (expires_at IS NOT NULL AND expires_at <= NOW()) OR "
        "(auto_expire_at IS NOT NULL AND auto_expire_at <= NOW()) )", {});
    std::vector<std::pair<int, int>> affected;
    for (const auto& row : rows) {
        const int id = int_cell(row, "id");
        const int interface_id = int_cell(row, "interface_id", 1);
        if (!execute(
                "UPDATE clients SET enabled = FALSE, expiry_notified_at = NOW() "
                "WHERE id = ? AND enabled = TRUE AND "
                "( (expires_at IS NOT NULL AND expires_at <= NOW()) OR "
                "(auto_expire_at IS NOT NULL AND auto_expire_at <= NOW()) )",
                {std::to_string(id)})) {
            continue;
        }
        create_alert("warning", "peer_expired",
                     "Peer #" + std::to_string(id) + " expired and was disabled", interface_id, id);
        affected.emplace_back(id, interface_id);
    }
    return affected;
}

std::vector<nlohmann::json> Database::get_expiring_clients(int days) {
    auto rows = query_all(
        "SELECT id, name, interface_id, address, "
        "IFNULL(DATE_FORMAT(expires_at, '%Y-%m-%d %H:%i:%s'), '') AS expires_at, enabled "
        "FROM clients WHERE enabled = TRUE AND expires_at IS NOT NULL "
        "AND expires_at BETWEEN NOW() AND DATE_ADD(NOW(), INTERVAL ? DAY) "
        "ORDER BY expires_at LIMIT 100", {std::to_string(days)});

    std::vector<nlohmann::json> out;
    for (const auto& r : rows) {
        out.push_back({
            {"id", int_cell(r, "id")},
            {"name", cell(r, "name")},
            {"interface_id", int_cell(r, "interface_id", 1)},
            {"address", cell(r, "address")},
            {"expires_at", cell(r, "expires_at")},
            {"enabled", bool_cell(r, "enabled", true)}
        });
    }
    return out;
}

// ---------------------------------------------------------------------------
// Authentication and sessions
// ---------------------------------------------------------------------------

std::string Database::get_admin_password_hash() {
    auto result = query_one("SELECT password_hash FROM admin_credentials WHERE id = 1", {});
    if (result && result->contains("password_hash") && !(*result)["password_hash"].is_null()) {
        return (*result)["password_hash"].get<std::string>();
    }
    return {};
}

bool Database::set_admin_password_hash(const std::string& hash) {
    return execute(
        "INSERT INTO admin_credentials (id, password_hash) VALUES (1, ?) "
        "ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash)", {hash});
}

std::optional<Database::ClientUser> Database::get_client_user_by_username(const std::string& username) {
    auto result = query_one(std::string("SELECT ") + kClientUserColumns +
                            " FROM client_users WHERE username = ?", {username});
    if (!result) return std::nullopt;
    return client_user_from_row(*result);
}

std::optional<Database::ClientUser> Database::get_client_user_by_id(int id) {
    auto result = query_one(std::string("SELECT ") + kClientUserColumns +
                            " FROM client_users WHERE id = ?", {std::to_string(id)});
    if (!result) return std::nullopt;
    return client_user_from_row(*result);
}

int Database::create_client_user(const std::string& username, const std::string& password_hash,
                                 const std::string& display_name) {
    MYSQL* conn = get_connection();
    if (!conn) return -1;
    MYSQL_STMT* stmt = mysql_stmt_init(conn);
    if (!stmt) { release_connection(conn); return -1; }

    static const std::string query =
        "INSERT IGNORE INTO client_users (username, password_hash, display_name) VALUES (?, ?, ?)";
    const std::vector<std::string> params = {username, password_hash, display_name};

    int id = -1;
    do {
        if (mysql_stmt_prepare(stmt, query.c_str(), static_cast<unsigned long>(query.size())) != 0) break;
        std::vector<MYSQL_BIND> binds;
        std::vector<unsigned long> lengths;
        if (!bind_params(stmt, params, binds, lengths)) break;
        if (mysql_stmt_execute(stmt) != 0) break;
        // INSERT IGNORE affects 0 rows when the username already exists.
        if (mysql_stmt_affected_rows(stmt) == 0) break;
        id = static_cast<int>(mysql_insert_id(conn));
    } while (false);

    mysql_stmt_close(stmt);
    release_connection(conn);
    return id;
}

bool Database::update_client_user_password(int id, const std::string& password_hash) {
    return execute("UPDATE client_users SET password_hash = ? WHERE id = ?",
                   {password_hash, std::to_string(id)});
}

bool Database::is_client_user_locked(int id) {
    auto result = query_one("SELECT id FROM client_users WHERE id = ? AND locked_until > NOW()",
                            {std::to_string(id)});
    return result.has_value();
}

void Database::record_client_login_failure(int id) {
    execute(
        "UPDATE client_users SET failed_attempts = failed_attempts + 1, "
        "locked_until = IF(failed_attempts + 1 >= 5, DATE_ADD(NOW(), INTERVAL 15 MINUTE), locked_until) "
        "WHERE id = ?", {std::to_string(id)});
}

void Database::clear_client_login_failure(int id) {
    execute("UPDATE client_users SET failed_attempts = 0, locked_until = NULL WHERE id = ?",
            {std::to_string(id)});
}

bool Database::create_session(const std::string& token_hash, const std::string& principal_type,
                              int principal_id, const std::string& csrf_token, int lifetime_seconds) {
    if (principal_type != "admin" && principal_type != "client") return false;
    return execute(
        "INSERT INTO sessions (token_hash, principal_type, principal_id, csrf_token, expires_at) "
        "VALUES (?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL ? SECOND))",
        {token_hash, principal_type, std::to_string(principal_id), csrf_token,
         std::to_string(lifetime_seconds)});
}

std::optional<Database::Session> Database::get_session(const std::string& token_hash) {
    auto result = query_one(
        "SELECT token_hash, principal_type, principal_id, csrf_token, expires_at "
        "FROM sessions WHERE token_hash = ? AND expires_at > NOW()", {token_hash});
    if (!result) return std::nullopt;

    Session session;
    session.token_hash = (*result)["token_hash"].get<std::string>();
    session.principal_type = (*result)["principal_type"].get<std::string>();
    session.principal_id = std::stoi((*result)["principal_id"].get<std::string>());
    session.csrf_token = (*result)["csrf_token"].get<std::string>();
    session.expires_at = (*result)["expires_at"].get<std::string>();
    return session;
}

bool Database::delete_session(const std::string& token_hash) {
    return execute("DELETE FROM sessions WHERE token_hash = ?", {token_hash});
}

bool Database::purge_expired_sessions() {
    return execute("DELETE FROM sessions WHERE expires_at <= NOW()", {});
}

bool Database::store_remember_token(const std::string& token_hash,
                                    const std::string& principal_type,
                                    int principal_id,
                                    const std::string& expires_at) {
    if (principal_type != "admin" && principal_type != "client") return false;
    return execute(
        "INSERT INTO remember_me_tokens (token_hash, principal_type, principal_id, expires_at, remember_me) "
        "VALUES (?, ?, ?, ?, 1)",
        {token_hash, principal_type, std::to_string(principal_id), expires_at});
}

std::optional<Database::RememberToken> Database::get_remember_token(const std::string& token_hash) {
    auto result = query_one(
        "SELECT token_hash, principal_type, principal_id, expires_at, remember_me "
        "FROM remember_me_tokens WHERE token_hash = ? AND expires_at > NOW()", {token_hash});
    if (!result) return std::nullopt;

    RememberToken token;
    token.token_hash = (*result)["token_hash"].get<std::string>();
    token.principal_type = (*result)["principal_type"].get<std::string>();
    token.principal_id = std::stoi((*result)["principal_id"].get<std::string>());
    token.expires_at = (*result)["expires_at"].get<std::string>();
    token.remember_me = (*result)["remember_me"].get<bool>() ||
                        (*result)["remember_me"].get<std::string>() == "1";
    return token;
}

bool Database::delete_remember_token(const std::string& token_hash) {
    return execute("DELETE FROM remember_me_tokens WHERE token_hash = ?", {token_hash});
}

bool Database::purge_expired_remember_tokens() {
    return execute("DELETE FROM remember_me_tokens WHERE expires_at <= NOW()", {});
}

std::optional<Database::MfaRow> Database::get_admin_mfa() {
    auto result = query_one("SELECT mfa_enabled, mfa_secret FROM admin_credentials WHERE id = 1",
                            {});
    if (!result) return std::nullopt;
    MfaRow row;
    row.mfa_enabled = (*result)["mfa_enabled"].get<bool>() ||
                      (*result)["mfa_enabled"].get<std::string>() == "1";
    row.mfa_secret = (*result)["mfa_secret"].is_null()
        ? "" : (*result)["mfa_secret"].get<std::string>();
    return row;
}

bool Database::set_admin_mfa_secret(const std::string& secret) {
    return execute("UPDATE admin_credentials SET mfa_secret = ? WHERE id = 1", {secret});
}

bool Database::set_admin_mfa_enabled(bool enabled) {
    return execute("UPDATE admin_credentials SET mfa_enabled = ? WHERE id = 1",
                   {enabled ? "1" : "0"});
}

bool Database::set_client_mfa_secret(int user_id, const std::string& secret) {
    return execute("UPDATE client_users SET mfa_secret = ? WHERE id = ?",
                   {secret, std::to_string(user_id)});
}

bool Database::set_client_mfa_enabled(int user_id, bool enabled) {
    return execute("UPDATE client_users SET mfa_enabled = ? WHERE id = ?",
                   {enabled ? "1" : "0", std::to_string(user_id)});
}

bool Database::store_mfa_pending(const std::string& principal_type,
                                 int principal_id, const std::string& token) {
    if (principal_type != "admin" && principal_type != "client") return false;
    return execute(
        "INSERT INTO mfa_pending (token, principal_type, principal_id, expires_at) "
        "VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL 300 SECOND))",
        {token, principal_type, std::to_string(principal_id)});
}

std::optional<Database::MfaPending> Database::get_mfa_pending_full(const std::string& token) {
    auto result = query_one(
        "SELECT token, principal_type, principal_id FROM mfa_pending "
        "WHERE token = ? AND expires_at > NOW()", {token});
    if (!result) return std::nullopt;

    MfaPending pending;
    pending.token = (*result)["token"].get<std::string>();
    pending.principal_type = (*result)["principal_type"].get<std::string>();
    pending.principal_id = std::stoi((*result)["principal_id"].get<std::string>());
    return pending;
}

bool Database::delete_mfa_pending(const std::string& token) {
    return execute("DELETE FROM mfa_pending WHERE token = ?", {token});
}

bool Database::purge_expired_mfa_pending() {
    return execute("DELETE FROM mfa_pending WHERE expires_at <= NOW()", {});
}

// ---------------------------------------------------------------------------
// Client-account management (admin console)
// ---------------------------------------------------------------------------

std::vector<nlohmann::json> Database::list_client_users() {
    const std::string query =
        "SELECT u.id, u.username, u.display_name, u.enabled, u.failed_attempts, "
        "IFNULL(DATE_FORMAT(u.locked_until, '%Y-%m-%d %H:%i:%s'), '') AS locked_until, "
        "IFNULL(DATE_FORMAT(u.last_login_at, '%Y-%m-%d %H:%i:%s'), '') AS last_login_at, "
        "(SELECT COUNT(*) FROM clients c WHERE c.user_id = u.id) AS peer_count, "
        "(SELECT COUNT(*) FROM clients c WHERE c.user_id = u.id AND c.enabled = TRUE) AS enabled_peers "
        "FROM client_users u ORDER BY u.id";

    std::vector<nlohmann::json> out;
    for (const auto& r : query_all(query, {})) {
        out.push_back({
            {"id", int_cell(r, "id")},
            {"username", cell(r, "username")},
            {"display_name", cell(r, "display_name")},
            {"enabled", bool_cell(r, "enabled", true)},
            {"failed_attempts", int_cell(r, "failed_attempts")},
            {"locked", !cell(r, "locked_until").empty()},
            {"locked_until", cell(r, "locked_until")},
            {"last_login_at", cell(r, "last_login_at")},
            {"peer_count", int_cell(r, "peer_count")},
            {"enabled_peers", int_cell(r, "enabled_peers")}
        });
    }
    return out;
}

std::optional<nlohmann::json> Database::get_client_user_detail(int id) {
    auto user = get_client_user_by_id(id);
    if (!user) return std::nullopt;

    nlohmann::json detail = {
        {"id", user->id},
        {"username", user->username},
        {"display_name", user->display_name},
        {"enabled", user->enabled},
        {"failed_attempts", user->failed_attempts},
        {"locked", !user->locked_until.empty()},
        {"locked_until", user->locked_until},
        {"last_login_at", user->last_login_at}
    };

    nlohmann::json peers = nlohmann::json::array();
    for (const auto& c : get_clients_for_user(id, 1000, 0)) {
        peers.push_back({
            {"id", c.id},
            {"name", c.name},
            {"public_key", c.public_key},
            {"address", c.address},
            {"enabled", c.enabled},
            {"interface_id", c.interface_id},
            {"expires_at", c.expires_at},
            {"last_handshake", c.last_handshake},
            {"rx_bytes", c.rx_bytes},
            {"tx_bytes", c.tx_bytes}
        });
    }
    detail["peers"] = peers;
    detail["peer_count"] = static_cast<int>(peers.size());
    return detail;
}

bool Database::update_client_user(int id, const std::string& display_name, bool enabled) {
    return execute("UPDATE client_users SET display_name = ?, enabled = ? WHERE id = ?",
                   {display_name, enabled ? "1" : "0", std::to_string(id)});
}

bool Database::unlock_client_user(int id) {
    return execute(
        "UPDATE client_users SET failed_attempts = 0, locked_until = NULL WHERE id = ?",
        {std::to_string(id)});
}

bool Database::touch_client_user_login(int id) {
    return execute("UPDATE client_users SET last_login_at = NOW() WHERE id = ?",
                   {std::to_string(id)});
}

bool Database::delete_client_user(int id) {
    return execute("DELETE FROM client_users WHERE id = ?", {std::to_string(id)});
}

int Database::count_clients_for_user(int id) {
    auto result = query_one("SELECT COUNT(*) AS n FROM clients WHERE user_id = ?",
                            {std::to_string(id)});
    if (!result) return 0;
    return int_cell(*result, "n");
}

bool Database::delete_sessions_for_principal(const std::string& principal_type, int principal_id) {
    if (principal_type != "admin" && principal_type != "client") return false;
    return execute("DELETE FROM sessions WHERE principal_type = ? AND principal_id = ?",
                   {principal_type, std::to_string(principal_id)});
}

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------

bool Database::log_audit(const std::string& actor_type, int actor_id, const std::string& actor_label,
                         const std::string& action, const std::string& target, int status,
                         const std::string& remote_addr, const std::string& details) {
    if (actor_type != "admin" && actor_type != "client" && actor_type != "system") return false;
    const std::string id = std::to_string(actor_id);
    return execute(
        "INSERT INTO audit_log (actor_type, actor_id, actor_label, action, target, status, "
        "remote_addr, details) VALUES (?, IF(? = 0, NULL, ?), ?, ?, ?, ?, ?, NULLIF(?, ''))",
        {actor_type, id, id, actor_label.substr(0, 64), action.substr(0, 64),
         target.substr(0, 255), std::to_string(status), remote_addr.substr(0, 64), details});
}

std::vector<nlohmann::json> Database::get_audit_log(int limit, int offset, const std::string& action,
                                                    const std::string& actor_type,
                                                    const std::string& since) {
    std::string query =
        "SELECT id, UNIX_TIMESTAMP(ts) AS ts, actor_type, IFNULL(actor_id, 0) AS actor_id, "
        "actor_label, action, target, status, remote_addr, IFNULL(details, '') AS details "
        "FROM audit_log WHERE 1 = 1";
    std::vector<std::string> params;
    if (!action.empty()) { query += " AND action = ?"; params.push_back(action); }
    if (!actor_type.empty()) { query += " AND actor_type = ?"; params.push_back(actor_type); }
    if (!since.empty()) { query += " AND ts >= ?"; params.push_back(since); }
    query += " ORDER BY ts DESC, id DESC LIMIT ? OFFSET ?";
    params.push_back(std::to_string(limit));
    params.push_back(std::to_string(offset));

    std::vector<nlohmann::json> out;
    for (const auto& r : query_all(query, params)) {
        out.push_back({
            {"id", ll_cell(r, "id")},
            {"ts", ll_cell(r, "ts")},
            {"actor_type", cell(r, "actor_type")},
            {"actor_id", int_cell(r, "actor_id")},
            {"actor_label", cell(r, "actor_label")},
            {"action", cell(r, "action")},
            {"target", cell(r, "target")},
            {"status", int_cell(r, "status")},
            {"remote_addr", cell(r, "remote_addr")},
            {"details", cell(r, "details")}
        });
    }
    return out;
}

bool Database::prune_audit_log(int days) {
    return execute("DELETE FROM audit_log WHERE ts < DATE_SUB(NOW(), INTERVAL ? DAY)",
                   {std::to_string(days)});
}
