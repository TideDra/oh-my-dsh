import z from "@deepseek-ai/schemastery";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, realpath, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";

export const name = "temp-session-workspace";
export const inject = ["connection", "workspaceRegistry", "sessionController"];

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const DEFAULT_EXPIRE_DAYS = 30;
const DEFAULT_CHECK_INTERVAL_MINUTES = 60;
const SCHEDULER_TICK_MAX_MS = 5 * MINUTE_MS;
const MAX_DIR_MTIME_ENTRIES = 5000;

export const Config = z
  .object({
    baseDir: z.string().default(""),
    autoRegisterWorkspace: z.boolean().default(false),
    autoDeleteExpired: z.boolean().default(true).volatile(),
    expireDays: z.number().min(0).max(3650).default(DEFAULT_EXPIRE_DAYS).volatile(),
    expireCheckIntervalMinutes: z
      .number()
      .min(5)
      .max(1440)
      .default(DEFAULT_CHECK_INTERVAL_MINUTES)
      .volatile(),
  })
  .i18n({
    en: {
      baseDir: "Base directory for temporary workspaces (empty uses ~/.dsh/temp-workspaces)",
      autoRegisterWorkspace: "Automatically register each temporary directory as a workspace",
      autoDeleteExpired: "Automatically delete expired temporary sessions and their workspaces",
      expireDays: "Expiration time in days (default: 30; set to 0 to disable auto-deletion)",
      expireCheckIntervalMinutes: "Periodic expiration check interval in minutes (default: 60)",
    },
    zh: {
      baseDir: "临时工作区根目录（留空则使用 ~/.dsh/temp-workspaces）",
      autoRegisterWorkspace: "为每个临时目录自动注册独立工作区",
      autoDeleteExpired: "自动删除过期的临时会话及其工作区目录",
      expireDays: "临时会话过期时间（天），默认 30 天，设为 0 表示不自动过期",
      expireCheckIntervalMinutes: "定期过期检查间隔（分钟），默认 60 分钟",
    },
  });

const CREATE_ENDPOINT = "/api/local/temp-session-workspace/create";
const ABANDON_ENDPOINT = "/api/local/temp-session-workspace/abandon";
const STATUS_ENDPOINT = "/api/local/temp-session-workspace/status";
const CLEANUP_ENDPOINT = "/api/local/temp-session-workspace/cleanup";

function jsonResponse(status, value) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

async function readJsonBody(request) {
  try {
    const raw = await request.text();
    if (!raw.trim()) return {};
    const parsed = JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readConfigValue(refOrValue, fallback) {
  if (refOrValue !== null && typeof refOrValue === "object" && typeof refOrValue.get === "function") {
    const v = refOrValue.get();
    return v === void 0 ? fallback : v;
  }
  return refOrValue === void 0 ? fallback : refOrValue;
}

function normalizeBaseDir(rawBaseDir) {
  const trimmed = typeof rawBaseDir === "string" ? rawBaseDir.trim() : "";
  if (!trimmed) {
    const dshHome = typeof process.env.DSH_HOME === "string" ? process.env.DSH_HOME.trim() : "";
    if (dshHome) return join(resolve(dshHome), "temp-workspaces");
    return join(homedir(), ".dsh", "temp-workspaces");
  }
  if (trimmed === "~") return homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return join(homedir(), trimmed.slice(2));
  }
  return isAbsolute(trimmed) ? resolve(trimmed) : resolve(tmpdir(), trimmed);
}

function isPathInsideBase(baseRealPath, targetPath) {
  if (!targetPath || !baseRealPath) return false;
  const normalizedBase = baseRealPath.endsWith(sep) ? baseRealPath : baseRealPath + sep;
  const resolvedTarget = resolve(targetPath);
  if (process.platform === "win32") {
    return resolvedTarget.toLowerCase().startsWith(normalizedBase.toLowerCase());
  }
  return resolvedTarget.startsWith(normalizedBase);
}

function formatTempDirName(now = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    "-",
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds()),
  ].join("");
  return `temp-${stamp}-${randomUUID().slice(0, 8)}`;
}

function jsonlSessionDirectory(persistence, header, location) {
  if (persistence?.name !== "session-persistence-jsonl" || location?.kind !== "jsonl") {
    return void 0;
  }
  const root = persistence.root ?? persistence.config?.root;
  if (typeof root !== "string" || !isAbsolute(root) || !isAbsolute(location.path)) {
    return void 0;
  }
  if (!/^session(?:\.v[1-9][0-9]*)?\.jsonl(?:\.zstd)?$/.test(basename(location.path))) {
    return void 0;
  }
  if (typeof header?.id !== "string" || header.id.length === 0) return void 0;
  const encode = (text) =>
    text.replace(/[^A-Za-z0-9._-]/g, (ch) => `~${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`);
  const segment = header.id === "." ? "~002E" : header.id === ".." ? "~002E~002E" : encode(header.id);
  let project = "_no-cwd";
  if (header.cwd !== void 0) {
    if (typeof header.cwd !== "string" || header.cwd.length === 0) return void 0;
    const readable = encode(header.cwd.replace(/[\\/:]+/g, "-")).replace(/^-+/, "") || "root";
    project = `--${readable.slice(0, 251)}--`;
  }
  const directory = join(resolve(root), project, segment);
  if (location.path !== join(directory, basename(location.path))) return void 0;
  return directory;
}

async function getDirectoryLatestMtimeMs(dirPath) {
  let latest = 0;
  const rootInfo = await lstat(dirPath).catch(() => null);
  if (!rootInfo || rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) return 0;
  if (Number.isFinite(rootInfo.mtimeMs) && rootInfo.mtimeMs > latest) {
    latest = rootInfo.mtimeMs;
  }

  const queue = [dirPath];
  let visited = 0;
  while (queue.length > 0 && visited < MAX_DIR_MTIME_ENTRIES) {
    const current = queue.shift();
    const entries = await readdir(current, { withFileTypes: true }).catch(() => null);
    if (!entries) continue;
    for (const dirent of entries) {
      visited++;
      if (visited > MAX_DIR_MTIME_ENTRIES) break;
      const fullPath = join(current, dirent.name);
      const info = await lstat(fullPath).catch(() => null);
      if (!info) continue;
      if (Number.isFinite(info.mtimeMs) && info.mtimeMs > latest) {
        latest = info.mtimeMs;
      }
      if (!info.isSymbolicLink() && info.isDirectory()) {
        queue.push(fullPath);
      }
    }
  }
  return latest;
}

