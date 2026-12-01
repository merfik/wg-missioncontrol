#include <atomic>
#include <chrono>
#include <iostream>
#include <set>
#include <signal.h>
#include <string>
#include <thread>
#include <unistd.h>

#include "core/auth.hpp"
#include "core/db.hpp"
#include "core/router.hpp"
#include "core/wg_helper.hpp"

static std::atomic<bool> g_running{true};

// Periodic expiry enforcement and metric collection. Runs entirely inside the
// API process; no new services, listeners or capabilities are introduced.
static void monitoring_loop() {
    std::cerr << "Monitoring loop started" << std::endl;
    int tick = 0;
    while (g_running.load()) {
        for (int i = 0; i < 60 && g_running.load(); ++i) {
            std::this_thread::sleep_for(std::chrono::seconds(1));
        }
        if (!g_running.load()) break;
        ++tick;
        try {
            const auto expired = Database::instance().expire_enabled_clients();
            if (!expired.empty()) {
                std::set<int> affected;
                for (const auto& entry : expired) affected.insert(entry.second);
                for (const int interface_id : affected) {
                    WgHelper::instance().sync_interface(interface_id);
                }
            }
            WgHelper::instance().collect_metrics();
            if (tick % 60 == 0) Database::instance().prune_metrics(7);
            if (tick % 60 == 0) Database::instance().prune_audit_log(90);
        } catch (const std::exception& e) {
            std::cerr << "Monitoring cycle failed: " << e.what() << std::endl;
        }
    }
    std::cerr << "Monitoring loop stopped" << std::endl;
}

static void signal_handler(int sig) {
    std::cerr << "Received signal " << sig << ", shutting down..." << std::endl;
    g_running = false;
}

int main(int argc, char* argv[]) {
    const std::string argument = argc > 1 ? argv[1] : "";
    const bool init_keys = argument == "--init-keys";
    const bool set_admin_password = argument == "--set-admin-password";

    if (set_admin_password && argc < 3) {
        std::cerr << "Usage: wg-web-api --set-admin-password <password>" << std::endl;
        return 1;
    }

    if (!init_keys && !set_admin_password) {
        signal(SIGINT, signal_handler);
        signal(SIGTERM, signal_handler);
    }

    std::cerr << "Connecting to database..." << std::endl;
    if (!Database::instance().connect()) {
        std::cerr << "Failed to connect to database" << std::endl;
        return 1;
    }
    std::cerr << "Database connected" << std::endl;

    if (init_keys) {
        std::cerr << "Initializing server keys..." << std::endl;
        if (WgHelper::initialize_server_keys()) {
            std::cout << "Server keys initialized successfully" << std::endl;
            return 0;
        }
        std::cerr << "Failed to initialize server keys" << std::endl;
        return 1;
    }

    if (set_admin_password) {
        const std::string hash = Auth::hash_password(argv[2]);
        if (hash.empty() || !Database::instance().set_admin_password_hash(hash)) {
            std::cerr << "Failed to set admin password" << std::endl;
            return 1;
        }
        std::cout << "Admin password updated" << std::endl;
        return 0;
    }

    // Bootstrap admin credentials on first run and print the generated password once.
    if (Database::instance().get_admin_password_hash().empty()) {
        const std::string password = Auth::random_token().substr(0, 20);
        const std::string hash = Auth::hash_password(password);
        if (hash.empty() || !Database::instance().set_admin_password_hash(hash)) {
            std::cerr << "Failed to initialize admin password" << std::endl;
            return 1;
        }
        std::cerr << "=========================================================" << std::endl;
        std::cerr << "INITIAL ADMIN PASSWORD: " << password << std::endl;
        std::cerr << "Save this now; it is not shown again." << std::endl;
        std::cerr << "=========================================================" << std::endl;
    }

    std::cerr << "Initializing WireGuard helper..." << std::endl;
    if (!WgHelper::instance().initialize()) {
        std::cerr << "Failed to initialize WireGuard helper" << std::endl;
        return 1;
    }
    std::cerr << "WireGuard helper initialized" << std::endl;

    // Only sync interfaces if setup is complete (first-run wizard done).
    const std::string setup_complete = Database::instance().get_setting("setup_complete", "false");
    if (setup_complete == "true" || setup_complete == "1") {
        std::cerr << "Setup complete; syncing interfaces..." << std::endl;
        WgHelper::instance().sync_all_clients();
    } else {
        std::cerr << "Setup not complete; skipping interface sync (run wizard first)" << std::endl;
    }

    std::cerr << "Starting HTTP router with " << Router::instance().size()
              << " registered routes..." << std::endl;
    if (!Router::instance().start("/run/wg-web/wg-web.sock")) {
        std::cerr << "Failed to start HTTP router" << std::endl;
        return 1;
    }

    std::thread monitor(monitoring_loop);
    while (g_running.load()) {
        std::this_thread::sleep_for(std::chrono::seconds(1));
    }

    Router::instance().stop();
    monitor.join();
    std::cerr << "Server stopped" << std::endl;
    return 0;
}
