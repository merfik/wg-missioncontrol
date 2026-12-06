# wg-missioncontrol HTTP API

Base URL: `/api`. Nginx proxies the `/api` prefix to
`http://unix:/run/wg-web/wg-web.sock`. All request and response bodies are
JSON unless noted otherwise. Errors use `{"error":"message"}`; validation
failures use a field map, `{"error":{"field":"message"}}`.

Current API version: **1.1.0**.

## Sessions, CSRF and MFA

* Admin login sets the HttpOnly session cookie `wg_session_admin`
  (`SameSite=Strict`) and the readable `wg_csrf_admin`; client login uses
  `wg_session_client` and `wg_csrf_client`. Both cookies carry a `Max-Age`:
  8 hours normally, 30 days with `"remember":true`.
* Remembered sessions also receive a readable `wg_remember` cookie. Logging out
  clears all role cookies, not just the current role.
* Login responses return `{"csrf_token":"..."}` after the session is created.
  The frontend mirrors the token into `<meta name="csrf-token">` and sends it as
  `X-CSRF-Token`.
* Every `POST`, `PUT` or `DELETE` that runs under a session must include
  `X-CSRF-Token: <csrf_token>`. Mismatches return **419**. Public auth
  endpoints (`/auth/login`, `/auth/mfa/confirm`, `/client-auth/register`,
  `/client-auth/login`, `/client-auth/mfa/confirm`) are exempt.
GET requests do not require the header.
* All requests must be same-origin and send cookies automatically
  (`credentials: 'same-origin'`).
* **401** means unauthenticated: the admin UI redirects to `/admin/login.html`
  and the client portal redirects to `/login.html`. **403** means the wrong
  role or an ownership violation. **429** means the login rate limiter or a
  locked client account.
* When TOTP MFA is enabled, a correct password returns
  `{"mfa_required":true,"mfa_token":"..."}` instead of a session. Post the
  six-digit code to the matching `/mfa/confirm` endpoint; the pending token
  expires after 5 minutes and is single-use.

### Error codes

| Status | Meaning |
|--------|---------|
| 400 | Bad/missing input (invalid key length, BYOK peer has no full config/QR, missing `password2`) |
| 401 | Not authenticated / session expired / bad MFA code / locked or disabled client account |
| 403 | Wrong role or registration disabled |
| 404 | Resource not found (including a peer owned by another client) |
| 409 | Conflict (duplicate name/key/username) |
| 419 | CSRF token missing or mismatched |
| 429 | Too many login attempts (15-minute rate limiter) |
| 500 | Internal server/database error |
| 503 | Admin password is not configured |

## Admin authentication

### `POST /api/auth/login`
Body: `{"password":"secret","remember":false}`. Exempt from CSRF.

```json
200 {"csrf_token":"base64-token","role":"admin"}
```

With MFA enabled:

```json
200 {"mfa_required":true,"mfa_token":"pending-token"}
```

Returns 401 for a bad password, 429 when rate-limited, and 503 when no admin
password exists.

### `POST /api/auth/mfa/confirm`
Body: `{"mfa_token":"pending-token","code":"123456","remember":false}`.
Exempt from CSRF. On success returns the normal login payload and sets the
admin cookies.

### `POST /api/auth/logout`
Destroys the session. Requires admin session + CSRF. Clears all role cookies.

### `GET /api/auth/me`
```json
200 {"role":"admin"}
```

### `POST /api/auth/change-password`
Body: `{"current_password":"old","new_password":"new"}`. Requires admin
session + CSRF. The new password must include at least 8 characters, one
lowercase letter, one uppercase letter and one number. Returns
`200 {"success":true,"message":"Admin password updated"}`.

### Admin MFA management

| Method | Endpoint | Body | Notes |
|---|---|---|---|
| GET | `/api/auth/mfa/status` | — | `{"enabled":false}` |
| POST | `/api/auth/mfa/enroll` | `{"password":"..."}` | Stores a pending secret; returns `{"secret":"BASE32","uri":"otpauth://..."}` |
| POST | `/api/auth/mfa/verify` | `{"token":"123456"}` | Enables MFA after confirmation |
| POST | `/api/auth/mfa/disable` | `{"password":"..."}` | Disables MFA |

All four require an admin session; writes require CSRF. Enrollment is
two-phase: `enroll` stores the secret without enabling it, then `verify`
enables it.

## Client authentication

### `POST /api/client-auth/register`
Body:
`{"username":"alice","password":"secret","password2":"secret","display_name":"Alice"}`.
Exempt from CSRF.

* Username: 3–64 characters (`[A-Za-z0-9_.-]`).
* Password: at least 8 characters with lower, upper and digit characters;
  `password2` must match.
* Registration is rejected with **403** when `registration_enabled` is false.

Registration creates a client session and auto-provisions a server-keyed peer
named `<username>'s device`, enabled for 48 hours
(`auto_expire_at`), then returns:

```json
201 {"csrf_token":"...","role":"client","username":"alice","id":7,
     "client_id":31,"private_key":"...","peer_expires_at":"YYYY-MM-DD HH:MM:SS"}
```