export async function apply(ctx, config) {
  const autoRegisterWorkspace = readConfigValue(config?.autoRegisterWorkspace, false) === true;
  const baseDir = normalizeBaseDir(readConfigValue(config?.baseDir, ""));
  await mkdir(baseDir, { recursive: true });
  const baseRealPath = await realpath(baseDir).catch(() => resolve(baseDir));

  function getAutoDeleteExpired() {
    return readConfigValue(config?.autoDeleteExpired, true) !== false;
  }

  function getExpireDays() {
    const raw = Number(readConfigValue(config?.expireDays, DEFAULT_EXPIRE_DAYS));
    if (!Number.isFinite(raw) || raw <= 0) return 0;
    return Math.min(raw, 3650);
  }

  function getExpireMs(overrideDays) {
    if (overrideDays !== void 0) {
      const raw = Number(overrideDays);
      if (!Number.isFinite(raw) || raw <= 0) return 0;
      return Math.min(raw, 3650) * DAY_MS;
    }
    const days = getExpireDays();
    return days > 0 ? days * DAY_MS : 0;
  }

  function getCheckIntervalMinutes() {
    const raw = Number(readConfigValue(config?.expireCheckIntervalMinutes, DEFAULT_CHECK_INTERVAL_MINUTES));
    if (!Number.isFinite(raw) || raw < 5) return DEFAULT_CHECK_INTERVAL_MINUTES;
    return Math.min(raw, 1440);
  }

  function getCheckIntervalMs() {
    return getCheckIntervalMinutes() * MINUTE_MS;
  }

  // Track temp sessions: sessionId -> { dirPath, workspaceId? }
  const tempBySession = new Map();
  const cleaning = new Set();
  let createLock = Promise.resolve();
  let expirationSweepInFlight = null;
  let lastExpirationSweepAt = 0;
  let lastExpirationResult = null;
  let disposed = false;
  let schedulerTimer = null;

  function isReservedDirName(dirPath) {
    const resolved = resolve(dirPath);
    if (!isPathInsideBase(baseRealPath, resolved)) return true;
    const rel = resolved.slice(baseRealPath.length).replace(/^[\\/]+/, "");
    if (!rel) return true;
    const firstSegment = rel.split(/[\\/]/)[0];
    return !firstSegment || firstSegment.startsWith(".");
  }

  async function isTempCwd(cwd) {
    if (typeof cwd !== "string" || !cwd) return false;
    const resolved = await realpath(cwd).catch(() => resolve(cwd));
    if (isReservedDirName(resolved)) return false;
    return isPathInsideBase(baseRealPath, resolved);
  }

  async function isSessionStillBlank(sessionId) {
    const agent = ctx.get("agents")?.get?.(sessionId);
    if (agent !== void 0 && agent.session !== void 0) {
      const events = agent.session.snapshotEvents?.() ?? [];
      return !events.some((ev) => ev?.type === "user/message" || ev?.type === "turn/start");
    }
    const persistence = ctx.get("sessionPersistence");
    if (persistence !== void 0 && typeof persistence.open === "function") {
      let handle;
      try {
        handle = await persistence.open(sessionId, "read");
        const slice = await handle.read(0, 50);
        const events = slice?.events ?? [];
        return !events.some((ev) => ev?.type === "user/message" || ev?.type === "turn/start");
      } catch {
        return true;
      } finally {
        await handle?.close?.().catch(() => {});
      }
    }
    return true;
  }

  async function getSessionLastActivityAt(sessionId, snap) {
    let latest = 0;
    const consider = (ts) => {
      if (typeof ts === "number" && Number.isFinite(ts) && ts > latest) {
        latest = ts;
      }
    };

    const header = snap?.header;
    consider(header?.createdAt);

    const liveSession =
      ctx.get("sessions")?.get?.(sessionId) ?? ctx.get("agents")?.get?.(sessionId)?.session;
    if (liveSession !== void 0) {
      consider(liveSession.header?.createdAt);
      const events = liveSession.snapshotEvents?.();
      if (Array.isArray(events) && events.length > 0) {
        consider(events[events.length - 1]?.time);
      }
    }

    const effectiveHeader = liveSession?.header ?? header;
    if (effectiveHeader !== void 0) {
      const projCache = ctx.get("sessionProjectionCache");
      if (projCache !== void 0 && typeof projCache.cachedSnapshot === "function") {
        try {
          const cached = projCache.cachedSnapshot(effectiveHeader, ["sessionListMetadata"]);
          consider(cached?.values?.sessionListMetadata?.lastPromptAt);
        } catch {
          // Ignore projection cache errors
        }
      }
    }

    const persistence = ctx.get("sessionPersistence");
    let locationPath = snap?.location?.path;
    if (!locationPath && effectiveHeader !== void 0 && typeof persistence?.locate === "function") {
      try {
        locationPath = persistence.locate(effectiveHeader)?.path;
      } catch {
        // Ignore locate errors
      }
    }
    if (typeof locationPath === "string" && locationPath) {
      const info = await stat(locationPath).catch(() => null);
      if (info) consider(info.mtimeMs);
    }

    return latest;
  }

  async function isSessionActive(sessionId) {
    const agent = ctx.get("agents")?.get?.(sessionId);
    if (agent !== void 0 && agent.status === "running") {
      return true;
    }
    if (typeof ctx.waterfall === "function") {
      try {
        const activity = await ctx.waterfall("workspace/session-activity", { sessionId }, () =>
          Promise.resolve([])
        );
        if (Array.isArray(activity) && activity.length > 0) {
          return true;
        }
      } catch {
        // Treat activity check errors conservatively as active
        return true;
      }
    }
    return false;
  }

  async function scanKnownTempSessions() {
    const persistence = ctx.get("sessionPersistence");
    if (persistence === void 0 || typeof persistence.list !== "function") return;
    try {
      const snapshots = await persistence.list();
      for (const snap of snapshots) {
        const cwd = snap?.header?.cwd;
        const id = snap?.header?.id;
        if (typeof id === "string" && typeof cwd === "string" && (await isTempCwd(cwd))) {
          const resolved = await realpath(cwd).catch(() => resolve(cwd));
          const ws = await ctx.workspaceRegistry.resolveByPath(resolved).catch(() => void 0);
          tempBySession.set(id, {
            dirPath: resolved,
            workspaceId: ws?.id,
          });
        }
      }
    } catch (error) {
      ctx.logger?.warn?.(`temp-session-workspace: initial scan failed: ${String(error)}`);
    }
  }

  async function isDirSharedWithOtherSession(sessionId, resolvedDir) {
    const persistence = ctx.get("sessionPersistence");
    if (persistence !== void 0 && typeof persistence.list === "function") {
      const snapshots = await persistence.list().catch(() => []);
      for (const snap of snapshots) {
        const otherId = snap?.header?.id;
        const otherCwd = snap?.header?.cwd;
        if (!otherId || otherId === sessionId || typeof otherCwd !== "string") continue;
        const resolvedOther = await realpath(otherCwd).catch(() => resolve(otherCwd));
        if (resolvedOther === resolvedDir) return true;
      }
    }

    const liveSessions = ctx.get("sessions")?.list?.() ?? [];
    for (const s of liveSessions) {
      if (!s?.id || s.id === sessionId) continue;
      const otherCwd = s?.header?.cwd;
      if (typeof otherCwd !== "string" || !otherCwd) continue;
      const resolvedOther = await realpath(otherCwd).catch(() => resolve(otherCwd));
      if (resolvedOther === resolvedDir) return true;
    }

    const liveAgents = ctx.get("agents")?.list?.() ?? [];
    for (const agent of liveAgents) {
      if (!agent?.id || agent.id === sessionId) continue;
      const otherCwd = agent?.session?.header?.cwd;
      if (typeof otherCwd !== "string" || !otherCwd) continue;
      const resolvedOther = await realpath(otherCwd).catch(() => resolve(otherCwd));
      if (resolvedOther === resolvedDir) return true;
    }

    return false;
  }

  async function cleanupTempDirForSession(sessionId, knownEntry) {
    if (typeof sessionId !== "string" || !sessionId) return { cleaned: false, reason: "invalid-session-id" };
    if (cleaning.has(sessionId)) return { cleaned: false, reason: "already-cleaning" };
    cleaning.add(sessionId);
    try {
      const entry = knownEntry ?? tempBySession.get(sessionId);
      let dirPath = entry?.dirPath;
      let workspaceId = entry?.workspaceId;

      if (!dirPath) {
        for (const ws of ctx.workspaceRegistry.list()) {
          if (ws.sessionIds.includes(sessionId) && (await isTempCwd(ws.path))) {
            dirPath = ws.path;
            workspaceId = ws.id;
            break;
          }
        }
      }

      if (!dirPath) {
        tempBySession.delete(sessionId);
        return { cleaned: false, reason: "not-a-temp-session" };
      }

      const resolvedDir = await realpath(dirPath).catch(() => resolve(dirPath));
      if (!isPathInsideBase(baseRealPath, resolvedDir) || isReservedDirName(resolvedDir)) {
        tempBySession.delete(sessionId);
        return { cleaned: false, reason: "outside-temp-base" };
      }

      if (workspaceId === void 0) {
        const ws = await ctx.workspaceRegistry.resolveByPath(resolvedDir).catch(() => void 0);
        workspaceId = ws?.id;
      }

      const sharedWithOther = await isDirSharedWithOtherSession(sessionId, resolvedDir);

      if (workspaceId !== void 0 && !sharedWithOther) {
        try {
          await ctx.workspaceRegistry.delete(workspaceId);
        } catch (error) {
          ctx.logger?.warn?.(`temp-session-workspace: failed to remove workspace ${workspaceId}: ${String(error)}`);
        }
      }

      if (!sharedWithOther) {
        await rm(resolvedDir, { recursive: true, force: true });
        ctx.logger?.info?.(`temp-session-workspace: removed temp workspace "${resolvedDir}" for session "${sessionId}"`);
      }

      tempBySession.delete(sessionId);
      return { cleaned: true, dirPath: resolvedDir, sharedWithOther };
    } catch (error) {
      ctx.logger?.warn?.(`temp-session-workspace: cleanup for session "${sessionId}" failed: ${String(error)}`);
      return { cleaned: false, reason: String(error) };
    } finally {
      cleaning.delete(sessionId);
    }
  }

  async function deleteSessionFallback(sessionId, headerHint) {
    const persistence = ctx.get("sessionPersistence");
    const sessions = ctx.get("sessions");
    const live = sessions?.get?.(sessionId);
    let header = live?.header ?? headerHint;

    if (header === void 0 && persistence !== void 0 && typeof persistence.stat === "function") {
      const snap = await persistence.stat(sessionId).catch(() => void 0);
      header = snap?.header;
    }

    if (live !== void 0) {
      try {
        await sessions.flush(live);
      } catch (error) {
        ctx.logger?.warn?.(
          `temp-session-workspace: failed to flush live session "${sessionId}" before deletion: ${String(error)}`
        );
      }
      try {
        if (typeof sessions.liveEntryFor === "function" && typeof sessions.detachEntered === "function") {
          const entry = sessions.liveEntryFor(live);
          sessions.detachEntered(entry);
        }
      } catch (error) {
        ctx.logger?.warn?.(
          `temp-session-workspace: failed to detach live session "${sessionId}" before deletion: ${String(error)}`
        );
      }
    }

    // Cascade delete descendant subagent sessions first
    if (persistence !== void 0 && typeof persistence.list === "function") {
      const snapshots = await persistence.list().catch(() => []);
      const childrenByParent = new Map();
      for (const snap of snapshots) {
        const parentId = snap?.header?.parentSession;
        const childId = snap?.header?.id;
        if (typeof parentId === "string" && typeof childId === "string" && snap?.header?.origin === "subagent") {
          let list = childrenByParent.get(parentId);
          if (!list) {
            list = [];
            childrenByParent.set(parentId, list);
          }
          list.push(snap.header);
        }
      }
      const descendantHeaders = [];
      const queue = [sessionId];
      const visited = new Set([sessionId]);
      while (queue.length > 0) {
        const current = queue.shift();
        for (const childHeader of childrenByParent.get(current) ?? []) {
          if (visited.has(childHeader.id)) continue;
          visited.add(childHeader.id);
          descendantHeaders.push(childHeader);
          queue.push(childHeader.id);
        }
      }
      for (let i = descendantHeaders.length - 1; i >= 0; i--) {
        const desc = descendantHeaders[i];
        await deleteSessionFallback(desc.id, desc).catch((error) => {
          ctx.logger?.warn?.(
            `temp-session-workspace: failed to delete descendant session "${desc.id}": ${String(error)}`
          );
        });
      }
    }

    const projCache = ctx.get("sessionProjectionCache");
    if (projCache !== void 0 && typeof projCache.requireTable === "function") {
      await projCache.requireTable().delete(sessionId).catch(() => {});
    }

    if (persistence !== void 0 && header !== void 0) {
      let location;
      if (typeof persistence.locate === "function") {
        location = persistence.locate(header);
      }
      if (!location && typeof persistence.stat === "function") {
        const snap = await persistence.stat(sessionId).catch(() => void 0);
        location = snap?.location;
      }
      if (location === void 0 || typeof location.path !== "string") {
        throw new Error(`cannot resolve transcript artifact for session "${sessionId}"`);
      }

      const directory = jsonlSessionDirectory(persistence, header, location);
      const targetPath = directory ?? location.path;
      if (directory !== void 0) {
        for (const checkPath of [dirname(directory), directory]) {
          const info = await lstat(checkPath).catch(() => null);
          if (!info) continue;
          if (info.isSymbolicLink()) {
            throw new Error(`refusing to delete through symbolic link "${checkPath}"`);
          }
          if (!info.isDirectory()) {
            throw new Error(`expected session storage directory "${checkPath}"`);
          }
        }
      }

      await rm(targetPath, { recursive: true, force: true });

      if (typeof persistence.stat === "function") {
        const postStat = await persistence.stat(sessionId).catch(() => void 0);
        if (postStat !== void 0) {
          throw new Error(`session "${sessionId}" still present after deletion`);
        }
      }
    }

    for (const ws of ctx.workspaceRegistry.list()) {
      if (ws.sessionIds.includes(sessionId) && typeof ws.detachSession === "function") {
        await ws.detachSession(sessionId).catch(() => {});
      }
    }
    if (typeof ctx.workspaceRegistry.unarchiveSession === "function") {
      await ctx.workspaceRegistry.unarchiveSession(sessionId).catch(() => {});
    }
    if (typeof ctx.workspaceRegistry.unpinSession === "function") {
      await ctx.workspaceRegistry.unpinSession(sessionId).catch(() => {});
    }

    try {
      ctx.emit("api-session/removed", sessionId);
    } catch {
      // Ignore event dispatch failure
    }
  }

  async function deleteTempSessionPermanently(sessionId, entry, headerHint) {
    if (typeof ctx.workspaceRegistry.deleteSession === "function") {
      await ctx.workspaceRegistry.deleteSession(sessionId);
    } else {
      await deleteSessionFallback(sessionId, headerHint);
    }
    return cleanupTempDirForSession(sessionId, entry);
  }

  async function detachAndDeleteBlankSession(sessionId, entry) {
    // 1. If archive-manager's deleteSession is available, let it cleanly remove session artifacts & notify UI
    if (typeof ctx.workspaceRegistry.deleteSession === "function") {
      await ctx.workspaceRegistry.deleteSession(sessionId).catch(() => {});
    } else {
      await deleteSessionFallback(sessionId).catch(() => {});
    }
    // 2. Delete the workspace registration and empty directory
    return cleanupTempDirForSession(sessionId, entry);
  }

  async function getNonTempWorkspaceSessionIds() {
    const ids = new Set();
    for (const ws of ctx.workspaceRegistry.list()) {
      if (!(await isTempCwd(ws.path))) {
        for (const sid of ws.sessionIds) {
          ids.add(sid);
        }
      }
    }
    return ids;
  }

  async function pruneExpiredTempSessions(options = {}) {
    if (expirationSweepInFlight !== null && options.dryRun !== true) {
      return expirationSweepInFlight;
    }

    const dryRun = options.dryRun === true;
    const force = options.force === true || options.expireDays !== void 0;
    const enabled = force ? true : getAutoDeleteExpired();
    const expireMs = getExpireMs(options.expireDays);
    const now = typeof options.now === "number" && Number.isFinite(options.now) ? options.now : Date.now();

    const run = async () => {
      const result = {
        enabled,
        dryRun,
        expireDays: expireMs > 0 ? expireMs / DAY_MS : 0,
        expiredSessions: 0,
        expiredOrphanDirs: 0,
        skippedActive: 0,
        failed: 0,
        deletedSessionIds: [],
        deletedOrphanDirs: [],
      };

      if (!enabled || expireMs <= 0) {
        return result;
      }

      const persistence = ctx.get("sessionPersistence");
      if (persistence === void 0 || typeof persistence.list !== "function") {
        return result;
      }

      try {
        const snapshots = await persistence.list();
        const nonTempWorkspaceSessionIds = await getNonTempWorkspaceSessionIds();
        const allPersistedIds = new Set();
        for (const snap of snapshots) {
          if (typeof snap?.header?.id === "string") {
            allPersistedIds.add(snap.header.id);
          }
        }

        const agents = ctx.get("agents");
        const liveSessions = ctx.get("sessions");

        for (const snap of snapshots) {
          if (disposed) break;
          const header = snap?.header;
          const sessionId = header?.id;
          const cwd = header?.cwd;
          if (typeof sessionId !== "string" || !sessionId) continue;

          if (nonTempWorkspaceSessionIds.has(sessionId)) {
            tempBySession.delete(sessionId);
            continue;
          }

          // Prefer live header cwd if available (handles sessions moved in memory)
          const liveCwd =
            liveSessions?.get?.(sessionId)?.header?.cwd ?? agents?.get?.(sessionId)?.session?.header?.cwd;
          const effectiveCwd = typeof liveCwd === "string" && liveCwd ? liveCwd : cwd;
          if (typeof effectiveCwd !== "string" || !(await isTempCwd(effectiveCwd))) {
            tempBySession.delete(sessionId);
            continue;
          }

          // Subagent sessions follow their parent session lifecycle while the parent still exists
          if (
            header.origin === "subagent" &&
            typeof header.parentSession === "string" &&
            allPersistedIds.has(header.parentSession)
          ) {
            continue;
          }

          const lastActivityAt = await getSessionLastActivityAt(sessionId, snap);
          if (!Number.isFinite(lastActivityAt) || lastActivityAt <= 0) continue;
          if (now - lastActivityAt < expireMs) continue;

          if (await isSessionActive(sessionId)) {
            result.skippedActive++;
            continue;
          }

          const resolvedDir = await realpath(effectiveCwd).catch(() => resolve(effectiveCwd));
          const existingEntry = tempBySession.get(sessionId);
          const entry = {
            dirPath: resolvedDir,
            workspaceId: existingEntry?.workspaceId,
          };

          if (dryRun) {
            result.expiredSessions++;
            result.deletedSessionIds.push(sessionId);
            continue;
          }

          try {
            await deleteTempSessionPermanently(sessionId, entry, header);
            result.expiredSessions++;
            result.deletedSessionIds.push(sessionId);
          } catch (error) {
            result.failed++;
            ctx.logger?.warn?.(
              `temp-session-workspace: failed to delete expired session "${sessionId}": ${String(error)}`
            );
          }
        }

        // Also expire orphaned temp-* directories (including non-empty ones) with no remaining session
        const remainingSnapshots = await persistence.list().catch(() => []);
        const referencedDirs = new Set();
        for (const snap of remainingSnapshots) {
          const cwd = snap?.header?.cwd;
          if (typeof cwd === "string" && cwd) {
            const resolved = await realpath(cwd).catch(() => resolve(cwd));
            if (!isReservedDirName(resolved)) referencedDirs.add(resolved);
          }
        }
        for (const agent of agents?.list?.() ?? []) {
          const cwd = agent?.session?.header?.cwd;
          if (typeof cwd === "string" && cwd) {
            const resolved = await realpath(cwd).catch(() => resolve(cwd));
            if (!isReservedDirName(resolved)) referencedDirs.add(resolved);
          }
        }
        for (const liveSess of liveSessions?.list?.() ?? []) {
          const cwd = liveSess?.header?.cwd;
          if (typeof cwd === "string" && cwd) {
            const resolved = await realpath(cwd).catch(() => resolve(cwd));
            if (!isReservedDirName(resolved)) referencedDirs.add(resolved);
          }
        }

        const children = await readdir(baseRealPath, { withFileTypes: true }).catch(() => []);
        for (const dirent of children) {
          if (disposed) break;
          if (!dirent.isDirectory() || !dirent.name.startsWith("temp-")) continue;
          const candidatePath = join(baseRealPath, dirent.name);
          const resolvedCandidate = await realpath(candidatePath).catch(() => resolve(candidatePath));
          if (!isPathInsideBase(baseRealPath, resolvedCandidate) || isReservedDirName(resolvedCandidate)) continue;
          if (referencedDirs.has(resolvedCandidate)) continue;

          const latestMtimeMs = await getDirectoryLatestMtimeMs(resolvedCandidate);
          if (!Number.isFinite(latestMtimeMs) || latestMtimeMs <= 0) continue;
          if (now - latestMtimeMs < expireMs) continue;

          if (dryRun) {
            result.expiredOrphanDirs++;
            result.deletedOrphanDirs.push(resolvedCandidate);
            continue;
          }

          try {
            const ws = await ctx.workspaceRegistry.resolveByPath(resolvedCandidate).catch(() => void 0);
            if (ws !== void 0 && ws.sessionIds.length === 0) {
              await ctx.workspaceRegistry.delete(ws.id).catch(() => {});
            }
            await rm(resolvedCandidate, { recursive: true, force: true });
            result.expiredOrphanDirs++;
            result.deletedOrphanDirs.push(resolvedCandidate);
            ctx.logger?.info?.(
              `temp-session-workspace: removed expired orphaned temp directory "${resolvedCandidate}"`
            );
          } catch (error) {
            result.failed++;
            ctx.logger?.warn?.(
              `temp-session-workspace: failed to remove expired orphaned directory "${resolvedCandidate}": ${String(error)}`
            );
          }
        }

        if (!dryRun && (result.expiredSessions > 0 || result.expiredOrphanDirs > 0)) {
          ctx.logger?.info?.(
            `temp-session-workspace: expired cleanup finished (sessions=${result.expiredSessions}, orphanDirs=${result.expiredOrphanDirs}, skippedActive=${result.skippedActive}, failed=${result.failed}, expireDays=${result.expireDays})`
          );
        }
      } catch (error) {
        result.failed++;
        ctx.logger?.warn?.(`temp-session-workspace: expiration sweep failed: ${String(error)}`);
      }

      if (!dryRun) {
        lastExpirationSweepAt = Date.now();
        lastExpirationResult = {
          expiredSessions: result.expiredSessions,
          expiredOrphanDirs: result.expiredOrphanDirs,
          skippedActive: result.skippedActive,
          failed: result.failed,
        };
      }
      return result;
    };

    if (dryRun) {
      return run();
    }

    const promise = run().finally(() => {
      if (expirationSweepInFlight === promise) {
        expirationSweepInFlight = null;
      }
    });
    expirationSweepInFlight = promise;
    return promise;
  }

  async function pruneOrphanedTempDirs() {
    const persistence = ctx.get("sessionPersistence");
    if (persistence === void 0 || typeof persistence.list !== "function") return { prunedDirs: 0, prunedWorkspaces: 0 };
    let prunedDirs = 0;
    let prunedWorkspaces = 0;
    try {
      // Remove legacy `.staging` folder if left over from previous test
      const legacyStaging = join(baseRealPath, ".staging");
      await rm(legacyStaging, { recursive: true, force: true }).catch(() => {});

      const snapshots = await persistence.list();
      const liveIds = new Set();
      const referencedDirs = new Set();

      const liveCwdById = new Map();
      for (const snap of snapshots) {
        const id = snap?.header?.id;
        const cwd = snap?.header?.cwd;
        if (id) {
          liveIds.add(id);
          if (typeof cwd === "string" && cwd) liveCwdById.set(id, cwd);
        }
        if (typeof cwd === "string" && cwd) {
          const resolved = await realpath(cwd).catch(() => resolve(cwd));
          if (!isReservedDirName(resolved)) referencedDirs.add(resolved);
        }
      }

      const agents = ctx.get("agents");
      if (agents !== void 0 && typeof agents.list === "function") {
        for (const agent of agents.list()) {
          liveIds.add(agent.id);
          const cwd = agent?.session?.header?.cwd;
          if (typeof cwd === "string" && cwd) {
            liveCwdById.set(agent.id, cwd);
            const resolved = await realpath(cwd).catch(() => resolve(cwd));
            if (!isReservedDirName(resolved)) referencedDirs.add(resolved);
          }
        }
      }

      for (const [sessionId, entry] of [...tempBySession.entries()]) {
        if (!liveIds.has(sessionId)) {
          await cleanupTempDirForSession(sessionId, entry);
          referencedDirs.delete(entry.dirPath);
          continue;
        }
        const currentCwd = liveCwdById.get(sessionId);
        if (typeof currentCwd === "string" && currentCwd && !(await isTempCwd(currentCwd))) {
          tempBySession.delete(sessionId);
          continue;
        }
        // Clean cold (not live in memory) blank temp sessions whose directory is still empty
        const isLiveInMemory = agents?.get?.(sessionId) !== void 0;
        if (!isLiveInMemory && (await isSessionStillBlank(sessionId))) {
          const files = await readdir(entry.dirPath).catch(() => null);
          if (files !== null && files.length === 0) {
            await detachAndDeleteBlankSession(sessionId, entry);
            referencedDirs.delete(entry.dirPath);
            prunedDirs++;
          }
        }
      }

      // Clean up any temp-* workspaces registered from earlier runs when autoRegisterWorkspace is false,
      // as well as orphaned empty workspaces under baseRealPath
      for (const ws of [...ctx.workspaceRegistry.list()]) {
        const resolvedWsPath = await realpath(ws.path).catch(() => resolve(ws.path));
        if (!isPathInsideBase(baseRealPath, resolvedWsPath) || isReservedDirName(resolvedWsPath)) continue;
        if (!autoRegisterWorkspace) {
          const deleted = await ctx.workspaceRegistry.delete(ws.id).catch(() => false);
          if (deleted) prunedWorkspaces++;
          if (!referencedDirs.has(resolvedWsPath)) {
            const entries = await readdir(resolvedWsPath).catch(() => []);
            if (entries.length === 0) {
              await rm(resolvedWsPath, { recursive: true, force: true }).catch(() => {});
              prunedDirs++;
            }
          }
          continue;
        }
        if (ws.sessionIds.length === 0 && !referencedDirs.has(resolvedWsPath)) {
          const entries = await readdir(resolvedWsPath).catch(() => []);
          if (entries.length === 0) {
            const deleted = await ctx.workspaceRegistry.delete(ws.id).catch(() => false);
            if (deleted) prunedWorkspaces++;
            await rm(resolvedWsPath, { recursive: true, force: true }).catch(() => {});
            prunedDirs++;
          }
        }
      }

      // Clean up orphaned empty temp-* directories under baseRealPath
      const children = await readdir(baseRealPath, { withFileTypes: true }).catch(() => []);
      for (const dirent of children) {
        if (!dirent.isDirectory() || !dirent.name.startsWith("temp-")) continue;
        const candidatePath = join(baseRealPath, dirent.name);
        const resolvedCandidate = await realpath(candidatePath).catch(() => resolve(candidatePath));
        if (!isPathInsideBase(baseRealPath, resolvedCandidate)) continue;
        if (referencedDirs.has(resolvedCandidate)) continue;
        const inner = await readdir(resolvedCandidate).catch(() => null);
        if (inner !== null && inner.length === 0) {
          const ws = await ctx.workspaceRegistry.resolveByPath(resolvedCandidate).catch(() => void 0);
          if (ws !== void 0 && ws.sessionIds.length === 0) {
            const deleted = await ctx.workspaceRegistry.delete(ws.id).catch(() => false);
            if (deleted) prunedWorkspaces++;
          }
          await rm(resolvedCandidate, { recursive: true, force: true }).catch(() => {});
          prunedDirs++;
        }
      }
    } catch (error) {
      ctx.logger?.warn?.(`temp-session-workspace: orphan prune failed: ${String(error)}`);
    }
    return { prunedDirs, prunedWorkspaces };
  }

  function scheduleNextExpirationTick() {
    if (disposed) return;
    if (schedulerTimer !== null) {
      clearTimeout(schedulerTimer);
      schedulerTimer = null;
    }
    const tickDelay = Math.min(getCheckIntervalMs(), SCHEDULER_TICK_MAX_MS);
    schedulerTimer = setTimeout(async () => {
      schedulerTimer = null;
      if (disposed) return;
      try {
        if (Date.now() - lastExpirationSweepAt >= getCheckIntervalMs()) {
          await pruneOrphanedTempDirs();
          await pruneExpiredTempSessions();
        }
      } catch (error) {
        ctx.logger?.warn?.(`temp-session-workspace: scheduled sweep failed: ${String(error)}`);
      } finally {
        scheduleNextExpirationTick();
      }
    }, tickDelay);
    if (typeof schedulerTimer.unref === "function") schedulerTimer.unref();
  }

  await scanKnownTempSessions();
  await pruneOrphanedTempDirs();
  await pruneExpiredTempSessions();
  scheduleNextExpirationTick();

  async function findReusableBlankTempSession() {
    const persistence = ctx.get("sessionPersistence");
    const archived = new Set(ctx.workspaceRegistry.archivedSessionIds ?? []);
    for (const [sessionId, entry] of tempBySession.entries()) {
      if (archived.has(sessionId)) continue;
      const snap =
        persistence && typeof persistence.stat === "function"
          ? await persistence.stat(sessionId).catch(() => void 0)
          : void 0;
      const agent = ctx.get("agents")?.get?.(sessionId);
      if (agent === void 0 && snap === void 0) continue;
      if (!(await isSessionStillBlank(sessionId))) continue;
      const dirInfo = await stat(entry.dirPath).catch(() => null);
      if (!dirInfo || !dirInfo.isDirectory()) continue;
      const files = await readdir(entry.dirPath).catch(() => null);
      if (!files || files.length > 0) continue;

      if (autoRegisterWorkspace) {
        const ws = entry.workspaceId
          ? ctx.workspaceRegistry.get(entry.workspaceId)
          : await ctx.workspaceRegistry.resolveByPath(entry.dirPath).catch(() => void 0);
        if (!ws || !ws.sessionIds.includes(sessionId)) continue;
        return { sessionId, cwd: entry.dirPath, workspaceId: ws.id };
      }
      return { sessionId, cwd: entry.dirPath, workspaceId: entry.workspaceId };
    }
    return null;
  }

  function createOrReuseTempSession(options = {}) {
    const run = createLock.then(async () => {
      if (options.reuseBlank !== false) {
        const reusable = await findReusableBlankTempSession();
        if (reusable !== null) {
          return { ...reusable, reused: true };
        }
      }

      await mkdir(baseDir, { recursive: true });
      const dirName = formatTempDirName();
      const dirPath = join(baseDir, dirName);
      await mkdir(dirPath, { recursive: true });
      const realDirPath = await realpath(dirPath).catch(() => resolve(dirPath));

      let workspaceId;
      let createdSession;
      try {
        if (autoRegisterWorkspace) {
          const ws = await ctx.workspaceRegistry.create(realDirPath, dirName);
          workspaceId = ws.id;
          createdSession = await ctx.sessionController.create({
            workspaceId: ws.id,
            ...(typeof options.agentPreset === "string" && options.agentPreset
              ? { agentPreset: options.agentPreset }
              : {}),
          });
        } else {
          createdSession = await ctx.sessionController.create({
            cwd: realDirPath,
            ...(typeof options.agentPreset === "string" && options.agentPreset
              ? { agentPreset: options.agentPreset }
              : {}),
          });
        }
      } catch (error) {
        if (workspaceId !== void 0) {
          await ctx.workspaceRegistry.delete(workspaceId).catch(() => {});
        }
        await rm(realDirPath, { recursive: true, force: true }).catch(() => {});
        throw error;
      }

      tempBySession.set(createdSession.sessionId, {
        dirPath: realDirPath,
        workspaceId,
      });

      return {
        sessionId: createdSession.sessionId,
        cwd: realDirPath,
        workspaceId,
        agentPreset: createdSession.agentPreset,
        reused: false,
      };
    });
    createLock = run.then(
      () => void 0,
      () => void 0
    );
    return run;
  }

  function abandonBlankTempSession({ sessionId, workspaceId, cwd }) {
    const run = createLock.then(async () => {
      if (typeof sessionId !== "string" || !sessionId) {
        return { abandoned: false, reason: "missing-session-id" };
      }
      if (!(await isSessionStillBlank(sessionId))) {
        return { abandoned: false, reason: "session-not-blank" };
      }

      const entry =
        tempBySession.get(sessionId) ??
        (typeof cwd === "string" && cwd ? { dirPath: cwd, workspaceId } : void 0);

      if (!entry || !(await isTempCwd(entry.dirPath))) {
        return { abandoned: false, reason: "not-a-temp-session" };
      }

      const files = await readdir(entry.dirPath).catch(() => []);
      if (files.length > 0) {
        return { abandoned: false, reason: "directory-not-empty" };
      }

      const cleaned = await detachAndDeleteBlankSession(sessionId, entry);
      return { abandoned: true, ...cleaned };
    });
    createLock = run.then(
      () => void 0,
      () => void 0
    );
    return run;
  }

  async function reconcileTrackedTempSessions() {
    if (tempBySession.size === 0) return;

    const nonTempWorkspaceSessionIds = await getNonTempWorkspaceSessionIds();

    const agents = ctx.get("agents");
    const persistence = ctx.get("sessionPersistence");

    for (const [sessionId] of [...tempBySession.entries()]) {
      if (nonTempWorkspaceSessionIds.has(sessionId)) {
        tempBySession.delete(sessionId);
        continue;
      }
      const liveCwd = agents?.get?.(sessionId)?.session?.header?.cwd;
      if (typeof liveCwd === "string" && liveCwd) {
        if (!(await isTempCwd(liveCwd))) {
          tempBySession.delete(sessionId);
        }
        continue;
      }
      if (persistence !== void 0 && typeof persistence.stat === "function") {
        const snap = await persistence.stat(sessionId).catch(() => void 0);
        const persistedCwd = snap?.header?.cwd;
        if (typeof persistedCwd === "string" && persistedCwd && !(await isTempCwd(persistedCwd))) {
          tempBySession.delete(sessionId);
        }
      }
    }
  }

  // Track temp sessions created or forked under baseDir
  const disposeAdded = ctx.on("api-session/added", async (summary) => {
    if (!summary || typeof summary.sessionId !== "string") return;
    const cwd = summary.cwd;
    if (typeof cwd === "string" && (await isTempCwd(cwd))) {
      const resolved = await realpath(cwd).catch(() => resolve(cwd));
      const ws = await ctx.workspaceRegistry.resolveByPath(resolved).catch(() => void 0);
      const existing = tempBySession.get(summary.sessionId);
      tempBySession.set(summary.sessionId, {
        dirPath: resolved,
        workspaceId: ws?.id ?? existing?.workspaceId,
      });
    } else if (typeof cwd === "string" && cwd && tempBySession.has(summary.sessionId)) {
      const prevEntry = tempBySession.get(summary.sessionId);
      tempBySession.delete(summary.sessionId);
      if (prevEntry && prevEntry.dirPath) {
        const files = await readdir(prevEntry.dirPath).catch(() => null);
        if (files !== null && files.length === 0) {
          await cleanupTempDirForSession(summary.sessionId, prevEntry);
        }
      }
    }
  });

  // Auto-clean temp workspace & directory when the session is permanently deleted
  const disposeRemoved = ctx.on("api-session/removed", (sessionId) => {
    if (typeof sessionId !== "string") return;
    if (!tempBySession.has(sessionId)) return;

    const timer = setTimeout(async () => {
      try {
        const persistence = ctx.get("sessionPersistence");
        if (persistence !== void 0 && typeof persistence.stat === "function") {
          const stillExists = await persistence.stat(sessionId).catch(() => void 0);
          if (stillExists !== void 0) {
            const persistedCwd = stillExists?.header?.cwd;
            if (typeof persistedCwd === "string" && persistedCwd && !(await isTempCwd(persistedCwd))) {
              const prevEntry = tempBySession.get(sessionId);
              tempBySession.delete(sessionId);
              if (prevEntry && prevEntry.dirPath) {
                const files = await readdir(prevEntry.dirPath).catch(() => null);
                if (files !== null && files.length === 0) {
                  await cleanupTempDirForSession(sessionId, prevEntry);
                }
              }
            }
            return;
          }
        }
        await cleanupTempDirForSession(sessionId);
      } catch (error) {
        ctx.logger?.warn?.(`temp-session-workspace: removal check failed for "${sessionId}": ${String(error)}`);
      }
    }, 150);
    if (typeof timer.unref === "function") timer.unref();
  });

  const disposeCreateRoute = ctx.connection.fetch.register({
    path: CREATE_ENDPOINT,
    methods: ["POST"],
    requestBody: "buffered",
    fetch: async (request) => {
      const body = await readJsonBody(request);
      if (body === null) {
        return jsonResponse(400, { ok: false, error: "Invalid JSON body" });
      }
      try {
        const result = await createOrReuseTempSession({
          agentPreset: typeof body.agentPreset === "string" ? body.agentPreset : void 0,
          reuseBlank: body.reuseBlank !== false,
        });
        return jsonResponse(200, { ok: true, ...result });
      } catch (error) {
        return jsonResponse(500, {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
  });

  const disposeAbandonRoute = ctx.connection.fetch.register({
    path: ABANDON_ENDPOINT,
    methods: ["POST"],
    requestBody: "buffered",
    fetch: async (request) => {
      const body = await readJsonBody(request);
      if (body === null) {
        return jsonResponse(400, { ok: false, error: "Invalid JSON body" });
      }
      try {
        const result = await abandonBlankTempSession({
          sessionId: typeof body.sessionId === "string" ? body.sessionId : void 0,
          workspaceId: typeof body.workspaceId === "string" ? body.workspaceId : void 0,
          cwd: typeof body.cwd === "string" ? body.cwd : void 0,
        });
        return jsonResponse(200, { ok: true, ...result });
      } catch (error) {
        return jsonResponse(500, {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
  });

  const disposeStatusRoute = ctx.connection.fetch.register({
    path: STATUS_ENDPOINT,
    methods: ["GET", "HEAD"],
    requestBody: "buffered",
    fetch: async () => {
      await reconcileTrackedTempSessions();
      const autoDeleteExpired = getAutoDeleteExpired();
      const expireDays = getExpireDays();
      const expireMs = autoDeleteExpired ? getExpireMs() : 0;
      const now = Date.now();
      const persistence = ctx.get("sessionPersistence");

      const sessions = [];
      for (const [sessionId, info] of tempBySession.entries()) {
        const snap =
          persistence !== void 0 && typeof persistence.stat === "function"
            ? await persistence.stat(sessionId).catch(() => void 0)
            : void 0;
        const lastActivityAt = await getSessionLastActivityAt(sessionId, snap);
        const expiresAt = expireMs > 0 && lastActivityAt > 0 ? lastActivityAt + expireMs : null;
        sessions.push({
          sessionId,
          ...info,
          lastActivityAt: lastActivityAt > 0 ? lastActivityAt : null,
          expiresAt,
          expired: expiresAt !== null ? now >= expiresAt : false,
        });
      }

      return jsonResponse(200, {
        ok: true,
        baseDir: baseRealPath,
        autoRegisterWorkspace,
        autoDeleteExpired,
        expireDays,
        expireCheckIntervalMinutes: getCheckIntervalMinutes(),
        lastExpirationSweepAt: lastExpirationSweepAt > 0 ? lastExpirationSweepAt : null,
        lastExpirationResult,
        trackedCount: tempBySession.size,
        sessions,
      });
    },
  });

  const disposeCleanupRoute = ctx.connection.fetch.register({
    path: CLEANUP_ENDPOINT,
    methods: ["POST"],
    requestBody: "buffered",
    fetch: async (request) => {
      const body = await readJsonBody(request);
      if (body === null) {
        return jsonResponse(400, { ok: false, error: "Invalid JSON body" });
      }
      const dryRun = body.dryRun === true;
      const includeExpired = body.includeExpired !== false;
      const expireDaysOverride =
        typeof body.expireDays === "number" && Number.isFinite(body.expireDays) ? body.expireDays : void 0;

      const pruned = dryRun ? { prunedDirs: 0, prunedWorkspaces: 0 } : await pruneOrphanedTempDirs();
      const expired = includeExpired
        ? await pruneExpiredTempSessions({
            dryRun,
            expireDays: expireDaysOverride,
            force: expireDaysOverride !== void 0,
          })
        : null;

      return jsonResponse(200, {
        ok: true,
        ...pruned,
        ...(expired !== null ? { expiration: expired } : {}),
        trackedCount: tempBySession.size,
      });
    },
  });

  return async () => {
    disposed = true;
    if (schedulerTimer !== null) {
      clearTimeout(schedulerTimer);
      schedulerTimer = null;
    }
    disposeAdded();
    disposeRemoved();
    await Promise.allSettled([
      disposeCreateRoute(),
      disposeAbandonRoute(),
      disposeStatusRoute(),
      disposeCleanupRoute(),
    ]);
  };
}
