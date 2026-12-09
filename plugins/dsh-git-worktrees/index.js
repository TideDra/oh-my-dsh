import { realpath } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import {
  createWorktree,
  inspectGitWorkspace,
  removeWorktree,
} from './worktree-service.js';

export const name = 'dsh-git-worktrees';
export const inject = ['workspaceRegistry', 'webServer'];

const OVERVIEW_ROUTE = '/git-worktrees/overview';
const CREATE_ROUTE = '/git-worktrees/create';
const REGISTER_ROUTE = '/git-worktrees/register';
const REMOVE_ROUTE = '/git-worktrees/remove';
const MAX_BODY_BYTES = 32 * 1024;

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        settled = true;
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolveBody({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new Error('INVALID_JSON'));
          return;
        }
        resolveBody(parsed);
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

function deriveWorktreeDisplayName(wtPath, mainRoot) {
  const normMain = mainRoot.endsWith('/') ? mainRoot : `${mainRoot}/`;
  const relWorktreesPrefix = `${normMain}.worktrees/`;
  if (wtPath.startsWith(relWorktreesPrefix)) {
    return wtPath.slice(relWorktreesPrefix.length);
  }
  return basename(wtPath) || wtPath;
}

export async function buildWorktreeOverview(ctx) {
  const workspaces = ctx.workspaceRegistry.list();
  const wsByCanonicalPath = new Map();
  for (const ws of workspaces) {
    const canon = await realpath(ws.path).catch(() => resolve(ws.path));
    wsByCanonicalPath.set(canon, ws);
  }

  // Also index sessions by canonical cwd so even sessions in unregistered worktrees are grouped
  const sessionsByCanonicalCwd = new Map();
  const persistence = ctx.get('sessionPersistence');
  if (persistence !== undefined && typeof persistence.list === 'function') {
    const snapshots = await persistence.list().catch(() => []);
    for (const snap of snapshots) {
      const id = snap?.header?.id;
      const cwd = snap?.header?.cwd;
      if (typeof id !== 'string' || typeof cwd !== 'string' || !cwd) continue;
      if (snap?.header?.origin === 'subagent') continue;
      const canon = await realpath(cwd).catch(() => resolve(cwd));
      let arr = sessionsByCanonicalCwd.get(canon);
      if (!arr) {
        arr = [];
        sessionsByCanonicalCwd.set(canon, arr);
      }
      arr.push(id);
    }
  }

  const reposByMainRoot = new Map();
  const byWorkspaceId = {};
  const byWorktreePath = {};

  for (const ws of workspaces) {
    const info = await inspectGitWorkspace(ws.path);
    if (!info.isGitRepo) {
      byWorkspaceId[ws.id] = { isGitRepo: false };
      continue;
    }

    let repoEntry = reposByMainRoot.get(info.mainRoot);
    if (!repoEntry) {
      const mainWs = wsByCanonicalPath.get(info.mainRoot);
      const repoTitle = mainWs?.title || basename(info.mainRoot) || info.mainRoot;

      const worktreeItems = info.worktrees.map((wt) => {
        const wtWs = wsByCanonicalPath.get(wt.path);
        const sessionIdsFromWs = wtWs ? [...wtWs.sessionIds] : [];
        const sessionIdsFromPersistence = sessionsByCanonicalCwd.get(wt.path) ?? [];
        const mergedSet = new Set([...sessionIdsFromWs, ...sessionIdsFromPersistence]);
        const wtName = wt.isMain ? repoTitle : deriveWorktreeDisplayName(wt.path, info.mainRoot);

        const item = {
          path: wt.path,
          name: wtName,
          branch: wt.branch,
          head: wt.head,
          detached: wt.detached,
          bare: wt.bare,
          locked: wt.locked,
          prunable: wt.prunable,
          isMain: wt.isMain,
          workspaceId: wtWs?.id ?? null,
          title: wtWs?.title ?? wtName,
          sessionIds: [...mergedSet],
        };

        byWorktreePath[wt.path] = {
          mainRoot: info.mainRoot,
          repoTitle,
          name: wtName,
          branch: wt.branch,
          isMain: wt.isMain,
          workspaceId: wtWs?.id ?? null,
        };

        return item;
      });

      repoEntry = {
        mainRoot: info.mainRoot,
        mainWorkspaceId: mainWs?.id ?? null,
        title: repoTitle,
        branches: info.branches,
        worktrees: worktreeItems,
      };
      reposByMainRoot.set(info.mainRoot, repoEntry);
    }

    const canonWsPath = await realpath(ws.path).catch(() => resolve(ws.path));
    const isLinkedWorktree =
      info.currentRoot !== info.mainRoot && canonWsPath === info.currentRoot;

    byWorkspaceId[ws.id] = {
      isGitRepo: true,
      mainRoot: info.mainRoot,
      isMainWorktree: info.currentRoot === info.mainRoot,
      isLinkedWorktree,
      worktreePath: info.currentRoot,
      branch:
        info.worktrees.find((wt) => wt.path === info.currentRoot)?.branch ?? null,
      worktreeCount: info.worktrees.length,
    };
  }

  return {
    repos: [...reposByMainRoot.values()],
    byWorkspaceId,
    byWorktreePath,
  };
}

