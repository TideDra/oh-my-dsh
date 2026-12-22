import { importDshPackage } from './dsh-deps.js'
import { commandSessions } from './unified-exec.js'
import { supportsPersistent } from './ultra-control.js'
import { listActiveSubagentPaths } from './collab-tools.js'
import {
  getPersistentTurnBudget,
  modelSupportsMultiAgentInCodeMode,
  renderCollaborationModeInstructions,
  renderMultiAgentModeInstructions,
  renderMultiAgentRoleInstructions,
  renderPermissionsInstructions,
  renderPersistentModeInstructions,
  renderPersistentTurnBudgetInstructions,
  resolveCodexToolMode,
} from './prompts.js'

const WORLD_STATE_SOURCE_KIND = 'codex-world-state'

// DSH compatibility: .git inherits the workspace policy for normal Git operations.
export const PROTECTED_METADATA_PATH_NAMES = Object.freeze([
  '.agents',
  '.codex',
  '.aws',
])

function xmlEscape(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function xmlEscapeJson(value) {
  return JSON.stringify(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

export function formatUtcTimestamp(epochMs) {
  const d = new Date(epochMs)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} UTC`
}

function resolveNowMs(pluginConfig = {}) {
  if (typeof pluginConfig.nowMs === 'function') {
    return pluginConfig.nowMs()
  }
  if (typeof pluginConfig.nowMs === 'number' && Number.isFinite(pluginConfig.nowMs)) {
    return pluginConfig.nowMs
  }
  return Date.now()
}

function resolveTurnIdentity(ctx, agent, pluginConfig = {}) {
  if (pluginConfig.turnId !== undefined && pluginConfig.turnId !== null) {
    return String(pluginConfig.turnId)
  }
  const session = agent?.session
  const sessionKey = String(session?.id ?? agent?.id ?? 'session')
  const boundary = ctx?.get?.('agents')?.turnBoundaryOf?.(session)
  if (typeof boundary?.lastTurn === 'number') {
    return `${sessionKey}:turn:${boundary.lastTurn}`
  }
  const header = session?.requestHeader?.()
  const headerTurn = header?.turnId ?? header?.id
  if (headerTurn !== undefined && headerTurn !== null) {
    return `${sessionKey}:req:${headerTurn}`
  }
  return `${sessionKey}:turn:0`
}

/**
 * Compute the `PersistentTurnBudgetState` transition for the current step, matching
 * `codex-rs/core/src/context/world_state/persistent_mode.rs` (0.177.4):
 * - Anchors the turn deadline ONCE per turn (`turnStart + budgetSeconds`).
 * - Emits full instructions + deadline on the first step of a turn (or model switch).
 * - Emits NO diff on subsequent steps within the same turn until `refreshIntervalSeconds` (12h) elapses.
 * - After `refreshIntervalSeconds` elapses within the same turn, refreshes the deadline and emits
 *   only the short deadline replacement reminder.
 * - On transition from active -> inactive, emits the retirement notice.
 */
export function resolvePersistentTurnBudgetTransition({
  persistentActive = false,
  modelId = '',
  turnId = 'turn:0',
  nowMs = Date.now(),
  previousBudgetState = null,
  explicitDeadline = undefined,
} = {}) {
  const turnBudget = persistentActive ? getPersistentTurnBudget(modelId) : null
  if (turnBudget === null) {
    if (previousBudgetState !== null && previousBudgetState !== undefined) {
      return {
        state: null,
        key: null,
        diffText: renderPersistentTurnBudgetInstructions({ active: false }),
        changed: true,
        isRefresh: false,
      }
    }
    return {
      state: null,
      key: null,
      diffText: '',
      changed: false,
      isRefresh: false,
    }
  }

  const budgetMs = turnBudget.budgetSeconds * 1000
  const refreshIntervalMs = turnBudget.refreshIntervalSeconds * 1000
  const sameTurnAndModel =
    previousBudgetState !== null &&
    previousBudgetState !== undefined &&
    previousBudgetState.turnId === turnId &&
    previousBudgetState.modelId === modelId

  if (!sameTurnAndModel) {
    const deadlineMs = nowMs + budgetMs
    const deadline = explicitDeadline ?? formatUtcTimestamp(deadlineMs)
    const state = {
      turnId,
      modelId,
      turnStartedAtMs: nowMs,
      lastRefreshedAtMs: nowMs,
      deadlineMs,
      deadline,
    }
    return {
      state,
      key: JSON.stringify({ active: true, turnId, modelId, deadline }),
      diffText: renderPersistentTurnBudgetInstructions({
        modelId,
        deadline,
        active: true,
        isRefresh: false,
      }),
      changed: true,
      isRefresh: false,
    }
  }

  // Same turn and model: keep anchored deadline and emit no diff until refresh_interval_seconds elapses.
  const elapsedSinceRefreshMs = nowMs - previousBudgetState.lastRefreshedAtMs
  if (elapsedSinceRefreshMs < refreshIntervalMs) {
    const state = { ...previousBudgetState }
    return {
      state,
      key: JSON.stringify({
        active: true,
        turnId: state.turnId,
        modelId: state.modelId,
        deadline: state.deadline,
      }),
      diffText: '',
      changed: false,
      isRefresh: false,
    }
  }

  // >= 12h elapsed within the same turn: refresh deadline and emit ONLY the short refresh reminder.
  const deadlineMs = nowMs + budgetMs
  const deadline = explicitDeadline ?? formatUtcTimestamp(deadlineMs)
  const state = {
    turnId,
    modelId,
    turnStartedAtMs: previousBudgetState.turnStartedAtMs,
    lastRefreshedAtMs: nowMs,
    deadlineMs,
    deadline,
  }
  return {
    state,
    key: JSON.stringify({ active: true, turnId, modelId, deadline }),
    diffText: renderPersistentTurnBudgetInstructions({
      modelId,
      deadline,
      active: true,
      isRefresh: true,
    }),
    changed: true,
    isRefresh: true,
  }
}

function resolveShellName() {
  if (process.platform === 'win32') return 'powershell'
  const raw = process.env.SHELL ?? '/bin/bash'
  const base = raw.split('/').pop()
  return base && base.length > 0 ? base : 'bash'
}

function resolveTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Etc/UTC'
  } catch {
    return 'Etc/UTC'
  }
}

function formatCurrentDate(timeZone, nowMs = Date.now()) {
  try {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      })
        .formatToParts(nowMs)
        .map((p) => [p.type, p.value]),
    )
    return `${parts.year}-${parts.month}-${parts.day}`
  } catch {
    return new Date(nowMs).toISOString().slice(0, 10)
  }
}

/**
 * Render `FileSystemFormat::Compact` prose inside `<filesystem>...</filesystem>`
 * matching `render_compact_filesystem` in `codex-rs/core/src/context/environment_context.rs` (0.177.4).
 * Returns `null` when the policy is not a standard managed restricted workspace layout.
 */
export function renderFilesystemCompact(policy, cwd) {
  if (!policy || policy.mode !== 'workspace-write') {
    return null
  }
  const primaryRoot = policy.workspaceRoot ?? cwd
  const workspaceRoots = primaryRoot ? [primaryRoot] : []
  if (workspaceRoots.length === 0) {
    return null
  }
  const rootSet = new Set(workspaceRoots)
  const otherWritablePaths = [
    ...new Set((policy.additionalWritableRoots ?? []).filter((p) => p && !rootSet.has(p))),
  ]

  const lines = ['<filesystem>', 'Managed, restricted. Read access to :root.']
  lines.push(`Writable workspace roots: ${xmlEscapeJson(workspaceRoots)}`)
  if (otherWritablePaths.length > 0) {
    lines.push(`Other writable paths: ${xmlEscapeJson(otherWritablePaths)}`)
  }
  const rest = PROTECTED_METADATA_PATH_NAMES.slice(0, -1)
  const last = PROTECTED_METADATA_PATH_NAMES[PROTECTED_METADATA_PATH_NAMES.length - 1]
  lines.push(
    `Directly under each listed path, ${rest.join(', ')} and ${last} have read-only entries.`,
  )
  lines.push('Separate write grants: :slash_tmp')
  lines.push('</filesystem>')
  return lines.join('\n')
}

export function renderFilesystemXml(policy, cwd, options = {}) {
  const format = options.filesystemFormat ?? 'compact'
  if (format === 'compact' && policy.mode === 'workspace-write') {
    const compact = renderFilesystemCompact(policy, cwd)
    if (compact !== null) {
      return compact
    }
  }

  const roots = [policy.workspaceRoot ?? cwd, ...(policy.additionalWritableRoots ?? [])]
  const uniqueRoots = [...new Set(roots.filter(Boolean))]
  const rootsXml = `<workspace_roots>${uniqueRoots.map((r) => `<root>${xmlEscape(r)}</root>`).join('')}</workspace_roots>`

  if (policy.mode === 'danger-full-access') {
    return `<filesystem>${rootsXml}<permission_profile type="disabled"><file_system type="unrestricted" /></permission_profile></filesystem>`
  }
  const entries = ['<entry access="read"><special>:root</special></entry>']
  if (policy.mode === 'workspace-write') {
    for (const root of uniqueRoots) entries.push('<entry access="write"><path>' + xmlEscape(root) + '</path></entry>')
    entries.push('<entry access="write"><special>:slash_tmp</special></entry>')
    for (const root of uniqueRoots) {
      for (const name of PROTECTED_METADATA_PATH_NAMES) {
        entries.push('<entry access="read"><path>' + xmlEscape(root.replace(/\/+$/u, '') + '/' + name) + '</path></entry>')
      }
    }
  }
  return '<filesystem>' + rootsXml + '<permission_profile type="managed"><file_system type="restricted">' +
    entries.join('') + '</file_system></permission_profile></filesystem>'
}

/**
 * Build structured `EnvironmentInfo` JSON payload matching
 * `codex-rs/core/src/context/world_state/environment/info.rs` and
 * `codex-rs/core/src/tools/handlers/environment_info.rs` (0.177.4).
 */
export function buildEnvironmentInfoPayload({
  environmentId = 'local',
  cwd,
  shell = resolveShellName(),
  policy = { mode: 'danger-full-access', workspaceRoot: cwd },
  networkAccess = 'enabled',
  allowedDomains = [],
  deniedDomains = [],
} = {}) {
  const roots = [policy.workspaceRoot ?? cwd, ...(policy.additionalWritableRoots ?? [])]
  const workspaceRoots = [...new Set(roots.filter(Boolean))]

  let filesystem
  if (policy.mode === 'danger-full-access') {
    filesystem = {
      access: 'unrestricted',
      type: 'disabled',
      workspace_roots: workspaceRoots,
    }
  } else if (policy.mode === 'read-only') {
    filesystem = {
      access: 'restricted',
      type: 'managed',
      workspace_roots: workspaceRoots,
      entries: [{ special: ':root', access: 'read' }],
    }
  } else {
    const entries = [
      { special: ':root', access: 'read' },
      ...workspaceRoots.map((root) => ({ path: root, access: 'write' })),
      ...workspaceRoots.flatMap((root) =>
        PROTECTED_METADATA_PATH_NAMES.map((name) => ({
          path: `${root.replace(/\/+$/u, '')}/${name}`,
          access: 'read',
        })),
      ),
      { special: ':slash_tmp', access: 'write' },
    ]
    filesystem = {
      access: 'restricted',
      type: 'managed',
      workspace_roots: workspaceRoots,
      entries,
    }
  }

  const network = {
    access: networkAccess,
    ...(allowedDomains.length > 0 ? { allowed_domains: [...allowedDomains] } : {}),
    ...(deniedDomains.length > 0 ? { denied_domains: [...deniedDomains] } : {}),
  }

  return {
    id: environmentId,
    status: 'ready',
    cwd,
    network,
    shell,
    filesystem,
  }
}

/**
 * Register the `environment_info` tool matching `codex-rs/core/src/tools/handlers/environment_info.rs` (0.177.4).
 */
export async function registerEnvironmentInfoTool(ctx, options = {}) {
  const { z } = await importDshPackage('zod', ctx)
  const configuredEnvId = options.environmentId ?? 'local'
  const networkAccess = options.networkAccess ?? 'enabled'

  ctx.tools.register({
    name: 'environment_info',
    description: "Returns the environment's status, cwd, shell and permissions.",
    parameters: z
      .object({
        environment_id: z.string(),
      })
      .strict(),
    async execute(args, execCtx) {
      if (args.environment_id !== configuredEnvId) {
        return {
          output: `environment_info failed: environment \`${args.environment_id}\` is not selected`,
          isError: true,
        }
      }
      const session = execCtx?.session ?? execCtx?.agent?.session
      const cwd = session ? ctx.workingDirectory.get(session) : process.cwd()
      const sandboxPolicySvc = ctx.get('sandboxPolicy')
      const policy =
        sandboxPolicySvc !== undefined && session
          ? sandboxPolicySvc.resolve({ session })
          : { mode: 'danger-full-access', workspaceRoot: cwd }
      const payload = buildEnvironmentInfoPayload({
        environmentId: configuredEnvId,
        cwd,
        shell: resolveShellName(),
        policy,
        networkAccess,
      })
      return {
        output: JSON.stringify(payload),
        isError: false,
      }
    },
  })
}

