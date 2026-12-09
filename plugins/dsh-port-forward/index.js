import {
  PREVIEW_PREFIX,
  WS_UPGRADE_PATH,
  handleHttpProxy,
  handleWsUpgrade,
  parsePreviewRequest,
} from './src/proxy.js';

export const name = 'dsh-port-forward';
export const inject = ['webServer', 'connection'];

const API_PREFIX = '/api/local/dsh-port-forward';
const MAX_BODY_BYTES = 16 * 1024;

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': String(Buffer.byteLength(body)),
  });
  res.end(body);
}

function sendForbiddenPage(res, title, detail) {
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;background:#111;color:#eee;padding:40px;line-height:1.6}
.card{max-width:540px;margin:0 auto;background:#1a1a1a;border:1px solid #333;border-radius:10px;padding:24px}
h1{font-size:17px;margin:0 0 10px}p{color:#aaa;margin:0;font-size:14px}code{background:#262626;padding:2px 6px;border-radius:4px;color:#93c5fd}</style>
</head><body><div class="card"><h1>${title}</h1><p>${detail}</p></div></body></html>`;
  const buf = Buffer.from(html, 'utf8');
  res.writeHead(403, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': String(buf.length),
    'cache-control': 'no-store',
  });
  res.end(buf);
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) throw new Error('PAYLOAD_TOO_LARGE');
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  return JSON.parse(text);
}

function isValidTargetPort(port, selfPort) {
  if (!Number.isInteger(port)) return false;
  if (port < 1024 || port > 65535) return false;
  if (Number.isInteger(selfPort) && port === selfPort) return false;
  return true;
}

export function apply(ctx) {
  try {
    start(ctx);
  } catch (error) {
    console.error('[dsh-port-forward] failed to activate:', error);
  }
}

function start(ctx) {
  // Explicit opt-in allowlist: starts empty, zero ports exposed by default.
  const authorizedPorts = new Map();

  const getSelfPort = () => {
    try {
      return ctx.webServer?.port;
    } catch {
      return undefined;
    }
  };

  const isHttps = () => {
    try {
      return ctx.webServer?.protocol === 'https:';
    } catch {
      return false;
    }
  };

  /**
   * Enforce DSH native browser authentication (signed cookie + trustedHosts + Origin).
   */
  const admitHttp = (req, res, asJson = false) => {
    const admission = ctx.connection.admit(req);
    if ('rejection' in admission) {
      const code = admission.rejection;
      if (asJson) {
        sendJson(res, code, { ok: false, error: code === 401 ? 'unauthorized' : 'forbidden' });
      } else {
        res.writeHead(code, {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
        });
        res.end(code === 401 ? 'dsh web authentication required\n' : 'forbidden\n');
      }
      return false;
    }
    return true;
  };

  ctx.effect(() => {
    const disposers = [];

    // 1. State API: list only currently authorized ports
    disposers.push(
      ctx.webServer.register({
        kind: 'exact',
        path: `${API_PREFIX}/state`,
        handler: (req, res) => {
          if (req.method !== 'GET') {
            sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
            return;
          }
          if (!admitHttp(req, res, true)) return;
          sendJson(res, 200, {
            ok: true,
            selfPort: getSelfPort() ?? null,
            previewPrefix: PREVIEW_PREFIX,
            ports: Array.from(authorizedPorts.values()),
          });
        },
      })
    );

    // 2. Authorize one port on demand
    disposers.push(
      ctx.webServer.register({
        kind: 'exact',
        path: `${API_PREFIX}/authorize`,
        handler: async (req, res) => {
          if (req.method !== 'POST') {
            sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
            return;
          }
          if (!admitHttp(req, res, true)) return;
          try {
            const body = await readJsonBody(req);
            const port = Number(body?.port);
            const selfPort = getSelfPort();
            if (!isValidTargetPort(port, selfPort)) {
              sendJson(res, 400, { ok: false, error: 'invalid-port' });
              return;
            }
            const existing = authorizedPorts.get(port);
            const record = {
              port,
              url: typeof body?.url === 'string' ? body.url : existing?.url ?? '',
              addedAt: existing?.addedAt ?? Date.now(),
              lastUsedAt: Date.now(),
            };
            authorizedPorts.set(port, record);
            sendJson(res, 200, {
              ok: true,
              port,
              previewPrefix: `${PREVIEW_PREFIX}/${port}`,
            });
          } catch (err) {
            sendJson(res, 400, {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        },
      })
    );

    // 3. Revoke one port when preview tab is closed or stopped
    disposers.push(
      ctx.webServer.register({
        kind: 'exact',
        path: `${API_PREFIX}/revoke`,
        handler: async (req, res) => {
          if (req.method !== 'POST') {
            sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
            return;
          }
          if (!admitHttp(req, res, true)) return;
          try {
            const body = await readJsonBody(req);
            const port = Number(body?.port);
            if (Number.isInteger(port)) {
              authorizedPorts.delete(port);
            }
            sendJson(res, 200, { ok: true, port });
          } catch (err) {
            sendJson(res, 400, {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        },
      })
    );

    // 4. HTTP reverse proxy: /preview/<port>/... (auth + allowlist required)
    disposers.push(
      ctx.webServer.register({
        kind: 'prefix',
        path: PREVIEW_PREFIX,
        handler: async (req, res) => {
          if (!admitHttp(req, res, false)) return;
          const parsed = parsePreviewRequest(req.url);
          if (!parsed || !authorizedPorts.has(parsed.port)) {
            sendForbiddenPage(
              res,
              '该端口尚未开启转发',
              parsed
                ? `端口 <code>${parsed.port}</code> 未在转发白名单中。请在聊天中点击该链接以自动开启转发。`
                : '无效的预览地址。'
            );
            return;
          }
          await handleHttpProxy(req, res, {
            selfPort: getSelfPort(),
            isHttps: isHttps(),
          });
        },
      })
    );

    // 5. WebSocket reverse proxy: /preview/__ws?port=<port>&path=<path> (auth + allowlist required)
    disposers.push(
      ctx.webServer.registerUpgrade({
        path: WS_UPGRADE_PATH,
        handler: (req, socket, head) => {
          const admission = ctx.connection.admit(req);
          if ('rejection' in admission) {
            const status = admission.rejection === 401 ? '401 Unauthorized' : '403 Forbidden';
            socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
            socket.destroy();
            return;
          }
          let targetPort = NaN;
          try {
            const parsed = new URL(req.url || '/', 'http://127.0.0.1');
            targetPort = Number(parsed.searchParams.get('port'));
          } catch {}
          if (!authorizedPorts.has(targetPort)) {
            socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
            socket.destroy();
            return;
          }
          handleWsUpgrade(req, socket, head, {
            selfPort: getSelfPort(),
          });
        },
      })
    );

    console.info('[dsh-port-forward] active (auth-gated on-demand allowlist proxy)');

    return () => {
      authorizedPorts.clear();
      for (const dispose of disposers.reverse()) {
        try {
          dispose();
        } catch {}
      }
    };
  }, 'dsh-port-forward: auth-gated allowlist proxy');
}