export async function createWorkspaceWorktree(ctx, body) {
  const workspaceId = typeof body?.workspaceId === 'string' ? body.workspaceId.trim() : '';
  const rawPath = typeof body?.repoPath === 'string' ? body.repoPath.trim() : '';

  let repoDir = rawPath;
  if (workspaceId) {
    const ws = ctx.workspaceRegistry.get(workspaceId);
    if (!ws) {
      return { ok: false, status: 404, error: `Workspace "${workspaceId}" not found` };
    }
    repoDir = ws.path;
  }

  if (!repoDir) {
    return { ok: false, status: 400, error: 'workspaceId or repoPath is required' };
  }

  const nameInput = typeof body?.name === 'string' ? body.name.trim() : '';
  if (!nameInput) {
    return { ok: false, status: 400, error: 'Worktree name is required' };
  }

  const created = await createWorktree({
    repoDir,
    name: nameInput,
    branch: typeof body?.branch === 'string' ? body.branch : undefined,
    baseRef: typeof body?.baseRef === 'string' ? body.baseRef : 'HEAD',
    useExistingBranch: body?.useExistingBranch === true,
  });

  const displayTitle =
    typeof body?.title === 'string' && body.title.trim()
      ? body.title.trim()
      : created.name;

  const newWorkspace = await ctx.workspaceRegistry.create(created.worktree.path, displayTitle);

  return {
    ok: true,
    worktree: created.worktree,
    mainRoot: created.mainRoot,
    workspace: {
      workspaceId: newWorkspace.id,
      path: newWorkspace.path,
      title: newWorkspace.title,
    },
  };
}

export async function removeWorkspaceWorktree(ctx, body) {
  const workspaceId = typeof body?.workspaceId === 'string' ? body.workspaceId.trim() : '';
  const worktreeWorkspaceId =
    typeof body?.worktreeWorkspaceId === 'string' ? body.worktreeWorkspaceId.trim() : '';
  const worktreePath = typeof body?.worktreePath === 'string' ? body.worktreePath.trim() : '';
  const force = body?.force === true;
  const removeRegistration = body?.removeWorkspaceRegistration !== false;

  let repoDir = typeof body?.repoPath === 'string' ? body.repoPath.trim() : '';
  if (!repoDir && workspaceId) {
    const ws = ctx.workspaceRegistry.get(workspaceId);
    if (ws) repoDir = ws.path;
  }
  if (!repoDir && worktreePath) {
    repoDir = worktreePath;
  }
  if (!repoDir || !worktreePath) {
    return { ok: false, status: 400, error: 'worktreePath is required' };
  }

  // Resolve target workspace registration BEFORE removing the directory on disk, because
  // workspaceRegistry.resolveByPath() calls realpath() which fails with ENOENT after removal.
  let targetWorkspaceId = worktreeWorkspaceId || null;
  if (removeRegistration && !targetWorkspaceId) {
    const resolvedWs = await ctx.workspaceRegistry
      .resolveByPath(worktreePath)
      .catch(() => undefined);
    if (resolvedWs) {
      targetWorkspaceId = resolvedWs.id;
    }
  }
  const canonicalBeforeRemove = await realpath(worktreePath).catch(() => resolve(worktreePath));

  const result = await removeWorktree({ repoDir, worktreePath, force });

  let removedWorkspaceId = null;
  if (removeRegistration) {
    if (!targetWorkspaceId) {
      const targetPaths = new Set([
        resolve(worktreePath),
        canonicalBeforeRemove,
        resolve(result.removedPath),
      ]);
      for (const ws of ctx.workspaceRegistry.list()) {
        if (ws.id === workspaceId) continue;
        if (targetPaths.has(resolve(ws.path))) {
          targetWorkspaceId = ws.id;
          break;
        }
      }
    }
    if (targetWorkspaceId && targetWorkspaceId !== workspaceId) {
      const deleted = await ctx.workspaceRegistry
        .delete(targetWorkspaceId)
        .then(() => true)
        .catch(() => false);
      if (deleted) {
        removedWorkspaceId = targetWorkspaceId;
      }
    }
  }

  return {
    ok: true,
    removedPath: result.removedPath,
    mainRoot: result.mainRoot,
    removedWorkspaceId,
  };
}

