# Web UI Architecture Diagrams

This document visualizes how the deployed web UI (bundle 1.2.0, API 1.1.0)
works. Each diagram has a one-line legend and a pointer to the source file(s).

## 1. Deployment topology (ASCII)
```
Browser (HTTP :80, or HTTPS :443 with TLS)
   │
   ▼
Nginx ── static ──▶ /var/www/html/wg-web
   │                 public: / (index.html), /login.html
   │                 admin:  /admin/ (index.html), /admin/login.html
   │ proxy_pass http://unix:/run/wg-web/wg-web.sock
   ▼
wg-web-api (C++20, user wg-web, zero capabilities)
   │ unix socket /run/mysqld/mysqld.sock (unix_socket auth)
   ▼
MariaDB (wg_web)
   ▲
   └─ sudo -n /opt/wg-web/bin/wg-web-helper  (validated: stats/status/sync/down)
                        ▼
                wg / wg-quick (root only here)
```
**Legend**: Nginx terminates HTTP/HTTPS, serves static assets, and proxies `/api/` to the API over a Unix socket. The API runs unprivileged, talks to MariaDB over the MariaDB Unix socket, and invokes the sudo-helper only for privileged WireGuard operations.

**See**: `nginx/wg-web`, `nginx/wg-web-tls`, `systemd/wg-web-api.service`, `sudoers/wg-web`.

---

## 2. Module dependency graph
```mermaid
graph LR
  ADMIN[admin/index.html] --> THEME[core/theme-init.js]
  ADMIN --> CSS[css/tokens.css + base.css + components.css + shell.css]
  ADMIN --> APP[core/app.js]
  APP --> MANIFEST[manifest.js]
  APP --> API[core/api.js]
  APP --> ROUTER[core/router.js]
  APP --> POLLER[core/poller.js]
  APP --> STORE[core/store.js]
  APP --> DOM[core/dom.js]
  APP --> COMP[components/*]
  MANIFEST --> VIEWS[views/id/index.js]
  MANIFEST --> VIEWHELP[core/view.js]
  VIEWS --> API
  VIEWS --> POLLER
  VIEWS --> VIEWHELP
  VIEWS --> DOM
  VIEWS --> FMT[core/format.js]
  VIEWS --> COMP
  COMP --> DOM
  COMP --> FMT
  COMP --> API
  PUBLIC[index.html] --> CLIENT[core/client.js] --> PORTAL[core/portal.js]
  PORTAL --> API
  PORTAL --> POLLER
  PORTAL --> DOM
  PORTAL --> COMP
  LOGIN[login.html] --> LOGINJS[core/login.js] --> AUTHPAGE[core/auth-page.js]
  ADMINLOGIN[admin/login.html] --> ADMINLOGINJS[core/admin-login.js] --> AUTHPAGE
  AUTHPAGE --> API
  AUTHPAGE --> COMP
```
**Legend**: `admin/index.html` loads the theme synchronously, then `tokens.css`, `base.css`, `components.css` and `shell.css`, then `core/app.js` as an ES module. The admin router is mounted with `base: '/admin'`, so view declarations stay `/peers`, `/setup`, etc. while browser URLs are `/admin/peers`. `manifest.js` is the single edit point for views; it imports each self-contained `views/<id>/index.js` module and exports `VIEWS`, `NAV_VIEWS`, `FOOTER_VIEWS` and generated routes. `core/app.js` wires the shell, builds navigation from the manifest, and drives the view lifecycle.

`core/` contains the shared runtime: `dom.js` (escaping + tagged-template rendering), `format.js` (byte/rate/date formatting), `store.js` (reactive app state), `api.js` (`adminApi`/`clientApi` with role-scoped cookies and CSRF), `router.js`, `poller.js` and `view.js` (base class with lifecycle, delegated events and poller cleanup). `components/` holds the table, chart, drawer, form, toast, icon and config-drawer primitives. Views are JS-only modules; there are no per-view CSS files and no `util.js`.

The public `index.html` is the client portal (`core/client.js` is a compatibility entry that loads `core/portal.js`). Both login pages share `core/auth-page.js`; `core/login.js` and `core/admin-login.js` remain as compatibility entry points for `deploy-ui.sh`.

**See**: `web/admin/index.html`, `web/index.html`, `web/login.html`, `web/admin/login.html`, `web/manifest.js`, `web/core/*`, `web/components/*`, `web/views/*`.

The backend mirrors this plugin shape: `src/core/router.{hpp,cpp}` exposes
`Router::instance().add(method, pattern, AuthRole, HandlerFn)` plus the
`REGISTER_ROUTES(...)` macro. Each `src/routes/*.cpp` file self-registers its
endpoints at startup; `CMakeLists.txt` auto-discovers new route files via
`file(GLOB_RECURSE APP_SOURCES CONFIGURE_DEPENDS ...)`. Middleware resolves the
role-specific `wg_session_admin` or `wg_session_client` cookie, applies the role
check, validates `X-CSRF-Token` (HTTP 419 on mismatch), and only then calls the
handler.

---

