-- wg-missioncontrol Database Schema
-- Run as: sudo -u wg-web mysql -u wg-web -S /run/mysqld/mysqld.sock wg_web < schema.sql

CREATE DATABASE IF NOT EXISTS wg_web CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE wg_web;

-- Clients table
CREATE TABLE IF NOT EXISTS clients (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    public_key VARCHAR(44) NOT NULL UNIQUE,
    private_key VARCHAR(44),
    preshared_key VARCHAR(44),
    address VARCHAR(18) NOT NULL,
    dns VARCHAR(255) DEFAULT '1.1.1.1,8.8.8.8',
    allowed_ips TEXT DEFAULT '0.0.0.0/0,::/0',
    endpoint VARCHAR(255),
    persistent_keepalive INT DEFAULT 25,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_enabled (enabled),
    INDEX idx_address (address)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Settings table
CREATE TABLE IF NOT EXISTS settings (
    id INT AUTO_INCREMENT PRIMARY KEY,
    `key` VARCHAR(100) NOT NULL UNIQUE,
    value TEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Default settings
INSERT IGNORE INTO settings (`key`, value) VALUES
('interface', 'wg0'),
('server_endpoint', 'vpn.example.com:51820'),
('server_public_key', ''),
('server_private_key', ''),
('client_subnet', '10.8.0.0/24'),
('dns_servers', '1.1.1.1,8.8.8.8'),
('allowed_ips_default', '0.0.0.0/0,::/0'),
('persistent_keepalive_default', '25'),
('port', '51820');
