import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const name = 'dsh-sidechat';

const REGISTRY_PATH = join(homedir(), '.dsh', 'sidechat-registry.json');
const API_PREFIX = '/api/local/dsh-sidechat';
const MAX_BODY_BYTES = 128 * 1024;

const SIDECHAT_SYSTEM_POLICY = [
  '<sidechat_mode>',
  'You are currently in a **Side Chat (Read-Only)** session branched from the user\'s main conversation.',
  '- You already have the prior context of the main conversation as background knowledge, even though the side chat UI starts clean for the user.',
  '- **STRICT READ-ONLY POLICY**: You are ONLY allowed to perform read-only operations (reading files, searching code, inspecting state, explaining concepts, analyzing bugs, and discussing proposals).',
  '- You MUST NOT modify, create, or delete any files, run mutating shell commands, install packages, alter git state, or cause any side effects on disk or external systems.',
  '- If the user asks for changes or actions that require write operations, explain the recommended changes clearly so the user can reflow your conclusion back to the main conversation to execute them.',
  '</sidechat_mode>',
].join('\n');

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw new Error('PAYLOAD_TOO_LARGE');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

class SideChatRegistry {
  constructor(filePath) {
    this.filePath = filePath;
    this.sessions = new Map();
    this.loaded = false;
    this.writeChain = Promise.resolve();
  }

  async load() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = await readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      const map = parsed && typeof parsed === 'object' && parsed.sessions && typeof parsed.sessions === 'object'
        ? parsed.sessions
        : {};
      for (const [childId, rec] of Object.entries(map)) {
        if (!rec || typeof rec !== 'object') continue;
        if (typeof rec.parentSessionId !== 'string' || !rec.parentSessionId) continue;
        this.sessions.set(childId, {
          childId,
          parentSessionId: rec.parentSessionId,
          createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : Date.now(),
          ...(typeof rec.topic === 'string' && rec.topic ? { topic: rec.topic } : {}),
          ...(typeof rec.boundarySeq === 'number' ? { boundarySeq: rec.boundarySeq } : {}),
        });
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        console.warn('[dsh-sidechat] failed to load registry:', error);
      }
    }
  }

  persist() {
    const payload = JSON.stringify(
      {
        version: 1,
        sessions: Object.fromEntries(this.sessions.entries()),
      },
      null,
      2
    );
    this.writeChain = this.writeChain
      .then(async () => {
        await mkdir(dirname(this.filePath), { recursive: true });
        const tmp = `${this.filePath}.tmp.${process.pid}.${Date.now()}`;
        await writeFile(tmp, payload, 'utf8');
        await rename(tmp, this.filePath);
      })
      .catch((error) => {
        console.warn('[dsh-sidechat] failed to persist registry:', error);
      });
    return this.writeChain;
  }

  snapshot() {
    return Object.fromEntries(this.sessions.entries());
  }

  has(childId) {
    return this.sessions.has(childId);
  }

  get(childId) {
    return this.sessions.get(childId);
  }

  async register(record) {
    await this.load();
    const existing = this.sessions.get(record.childId);
    const next = {
      childId: record.childId,
      parentSessionId: record.parentSessionId,
      createdAt: existing?.createdAt ?? record.createdAt ?? Date.now(),
      ...(typeof record.topic === 'string' && record.topic
        ? { topic: record.topic }
        : existing?.topic
          ? { topic: existing.topic }
          : {}),
      ...(typeof record.boundarySeq === 'number'
        ? { boundarySeq: record.boundarySeq }
        : typeof existing?.boundarySeq === 'number'
          ? { boundarySeq: existing.boundarySeq }
          : {}),
    };
    this.sessions.set(record.childId, next);
    await this.persist();
    return next;
  }

  async update(childId, patch) {
    await this.load();
    const existing = this.sessions.get(childId);
    if (!existing) return undefined;
    const next = {
      ...existing,
      ...(typeof patch.topic === 'string' && patch.topic ? { topic: patch.topic } : {}),
      ...(typeof patch.boundarySeq === 'number' ? { boundarySeq: patch.boundarySeq } : {}),
    };
    this.sessions.set(childId, next);
    await this.persist();
    return next;
  }

  async remove(childId) {
    await this.load();
    const existed = this.sessions.delete(childId);
    if (existed) await this.persist();
    return existed;
  }

  childrenOf(parentSessionId) {
    const result = [];
    for (const rec of this.sessions.values()) {
      if (rec.parentSessionId === parentSessionId) result.push(rec);
    }
    return result;
  }
}

