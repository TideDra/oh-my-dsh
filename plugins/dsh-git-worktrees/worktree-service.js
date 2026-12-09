import { execFile } from 'node:child_process';
import { access, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const GIT_TIMEOUT_MS = 20_000;
const GIT_MAX_BUFFER = 4 * 1024 * 1024;

async function runGit(cwd, args) {
  try {
    const { stdout, stderr } = await execFileAsync('git', ['-C', cwd, ...args], {
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
      },
    });
    return { stdout: String(stdout ?? ''), stderr: String(stderr ?? '') };
  } catch (error) {
    const stderr = typeof error?.stderr === 'string' ? error.stderr.trim() : '';
    const stdout = typeof error?.stdout === 'string' ? error.stdout.trim() : '';
    const msg = stderr || stdout || (error instanceof Error ? error.message : String(error));
    const err = new Error(msg);
    err.cause = error;
    throw err;
  }
}

async function pathExists(targetPath) {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

export function sanitizeWorktreeName(rawName) {
  const trimmed = typeof rawName === 'string' ? rawName.trim() : '';
  if (!trimmed) {
    throw new Error('Worktree name is required');
  }
  const normalized = trimmed.replaceAll('\\', '/').replace(/^\/+|\/+$/g, '');
  if (!normalized || normalized === '.' || normalized === '..') {
    throw new Error('Invalid worktree name');
  }
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || /[\0\r\n\t:]/.test(seg)) {
      throw new Error(`Invalid worktree name segment: "${seg}"`);
    }
  }
  return normalized;
}

export function parseWorktreeListPorcelain(output) {
  const entries = [];
  const blocks = String(output ?? '')
    .split(/\r?\n\r?\n+/)
    .map((b) => b.trim())
    .filter(Boolean);

  for (const block of blocks) {
    const lines = block.split(/\r?\n/);
    const entry = {
      path: '',
      head: '',
      branch: null,
      detached: false,
      bare: false,
      locked: false,
      prunable: false,
    };
    for (const line of lines) {
      if (line.startsWith('worktree ')) {
        entry.path = line.slice('worktree '.length).trim();
      } else if (line.startsWith('HEAD ')) {
        entry.head = line.slice('HEAD '.length).trim();
      } else if (line.startsWith('branch ')) {
        const ref = line.slice('branch '.length).trim();
        entry.branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
      } else if (line === 'detached') {
        entry.detached = true;
      } else if (line === 'bare') {
        entry.bare = true;
      } else if (line === 'locked' || line.startsWith('locked ')) {
        entry.locked = true;
      } else if (line === 'prunable' || line.startsWith('prunable ')) {
        entry.prunable = true;
      }
    }
    if (entry.path) {
      entries.push(entry);
    }
  }
  return entries;
}

export async function inspectGitWorkspace(dirPath) {
  if (typeof dirPath !== 'string' || !dirPath.trim()) {
    return { isGitRepo: false };
  }
  if (!(await pathExists(dirPath))) {
    return { isGitRepo: false };
  }

  let currentRoot;
  let gitCommonDir;
  try {
    const top = await runGit(dirPath, ['rev-parse', '--show-toplevel']);
    currentRoot = await realpath(top.stdout.trim()).catch(() => resolve(top.stdout.trim()));
    const common = await runGit(dirPath, ['rev-parse', '--git-common-dir']);
    const rawCommon = common.stdout.trim();
    const absCommon = isAbsolute(rawCommon) ? rawCommon : resolve(currentRoot, rawCommon);
    gitCommonDir = await realpath(absCommon).catch(() => absCommon);
  } catch {
    return { isGitRepo: false };
  }

  const { stdout: listOut } = await runGit(currentRoot, ['worktree', 'list', '--porcelain']);
  const rawWorktrees = parseWorktreeListPorcelain(listOut);

  const worktrees = [];
  for (let i = 0; i < rawWorktrees.length; i += 1) {
    const wt = rawWorktrees[i];
    const canonicalPath = await realpath(wt.path).catch(() => resolve(wt.path));
    worktrees.push({
      path: canonicalPath,
      head: wt.head ? wt.head.slice(0, 8) : '',
      branch: wt.branch ?? (wt.detached ? `detached@${(wt.head || '').slice(0, 7)}` : 'HEAD'),
      detached: wt.detached,
      bare: wt.bare,
      locked: wt.locked,
      prunable: wt.prunable,
      isMain: i === 0,
    });
  }

  const mainRoot = worktrees[0]?.path ?? currentRoot;

  let branches = [];
  try {
    const { stdout: branchOut } = await runGit(mainRoot, [
      'for-each-ref',
      '--format=%(refname:short)',
      'refs/heads',
    ]);
    branches = branchOut
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    branches = [];
  }

  return {
    isGitRepo: true,
    currentRoot,
    mainRoot,
    gitCommonDir,
    worktrees,
    branches,
  };
}

