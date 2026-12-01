-- UI redesign schema: client-account management and audit log.
-- Additive and idempotent; safe to apply on top of schema_auth.sql and
-- schema_features.sql. Apply with:
--   sudo -u wg-web mysql -S /run/mysqld/mysqld.sock wg_web < /opt/wg-web/schema_ui.sql

ALTER TABLE client_users
    ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS last_login_at DATETIME NULL;

INSERT IGNORE INTO settings (`key`, value) VALUES ('registration_enabled', 'true');
INSERT IGNORE INTO settings (`key`, value) VALUES ('setup_complete', 'false');

CREATE TABLE IF NOT EXISTS audit_log (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    ts TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    actor_type ENUM('admin','client','system') NOT NULL,
    actor_id INT NULL,
    actor_label VARCHAR(64) NOT NULL DEFAULT '',
    action VARCHAR(64) NOT NULL,
    target VARCHAR(255) NOT NULL DEFAULT '',
    status INT NOT NULL DEFAULT 0,
    remote_addr VARCHAR(64) NOT NULL DEFAULT '',
    details TEXT NULL,
    INDEX idx_audit_ts (ts),
    INDEX idx_audit_action_ts (action, ts),
    INDEX idx_audit_actor (actor_type, actor_id, ts)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;