/**
 * Detect whether `MultiAgentMode::Proactive` is active for this step.
 * Priority order:
 * 1. Explicit `pluginConfig.proactiveMultiAgent` boolean override;
 * 2. Explicit `modelSelection.reasoningEffort === "ultra"`;
 * 3. Per-session durable `codexUltra` toggle state (controlled by the Web UI `Ultra` switch
 *    or `/ultra on|off`, defaulting to `pluginConfig.defaultUltra` when present);
 * 4. CLI environment variable `DSH_REASONING_EFFORT` / `DSH_EVAL_REASONING_EFFORT` (`"ultra"` -> true).
 */
export function isProactiveMultiAgentActive(modelSelection, pluginConfig = {}, sessionUltraActive = undefined) {
  if (typeof pluginConfig.proactiveMultiAgent === 'boolean') {
    return pluginConfig.proactiveMultiAgent
  }
  const selEffort = String(modelSelection?.reasoningEffort ?? '').toLowerCase()
  if (selEffort === 'ultra') {
    return true
  }
  const envEffort = (
    process.env.DSH_REASONING_EFFORT ??
    process.env.DSH_EVAL_REASONING_EFFORT ??
    ''
  ).toLowerCase()
  if (envEffort.length > 0) {
    return envEffort === 'ultra'
  }
  if (typeof sessionUltraActive === 'boolean') {
    return sessionUltraActive
  }
  return Boolean(pluginConfig.defaultUltra ?? false)
}

