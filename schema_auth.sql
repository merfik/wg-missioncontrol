-- Phase 2 migration: authentication, sessions, and client ownership.
-- Apply with: sudo mysql wg_web < /opt/wg-web/schema_auth.sql

CREATE TABLE IF NOT EXISTS admin_credentials (
    id TINYINT PRIMARY KEY CHECK (id = 1),
    password_hash VARCHAR(255) NOT NULL,
    mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    mfa_secret VARCHAR(32) NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS client_users (
    id INT AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(64) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    display_name VARCHAR(128) NOT NULL DEFAULT '',
    mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    mfa_secret VARCHAR(32) NULL,
    failed_attempts INT NOT NULL DEFAULT 0,
    locked_until DATETIME NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sessions (
    token_hash CHAR(64) PRIMARY KEY,
    principal_type ENUM('admin','client') NOT NULL,
    principal_id INT NOT NULL,
    csrf_token CHAR(64) NOT NULL,
    expires_at DATETIME NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_sessions_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Remember-me (persistent) tokens for "stay signed in" sessions.
CREATE TABLE IF NOT EXISTS remember_me_tokens (
    token_hash CHAR(64) PRIMARY KEY,
    principal_type ENUM('admin','client') NOT NULL,
    principal_id INT NOT NULL,
    expires_at DATETIME NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_remember_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE clients
    ADD COLUMN IF NOT EXISTS user_id INT NULL,
    ADD INDEX IF NOT EXISTS idx_clients_user_id (user_id);

-- Add the FK only when it does not already exist.
SET @fk_name := (
    SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'clients'
      AND CONSTRAINT_TYPE = 'FOREIGN KEY' AND CONSTRAINT_NAME = 'fk_clients_user_id'
    LIMIT 1
);
SET @sql := IF(@fk_name IS NULL,
    'ALTER TABLE clients ADD CONSTRAINT fk_clients_user_id FOREIGN KEY (user_id) REFERENCES client_users(id) ON DELETE SET NULL',
    'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Track when a peer was auto-created by self-registration (48-hour expiry).
ALTER TABLE clients
    ADD COLUMN IF NOT EXISTS auto_expire_at DATETIME NULL,
    ADD INDEX IF NOT EXISTS idx_clients_auto_expire (auto_expire_at);

-- Short-lived MFA pending tokens (5-minute TTL).
CREATE TABLE IF NOT EXISTS mfa_pending (
    token CHAR(64) PRIMARY KEY,
    principal_type ENUM('admin','client') NOT NULL,
    principal_id INT NOT NULL,
    expires_at DATETIME NOT NULL,
    INDEX idx_mfa_pending_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