The account's first device therefore exists immediately; the private key is
returned only in this response.

### `POST /api/client-auth/login`
Body: `{"username":"alice","password":"secret","remember":false}`. Exempt
from CSRF.

```json
200 {"csrf_token":"base64-token","role":"client","username":"alice","id":7}
```

MFA-enabled accounts receive `{"mfa_required":true,"mfa_token":"..."}`; finish
at `/api/client-auth/mfa/confirm` with `{mfa_token, code, remember}`.
Client accounts are locked after repeated failures and return **401** with an
"Account is locked" error while locked; disabled accounts also return **401**
("Account is disabled").

### `POST /api/client-auth/logout`
Destroys the client session. Requires client session + CSRF.

### `GET /api/client-auth/me`
```json
200 {"role":"client","username":"alice","id":7}
```

### `POST /api/client-auth/change-password`
Body: `{"current_password":"old","new_password":"new"}`. Requires client
session + CSRF and enforces password complexity. Returns
`200 {"success":true,"message":"Password updated"}`; active sessions are not
revoked automatically.

### Client MFA management

| Method | Endpoint | Body |
|---|---|---|
| GET | `/api/client-auth/mfa/status` | — |
| POST | `/api/client-auth/mfa/enroll` | `{"password":"..."}` |
| POST | `/api/client-auth/mfa/verify` | `{"token":"123456"}` |
| POST | `/api/client-auth/mfa/disable` | `{"password":"..."}` |

These require a client session; writes require CSRF.

## Health and settings (admin)

| Method | Endpoint | Notes |
|--------|----------|-------|
| GET | `/api/health` | `{"status":"ok","service":"wg-web-api","version":"1.1.0"}`; no auth required |
| GET | `/api/wg/status` | Primary WireGuard interface status |
| GET | `/api/settings` | All settings object |
| PUT | `/api/settings` | Body: any subset of settings fields |
| POST | `/api/settings/regenerate-keys` | Regenerates server keypair; CSRF required |
| GET | `/api/settings/setup-complete` | `{"complete":false}` |
| POST | `/api/settings/setup-complete` | Body `{"complete":true}` marks onboarding done |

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
  "persistent_keepalive_default": "25",
  "registration_enabled": "true"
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
| POST | `/api/clients/:id/extend` | Re-enable and set auto-expiry 48h out, or `{"clear_auto":true}` |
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
`expires_at`, `auto_expire_at`, `last_handshake`, `rx_bytes`, `tx_bytes`,
`created_at`, `updated_at`.

`POST`/`PUT /api/clients` additionally accept `interface_id`, `expires_at`
(ISO/`YYYY-MM-DD HH:MM:SS`, or null) and `route_overrides` (JSON object string
with `address`, `dns`, `allowed_ips`, `mtu` or `table`). IP addresses are
allocated from the selected interface's pool. `auto_expire_at` is managed by
self-registration and the extend endpoint, not set directly.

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
60 seconds and an alert of kind `peer_expired` is created. Peers created by
self-registration expire via `auto_expire_at` and are re-enabled by
`POST /api/clients/:id/extend` (48 hours) or cleared with
`{"clear_auto":true}`. Alerts also cover `handshake_stale`, `interface_down`
and `keys_regenerated`. Metrics older than 7 days and audit rows older than
90 days are pruned by the monitoring loop.

## Client self-service (client role only)

A client account can only read its **own** devices. It cannot enable, disable,
delete, extend, or change owner of any peer. Admin sessions are rejected with
**403**; another client's peer returns **404**.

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

The shared config drawer (`web/components/config-drawer.js`) builds QR URLs
directly from the active API scope: `/api/clients/<id>/qr` for admin views and
`/api/client/clients/<id>/qr` for the client portal. The same drawer handles
config text and the BYOK template.

## UI endpoints

All admin endpoints below require an admin session; writes require the CSRF
header. Auth endpoints (`/api/auth/*`, `/api/client-auth/*`) are CSRF-exempt
where noted above.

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

List entries include `id`, `username`, `display_name`, `enabled`,
`failed_attempts`, `locked`, `locked_until`, `last_login_at`, `peer_count` and
`enabled_peers`.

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

`GET /api/public-config` —
`{"registration_enabled":true,"version":"1.1.0"}` for the login pages. Contains
no secrets.

### Changed endpoints

* `GET /api/settings` includes `registration_enabled`; `PUT /api/settings`
  accepts it.
* `POST /api/client-auth/register` returns `403` when registration is disabled
  and now creates a client session plus an auto-expiring peer.
* Client login checks `client_users.enabled`, records `last_login_at`, and keeps
  the existing lockout behavior. Disabling an account or resetting its password
  revokes its sessions.

### Audit logging

A generic hook records authenticated `POST`/`PUT`/`DELETE` requests (actor,
method+path, status, remote address) except `/api/auth/*` and
`/api/client-auth/*`. Auth handlers add explicit entries for login success and
failure, logout, registration, password change and MFA enable/disable. Entries
older than 90 days are pruned by the monitoring loop. Passwords, tokens,
private keys and preshared keys are never logged.
