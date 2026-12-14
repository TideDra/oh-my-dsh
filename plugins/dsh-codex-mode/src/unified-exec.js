import { spawn as spawnChild } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { delimiter, isAbsolute, resolve as resolvePath } from 'node:path'
import { Buffer } from 'node:buffer'
import { importDshPackage, resolveBundledRipgrepDir, resolveHostNodePty } from './dsh-deps.js'
import { normalizeRequestedSandboxMode } from './patch-tool.js'
import {
  DEFAULT_MAX_OUTPUT_TOKENS,
  HeadTailBuffer,
  UNIFIED_EXEC_OUTPUT_MAX_BYTES,
  renderCapturedStream,
} from './truncation.js'

const MAX_UNIFIED_EXEC_PROCESSES = 64
const DEFAULT_EXEC_YIELD_MS = 10_000
const MIN_YIELD_MS = 250
const MAX_EXEC_YIELD_MS = 30_000
const DEFAULT_WRITE_YIELD_MS = 250
const MAX_WRITE_YIELD_MS = 30_000
const MIN_EMPTY_POLL_YIELD_MS = 5_000
const MAX_EMPTY_POLL_YIELD_MS = 300_000
/** Short grace window after direct shell process exits when backgrounded descendants keep stdio open. */
const ORPHAN_STDIO_GRACE_MS = 50

/**
 * Non-interactive environment baseline matching `UNIFIED_EXEC_ENV` in
 * `codex-rs/core/src/unified_exec/process_manager.rs`.
 */
const UNIFIED_EXEC_ENV = {
  NO_COLOR: '1',
  TERM: 'dumb',
  LANG: 'C.UTF-8',
  LC_CTYPE: 'C.UTF-8',
  LC_ALL: 'C.UTF-8',
  COLORTERM: '',
  PAGER: 'cat',
  GIT_PAGER: 'cat',
  GH_PAGER: 'cat',
  CODEX_CI: '1',
}

let cachedNodePty
function loadNodePty(ctx) {
  if (cachedNodePty !== undefined) return cachedNodePty
  cachedNodePty = resolveHostNodePty(ctx)
  return cachedNodePty
}

let cachedRipgrepDir
function getBundledRipgrepDir(ctx) {
  if (cachedRipgrepDir !== undefined) return cachedRipgrepDir
  cachedRipgrepDir = resolveBundledRipgrepDir(ctx)
  return cachedRipgrepDir
}

function clamp(value, min, max) {
  return Math.min(Math.max(Math.trunc(value), min), max)
}

function randomChunkId() {
  return randomBytes(3).toString('hex')
}

/**
 * Collect live descendant PIDs still parented under `rootPid` via Linux `/proc/<pid>/task/<pid>/children`
 * (children-first order so signalling leaves before parents cleanly interrupts foreground subtrees
 * without touching intentionally detached/reparented daemons under PID 1).
 *
 * @param {number} rootPid
 * @returns {number[]}
 */
export function collectProcessSubtreePids(rootPid) {
  if (!Number.isInteger(rootPid) || rootPid <= 1 || process.platform !== 'linux') {
    return Number.isInteger(rootPid) && rootPid > 1 ? [rootPid] : []
  }
  const visited = new Set()
  const ordered = []

  const walk = (pid) => {
    if (visited.has(pid)) return
    visited.add(pid)
    let childrenRaw = ''
    try {
      childrenRaw = readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').trim()
    } catch {
      // Fallback: task might have exited or /proc layout unavailable
    }
    if (childrenRaw.length > 0) {
      for (const token of childrenRaw.split(/\s+/u)) {
        const childPid = Number.parseInt(token, 10)
        if (Number.isInteger(childPid) && childPid > 1) {
          walk(childPid)
        }
      }
    }
    ordered.push(pid)
  }

  walk(rootPid)
  return ordered
}

/**
 * Send a signal to a spawned process group (`killpg(-pgid, sig)` matching
 * `codex-rs/utils/pty/src/process_group.rs`), with per-member `/proc` subtree fallback.
 *
 * Because each `exec_command` child is spawned with `detached: true` (`setsid()` / own PGID = child.pid),
 * `process.kill(-pid, sig)` atomically terminates all foreground/background children and grandchildren
 * that remain in that command's process group, eliminating orphan processes on the host.
 *
 * @param {import('node:child_process').ChildProcess} child
 * @param {NodeJS.Signals} sig
 */
function signalPipeProcessGroup(child, sig) {
  const pid = child.pid
  if (typeof pid === 'number' && pid > 1 && process.platform !== 'win32') {
    let groupSignalled = false
    try {
      process.kill(-pid, sig)
      groupSignalled = true
    } catch {}

    // Fallback / supplement: also signal any still-parented descendants in `/proc`
    // in case a sandbox wrapper changed PGID without detaching its parent chain.
    const targets = collectProcessSubtreePids(pid)
    for (const targetPid of targets) {
      try {
        process.kill(targetPid, sig)
        groupSignalled = true
      } catch {}
    }
    if (groupSignalled) return
  }
  try {
    child.kill(sig)
  } catch {}
}