/**
 * Detect whether `PersistentModeState` (`<persistent_mode>`) is active for this step.
 * Matches `codex-rs/core/src/context/world_state/persistent_mode.rs`:
 * ONLY active when `effective_reasoning_effort === "persistent"` or explicit `persistentMode: true`!
 */
export function isPersistentModeActive(modelSelection, pluginConfig = {}) {
  if (typeof pluginConfig.persistentMode === 'boolean') {
    return pluginConfig.persistentMode
  }
  const envEffort = (
    process.env.DSH_REASONING_EFFORT ??
    process.env.DSH_EVAL_REASONING_EFFORT ??
    ''
  ).toLowerCase()
  const selEffort = String(modelSelection?.reasoningEffort ?? '').toLowerCase()
  return envEffort === 'persistent' || selEffort === 'persistent'
}

// Both the developer context and the outgoing Responses request must resolve
// the same committed session choice. Pending/failed commands have no effect.
export function resolveCodexMode(selection, config, session, sessionUltraActive) {
  const choice = session && config.ultraProjectionHandle?.stateOf(session)?.choice
  const root = session?.header?.origin !== 'subagent' && !(session?.header?.delegationDepth > 0)
  const persistent = choice == null ? isPersistentModeActive(selection, config) : choice === 'persistent'
  if (persistent && root && supportsPersistent(selection?.model)) return 'persistent'
  const ultra = choice == null
    ? isProactiveMultiAgentActive(selection, config, sessionUltraActive) : choice === 'ultra'
  return ultra ? 'ultra' : 'off'
}

