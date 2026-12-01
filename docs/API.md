# wg-missioncontrol HTTP API

Base URL: `/api` (Nginx proxies this prefix to
`http://unix:/run/wg-web/wg-web.sock:`). All request and response bodies are
JSON unless noted otherwise. Errors always use `{"error":"message"}`.

## Sessions and CSRF

* Login endpoints set the HttpOnly session cookie `wg_session`
  (`SameSite=Strict`) and return `{"csrf_token":"..."}`. The same token is set
  in the readable cookie `wg_csrf`.
* Every `POST`, `PUT` or `DELETE` except `/auth/login`, `/client-auth/login`
  and `/client-auth/register` must include `X-CSRF-Token: <csrf_token>`.
  Mismatches return **419**. GET requests do not require the header.
* All requests must be same-origin; browsers send cookies automatically
  (`credentials: 'same-origin'`). The frontend copies the token into a
  `<meta name="csrf-token">` element.
* **401** means unauthenticated: the admin UI redirects to `/admin/login.html`
  and the client portal redirects to `/login.html`. **403** means the wrong
  role or an ownership violation (for example, a client session calling an
  admin endpoint). The API paths are unchanged by the UI entry-point split.

### Error codes

| Status | Meaning |
|--------|---------|
| 400 | Bad/missing input (invalid key length, BYOK peer has no full config/QR) |
| 401 | Not authenticated / session expired |
| 403 | Wrong role or not the owner of the peer |
| 404 | Resource not found |
| 409 | Conflict (duplicate name/key/username) |
| 419 | CSRF token missing or mismatched |
| 500 | Internal server/database error |

## Admin authentication

### `POST /api/auth/login`
Body: `{"password":"secret"}`. exempt from CSRF.

```json
200 {"csrf_token":"base64-token"}
```

Returns 401 for a bad password. Sets `wg_session` and `wg_csrf`.

### `POST /api/auth/logout`
Destroys the session. Requires admin session + CSRF.

### `GET /api/auth/me`
```json
200 {"role":"admin"}
```

### `POST /api/auth/change-password`
Body: `{"current_password":"old","new_password":"new"}`. Requires admin
session + CSRF. Returns `200 {"status":"ok"}`.

## Client authentication

### `POST /api/client-auth/register`
Body: `{"username":"alice","password":"secret","display_name":"Alice"}`.
Exempt from CSRF. Returns `201 {"status":"created","id":N}` (or `200`).
Registration does **not** create a session — call login afterwards.

### `POST /api/client-auth/login`
Body: `{"username":"alice","password":"secret"}`. Exempt from CSRF.

```json
200 {"csrf_token":"base64-token","role":"client","username":"alice","id":7}
```

### `POST /api/client-auth/logout`
Destroys the client session. Requires client session + CSRF.

### `GET /api/client-auth/me`
```json
200 {"role":"client","username":"alice","id":7}
```

### `POST /api/client-auth/change-password`
Body: `{"current_password":"old","new_password":"new"}`. Requires client
session + CSRF.

## Health and settings (admin)

| Method | Endpoint | Notes |
|--------|----------|-------|
| GET | `/api/health` | `{"status":"ok"}`; no auth required |
| GET | `/api/wg/status` | WireGuard interface status |
| GET | `/api/settings` | All settings object |
| PUT | `/api/settings` | Body: any subset of settings fields |
| POST | `/api/settings/regenerate-keys` | Regenerates server keypair; CSRF required |

Example `GET /api/settings`:

```json
{
  "interface": "wg0",
  "server_endpoint": "192.168.122.213:51820",
  "server_public_key": "...",
  "port": "51820",
  "client_subnet": "10.8.0.0/24",
  "dns_servers": "1.1.1.1,8.8.8.8",
  "allowed_ips_default": "0.0.0.0/0,::/0",
  "persistent_keepalive_default": "25"
}
```

## Admin client management