/**
 * Terminate a PTY session and its entire foreground/background process group (`-pty.pid`).
 * @param {any} ptyProcess
 * @param {NodeJS.Signals} sig
 */
function killPtyProcessGroup(ptyProcess, sig = 'SIGKILL') {
  const pid = ptyProcess?.pid
  if (typeof pid === 'number' && pid > 1 && process.platform !== 'win32') {
    try {
      process.kill(-pid, sig)
    } catch {}
  }
  try {
    ptyProcess.kill(sig)
  } catch {}
}

/**
 * Detect shell invocations of `apply_patch` (e.g. `apply_patch <<'EOF'\n*** Begin Patch...`)
 * so models with strong Codex shell muscle-memory automatically route through DSH's audited
 * `apply_patch` tool (`codex-rs/core/src/tools/handlers/exec_command.rs:intercept_apply_patch`).
 *
 * @param {string} cmd
 * @returns {{ kind: 'none' } | { kind: 'patch', patch: string } | { kind: 'bare_patch_error' }}
 */
export function detectApplyPatchInvocation(cmd) {
  const trimmed = cmd.trim()
  if (trimmed.startsWith('*** Begin Patch') && trimmed.endsWith('*** End Patch')) {
    return { kind: 'bare_patch_error' }
  }
  const heredocMatch =
    /^apply_patch(?:\s+--?\S+)*\s+<<-?\s*(['"]?)([A-Za-z0-9_]+)\1[ \t]*\r?\n([\s\S]*?)\r?\n\2[ \t]*$/u.exec(
      trimmed,
    )
  if (heredocMatch !== null) {
    const body = heredocMatch[3]
    if (body.includes('*** Begin Patch')) {
      return { kind: 'patch', patch: body }
    }
  }
  const singleArgMatch = /^apply_patch\s+(['"])([\s\S]*)\1$/u.exec(trimmed)
  if (singleArgMatch !== null && singleArgMatch[2].includes('*** Begin Patch')) {
    const quote = singleArgMatch[1]
    const rawBody = singleArgMatch[2]
    const unescaped =
      quote === "'" ? rawBody : rawBody.replaceAll('\\n', '\n').replaceAll('\\"', '"')
    return { kind: 'patch', patch: unescaped }
  }
  return { kind: 'none' }
}

function normalizePtyOutput(text) {
  return text.replaceAll('\r\n', '\n')
}

/**
 * Represents one running or recently exited unified_exec session (either pipe-backed or PTY-backed).
 */
class UnifiedExecProcess {
  constructor(opts) {
    this.sessionId = opts.sessionId
    this.command = opts.command
    this.workdir = opts.workdir
    this.tty = opts.tty
    this.sandboxPolicy = opts.sandboxPolicy
    this.escalated = opts.escalated
    this.confinement = opts.confinement
    this.buffer = new HeadTailBuffer(UNIFIED_EXEC_OUTPUT_MAX_BYTES)
    this.stderrTail = ''
    this.exited = false
    this.visible = false
    this.interactions = 0
    /** @type {number | null} */
    this.exitCode = null
    /** @type {string | null} */
    this.exitSignal = null
    this.lastTouchedAt = Date.now()
    /** @type {Set<() => void>} */
    this.waiters = new Set()
    /** @type {import('node:child_process').ChildProcess | undefined} */
    this.child = undefined
    /** @type {any} */
    this.ptyProcess = undefined
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    this.flushTimer = undefined
  }

  clearFlushTimer() {
    if (this.flushTimer !== undefined) {
      clearTimeout(this.flushTimer)
      this.flushTimer = undefined
    }
  }

  markExited() {
    if (this.exited) return
    this.clearFlushTimer()
    this.exited = true
    if (this.child !== undefined) {
      this.child.stdout?.unref?.()
      this.child.stderr?.unref?.()
      this.child.stdin?.unref?.()
    }
    this.notifyDataOrExit()
  }

  notifyDataOrExit() {
    for (const wake of this.waiters) wake()
  }

  appendStderrDiag(chunk) {
    const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
    this.stderrTail = (this.stderrTail + text).slice(-16_384)
  }

  /**
   * Wait until the process exits (zero-delay wakeup on EOF/close!) OR `yieldTimeMs` elapses,
   * or abort early if `signal` fires.
   *
   * @param {number} yieldTimeMs
   * @param {AbortSignal | undefined} signal
   */
  async waitSlice(yieldTimeMs, signal) {
    const start = performance.now()
    if (!this.exited && yieldTimeMs > 0) {
      await new Promise((resolve) => {
        let settled = false
        let timer
        const finish = () => {
          if (settled) return
          settled = true
          if (timer !== undefined) clearTimeout(timer)
          this.waiters.delete(onWake)
          signal?.removeEventListener('abort', onAbort)
          resolve()
        }
        const onWake = () => {
          if (this.exited) finish()
        }
        const onAbort = () => finish()

        this.waiters.add(onWake)
        if (signal !== undefined) {
          if (signal.aborted) {
            finish()
            return
          }
          signal.addEventListener('abort', onAbort, { once: true })
        }
        timer = setTimeout(finish, yieldTimeMs)
      })
    }
    const wallSeconds = (performance.now() - start) / 1000
    const drained = this.buffer.drain()
    return {
      wallSeconds,
      rawOutput: this.tty ? normalizePtyOutput(drained.text) : drained.text,
      omittedBytes: drained.omittedBytes,
      exited: this.exited,
      exitCode: this.exitCode,
      exitSignal: this.exitSignal,
    }
  }

  /**
   * Write characters or control signals to the running process.
   * @param {string} chars
   */
  write(chars) {
    this.lastTouchedAt = Date.now()
    if (chars.length === 0) return
    if (this.exited) return

    if (this.tty && this.ptyProcess !== undefined) {
      this.ptyProcess.write(chars)
      return
    }

    if (this.child !== undefined) {
      if (chars === '\x03') {
        signalPipeProcessGroup(this.child, 'SIGINT')
        return
      }
      if (this.child.stdin && !this.child.stdin.destroyed && this.child.stdin.writable) {
        this.child.stdin.write(chars)
      }
    }
  }

  /**
   * Strictly terminate and reap the entire process group on agent/host disposal
   * (`ProcessHandle::drop` -> `kill_process_group` in `codex-rs/utils/pty/src/process.rs`),
   * preventing leaked orphan processes on long-running hosts (`dsh web` / CLI exit).
   */
  closeForCleanup() {
    this.clearFlushTimer()
    try {
      if (this.ptyProcess !== undefined) {
        killPtyProcessGroup(this.ptyProcess, 'SIGKILL')
      } else if (this.child !== undefined) {
        signalPipeProcessGroup(this.child, 'SIGKILL')
        this.child.stdin?.destroy()
        this.child.stdout?.destroy()
        this.child.stderr?.destroy()
        this.child.unref()
      }
    } catch {}
  }

  forceKill() {
    this.closeForCleanup()
  }
}

/**
 * Per-agent pool of UnifiedExecProcess instances.
 */
class UnifiedExecPool {
  constructor() {
    this.nextId = 1
    /** @type {Map<number, UnifiedExecProcess>} */
    this.sessions = new Map()
    /** @type {Set<UnifiedExecProcess>} */
    this.completedGroups = new Set()
  }

  allocateId() {
    const id = this.nextId
    this.nextId += 1
    return id
  }

  /** @param {UnifiedExecProcess} proc */
  insert(proc) {
    if (this.sessions.size >= MAX_UNIFIED_EXEC_PROCESSES) {
      let candidateId
      let oldestTime = Infinity
      for (const [id, entry] of this.sessions) {
        if (entry.exited && entry.lastTouchedAt < oldestTime) {
          oldestTime = entry.lastTouchedAt
          candidateId = id
        }
      }
      if (candidateId === undefined) {
        for (const [id, entry] of this.sessions) {
          if (entry.lastTouchedAt < oldestTime) {
            oldestTime = entry.lastTouchedAt
            candidateId = id
          }
        }
      }
      if (candidateId !== undefined) {
        const evicted = this.sessions.get(candidateId)
        evicted?.forceKill()
        this.sessions.delete(candidateId)
      }
    }
    this.sessions.set(proc.sessionId, proc)
  }

  /** @param {number} id */
  get(id) {
    return this.sessions.get(id)
  }

  /**
   * Release a completed direct session slot while retaining its process-group handle
   * until agent/process disposal (matching `ProcessHandle::drop` in `codex-rs`:
   * backgrounded subshells inside the same PGID live during the session turn if needed,
   * and are deterministically reaped on session/process exit without leaking orphans).
   *
   * @param {number} id
   */
  retireCompleted(id) {
    const proc = this.sessions.get(id)
    if (proc !== undefined) {
      this.sessions.delete(id)
      this.completedGroups.add(proc)
      if (this.completedGroups.size > MAX_UNIFIED_EXEC_PROCESSES * 2) {
        const oldest = this.completedGroups.values().next().value
        oldest?.closeForCleanup()
        if (oldest !== undefined) this.completedGroups.delete(oldest)
      }
    }
  }

  disposeAll() {
    for (const proc of this.sessions.values()) {
      proc.closeForCleanup()
    }
    this.sessions.clear()
    for (const proc of this.completedGroups) {
      proc.closeForCleanup()
    }
    this.completedGroups.clear()
  }
}

/**
 * Format the model-facing output envelope matching `codex-rs/core/src/tools/context.rs:549`.
 */
export function formatUnifiedExecResponse({
  chunkId,
  wallSeconds,
  exited,
  exitCode,
  exitSignal,
  sessionId,
  rawOutput,
  omittedBytes = 0,
  maxOutputTokens,
  sandboxNotes = [],
}) {
  const truncated = renderCapturedStream({
    text: rawOutput,
    omittedBytes,
    maxOutputTokens,
  })
  const lines = [
    `Chunk ID: ${chunkId}`,
    `Wall time: ${wallSeconds.toFixed(4)} seconds`,
  ]
  if (exited) {
    if (exitSignal !== null && exitCode === null) {
      lines.push(`Process terminated by signal ${exitSignal}`)
    } else {
      lines.push(`Process exited with code ${exitCode ?? 0}`)
    }
  } else {
    lines.push(`Process running with session ID ${sessionId}`)
  }
  if (truncated.truncated) {
    lines.push(`Original token count: ${truncated.originalTokenCount}`)
  }
  for (const note of sandboxNotes) {
    lines.push(note)
  }
  lines.push('Output:')
  if (truncated.text.length > 0) {
    lines.push(truncated.text)
  }
  return lines.join('\n')
}

export function buildUnifiedExecStruct({
  chunkId,
  wallSeconds,
  exited,
  exitCode,
  exitSignal,
  sessionId,
  rawOutput,
  omittedBytes = 0,
  maxOutputTokens,
  sandboxNotes = [],
}) {
  const truncated = renderCapturedStream({
    text: rawOutput,
    omittedBytes,
    maxOutputTokens,
  })
  const outputBody =
    sandboxNotes.length > 0
      ? `${sandboxNotes.join('\n')}${truncated.text.length > 0 ? `\n${truncated.text}` : ''}`
      : truncated.text
  const formatted = formatUnifiedExecResponse({
    chunkId,
    wallSeconds,
    exited,
    exitCode,
    exitSignal,
    sessionId,
    rawOutput,
    omittedBytes,
    maxOutputTokens,
    sandboxNotes,
  })
  return {
    chunkId,
    wallSeconds,
    exited,
    exitCode: exited ? (exitCode ?? 0) : null,
    exitSignal,
    sessionId: exited ? null : sessionId,
    truncated: truncated.truncated,
    originalTokenCount: truncated.originalTokenCount,
    output: outputBody,
    formatted,
    outputPreview: rawOutput.slice(0, 4000),
  }
}

async function resolveWorkdir(ctx, exec, rawWorkdir) {
  const baseCwd =
    exec.agent !== undefined
      ? await ctx.workingDirectory.ensure(exec.agent, exec.signal)
      : process.cwd()
  if (typeof rawWorkdir !== 'string' || rawWorkdir.trim() === '') {
    return baseCwd
  }
  const trimmedWorkdir = rawWorkdir.trim()
  const candidate = isAbsolute(trimmedWorkdir) ? trimmedWorkdir : resolvePath(baseCwd, trimmedWorkdir)
  let info
  try {
    info = await stat(candidate)
  } catch {
    throw new Error(`exec_command: working directory does not exist: ${JSON.stringify(rawWorkdir)}`)
  }
  if (!info.isDirectory()) {
    throw new Error(`exec_command: working directory is not a directory: ${JSON.stringify(rawWorkdir)}`)
  }
  return candidate
}

async function resolveCommandSandboxPolicy(ctx, args, exec, hasSandboxService, sandboxDeps) {
  const { approveEscalation, validateEscalationArgs } = sandboxDeps
  const policyService = ctx.get('sandboxPolicy')
  if (!hasSandboxService || policyService === undefined) {
    return { policy: undefined, escalated: false }
  }
  const standing = policyService.resolve({
    ...(exec.agent !== undefined ? { session: exec.agent.session } : {}),
  })
  const requestedMode = normalizeRequestedSandboxMode(args.sandbox_permissions, standing.mode)
  const justification =
    requestedMode === undefined &&
    (args.justification === undefined || args.justification.trim() === '')
      ? undefined
      : args.justification

  if (args.sandbox_permissions === undefined && justification !== undefined) {
    validateEscalationArgs(undefined, justification)
  }
  if (requestedMode === undefined) {
    return { policy: standing, escalated: false }
  }
  validateEscalationArgs(requestedMode, justification)

  const approvedMode = await approveEscalation(
    {
      requestedMode,
      justification,
      effectiveMode: standing.mode,
      subject: 'command',
    },
    {
      approver: ctx.get('approval'),
      agent: exec.agent,
      callId: exec.callId,
      toolName: 'exec_command',
      signal: exec.signal,
    },
  )

  return {
    policy: {
      ...standing,
      mode: approvedMode,
    },
    escalated: approvedMode !== standing.mode,
  }
}

function buildChildEnvironment(ctx, exec, tty, scrubbedParentEnv) {
  const parentEnv = scrubbedParentEnv()
  const dshVars = ctx.get('shellEnv')?.collect(exec) ?? {}
  const rgDir = getBundledRipgrepDir(ctx)
  let pathValue = parentEnv.PATH ?? process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin'
  if (rgDir !== null && !pathValue.split(delimiter).includes(rgDir)) {
    pathValue = `${pathValue}${delimiter}${rgDir}`
  }
  return {
    ...parentEnv,
    PATH: pathValue,
    ...UNIFIED_EXEC_ENV,
    ...(tty ? { TERM: 'xterm-256color' } : {}),
    ...dshVars,
  }
}

function resolveShellArgv(cmd, shellOption, loginOption) {
  if (process.platform === 'win32') {
    const shell = shellOption && shellOption.trim() !== '' ? shellOption : 'powershell.exe'
    return [shell, '-NoLogo', '-NoProfile', '-Command', cmd]
  }
  const shell = shellOption && shellOption.trim() !== '' ? shellOption : '/bin/bash'
  const login = loginOption ?? false
  return [shell, login ? '-lc' : '-c', cmd]
}

const EXEC_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    chunkId: { type: 'string', required: true },
    wallSeconds: { type: 'number', required: true },
    exited: { type: 'boolean', required: true },
    exitCode: { oneOf: [{ type: 'integer' }, { type: 'null' }], required: true },
    exitSignal: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
    sessionId: { oneOf: [{ type: 'integer' }, { type: 'null' }], required: true },
    truncated: { type: 'boolean', required: true },
    originalTokenCount: { type: 'integer', required: true },
    output: { type: 'string', required: true },
    formatted: { type: 'string', required: true },
    outputPreview: { type: 'string', required: true },
  },
}

/** @type {WeakMap<object, UnifiedExecPool>} */
const LIVE_POOLS_BY_AGENT = new WeakMap()

// Native command_sessions only advertises handles returned by exec_command.
// Leave uncollected exits visible until the caller polls them.
export function commandSessions(agent) {
  const pool = LIVE_POOLS_BY_AGENT.get(agent)
  const entries = [...(pool?.sessions.values() ?? [])].filter(p => p.visible)
    .sort((a, b) => a.sessionId - b.sessionId)
  const parts = []
  for (const [exited, label] of [[false, 'running'], [true, 'exited; poll to collect']]) {
    const ids = entries.slice(0, 16).filter(p => p.exited === exited)
      .map(p => String(p.sessionId) + (p.interactions ? ' (in use)' : ''))
    if (ids.length) parts.push(label + ' ' + ids.join(' '))
  }
  if (entries.length > 16) parts.push((entries.length - 16) + ' omitted')
  return parts.join(' | ') || 'none'
}

/**
 * Terminate and remove one unified_exec session owned by `agent` (used when a background
 * CodeMode `exec` cell is terminated before `tools.exec_command` ever returned `session_id`).
 *
 * @param {object | undefined} agent
 * @param {number | null | undefined} sessionId
 */
export function killUnifiedExecSession(agent, sessionId) {
  if (agent === undefined || typeof sessionId !== 'number') return
  const pool = LIVE_POOLS_BY_AGENT.get(agent)
  const proc = pool?.get(sessionId)
  if (proc !== undefined) {
    proc.forceKill()
    pool.sessions.delete(sessionId)
  }
}

/**
 * Register Codex CLI-aligned `exec_command` and `write_stdin` tools on `ctx.tools`.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export async function registerUnifiedExecTools(ctx, regOptions = {}) {
  const [{ defineTool }, { scrubbedParentEnv }, sandboxDeps] = await Promise.all([
    importDshPackage('@deepseek-ai/dsh-tools', ctx),
    importDshPackage('@deepseek-ai/dsh-subprocess', ctx),
    importDshPackage('@deepseek-ai/dsh-sandbox', ctx),
  ])
  const {
    ESCALATION_TARGETS,
    SandboxUnavailableError,
    approveEscalation,
    classifyRunnerFailure,
    escalationHintMarker,
    isRunnerSpawnFailure,
    matchesSignature,
    sandboxDenialMarker,
    sandboxPermissionsDescription,
  } = sandboxDeps

  /** @type {Map<object, UnifiedExecPool>} */
  const poolsByOwner = new Map()
  const globalPool = new UnifiedExecPool()

  function poolFor(exec) {
    if (exec.agent === undefined) return globalPool
    let pool = poolsByOwner.get(exec.agent)
    if (pool === undefined) {
      pool = new UnifiedExecPool()
      poolsByOwner.set(exec.agent, pool)
      LIVE_POOLS_BY_AGENT.set(exec.agent, pool)
    }
    return pool
  }

  const cleanupAllPools = () => {
    for (const pool of poolsByOwner.values()) {
      pool.disposeAll()
    }
    poolsByOwner.clear()
    globalPool.disposeAll()
  }

  ctx.on('agent/disposed', ({ agent }) => {
    const pool = poolsByOwner.get(agent)
    if (pool !== undefined) {
      pool.disposeAll()
      poolsByOwner.delete(agent)
    }
  })

  ctx.effect(() => {
    const onProcessExit = () => cleanupAllPools()
    process.on('exit', onProcessExit)
    return () => {
      process.off('exit', onProcessExit)
      cleanupAllPools()
    }
  })

  const hasSandbox = ctx.get('sandbox') !== undefined && ctx.get('sandboxPolicy') !== undefined
  const escalationParameters = hasSandbox
    ? {
        sandbox_permissions: {
          type: 'string',
          enum: ['use_default', 'require_escalated', ...ESCALATION_TARGETS],
          description: `${sandboxPermissionsDescription('command')} Leave omitted or set "use_default" unless retrying a sandbox denial.`,
        },
        justification: {
          type: 'string',
          description:
            'Required only when requesting wider sandbox_permissions: one concise sentence explaining why this command needs wider access.',
        },
      }
    : {}

  const registerTool = (def, predicate) => {
    if (regOptions.toolHost?.register) {
      regOptions.toolHost.register(def, predicate)
    } else if (predicate) {
      ctx.tools.register(def, { when: predicate })
    } else {
      ctx.tools.register(def)
    }
  }

  registerTool(
    defineTool({
      name: 'exec_command',
      description: 'Runs a command in a PTY, returning output or a session ID for ongoing interaction.',
      parameters: {
        cmd: {
          type: 'string',
          required: true,
          description: 'Shell command to execute.',
        },
        workdir: {
          type: 'string',
          description: 'Working directory for the command. Defaults to the turn cwd.',
        },
        tty: {
          type: 'boolean',
          description: 'True allocates a PTY for the command; false or omitted uses plain pipes.',
        },
        yield_time_ms: {
          type: 'number',
          description: 'Wait before yielding output. Defaults to 10000 ms; effective range is 250-30000 ms.',
        },
        max_output_tokens: {
          type: 'number',
          description:
            'Output token budget. Defaults to 10000 tokens; larger requests may be capped by policy.',
        },
        shell: {
          type: 'string',
          description: "Shell binary to launch. Defaults to the user's default shell.",
        },
        login: {
          type: 'boolean',
          description: 'True runs the shell with -l/-i semantics; false disables them. Defaults to true.',
        },
        prefix_rule: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Reusable approval prefix for `cmd`, only with `sandbox_permissions: "require_escalated"`; for example ["git", "pull"].',
        },
        ...escalationParameters,
      },
      output: {
        schema: EXEC_OUTPUT_SCHEMA,
        render: (_args, value) => [{ type: 'text', text: value.formatted }],
      },
      isConcurrencySafe: (args) => {
        if (typeof args.cmd === 'string' && detectApplyPatchInvocation(args.cmd).kind === 'patch') {
          return false
        }
        return (
          args.sandbox_permissions === undefined || args.sandbox_permissions === 'use_default'
        )
      },
      async execute(args, exec) {
        // 1. Intercept accidental shell `apply_patch <<'EOF'` invocations and route to `apply_patch`
        const patchIntercept = detectApplyPatchInvocation(args.cmd)
        if (patchIntercept.kind === 'bare_patch_error') {
          throw new Error(
            'patch text detected in exec_command without calling the apply_patch tool. Call the `apply_patch` tool directly with `{ "input": "*** Begin Patch\\n...\\n*** End Patch" }`.',
          )
        }
        if (patchIntercept.kind === 'patch') {
          const patchTool =
            regOptions.toolHost?.getLocalTool?.('apply_patch') ??
            ctx.tools.get('apply_patch', exec.agent)
          if (patchTool !== undefined) {
            const start = performance.now()
            const patchArgs = {
              input: patchIntercept.patch,
              ...(args.sandbox_permissions !== undefined
                ? {
                    sandbox_permissions: args.sandbox_permissions,
                    ...(args.justification !== undefined ? { justification: args.justification } : {}),
                  }
                : {}),
            }
            const patchVal = await patchTool.execute(patchArgs, exec)
            const renderedBlocks = patchTool.output.render(patchArgs, patchVal)
            const renderedText = renderedBlocks
              .filter((b) => b.type === 'text')
              .map((b) => b.text)
              .join('\n')
            const wallSeconds = (performance.now() - start) / 1000
            const chunkId = randomChunkId()
            return buildUnifiedExecStruct({
              chunkId,
              wallSeconds,
              exited: true,
              exitCode: 0,
              exitSignal: null,
              sessionId: null,
              rawOutput: renderedText,
              maxOutputTokens: args.max_output_tokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
            })
          }
        }

        const workdir = await resolveWorkdir(ctx, exec, args.workdir)
        const sandboxAvailable =
          ctx.get('sandbox') !== undefined && ctx.get('sandboxPolicy') !== undefined
        const { policy, escalated } = await resolveCommandSandboxPolicy(
          ctx,
          args,
          exec,
          sandboxAvailable,
          sandboxDeps,
        )

        const baseArgv = resolveShellArgv(args.cmd, args.shell, args.login)
        let spawnArgv = baseArgv
        let confinement
        if (policy !== undefined && policy.mode !== 'danger-full-access') {
          const sandbox = ctx.get('sandbox')
          confinement = await sandbox.confine(baseArgv, { ...policy, mode: policy.mode }, exec.signal)
          exec.signal?.throwIfAborted()
          spawnArgv = confinement.argv
        }

        const wantTty = args.tty === true
        const ptyLib = wantTty ? loadNodePty(ctx) : null
        let useTty = wantTty && ptyLib !== null
        const yieldTimeMs = clamp(
          args.yield_time_ms ?? DEFAULT_EXEC_YIELD_MS,
          MIN_YIELD_MS,
          MAX_EXEC_YIELD_MS,
        )
        const maxOutputTokens =
          args.max_output_tokens !== undefined
            ? Math.max(0, Math.trunc(args.max_output_tokens))
            : DEFAULT_MAX_OUTPUT_TOKENS

        const pool = poolFor(exec)
        const sessionId = pool.allocateId()
        const proc = new UnifiedExecProcess({
          sessionId,
          command: args.cmd,
          workdir,
          tty: useTty,
          sandboxPolicy: policy,
          escalated,
          confinement,
        })

        let env = buildChildEnvironment(ctx, exec, useTty, scrubbedParentEnv)

        if (useTty) {
          let ptyProc
          try {
            ptyProc = ptyLib.spawn(spawnArgv[0], spawnArgv.slice(1), {
              name: 'xterm-256color',
              cols: 160,
              rows: 40,
              cwd: workdir,
              env,
            })
          } catch (error) {
            if (
              confinement !== undefined &&
              isRunnerSpawnFailure(error, confinement.argv[0], workdir)
            ) {
              throw new SandboxUnavailableError(policy.mode, String(error))
            }
            if (/forkpty|openpty|posix_openpt/iu.test(String(error))) {
              useTty = false
              proc.tty = false
              env = buildChildEnvironment(ctx, exec, false, scrubbedParentEnv)
            } else {
              throw error
            }
          }
          if (ptyProc !== undefined) {
            proc.ptyProcess = ptyProc
            ptyProc.onData((data) => {
              proc.buffer.push(data)
              proc.appendStderrDiag(data)
              proc.notifyDataOrExit()
            })
            ptyProc.onExit(({ exitCode, signal }) => {
              proc.exitCode = typeof exitCode === 'number' ? exitCode : 0
              proc.exitSignal = signal !== undefined && signal !== 0 ? String(signal) : null
              proc.markExited()
            })
          }
        }

        if (!useTty) {
          // Spawn in its own process group (`detached: true` -> `setsid()` / `pgid = child.pid`),
          // matching `codex-rs/utils/pty/src/process_group.rs:detach_from_tty` so the entire group
          // (including backgrounded grandchildren) can be cleanly reaped with `kill(-pid, SIGKILL)`.
          const child = spawnChild(spawnArgv[0], spawnArgv.slice(1), {
            cwd: workdir,
            env,
            detached: process.platform !== 'win32',
            stdio: ['pipe', 'pipe', 'pipe'],
          })
          proc.child = child
          child.unref()

          let spawnError
          let stdoutEnded = false
          let stderrEnded = false
          let processExited = false

          const checkPipeConverged = () => {
            if (processExited && stdoutEnded && stderrEnded) {
              proc.markExited()
            }
          }

          child.on('error', (err) => {
            spawnError = err
            proc.exitCode = 1
            proc.markExited()
          })
          child.stdout?.on('data', (chunk) => {
            proc.buffer.push(chunk)
            proc.notifyDataOrExit()
          })
          child.stdout?.on('end', () => {
            stdoutEnded = true
            checkPipeConverged()
          })
          child.stderr?.on('data', (chunk) => {
            proc.buffer.push(chunk)
            proc.appendStderrDiag(chunk)
            proc.notifyDataOrExit()
          })
          child.stderr?.on('end', () => {
            stderrEnded = true
            checkPipeConverged()
          })

          // Zero-delay settlement when stdio already hit EOF; otherwise arm a 50ms grace window
          // so backgrounded daemons that forgot to close an inherited fd never stall `exec_command`!
          child.on('exit', (code, sig) => {
            processExited = true
            proc.exitCode = code
            proc.exitSignal = sig
            if (stdoutEnded && stderrEnded) {
              proc.markExited()
            } else if (!proc.exited && proc.flushTimer === undefined) {
              proc.flushTimer = setTimeout(() => {
                proc.flushTimer = undefined
                proc.markExited()
              }, ORPHAN_STDIO_GRACE_MS)
            }
          })
          child.on('close', (code, sig) => {
            if (proc.exitCode === null) proc.exitCode = code
            if (proc.exitSignal === null) proc.exitSignal = sig
            proc.markExited()
          })

          await new Promise((r) => setImmediate(r))
          if (spawnError !== undefined) {
            if (
              confinement !== undefined &&
              isRunnerSpawnFailure(spawnError, confinement.argv[0], workdir)
            ) {
              throw new SandboxUnavailableError(policy.mode, String(spawnError))
            }
            throw spawnError
          }
        }

        pool.insert(proc)
        const slice = await proc.waitSlice(yieldTimeMs, exec.signal)
        if (slice.exited) {
          pool.retireCompleted(sessionId)
        } else {
          proc.visible = true
        }

        const sandboxNotes = []
        if (slice.exited && confinement !== undefined && policy !== undefined) {
          const runnerFailure = classifyRunnerFailure(
            slice.exitCode,
            proc.stderrTail,
            confinement.runnerFailureRules,
          )
          if (runnerFailure !== undefined) {
            throw new SandboxUnavailableError(policy.mode, runnerFailure.detail)
          }
          if (matchesSignature(slice.exitCode, proc.stderrTail, confinement.denialSignatures)) {
            sandboxNotes.push(sandboxDenialMarker(policy.mode))
            sandboxNotes.push(escalationHintMarker('command'))
          }
        }

        const chunkId = randomChunkId()
        return buildUnifiedExecStruct({
          chunkId,
          wallSeconds: slice.wallSeconds,
          exited: slice.exited,
          exitCode: slice.exitCode,
          exitSignal: slice.exitSignal,
          sessionId: slice.exited ? null : sessionId,
          rawOutput: slice.rawOutput,
          omittedBytes: slice.omittedBytes,
          maxOutputTokens,
          sandboxNotes,
        })
      },
      presentCall(args) {
        return {
          card: 'terminal',
          title: args.cmd,
          ...(args.workdir !== undefined ? { cwd: args.workdir } : {}),
        }
      },
      presentResult(args, result) {
        if (result.isError) return undefined
        const text = result.content.find((b) => b.type === 'text')?.text ?? ''
        return {
          card: 'terminal',
          title: args.cmd,
          output: text,
        }
      },
    }),
    regOptions.when,
  )

  registerTool(
    defineTool({
      name: 'write_stdin',
      description: 'Writes characters to an existing unified exec session and returns recent output.',
      parameters: {
        session_id: {
          type: 'integer',
          required: true,
          description: 'Identifier of the running unified exec session.',
        },
        chars: {
          type: 'string',
          description: 'Bytes to write to stdin. Defaults to empty, which polls without writing.',
        },
        yield_time_ms: {
          type: 'number',
          description:
            'Wait before yielding output. Non-empty writes default to 250 ms and cap at 30000 ms; empty polls wait 5000-300000 ms by default.',
        },
        max_output_tokens: {
          type: 'number',
          description:
            'Output token budget. Defaults to 10000 tokens; larger requests may be capped by policy.',
        },
      },
      output: {
        schema: EXEC_OUTPUT_SCHEMA,
        render: (_args, value) => [{ type: 'text', text: value.formatted }],
      },
      isConcurrencySafe: (args) => (args.chars ?? '') === '',
      async execute(args, exec) {
        if (typeof args.session_id !== 'number' || !Number.isInteger(args.session_id) || args.session_id < 1) {
          throw new Error(
            `write_stdin failed: invalid session_id ${JSON.stringify(args.session_id)}. Start a new command with exec_command.`,
          )
        }
        const pool = poolFor(exec)
        const proc = pool.get(args.session_id)
        if (proc === undefined) {
          throw new Error(
            `write_stdin failed: unknown or already closed session_id ${args.session_id}. Start a new command with exec_command.`,
          )
        }

        const chars = args.chars ?? ''

        if (chars.length > 0 && proc.escalated && proc.sandboxPolicy !== undefined) {
          const policySvc = ctx.get('sandboxPolicy')
          const standing = policySvc?.resolve({
            ...(exec.agent !== undefined ? { session: exec.agent.session } : {}),
          })
          if (standing !== undefined && standing.mode !== proc.sandboxPolicy.mode) {
            await approveEscalation(
              {
                requestedMode: proc.sandboxPolicy.mode,
                justification: `Send input to escalated session ${args.session_id} (${proc.command.slice(0, 60)})`,
                effectiveMode: standing.mode,
                subject: 'command',
              },
              {
                approver: ctx.get('approval'),
                agent: exec.agent,
                callId: exec.callId,
                toolName: 'write_stdin',
                signal: exec.signal,
              },
            )
          }
        }

        const yieldTimeMs =
          chars.length === 0
            ? clamp(
                args.yield_time_ms ?? MIN_EMPTY_POLL_YIELD_MS,
                MIN_EMPTY_POLL_YIELD_MS,
                MAX_EMPTY_POLL_YIELD_MS,
              )
            : clamp(
                args.yield_time_ms ?? DEFAULT_WRITE_YIELD_MS,
                MIN_YIELD_MS,
                MAX_WRITE_YIELD_MS,
              )

        const maxOutputTokens =
          args.max_output_tokens !== undefined
            ? Math.max(0, Math.trunc(args.max_output_tokens))
            : DEFAULT_MAX_OUTPUT_TOKENS

        let slice
        proc.interactions++
        try {
          proc.write(chars)
          slice = await proc.waitSlice(yieldTimeMs, exec.signal)
        } finally {
          proc.interactions--
        }
        if (slice.exited) {
          pool.retireCompleted(args.session_id)
        }

        const chunkId = randomChunkId()
        return buildUnifiedExecStruct({
          chunkId,
          wallSeconds: slice.wallSeconds,
          exited: slice.exited,
          exitCode: slice.exitCode,
          exitSignal: slice.exitSignal,
          sessionId: slice.exited ? null : args.session_id,
          rawOutput: slice.rawOutput,
          omittedBytes: slice.omittedBytes,
          maxOutputTokens,
        })
      },
      presentCall(args) {
        const chars = args.chars ?? ''
        return {
          card: 'terminal',
          title:
            chars.length === 0
              ? `Poll session #${args.session_id}`
              : `Write stdin #${args.session_id}: ${JSON.stringify(chars)}`,
        }
      },
      presentResult(args, result) {
        if (result.isError) return undefined
        const text = result.content.find((b) => b.type === 'text')?.text ?? ''
        return {
          card: 'terminal',
          title: `Session #${args.session_id}`,
          output: text,
        }
      },
    }),
    regOptions.when,
  )
}