async function ensureWorktreesExcluded(mainRoot, gitCommonDir) {
  try {
    await runGit(mainRoot, ['check-ignore', '-q', '.worktrees']);
    return;
  } catch {
    // Not ignored yet; add to .git/info/exclude so tracked .gitignore stays untouched
  }

  const infoDir = join(gitCommonDir, 'info');
  const excludeFile = join(infoDir, 'exclude');
  await mkdir(infoDir, { recursive: true });

  let existing = '';
  try {
    existing = await readFile(excludeFile, 'utf8');
  } catch {
    existing = '';
  }

  const lines = existing.split(/\r?\n/);
  if (lines.some((line) => line.trim() === '.worktrees/' || line.trim() === '.worktrees')) {
    return;
  }

  const prefix = existing && !existing.endsWith('\n') ? '\n' : '';
  await writeFile(excludeFile, `${existing}${prefix}.worktrees/\n`, 'utf8');
}

export async function createWorktree({
  repoDir,
  name,
  branch,
  baseRef = 'HEAD',
  useExistingBranch = false,
}) {
  const info = await inspectGitWorkspace(repoDir);
  if (!info.isGitRepo) {
    throw new Error(`Directory is not a Git repository: ${repoDir}`);
  }

  const safeName = sanitizeWorktreeName(name);
  const targetPath = resolve(info.mainRoot, '.worktrees', safeName);
  if (await pathExists(targetPath)) {
    throw new Error(`Worktree directory already exists: ${targetPath}`);
  }

  const resolvedBranch = (typeof branch === 'string' ? branch.trim() : '') || safeName;
  const resolvedBase = (typeof baseRef === 'string' ? baseRef.trim() : '') || 'HEAD';

  await mkdir(dirname(targetPath), { recursive: true });
  await ensureWorktreesExcluded(info.mainRoot, info.gitCommonDir);

  if (useExistingBranch) {
    await runGit(info.mainRoot, ['worktree', 'add', targetPath, resolvedBranch]);
  } else {
    await runGit(info.mainRoot, ['worktree', 'add', '-b', resolvedBranch, targetPath, resolvedBase]);
  }

  const canonicalPath = await realpath(targetPath).catch(() => targetPath);
  const updated = await inspectGitWorkspace(info.mainRoot);
  const created = updated.worktrees.find((wt) => wt.path === canonicalPath) ?? {
    path: canonicalPath,
    branch: resolvedBranch,
    head: '',
    detached: false,
    bare: false,
    locked: false,
    prunable: false,
    isMain: false,
  };

  return {
    name: safeName,
    mainRoot: info.mainRoot,
    gitCommonDir: info.gitCommonDir,
    worktree: created,
  };
}

export async function removeWorktree({ repoDir, worktreePath, force = false }) {
  const info = await inspectGitWorkspace(repoDir);
  if (!info.isGitRepo) {
    throw new Error(`Directory is not a Git repository: ${repoDir}`);
  }

  const canonicalTarget = await realpath(worktreePath).catch(() => resolve(worktreePath));
  const match = info.worktrees.find((wt) => wt.path === canonicalTarget);
  if (!match) {
    throw new Error(`Worktree not found in repository: ${worktreePath}`);
  }
  if (match.isMain) {
    throw new Error('Cannot remove the main repository worktree');
  }

  const args = ['worktree', 'remove'];
  if (force) args.push('--force');
  args.push(canonicalTarget);

  await runGit(info.mainRoot, args);
  await runGit(info.mainRoot, ['worktree', 'prune']).catch(() => {});

  return {
    removedPath: canonicalTarget,
    mainRoot: info.mainRoot,
  };
}