## 3. Request lifecycle — load `/admin/peers` then disable a peer
```mermaid
sequenceDiagram
  participant B as Browser
  participant N as Nginx
  participant A as wg-web-api
  participant D as MariaDB
  B->>N: GET /admin/peers (deep link)
  N-->>B: admin/index.html (try_files fallback, no-cache)
  B->>B: theme-init.js sets data-theme (dark default)
  B->>N: GET /css/*, /core/app.js, /manifest.js, /assets/logo.svg
  B->>N: GET /api/auth/me
  N->>A: proxy (unix socket)
  A->>D: SELECT session
  A-->>B: 200 {role:admin}
  B->>B: Router matches /peers → Peers view
  B->>N: GET /api/clients
  N->>A: proxy
  A->>D: SELECT clients
  A-->>B: {clients:[…]}
  B->>B: buildTable() render + poller.subscribe('peers', 15s)
  Note over B: user clicks Disable
  B->>N: POST /api/clients/5/disable (X-CSRF-Token)
  N->>A: proxy
  A->>A: validate session + CSRF
  A->>D: UPDATE clients SET enabled=0
  A->>D: INSERT audit_log
  A-->>B: 200 {success:true}
  B->>B: toast + reload table
```
**Legend**: The SPA shell loads once; the router guards with `/api/auth/me`; views fetch their data via `adminApi` (which handles CSRF/cookies); writes go through the same path with `X-CSRF-Token`, the generic audit hook logs the write, and the UI re-renders.

**See**: `web/core/app.js`, `web/core/router.js`, `web/core/api.js`, `web/core/poller.js`, `web/views/peers/index.js`, `src/routes/clients.cpp`, `src/core/router.cpp`.

---

## 4. Auth + CSRF + MFA flow
```mermaid
flowchart TD
  S[Page load] --> G{Role guard}
  G -- admin --> AM[GET /api/auth/me]
  G -- client --> CM[GET /api/client-auth/me]
  AM -- 200 --> OK[Render requested view]
  CM -- 200 --> OK
  AM -- 401 --> AL[Redirect /admin/login.html]
  CM -- 401 --> CL[Redirect /login.html]
  AL --> F[POST /api/auth/login]
  CL --> F2[POST /api/client-auth/login]
  F --> M{mfa_required?}
  F2 --> M
  M -- no --> R[Set role cookies → /admin/ or /]
  M -- yes --> MFA[POST /api/*/mfa/confirm code]
  MFA -- 200 --> R
  MFA -- 401 --> E[Show invalid code]
  F -- 401 --> E2[Show invalid credentials]
  F -- 429 --> E3[Show too-many-attempts]
  OK --> W{Write? POST/PUT/DELETE}
  W -- no GET --> API[fetch]
  W -- yes --> C[Add X-CSRF-Token from wg_csrf_*] --> API
  API -- 419 --> RF[refresh CSRF, retry once]
  API -- 401 --> LOG[redirect to role login]
  API -- ok --> DONE[Render result]
```
**Legend**: The admin shell guards navigation with `/api/auth/me`; the client portal uses `/api/client-auth/me`. A 401 bounces to the matching login page. Login sets role-scoped cookies: `wg_session_admin` + `wg_csrf_admin` or `wg_session_client` + `wg_csrf_client`. Because the namespaces are separate, one browser can hold an admin session and a client session at the same time. Writes include the CSRF token; a 419 triggers a one-time CSRF refresh + retry. TOTP-enabled accounts get a 5-minute `mfa_token` before the session is created, and "remember me" adds `wg_remember` with a 30-day TTL (normal sessions last 8 hours). Client self-registration (`POST /api/client-auth/register`) creates the account, a server-keyed 48-hour peer and a client session together; the response carries the one-time private key.

**See**: `web/core/app.js` (admin guard), `web/core/portal.js` (client guard), `web/core/auth-page.js` (both login pages), `web/core/api.js`, `src/routes/auth.cpp`, `src/core/router.cpp` (audit hook).

---

## 5. Router → view map
Browser paths are prefixed with `/admin`; the table shows the internal router
pattern and active pollers.

| Browser path | View file | Polling |
|---|---|---|
| `/admin/`, `/admin/overview` | `views/overview/index.js` | live traffic 5s, overview 15s, audit 30s |
| `/admin/traffic` | `views/traffic/index.js` | live 5s, range 30s |
| `/admin/peers` | `views/peers/index.js` | 15s |
| `/admin/peers/:id` | `views/peer-detail/index.js` | metrics 15s |
| `/admin/interfaces` | `views/interfaces/index.js` | 15s |
| `/admin/access` | `views/access/index.js` | 30s |
| `/admin/activity` | `views/activity/index.js` | 30s |
| `/admin/settings` | `views/settings/index.js` | none |
| `/admin/setup` | `views/setup/index.js` | none |

The public entry points have no SPA routes: `/` is the client portal
(own-device list polled every 15s) and `/login.html` is the client
sign-in/registration page.

**See**: `web/manifest.js`, `web/core/view.js`, `web/core/app.js`, `web/views/*/index.js`.

---

## 6. Polling / state model
```mermaid
flowchart TD
  T[1s tick] --> H{document.hidden?}
  H -- yes --> SKIP[skip/pause]
  H -- no --> DUE{poller due?}
  DUE -- no --> T
  DUE -- yes --> RUN[poller.run key, callback]
  RUN --> DEDUP{same key in flight?}
  DEDUP -- yes --> REUSE[reuse promise]
  DEDUP -- no --> FETCH[fetch + re-render]
  NAV[route change] --> CLEAR[poller.clear(): remove subscribers, timers, inflight]
  VIS[visibilitychange visible] --> START[poller.resume(): restart tick]
```
**Legend**: A single 1-second timer checks subscriber due dates, pausing when the tab is hidden. `poller.subscribe(key, callback, intervalMs)` runs immediately, then on its interval, and returns an unsubscribe function. The unique key also deduplicates in-flight requests and caches the last value (`poller.get`). Failed endpoints back off exponentially up to 120s. Navigation unmounts the old view and `core/app.js` clears the poller; each view's base class also disposes its subscriptions.

**See**: `web/core/poller.js`, `web/core/view.js`, `web/views/*/index.js`, `web/core/app.js` (unmount/clear), `web/core/portal.js`.

---

*Generated as part of the bundle 1.2.0 docs.*