async function purgeSessionDataFallback(ctx, sessionId) {
  // 1. Flush & detach live session if present
  const sessions = ctx.get('sessions');
  const live = sessions?.get?.(sessionId);
  if (live !== undefined) {
    try {
      await sessions.flush?.(live);
    } catch {}
    try {
      const entry = sessions.liveEntryFor?.(live);
      if (entry) sessions.detachEntered?.(entry);
    } catch {}
  }

  // 2. Delete projection cache row
  try {
    const projCache = ctx.get('sessionProjectionCache');
    await projCache?.requireTable?.()?.delete?.(sessionId);
  } catch {}

  // 3. Remove persisted JSONL transcript directory / artifact
  try {
    const persistence = ctx.get('sessionPersistence');
    if (persistence && typeof persistence.stat === 'function') {
      const info = await persistence.stat(sessionId).catch(() => undefined);
      const locPath = info?.location?.path;
      if (typeof locPath === 'string' && locPath) {
        const parentDir = dirname(locPath);
        // JSONL backend stores each session under ~/.dsh/sessions/<sessionId>/...
        if (parentDir.endsWith(sessionId)) {
          await rm(parentDir, { recursive: true, force: true }).catch(() => {});
        } else {
          await rm(locPath, { force: true }).catch(() => {});
        }
      }
    }
  } catch {}

  // 4. Detach from workspaces if possible
  try {
    const wsReg = ctx.get('workspaceRegistry');
    if (wsReg && typeof wsReg.list === 'function') {
      for (const ws of wsReg.list()) {
        if (Array.isArray(ws.sessionIds) && ws.sessionIds.includes(sessionId)) {
          await ws.detachSession?.(sessionId).catch?.(() => {});
        }
      }
    }
  } catch {}

  // 5. Broadcast session removal to all connected clients
  try {
    ctx.emit?.('api-session/removed', sessionId);
  } catch {}
}