export function apply(ctx) {
  const registerPostRoute = (routePath, handler) =>
    ctx.webServer.register({
      kind: 'exact',
      path: routePath,
      auth: 'required',
      handler: async (req, res, peer) => {
        if (peer === undefined) {
          sendJson(res, 401, { ok: false, error: 'Unauthorized' });
          return;
        }
        if (req.method !== 'POST') {
          res.setHeader('allow', 'POST');
          sendJson(res, 405, { ok: false, error: 'Method not allowed' });
          return;
        }
        let body;
        try {
          body = await readJsonBody(req);
        } catch (error) {
          sendJson(res, 400, {
            ok: false,
            error: error instanceof Error ? error.message : 'Invalid JSON',
          });
          return;
        }
        try {
          await handler(body, res);
        } catch (error) {
          sendJson(res, 400, {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      },
    });

  ctx.effect(() => {
    return ctx.webServer.register({
      kind: 'exact',
      path: OVERVIEW_ROUTE,
      auth: 'required',
      handler: async (req, res, peer) => {
        if (peer === undefined) {
          sendJson(res, 401, { ok: false, error: 'Unauthorized' });
          return;
        }
        if (req.method !== 'GET') {
          res.setHeader('allow', 'GET');
          sendJson(res, 405, { ok: false, error: 'Method not allowed' });
          return;
        }
        try {
          const overview = await buildWorktreeOverview(ctx);
          sendJson(res, 200, { ok: true, ...overview });
        } catch (error) {
          sendJson(res, 500, {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      },
    });
  }, 'dsh-git-worktrees: overview route');

  ctx.effect(
    () =>
      registerPostRoute(CREATE_ROUTE, async (body, res) => {
        const result = await createWorkspaceWorktree(ctx, body);
        if (!result.ok) {
          sendJson(res, result.status ?? 400, { ok: false, error: result.error });
          return;
        }
        sendJson(res, 200, result);
      }),
    'dsh-git-worktrees: create route'
  );

  ctx.effect(
    () =>
      registerPostRoute(REGISTER_ROUTE, async (body, res) => {
        const rawPath = typeof body?.path === 'string' ? body.path.trim() : '';
        if (!rawPath) {
          sendJson(res, 400, { ok: false, error: 'path is required' });
          return;
        }
        const canonical = await realpath(rawPath).catch(() => resolve(rawPath));
        const title =
          typeof body?.title === 'string' && body.title.trim()
            ? body.title.trim()
            : basename(canonical);
        const ws = await ctx.workspaceRegistry.create(canonical, title);
        sendJson(res, 200, {
          ok: true,
          workspace: {
            workspaceId: ws.id,
            path: ws.path,
            title: ws.title,
          },
        });
      }),
    'dsh-git-worktrees: register route'
  );

  ctx.effect(
    () =>
      registerPostRoute(REMOVE_ROUTE, async (body, res) => {
        const result = await removeWorkspaceWorktree(ctx, body);
        if (!result.ok) {
          sendJson(res, result.status ?? 400, { ok: false, error: result.error });
          return;
        }
        sendJson(res, 200, result);
      }),
    'dsh-git-worktrees: remove route'
  );
}
