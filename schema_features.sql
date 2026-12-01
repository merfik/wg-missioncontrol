-- Feature schema: multi-interface, expiry, metrics and alerts.
-- Apply with: sudo -u wg-web mysql -S /run/mysqld/mysqld.sock wg_web < /opt/wg-web/schema_features.sql

CREATE TABLE IF NOT EXISTS interfaces (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(15) NOT NULL UNIQUE,
    display_name VARCHAR(128) NOT NULL DEFAULT '',
    listen_port INT NOT NULL DEFAULT 51820,
    subnet VARCHAR(64) NOT NULL DEFAULT '10.8.0.0/24',
    server_address VARCHAR(64) NOT NULL DEFAULT '10.8.0.1/24',
    server_public_key VARCHAR(44) NOT NULL DEFAULT '',
    server_private_key VARCHAR(44) NOT NULL DEFAULT '',
    endpoint VARCHAR(255) NOT NULL DEFAULT '',
    dns_servers TEXT NOT NULL DEFAULT '1.1.1.1,8.8.8.8',
    allowed_ips_default TEXT NOT NULL DEFAULT '0.0.0.0/0,::/0',
    persistent_keepalive_default INT NOT NULL DEFAULT 25,
    route_settings TEXT NOT NULL DEFAULT '{}',
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Seed the legacy wg0 settings as the first interface.
INSERT INTO interfaces
    (id, name, display_name, listen_port, subnet, server_address,
     server_public_key, server_private_key, endpoint, dns_servers,
     allowed_ips_default, persistent_keepalive_default)
SELECT
    1, 'wg0', 'Primary VPN',
    COALESCE((SELECT value FROM settings WHERE `key` = 'port'), '51820'),
    COALESCE((SELECT value FROM settings WHERE `key` = 'client_subnet'), '10.8.0.0/24'),
    '10.8.0.1/24',
    COALESCE((SELECT value FROM settings WHERE `key` = 'server_public_key'), ''),
    COALESCE((SELECT value FROM settings WHERE `key` = 'server_private_key'), ''),
    COALESCE((SELECT value FROM settings WHERE `key` = 'server_endpoint'), ''),
    COALESCE((SELECT value FROM settings WHERE `key` = 'dns_servers'), '1.1.1.1,8.8.8.8'),
    COALESCE((SELECT value FROM settings WHERE `key` = 'allowed_ips_default'), '0.0.0.0/0,::/0'),
    COALESCE((SELECT value FROM settings WHERE `key` = 'persistent_keepalive_default'), '25')
WHERE NOT EXISTS (SELECT 1 FROM interfaces WHERE id = 1);

INSERT IGNORE INTO settings (`key`, value) VALUES ('default_interface_id', '1');

ALTER TABLE clients
    ADD COLUMN IF NOT EXISTS interface_id INT NULL,
    ADD COLUMN IF NOT EXISTS expires_at DATETIME NULL,
    ADD COLUMN IF NOT EXISTS expiry_notified_at DATETIME NULL,
    ADD COLUMN IF NOT EXISTS route_overrides TEXT NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS last_handshake DATETIME NULL,
    ADD COLUMN IF NOT EXISTS rx_bytes BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS tx_bytes BIGINT NOT NULL DEFAULT 0,
    ADD INDEX IF NOT EXISTS idx_clients_interface_id (interface_id),
    ADD INDEX IF NOT EXISTS idx_clients_expires_at (expires_at);

UPDATE clients SET interface_id = 1 WHERE interface_id IS NULL OR interface_id = 0;

SET @fk_name := (
    SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'clients'
      AND CONSTRAINT_TYPE = 'FOREIGN KEY' AND CONSTRAINT_NAME = 'fk_clients_interface_id'
    LIMIT 1
);
SET @sql := IF(@fk_name IS NULL,
    'ALTER TABLE clients ADD CONSTRAINT fk_clients_interface_id FOREIGN KEY (interface_id) REFERENCES interfaces(id) ON DELETE RESTRICT',
    'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS metrics (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    ts TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    interface_id INT NOT NULL,
    client_id INT NULL,
    rx_bytes BIGINT NOT NULL DEFAULT 0,
    tx_bytes BIGINT NOT NULL DEFAULT 0,
    last_handshake DATETIME NULL,
    handshake_age_seconds INT NULL,
    INDEX idx_metrics_time (ts),
    INDEX idx_metrics_iface_time (interface_id, ts),
    INDEX idx_metrics_client_time (client_id, ts)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS alerts (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    ts TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    severity ENUM('info','warning','critical') NOT NULL DEFAULT 'warning',
    kind VARCHAR(64) NOT NULL,
    message TEXT NOT NULL,
    interface_id INT NULL,
    client_id INT NULL,
    acknowledged BOOLEAN NOT NULL DEFAULT FALSE,
    INDEX idx_alerts_ack_time (acknowledged, ts),
    INDEX idx_alerts_kind (kind, interface_id, client_id, ts)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