export function buildWorldStateSnapshot(
  ctx,
  agent,
  modelSelection,
  writableRootsFn,
  pluginConfig = {},
  sessionUltraActive = undefined,
  previousWorldState = undefined,
) {
  const session = agent.session
  const cwd = ctx.workingDirectory.get(session)
  const sandboxPolicySvc = ctx.get('sandboxPolicy')
  const policy =
    sandboxPolicySvc !== undefined
      ? sandboxPolicySvc.resolve({ session })
      : { mode: 'danger-full-access', workspaceRoot: cwd }

  const approvalSvc = ctx.get('approval')
  const approvalPolicy =
    approvalSvc?.overrideOf(session) ?? (policy.mode === 'danger-full-access' ? 'never' : 'ask')

  const shell = resolveShellName()
  const zone = resolveTimeZone()
  const timeZone = zone === 'UTC' ? 'Etc/UTC' : zone
  const nowMs = resolveNowMs(pluginConfig)

  let roots = []
  if (policy.mode === 'workspace-write') {
    try {
      roots = writableRootsFn(policy)
    } catch {
      roots = [policy.workspaceRoot, ...(policy.additionalWritableRoots ?? []), '/tmp']
    }
  } else if (policy.mode === 'danger-full-access') {
    roots = [cwd]
  }

  const modelId =
    modelSelection?.model ??
    session.requestHeader()?.config?.model ??
    agent.options?.model ??
    'gpt-6.3-astra'

  const toolMode = resolveCodexToolMode(modelId, pluginConfig.toolMode ?? 'auto')
  const isCodeMode = toolMode === 'code_mode_only'
  const isSubagent =
    session.header.origin === 'subagent' || (session.header.delegationDepth ?? 0) > 0
  const enableMultiAgent =
    (pluginConfig.enableCollaboration ?? true) && ctx.get('subagents') !== undefined
  const mode = resolveCodexMode({ ...modelSelection, model: modelId }, pluginConfig, session, sessionUltraActive)
  const proactiveMultiAgent = mode === 'ultra'
  const concurrencySlots = pluginConfig.concurrencySlots ?? 4
  const collaborationMode = pluginConfig.collaborationMode === 'plan' ? 'plan' : 'default'
  const includeUpdatePlan = pluginConfig.enableUpdatePlan ?? false
  const persistentActive = mode === 'persistent'
  const multiAgentInCodeMode = pluginConfig.multiAgentToolsInCodeMode === true
  const configToolsEnabled = Boolean(pluginConfig.configToolsEnabled ?? false)
  const multiAgentVersion = pluginConfig.multiAgentVersion ?? 'v2'
  const filesystemFormat = pluginConfig.filesystemFormat ?? 'xml'

  const permissionsText = renderPermissionsInstructions({
    sandboxMode: policy.mode,
    approvalPolicy,
    networkAccess: 'enabled',
    writableRoots: policy.mode === 'workspace-write' ? roots : [],
  })
  const collabText = renderCollaborationModeInstructions(
    modelId,
    collaborationMode,
    includeUpdatePlan,
  )
  const persistentText = persistentActive
    ? renderPersistentModeInstructions(modelId, !isSubagent)
    : ''

  const turnId = resolveTurnIdentity(ctx, agent, pluginConfig)
  const budgetTransition = resolvePersistentTurnBudgetTransition({
    persistentActive,
    modelId,
    turnId,
    nowMs,
    previousBudgetState: previousWorldState?.persistBudgetState ?? null,
    explicitDeadline: pluginConfig.persistentDeadline,
  })
  const persistentBudgetText = budgetTransition.diffText

  const multiAgentRoleText = enableMultiAgent
    ? renderMultiAgentRoleInstructions({
        modelId,
        isSubagent,
        concurrencySlots,
        isCodeMode,
        multiAgentInCodeMode,
        configToolsEnabled,
        multiAgentVersion,
      })
    : ''
  const multiAgentModeText = enableMultiAgent
    ? renderMultiAgentModeInstructions(proactiveMultiAgent)
    : ''

  const dateStr = formatCurrentDate(timeZone, nowMs)
  const fsXml = renderFilesystemXml(policy, cwd, { filesystemFormat })
  const activeSubagents = enableMultiAgent
    ? listActiveSubagentPaths(String(agent.id)).slice(0, 8)
    : []
  const subagentsXml =
    activeSubagents.length > 0
      ? `\n  <subagents>\n${activeSubagents.map((p) => `    <agent name="${xmlEscape(p)}" />`).join('\n')}\n  </subagents>`
      : ''

  const envXml = [
    '<environment_context>',
    `  <cwd>${xmlEscape(cwd)}</cwd>`,
    `  <shell>${xmlEscape(shell)}</shell>`,
    `  <current_date>${xmlEscape(dateStr)}</current_date>`,
    `  <timezone>${xmlEscape(timeZone)}</timezone>`,
    `  ${fsXml}${subagentsXml}`,
    '</environment_context>',
  ].join('\n')

  const envKey = JSON.stringify({
    cwd,
    shell,
    sandboxMode: policy.mode,
    filesystemFormat,
    // Child activity alone does not start a new environment snapshot.
    dateStr, timeZone, fsXml,
  })
  const permKey = JSON.stringify({ sandboxMode: policy.mode, approvalPolicy, roots })
  const collabKey = JSON.stringify({ mode: collaborationMode, modelId, includeUpdatePlan })
  const persistKey = persistentActive ? JSON.stringify({ active: true, modelId }) : null
  const persistBudgetKey = budgetTransition.key
  const persistBudgetState = budgetTransition.state
  const roleKey = enableMultiAgent
    ? JSON.stringify({
        modelId,
        isSubagent,
        concurrencySlots,
        isCodeMode,
        multiAgentInCodeMode,
        configToolsEnabled,
        multiAgentVersion,
      })
    : null
  const maModeKey = enableMultiAgent ? JSON.stringify({ proactive: proactiveMultiAgent }) : null

  return {
    keys: {
      envKey,
      permKey,
      collabKey,
      persistKey,
      persistBudgetKey,
      persistBudgetState,
      roleKey,
      maModeKey,
    },
    sections: {
      permissionsText,
      collabText,
      persistentText,
      persistentBudgetText,
      multiAgentRoleText,
      multiAgentModeText,
      envXml,
    },
    budgetTransition,
  }
}

