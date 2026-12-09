# @local/dsh-port-forward

Auth-gated, on-demand HTTP/WebSocket reverse proxy and right-sidebar web preview for DeepSeek Harness (DSH) Web UI.

## How It Works

1. **Zero ports exposed by default**: Starts with an empty allowlist. Unauthenticated requests are rejected with `401` via DSH's native `ctx.connection.admit(req)` (signed session cookie + `trustedHosts` + `Origin`), and unauthorized ports return `403`.
2. **Click to forward & preview in right sidebar**: Clicking any `http://127.0.0.1:<port>/...`, `http://localhost:<port>/...`, or `http://0.0.0.0:<port>/...` link in chat automatically authorizes that port (`POST /api/local/dsh-port-forward/authorize`) and opens the proxied page (`/preview/<port>/...`) directly in the right sidebar.
3. **Auto-revoke on close**: Closing the right-sidebar preview tab automatically revokes the port (`POST /api/local/dsh-port-forward/revoke`) once no open preview tabs reference it.
4. **HTTP + WebSocket + SPA support**: Streams HTTP bodies/SSE, proxies WebSocket upgrades via `/preview/__ws`, rewrites redirects/cookies/root-absolute HTML attributes, and injects a lightweight runtime shim for `fetch`, `XHR`, `WebSocket`, `EventSource`, and `history`.
