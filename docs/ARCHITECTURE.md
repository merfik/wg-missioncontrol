# Web UI Architecture Diagrams

This document visualizes how the deployed web UI (bundle 1.2.0) works.
Each diagram has a one-line legend and a pointer to the source file(s).

## 1. Deployment topology (ASCII)
```
Browser (HTTPS :443)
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
   └─ sudo -n /opt/wg-web/bin/wg-web-helper  (validated: stats/status/sync/up/down)
                        ▼
                wg / wg-quick (root only here)
```
**Legend**: HTTPS terminates at Nginx, which serves static assets and proxies `/api/` to the API over a Unix socket. The API runs unprivileged, talks to MariaDB over the MariaDB Unix socket, and invokes the sudo-helper only for privileged WireGuard operations.

**See**: `nginx/wg-web-tls`, `systemd/wg-web-api.service`, `sudoers/wg-web`.

---

## 2. Module dependency graph
```mermaid
graph LR
  HTML[admin/index.html] --> TI[core/theme-init.js]
  HTML --> CSS[css/tokens.css + css/shell.css]
  HTML --> APP[core/app.js]
  APP --> MANIFEST[manifest.js]
  MANIFEST --> VIEWS[views/id/index.js]
  MANIFEST --> VIEWHELP[core/view.js]
  APP --> API[core/api.js]
  APP --> ROUTER[core/router.js]
  APP --> POLLER[core/poller.js]
  VIEWS --> API
  VIEWS --> POLLER
  VIEWS --> VIEWHELP
  VIEWS --> UTIL[util.js]
  VIEWS --> COMP[components/*]
  COMP --> UTIL
  API --> UTIL
  LOGIN[login.html] --> LJ[core/login.js] --> API
  ADMINLOGIN[admin/login.html] --> AJ[core/admin-login.js] --> API
  PUBLIC[index.html] --> CJ[core/client.js] --> API
  CJ --> POLLER
  CJ --> COMP
```
**Legend**: `admin/index.html` loads the theme synchronously, then `tokens.css` and `shell.css`, then `core/app.js` as an ES module. The admin router is mounted with `base: '/admin'`, so view declarations stay `/peers`, `/setup`, etc. while browser URLs are `/admin/peers`. `manifest.js` is the single edit point for views; it imports each self-contained `views/<id>/index.js` module and exports `VIEWS` plus generated routes. `core/app.js` wires the shell, builds navigation from the manifest, and drives the view lifecycle. The public `index.html` is the client portal and talks to the `/api/client/*` endpoints.

**See**: `web/admin/index.html`, `web/index.html`, `web/login.html`, `web/admin/login.html`, `web/manifest.js`, `web/core/*`, `web/views/*`.

The backend mirrors this plugin shape: `src/core/router.{hpp,cpp}` exposes
`Router::instance().add(method, pattern, AuthRole, HandlerFn)` plus the
`REGISTER_ROUTES(...)` macro. Each `src/routes/*.cpp` file self-registers its
endpoints at startup; `CMakeLists.txt` auto-discovers new route files via
`file(GLOB_RECURSE APP_SOURCES CONFIGURE_DEPENDS ...)`. Middleware resolves
`wg_session`, applies the role check, validates `X-CSRF-Token` (HTTP 419 on
mismatch), and only then calls the handler.

---

## 3. Request lifecycle — load `/peers` then disable a peer
```mermaid
sequenceDiagram
  participant B as Browser
  participant N as Nginx
  participant A as wg-web-api
  participant D as MariaDB
  B->>N: GET /peers (deep link)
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
  B->>B: buildTable() render + poller.subscribe(15s)
  Note over B: user clicks Disable
  B->>N: POST /api/clients/5/disable (X-CSRF-Token)
  N->>A: proxy
  A->>A: validate session + CSRF
  A->>D: UPDATE clients SET enabled=0
  A->>D: INSERT audit_log
  A-->>B: 200 {success:true}
  B->>B: toast + reload table
```
**Legend**: The SPA shell loads once; the router guards with `/api/auth/me`; views fetch their data via `api.js` (which handles CSRF/cookies); writes go through the same path with `X-CSRF-Token`, the generic audit hook logs the write, and the UI re-renders.