export function apply(ctx) {
  const registry = new SideChatRegistry(REGISTRY_PATH);
  const deleting = new Set();

  async function deleteSideSession(childId) {
    await registry.load();
    if (!childId || typeof childId !== 'string') {
      return { ok: false, status: 400, error: 'childId is required' };
    }
    // Safety guard: only delete sessions explicitly registered as side sessions
    if (!registry.has(childId)) {
      return { ok: true, deleted: false, skipped: true, reason: 'not-a-side-session' };
    }
    if (deleting.has(childId)) {
      return { ok: true, deleted: true, inProgress: true };
    }
    deleting.add(childId);
    try {
      // Cancel any running agent on this side session first
      try {
        const agent = ctx.get('agents')?.get?.(childId);
        if (agent) {
          await agent.cancel?.().catch?.(() => {});
          agent.abort?.();
        }
      } catch {}

      // Remove from sidechat registry first so clients immediately stop seeing it
      await registry.remove(childId);

      // Primary path: use workspaceRegistry.deleteSession (provided by archive-manager / host)
      const wsReg = ctx.get('workspaceRegistry');
      let deletedByHost = false;
      if (wsReg && typeof wsReg.deleteSession === 'function') {
        try {
          await wsReg.deleteSession(childId);
          deletedByHost = true;
        } catch (error) {
          console.warn(`[dsh-sidechat] workspaceRegistry.deleteSession("${childId}") failed, falling back:`, error);
        }
      }

      if (!deletedByHost) {
        await purgeSessionDataFallback(ctx, childId);
      }

      // Double-check if transcript directory still lingers on disk and remove if empty/leftover
      try {
        const persistence = ctx.get('sessionPersistence');
        if (persistence && typeof persistence.stat === 'function') {
          const remaining = await persistence.stat(childId).catch(() => undefined);
          if (remaining) {
            await purgeSessionDataFallback(ctx, childId);
          }
        }
      } catch {}

      console.log(`[dsh-sidechat] purged side session "${childId}"`);
      return { ok: true, deleted: true, childId };
    } finally {
      deleting.delete(childId);
    }
  }

  async function pruneStaleRecords() {
    await registry.load();
    const persistence = ctx.get('sessionPersistence');
    const agents = ctx.get('agents');
    if (!persistence || typeof persistence.stat !== 'function') return;
    let changed = false;
    for (const childId of [...registry.sessions.keys()]) {
      const live = agents?.get?.(childId);
      if (live !== undefined) continue;
      const persisted = await persistence.stat(childId).catch(() => undefined);
      if (persisted === undefined) {
        registry.sessions.delete(childId);
        changed = true;
      }
    }
    if (changed) await registry.persist();
  }

  function applyDefaultReadOnlyPreset(childId) {
    try {
      const permissionPresets = ctx.get('permissionPresets');
      const approval = ctx.get('approval');
      const agent = ctx.get('agents')?.get?.(childId);
      if (
        !permissionPresets ||
        typeof permissionPresets.apply !== 'function' ||
        !agent?.session
      ) {
        return false;
      }
      const names = permissionPresets.names;
      if (!Array.isArray(names) || !names.includes('read-only')) return false;
      if (typeof permissionPresets.current === 'function' && permissionPresets.current(agent.session) === 'read-only') {
        return true;
      }
      permissionPresets.apply(agent.session, 'read-only', (policy) => {
        approval?.setPolicy?.(agent, policy);
      });
      console.log(`[dsh-sidechat] set default "read-only" permission preset for "${childId}"`);
      return true;
    } catch (error) {
      console.warn(`[dsh-sidechat] failed to set read-only preset for "${childId}":`, error);
      return false;
    }
  }

  // Cascade delete side sessions when their parent session is deleted
  ctx.on?.('api-session/removed', (removedSessionId) => {
    if (typeof removedSessionId !== 'string' || !removedSessionId) return;
    void (async () => {
      await registry.load();
      const children = registry.childrenOf(removedSessionId);
      for (const child of children) {
        await deleteSideSession(child.childId).catch(() => {});
      }
    })();
  });

  // Initial load & prune
  void pruneStaleRecords().catch(() => {});

  // Register HTTP API routes dynamically when webServer is available
  const injectDyn = ctx.inject;
  if (typeof injectDyn !== 'function') {
    console.warn('[dsh-sidechat] ctx.inject unavailable; HTTP API not registered');
    return;
  }

  // Register read-only sidechat system prompt policy for all registered side sessions
  injectDyn.call(ctx, ['systemPrompt'], (injected) => {
    const systemPrompt = injected.get('systemPrompt');
    if (!systemPrompt || typeof systemPrompt.section !== 'function') return;
    const order = typeof systemPrompt.getSectionOrder === 'function'
      ? systemPrompt.getSectionOrder('PLAN_POLICY')
      : 50;
    console.log('[dsh-sidechat] registered read-only sidechat systemPrompt policy');
    return systemPrompt.section({
      name: 'sidechat:readonly-policy',
      order,
      text: (context) => {
        const sessionId = context?.agent?.session?.header?.id ?? context?.agent?.id;
        if (typeof sessionId !== 'string' || !sessionId) return '';
        return registry.has(sessionId) ? SIDECHAT_SYSTEM_POLICY : '';
      },
    });
  });

  injectDyn.call(ctx, ['webServer'], (injected) => {
    const webServer = injected.get('webServer');
    if (!webServer || typeof webServer.register !== 'function') return;

    console.log(`[dsh-sidechat] server routes registered under ${API_PREFIX}`);
    return webServer.register({
      kind: 'prefix',
      path: API_PREFIX,
      handler: async (req, res) => {
        res.setHeader('x-dsh-sidechat-version', '1.0.6');
        // Security fence: enforce host trusted-origin / auth check when available
        const connection = ctx.get('connection');
        if (connection && typeof connection.requestRejection === 'function') {
          const rejection = connection.requestRejection(req);
          if (rejection !== undefined) {
            res.writeHead(rejection);
            res.end();
            return;
          }
        }

        const urlPath = (req.url || '').split('?')[0];
        const subPath = urlPath.startsWith(API_PREFIX) ? urlPath.slice(API_PREFIX.length) : urlPath;

        if (req.method === 'GET' && (subPath === '/list' || subPath === '/list/')) {
          await registry.load();
          sendJson(res, 200, { ok: true, sessions: registry.snapshot() });
          return;
        }

        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
          return;
        }

        let body;
        try {
          body = await readJsonBody(req);
        } catch (error) {
          sendJson(res, error?.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, {
            ok: false,
            error: 'bad-request',
          });
          return;
        }

        if (subPath === '/register') {
          const childId = typeof body?.childId === 'string' ? body.childId.trim() : '';
          const parentSessionId = typeof body?.parentSessionId === 'string' ? body.parentSessionId.trim() : '';
          if (!childId || !parentSessionId) {
            sendJson(res, 400, { ok: false, error: 'childId and parentSessionId are required' });
            return;
          }
          const record = await registry.register({
            childId,
            parentSessionId,
            topic: typeof body.topic === 'string' ? body.topic : undefined,
            boundarySeq: typeof body.boundarySeq === 'number' ? body.boundarySeq : undefined,
          });
          applyDefaultReadOnlyPreset(childId);
          sendJson(res, 200, { ok: true, record, sessions: registry.snapshot() });
          return;
        }

        if (subPath === '/update') {
          const childId = typeof body?.childId === 'string' ? body.childId.trim() : '';
          if (!childId) {
            sendJson(res, 400, { ok: false, error: 'childId is required' });
            return;
          }
          const record = await registry.update(childId, {
            topic: typeof body.topic === 'string' ? body.topic : undefined,
            boundarySeq: typeof body.boundarySeq === 'number' ? body.boundarySeq : undefined,
          });
          sendJson(res, 200, { ok: true, record: record ?? null });
          return;
        }

        if (subPath === '/delete') {
          const childId = typeof body?.childId === 'string' ? body.childId.trim() : '';
          const result = await deleteSideSession(childId);
          sendJson(res, result.status ?? 200, result);
          return;
        }

        sendJson(res, 404, { ok: false, error: 'not-found' });
      },
    });
  });
}
