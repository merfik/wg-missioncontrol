cmake_minimum_required(VERSION 3.16)
project(wg-web-api VERSION 1.2.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

# Approved library exceptions (AGENT.md §5):
#   libsodium   - X25519 key generation, Argon2id password hashing, URL-safe base64, SHA-256
#   libqrencode - QR code SVG generation
# Explicitly approved by the project owner.

# Mandatory hardening flags
set(CMAKE_CXX_FLAGS "${CMAKE_CXX_FLAGS} -Wall -Wextra -Wpedantic -Werror=format-security -fstack-protector-strong -D_FORTIFY_SOURCE=2 -fPIE -pie")
set(CMAKE_EXE_LINKER_FLAGS "${CMAKE_EXE_LINKER_FLAGS} -Wl,-z,relro,-z,now")

# Build type
if(NOT CMAKE_BUILD_TYPE)
    set(CMAKE_BUILD_TYPE Release)
endif()

# Find required packages
find_package(PkgConfig REQUIRED)
pkg_check_modules(MICROHTTPD REQUIRED libmicrohttpd)
pkg_check_modules(MARIADB REQUIRED mariadb)
pkg_check_modules(SODIUM REQUIRED libsodium)
pkg_check_modules(QRENCODE REQUIRED libqrencode)

# Include directories
include_directories(${MICROHTTPD_INCLUDE_DIRS} ${MARIADB_INCLUDE_DIRS} ${SODIUM_INCLUDE_DIRS} ${QRENCODE_INCLUDE_DIRS} ${CMAKE_CURRENT_SOURCE_DIR}/src)

# Source files are auto-discovered: add a drop-in routes/<feature>.cpp file and
# it is compiled without editing this file.
file(GLOB_RECURSE APP_SOURCES CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/src/*.cpp")

# Executable
add_executable(wg-web-api ${APP_SOURCES})

# Link libraries
target_link_libraries(wg-web-api PRIVATE
    ${MICROHTTPD_LIBRARIES}
    ${MARIADB_LIBRARIES}
    ${SODIUM_LIBRARIES}
    ${QRENCODE_LIBRARIES}
    pthread
    dl
)

# Install
install(TARGETS wg-web-api DESTINATION bin)