**See**: `web/core/app.js`, `web/core/router.js`, `web/core/api.js`, `web/core/poller.js`, `web/views/peers/index.js`, `src/routes/clients.cpp`, `src/core/router.cpp`.

---

## 4. Auth + CSRF flow
```mermaid
flowchart TD
  S[Page load] --> G{GET /api/auth/me}
  G -- 200 --> OK[Render requested view]
  G -- 401 --> L[Redirect /admin/login.html]
  L --> F[POST /api/auth/login password]
  F -- 200 + Set-Cookie wg_session HttpOnly, wg_csrf --> R[location.assign '/admin/']
  F -- 401 --> E[Show 'Invalid credentials']
  F -- 429 --> E2[Show 'Too many login attempts']
  R --> G
  OK --> W{Write? POST/PUT/DELETE}
  W -- no GET --> API[fetch]
  W -- yes --> C[Add X-CSRF-Token from wg_csrf] --> API
  API -- 419 --> RF[refresh CSRF, retry once]
  API -- 401 --> L
  API -- ok --> DONE[Render result]
```
**Legend**: The admin shell guards every navigation with `/api/auth/me`. A 401 bounces to `/admin/login.html`. The client portal uses `/api/client-auth/me` and bounces to `/login.html`. Both login endpoints set the same two cookies: `wg_session` (HttpOnly, session token) and `wg_csrf` (readable, for `X-CSRF-Token`). Because the cookie name is shared, one browser holds one active role at a time. Writes include the CSRF token; a 419 triggers a one-time CSRF refresh + retry. Any 401 sends the user back to the relevant login page.

**See**: `web/core/app.js` (admin guard), `web/core/client.js` (client guard), `web/core/login.js`, `web/core/admin-login.js`, `web/core/api.js`, `src/routes/auth.cpp`, `src/core/router.cpp` (audit hook).

---

## 5. Router → view map
Browser paths are prefixed with `/admin`; the table shows the internal router
pattern.

| Browser path | View file | Polling |
|---|---|---|
| `/admin/`, `/admin/overview` | `views/overview/index.js` | traffic 5s, overview/audit 15–30s |
| `/admin/traffic` | `views/traffic/index.js` | live 5s, chart 30s |
| `/admin/peers` | `views/peers/index.js` | 15s |
| `/admin/peers/:id` | `views/peer-detail/index.js` | metrics 15s |
| `/admin/interfaces` | `views/interfaces/index.js` | 15s |
| `/admin/access` | `views/access/index.js` | 30s |
| `/admin/activity` | `views/activity/index.js` | 30s |
| `/admin/settings` | `views/settings/index.js` | none |
| `/admin/setup` | `views/setup/index.js` | none |

The public entry points have no SPA routes: `/` is the client portal and
`/login.html` is the client sign-in page.

**See**: `web/manifest.js`, `web/core/view.js`, `web/core/app.js`, `web/views/*/index.js`.

---

## 6. Polling / state model
```mermaid
flowchart TD
  T[1s tick] --> H{document.hidden?}
  H -- yes --> SKIP[skip]
  H -- no --> DUE{poller due?}
  DUE -- no --> T
  DUE -- yes --> RUN[poller.run key, callback]
  RUN --> DEDUP{same key in flight?}
  DEDUP -- yes --> REUSE[reuse promise]
  DEDUP -- no --> FETCH[fetch + re-render]
  NAV[route change] --> CLEAR[poller.clear(): remove subscribers, timers, inflight]
  VIS[visibilitychange visible] --> START[poller.resume(): start 1s timer]
```
**Legend**: A single 1-second timer checks subscriber due dates, skipping when the tab is hidden. `poller.subscribe(key, callback, intervalMs)` runs immediately, then on its interval, and returns an unsubscribe function. Failed endpoints get exponential backoff. Navigation unmounts the old view and clears all subscribers and in-flight promises.

**See**: `web/core/poller.js`, `web/views/*/index.js` (subscribe calls), `web/core/app.js` (unmount/clear).

---

*Generated as part of the bundle 1.2.0 docs.*