export async function registerEnvironmentContext(ctx, pluginConfig = {}) {
  const [{ z }, { createUserMessage }, { writableRoots }, { scopeOf }] = await Promise.all([
    importDshPackage('zod', ctx),
    importDshPackage('@deepseek-ai/dsh-llm', ctx),
    importDshPackage('@deepseek-ai/dsh-sandbox', ctx),
    importDshPackage('@deepseek-ai/dsh-scope', ctx),
  ])

  // Suppress DSH's built-in `<system-reminder>` ("Current working directory: ...") because
  // Codex WorldState already emits `<environment_context><cwd>...</cwd>...</environment_context>`.
  if (ctx.systemPrompt) {
    if (scopeOf(ctx) !== undefined && typeof ctx.systemPrompt.context === 'function') {
      // Scoped Web preset (`preset-codex`): shadow global `working-directory:current` locally
      // with zero impact on other presets (`standard`, `agy`, etc.).
      ctx.effect(
        () =>
          ctx.systemPrompt.context({
            name: 'working-directory:current',
            order:
              typeof ctx.systemPrompt.getContextOrder === 'function'
                ? ctx.systemPrompt.getContextOrder('WORKING_DIRECTORY')
                : 0,
            required: false,
            interpolate: false,
            text: () => '',
          }),
        'codex-mode.suppressWorkingDirectoryReminder()',
      )
    } else if (scopeOf(ctx) === undefined) {
      // Headless global scope (`headless.patch.yml`): strip `contexts` on assemble/refreshContext
      // so `RuntimeContextProjection.project([])` never injects `<system-reminder>`.
      if (typeof ctx.systemPrompt.assemble === 'function') {
        const origAssemble = ctx.systemPrompt.assemble.bind(ctx.systemPrompt)
        const wrappedAssemble = async function codexStripRuntimeContextsAssemble(assembleCtx = {}) {
          const res = await origAssemble(assembleCtx)
          if (res && Array.isArray(res.contexts) && res.contexts.length > 0) {
            return { ...res, contexts: [] }
          }
          return res
        }
        ctx.systemPrompt.assemble = wrappedAssemble
        ctx.effect(
          () => () => {
            if (ctx.systemPrompt.assemble === wrappedAssemble) {
              ctx.systemPrompt.assemble = origAssemble
            }
          },
          'codex-mode.stripRuntimeContextsAssemble()',
        )
      }
      if (typeof ctx.systemPrompt.refreshContext === 'function') {
        const origRefresh = ctx.systemPrompt.refreshContext.bind(ctx.systemPrompt)
        const wrappedRefresh = function codexStripRuntimeContextsRefresh(assembly, refreshCtx = {}) {
          const res = origRefresh(assembly, refreshCtx)
          if (res && Array.isArray(res.contexts) && res.contexts.length > 0) {
            return { ...res, contexts: [] }
          }
          return res
        }
        ctx.systemPrompt.refreshContext = wrappedRefresh
        ctx.effect(
          () => () => {
            if (ctx.systemPrompt.refreshContext === wrappedRefresh) {
              ctx.systemPrompt.refreshContext = origRefresh
            }
          },
          'codex-mode.stripRuntimeContextsRefresh()',
        )
      }
    }
  }

  const persistBudgetStateSchema = z
    .object({
      turnId: z.string(),
      modelId: z.string(),
      turnStartedAtMs: z.number(),
      lastRefreshedAtMs: z.number(),
      deadlineMs: z.number(),
      deadline: z.string(),
    })
    .nullable()
    .default(null)

  const worldStateSchema = z.object({
    commands: z.string().default('none'),
    reminderAt: z.number().nullable().default(null),
    envKey: z.string().nullable(),
    permKey: z.string().nullable(),
    collabKey: z.string().nullable(),
    persistKey: z.string().nullable(),
    persistBudgetKey: z.string().nullable().default(null),
    persistBudgetState: persistBudgetStateSchema,
    roleKey: z.string().nullable(),
    maModeKey: z.string().nullable(),
  })

  const projectionReady = ctx.sessionProjections.register({
    key: 'codexWorldState',
    stateVersion: 8,
    stateSchema: worldStateSchema,
    init: () => ({
      commands: 'none',
      reminderAt: null,
      envKey: null,
      permKey: null,
      collabKey: null,
      persistKey: null,
      persistBudgetKey: null,
      persistBudgetState: null,
      roleKey: null,
      maModeKey: null,
    }),
    apply(state, event) {
      if (event.type === 'user/message' && event.data.source?.kind === 'compact-checkpoint') {
        // A new context window needs the full environment, but the same turn deadline.
        return { ...state, envKey: null, collabKey: null, permKey: null, persistKey: null,
          roleKey: null, maModeKey: null, reminderAt: null, commands: 'none' }
      }
      if (event.type === 'user/message' && event.data.source?.kind === 'codex-command-sessions') {
        return { ...state, commands: event.data.source.commands }
      }
      if (event.type === 'user/message' && event.data.source?.kind === 'codex-time-reminder') {
        return { ...state, reminderAt: event.data.source.at }
      }
      if (
        event.type === 'user/message' &&
        event.data.source?.kind === WORLD_STATE_SOURCE_KIND &&
        typeof event.data.source.keys === 'object' &&
        event.data.source.keys !== null
      ) {
        const k = event.data.source.keys
        return {
          commands: state.commands,
          reminderAt: k.persistKey == null ? null : state.reminderAt,
          envKey: typeof k.envKey === 'string' ? k.envKey : state.envKey,
          permKey: typeof k.permKey === 'string' ? k.permKey : state.permKey,
          collabKey: typeof k.collabKey === 'string' ? k.collabKey : state.collabKey,
          persistKey: k.persistKey !== undefined ? k.persistKey : state.persistKey,
          persistBudgetKey:
            k.persistBudgetKey !== undefined ? k.persistBudgetKey : state.persistBudgetKey,
          persistBudgetState:
            k.persistBudgetState !== undefined ? k.persistBudgetState : state.persistBudgetState,
          roleKey: k.roleKey !== undefined ? k.roleKey : state.roleKey,
          maModeKey: k.maModeKey !== undefined ? k.maModeKey : state.maModeKey,
        }
      }
      return state
    },
  })

  ctx.on('agent/pre-step', async ({ agent, signal, modelSelection }, next) => {
    const projection = await projectionReady
    ctx.fiber.assertActive()
    await ctx.workingDirectory.ensure(agent, signal)
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision

    pluginConfig.ultraProjectionHandle?.initializeFork?.(agent.session)
    const current = projection.stateOf(agent.session)
    const snap = buildWorldStateSnapshot(
      ctx,
      agent,
      modelSelection,
      writableRoots,
      pluginConfig,
      undefined,
      current,
    )

    const now = resolveNowMs(pluginConfig)
    const persistent = snap.keys.persistKey !== null
    const due = (pluginConfig.currentTimeReminder ?? persistent) &&
      (current.reminderAt === null || now - current.reminderAt >= (pluginConfig.reminderIntervalSeconds ?? 1) * 1000)
    const deltaBlocks = []
    if (current.permKey !== snap.keys.permKey) {
      deltaBlocks.push({ type: 'text', text: snap.sections.permissionsText })
    }
    if (current.collabKey !== snap.keys.collabKey &&
        (pluginConfig.interactive !== false || pluginConfig.collaborationMode === 'plan')) {
      deltaBlocks.push({ type: 'text', text: snap.sections.collabText })
    }
    if (current.persistKey !== snap.keys.persistKey) {
      const text = persistent ? snap.sections.persistentText :
        '<persistent_mode>\nThe previously provided persistent-mode instructions no longer apply.\n</persistent_mode>'
      deltaBlocks.push({ type: 'text', text })
    }
    if (current.permKey !== snap.keys.permKey && pluginConfig.enableRequestUserInput !== false &&
        resolveCodexToolMode(modelSelection?.model ?? agent.options?.model, pluginConfig.toolMode) === 'code_mode_only') {
      deltaBlocks.push({ type: 'text', text: '<tools>\nDeferred tool namespaces:\n- message_user: Ask the user questions.\n</tools>' })
    }
    if (snap.keys.roleKey !== null && current.roleKey !== snap.keys.roleKey) {
      deltaBlocks.push({ type: 'text', text: snap.sections.multiAgentRoleText })
    }
    if (snap.keys.maModeKey !== null && current.maModeKey !== snap.keys.maModeKey) {
      deltaBlocks.push({ type: 'text', text: snap.sections.multiAgentModeText })
    }
    if (current.envKey !== snap.keys.envKey) {
      deltaBlocks.push({ type: 'text', text: snap.sections.envXml })
    }

    if (snap.budgetTransition.changed && snap.sections.persistentBudgetText) {
      deltaBlocks.push({ type: 'text', text: snap.sections.persistentBudgetText })
    } else if (current.envKey === null && snap.keys.persistBudgetState) {
      deltaBlocks.push({ type: 'text', text: renderPersistentTurnBudgetInstructions({
        modelId: snap.keys.persistBudgetState.modelId, deadline: snap.keys.persistBudgetState.deadline,
      }) })
    }

    const messages = (decision.messages ?? []).filter(m => m?.source?.kind !== 'runtime-context')
    if (deltaBlocks.length) {
      messages.unshift(createUserMessage({
        content: [{ type: 'text', text: deltaBlocks.map(b => b.text).join('\n') }],
        source: {
          kind: WORLD_STATE_SOURCE_KIND,
          parts: deltaBlocks.map(block => block.text.length),
          keys: snap.keys,
        },
      }))
    }
    if (due) {
      messages.push(createUserMessage({
        content: [{ type: 'text', text: '<current_time_reminder>It is ' + formatUtcTimestamp(now) + '.</current_time_reminder>' }],
        source: { kind: 'codex-time-reminder', at: now },
      }))
    }
    const commands = commandSessions(agent)
    if (commands !== current.commands) {
      messages.push(createUserMessage({
        content: [{ type: 'text', text: '<command_sessions>' + commands + '</command_sessions>' }],
        source: { kind: 'codex-command-sessions', commands },
      }))
    }
    return { ...decision, messages }
  })
}