All endpoints below require the admin session + CSRF for writes.

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/clients` | List all clients |
| POST | `/api/clients` | Create client (generated or registered key) |
| GET | `/api/clients/:id` | Get one client |
| PUT | `/api/clients/:id` | Update editable fields |
| DELETE | `/api/clients/:id` | Delete client |
| POST | `/api/clients/:id/enable` | Enable peer |
| POST | `/api/clients/:id/disable` | Disable peer |
| POST | `/api/clients/bulk-enable` | Body `{"ids":[1,2]}` |
| POST | `/api/clients/bulk-disable` | Body `{"ids":[1,2]}` |
| POST | `/api/clients/bulk-delete` | Body `{"ids":[1,2]}` |
| GET | `/api/clients/:id/config` | Full config text (`{"config":"..."}`); 400 for BYOK |
| GET | `/api/clients/:id/template` | Device-held-key template (`{"config":"..."}`) |
| GET | `/api/clients/:id/qr` | QR SVG (`image/svg+xml`); 400 for BYOK |

Create with server-generated keys:

```json
POST /api/clients
{"name":"laptop","dns":"1.1.1.1,8.8.8.8","allowed_ips":"0.0.0.0/0,::/0","persistent_keepalive":25,"enabled":true}
```

Response includes the private key **once**:

```json
200 {"client":{"id":12,"name":"laptop","public_key":"...","private_key":"...","address":"10.8.0.2/32","enabled":true}}
```

Create with a device-generated key (BYOK) — include an optional `preshared_key`:

```json
POST /api/clients
{"name":"phone","public_key":"44-char-base64-key","preshared_key":"44-char-base64-key"}
```

Client object fields: `id`, `name`, `public_key`, `address`, `dns`,
`allowed_ips`, `endpoint`, `persistent_keepalive`, `enabled`,
`has_private_key` (false for BYOK), `interface_id`, `interface_name`,
`expires_at`, `last_handshake`, `rx_bytes`, `tx_bytes`, `created_at`,
`updated_at`.

`POST`/`PUT /api/clients` additionally accept `interface_id`, `expires_at`
(ISO/`YYYY-MM-DD HH:MM:SS`, or null) and `route_overrides` (JSON object string
with `address`, `dns`, `allowed_ips`, `mtu` or `table`). IP addresses are
allocated from the selected interface's pool.

## Multi-interface, expiry, metrics and alerts (admin)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/overview` | Totals, per-interface status, alerts, expiring peers |
| GET | `/api/interfaces` | List interfaces |
| POST | `/api/interfaces` | Create interface (keys generated when omitted) |
| GET | `/api/interfaces/:id` | One interface with status and raw `wg show` |
| PUT | `/api/interfaces/:id` | Update interface; restarts it when needed |
| DELETE | `/api/interfaces/:id` | Delete (primary interface and interfaces with peers are protected) |
| POST | `/api/interfaces/:id/regenerate-keys` | New keypair (invalidates all peers on that interface) |
| POST | `/api/interfaces/:id/up` | Bring interface up |
| POST | `/api/interfaces/:id/down` | Bring interface down |
| GET | `/api/interfaces/:id/config` | Download server `wgX.conf` |
| GET | `/api/interfaces/:id/status` | Structured stats plus raw status |
| GET | `/api/metrics?range=24h&interface_id=1&client_id=5` | Metric samples |
| GET | `/api/alerts?unacknowledged=true` | Alert feed |
| POST | `/api/alerts/:id/ack` | Acknowledge one alert |
| POST | `/api/alerts/ack-all` | Acknowledge all alerts |

Interface fields: `name`, `display_name`, `listen_port`, `subnet`,
`server_address`, `endpoint`, `dns_servers`, `allowed_ips_default`,
`persistent_keepalive_default`, `route_settings` (JSON object string),
`enabled`. Private keys are never returned by the API.

`GET /api/overview` response shape:

```json
{"overview":{"totals":{"peers":2,"enabled":1,"disabled":1,"expiring_soon":0},
 "interfaces":[{"id":1,"name":"wg0","status":{"peers":1,"rx_bytes":0,
 "tx_bytes":0,"last_handshake":null,"up":true}}],
 "alerts":[],"expiring":[]}}
```

A peer whose `expires_at` passes is disabled by an in-process monitor within
60 seconds and an alert of kind `peer_expired` is created. Alerts also cover
`handshake_stale`, `interface_down` and `keys_regenerated`.

## Client self-service (client role only)

A client account can only read its **own** devices. It cannot enable, disable,
delete, or change owner of any peer.

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/client/clients` | List only the authenticated user's clients |
| POST | `/api/client/clients` | Register a BYOK device |
| GET | `/api/client/clients/:id` | Get one owned client |
| GET | `/api/client/clients/:id/config` | Full config (`{"config":...}`); 400 for BYOK |
| GET | `/api/client/clients/:id/template` | Config template for device-held keys |
| GET | `/api/client/clients/:id/qr` | QR SVG; 400 for BYOK |

Register request:

```json
POST /api/client/clients
{"name":"my-laptop","public_key":"44-char-base64-key","preshared_key":"optional-44-char-key"}
```

Successful response:

```json
201 {"client":{"id":31,"name":"my-laptop","public_key":"...","address":"10.8.0.7/32","enabled":true}}
```

A request for `:id` owned by another client returns **403** (or **404** if the
peer does not exist). Admin sessions are rejected with **403**.

## QR endpoints

Both QR endpoints return `Content-Type: image/svg+xml` and render the full
WireGuard configuration including the server-held private key. They are
therefore only available when the server generated the key. For BYOK clients,
the endpoints return:

```json
400 {"error":"QR code unavailable for device-held keys"}
```

URLs:

* Admin: `/api/clients/:id/qr`
* Client: `/api/client/clients/:id/qr`

## Frontend URL helpers

`js/api.js` exposes `qrUrl(id)` → `/api/clients/<id>/qr` and
`clientQrUrl(id)` → `/api/client/clients/<id>/qr`, intended for `<img src>`.

## UI redesign endpoints (API 1.1.0)

All new admin endpoints require an admin session; writes require the CSRF
header. Auth endpoints (`/api/auth/*`, `/api/client-auth/*`) are CSRF-exempt.

### Client-account management

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/users` | List client accounts with peer counts, lock and last-login state |
| POST | `/api/users` | Create a client account (`username`, `password` min 12, `display_name`) |
| GET | `/api/users/:id` | Account detail plus owned peers |
| PUT | `/api/users/:id` | Update `display_name` / `enabled` (disable revokes sessions) |
| POST | `/api/users/:id/reset-password` | Set a new password (min 12); revokes sessions |
| POST | `/api/users/:id/unlock` | Clear lockout / failed attempts |
| POST | `/api/users/:id/revoke-sessions` | Delete all sessions for the account |
| DELETE | `/api/users/:id` | Delete account; `409` while it still owns peers |

### Audit log

`GET /api/audit` — paginated audit trail. Query parameters: `limit` (max 500),
`offset`, `action` (exact), `actor_type` (`admin`/`client`/`system`), `since`
(datetime). Returns `{entries, total, limit, offset}`; each entry has `ts`,
`actor_type`, `actor_id`, `actor_label`, `action`, `target`, `status`,
`remote_addr`, `details`.

### Live traffic

`GET /api/traffic/live` — cumulative per-interface totals and per-peer counters
(`client_id`, `name`, `public_key`, `interface_id`, `rx_bytes`, `tx_bytes`,
`last_handshake`). The frontend derives rates from successive samples. A short
in-process cache (~2 s) bounds helper `stats` calls.

### Import / export

* `GET /api/clients/export` — metadata-only peer export. Never includes
  `private_key` or `preshared_key`.
* `POST /api/clients/import` — import BYOK peers. Body `{peers:[…], dry_run?}`.
  Validates 44-character base64 keys, names, interface ids, expiry and route
  JSON; max 500 peers; skips duplicate public keys; applies interface defaults.
  Returns `{dry_run, created, skipped, errors:[{index,error}]}`.

### Public configuration

`GET /api/public-config` — `{registration_enabled, version}` for the login
page. Contains no secrets.

### Changed endpoints

* `GET /api/settings` now includes `registration_enabled`; `PUT /api/settings`
  accepts it.
* `POST /api/client-auth/register` returns `403` when registration is disabled.
* Client login checks `client_users.enabled`, records `last_login_at`, and keeps
  the existing lockout behavior. Disabling an account or resetting its password
  revokes its sessions.

### Audit logging

A generic hook records authenticated `POST`/`PUT`/`DELETE` requests (actor,
method+path, status, remote address) except `/api/auth/*` and
`/api/client-auth/*`. Auth handlers add explicit entries for login success and
failure, logout, registration and password change. Entries older than 90 days
are pruned by the monitoring loop. Passwords, tokens, private keys and
preshared keys are never logged.
