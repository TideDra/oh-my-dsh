import { importDshPackage } from './dsh-deps.js'
import { listActiveSubagentPaths } from './collab-tools.js'
import {
  renderCollaborationModeInstructions,
  renderMultiAgentModeInstructions,
  renderMultiAgentRoleInstructions,
  renderPermissionsInstructions,
  renderPersistentModeInstructions,
  resolveCodexToolMode,
} from './prompts.js'

const WORLD_STATE_SOURCE_KIND = 'codex-world-state'

function xmlEscape(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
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

function formatCurrentDate(timeZone) {
  try {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      })
        .formatToParts(Date.now())
        .map((p) => [p.type, p.value]),
    )
    return `${parts.year}-${parts.month}-${parts.day}`
  } catch {
    return new Date().toISOString().slice(0, 10)
  }
}

function renderFilesystemXml(policy, cwd) {
  const roots = [policy.workspaceRoot ?? cwd, ...(policy.additionalWritableRoots ?? [])]
  const uniqueRoots = [...new Set(roots)]
  const rootsXml = `<workspace_roots>${uniqueRoots.map((r) => `<root>${xmlEscape(r)}</root>`).join('')}</workspace_roots>`

  if (policy.mode === 'danger-full-access') {
    return `<filesystem>${rootsXml}<permission_profile type="disabled"><file_system type="unrestricted" /></permission_profile></filesystem>`
  }
  if (policy.mode === 'read-only') {
    return `<filesystem>${rootsXml}<permission_profile type="managed"><file_system type="restricted" /></permission_profile></filesystem>`
  }
  return `<filesystem>${rootsXml}<permission_profile type="managed"><file_system type="restricted"><entry access="write"><special>:workspace_roots</special></entry><entry access="write"><special>:slash_tmp</special></entry><entry access="deny" escalatable="false"><special>:workspace_roots/.git</special></entry></file_system></permission_profile></filesystem>`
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

export function buildWorldStateSnapshot(
  ctx,
  agent,
  modelSelection,
  writableRootsFn,
  pluginConfig = {},
  sessionUltraActive = undefined,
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
  const timeZone = resolveTimeZone()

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
    'gpt-6-luna'

  const toolMode = resolveCodexToolMode(modelId, pluginConfig.toolMode ?? 'auto')
  const isCodeMode = toolMode === 'code_mode_only'
  const isSubagent =
    session.header.origin === 'subagent' || (session.header.delegationDepth ?? 0) > 0
  const enableMultiAgent =
    (pluginConfig.enableCollaboration ?? true) && ctx.get('subagents') !== undefined
  const proactiveMultiAgent = isProactiveMultiAgentActive(
    modelSelection,
    pluginConfig,
    sessionUltraActive,
  )
  const concurrencySlots = pluginConfig.concurrencySlots ?? 4
  const collaborationMode = pluginConfig.collaborationMode === 'plan' ? 'plan' : 'default'
  const includeUpdatePlan = pluginConfig.enableUpdatePlan ?? false
  const persistentActive = isPersistentModeActive(modelSelection, pluginConfig)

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
  const multiAgentRoleText = enableMultiAgent
    ? renderMultiAgentRoleInstructions({
        isSubagent,
        concurrencySlots,
        isCodeMode,
      })
    : ''
  const multiAgentModeText = enableMultiAgent
    ? renderMultiAgentModeInstructions(proactiveMultiAgent)
    : ''

  const dateStr = formatCurrentDate(timeZone)
  const fsXml = renderFilesystemXml(policy, cwd)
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

  const envKey = JSON.stringify({ cwd, shell, sandboxMode: policy.mode, activeSubagents })
  const permKey = JSON.stringify({ sandboxMode: policy.mode, approvalPolicy, roots })
  const collabKey = JSON.stringify({ mode: collaborationMode, modelId, includeUpdatePlan })
  const persistKey = persistentActive ? JSON.stringify({ active: true, modelId }) : null
  const roleKey = enableMultiAgent
    ? JSON.stringify({ isSubagent, concurrencySlots, isCodeMode })
    : null
  const maModeKey = enableMultiAgent ? JSON.stringify({ proactive: proactiveMultiAgent }) : null

  return {
    keys: { envKey, permKey, collabKey, persistKey, roleKey, maModeKey },
    sections: {
      permissionsText,
      collabText,
      persistentText,
      multiAgentRoleText,
      multiAgentModeText,
      envXml,
    },
  }
}

export async function registerEnvironmentContext(ctx, pluginConfig = {}) {
  const [{ z }, { createUserMessage }, { writableRoots }] = await Promise.all([
    importDshPackage('zod', ctx),
    importDshPackage('@deepseek-ai/dsh-llm', ctx),
    importDshPackage('@deepseek-ai/dsh-sandbox', ctx),
  ])

  const worldStateSchema = z.object({
    envKey: z.string().nullable(),
    permKey: z.string().nullable(),
    collabKey: z.string().nullable(),
    persistKey: z.string().nullable(),
    roleKey: z.string().nullable(),
    maModeKey: z.string().nullable(),
  })

  const projectionReady = ctx.sessionProjections.register({
    key: 'codexWorldState',
    stateVersion: 4,
    stateSchema: worldStateSchema,
    init: () => ({
      envKey: null,
      permKey: null,
      collabKey: null,
      persistKey: null,
      roleKey: null,
      maModeKey: null,
    }),
    apply(state, event) {
      if (
        event.type === 'user/message' &&
        event.data.source?.kind === WORLD_STATE_SOURCE_KIND &&
        typeof event.data.source.keys === 'object' &&
        event.data.source.keys !== null
      ) {
        const k = event.data.source.keys
        return {
          envKey: typeof k.envKey === 'string' ? k.envKey : state.envKey,
          permKey: typeof k.permKey === 'string' ? k.permKey : state.permKey,
          collabKey: typeof k.collabKey === 'string' ? k.collabKey : state.collabKey,
          persistKey: k.persistKey !== undefined ? k.persistKey : state.persistKey,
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

    const current = projection.stateOf(agent.session)
    const ultraProjection = pluginConfig.ultraProjectionHandle
    const sessionUltraState =
      ultraProjection !== undefined ? ultraProjection.stateOf(agent.session) : undefined
    const sessionUltraActive =
      sessionUltraState !== undefined
        ? (sessionUltraState.pendingCommand?.nextActive ?? sessionUltraState.active)
        : undefined
    const snap = buildWorldStateSnapshot(
      ctx,
      agent,
      modelSelection,
      writableRoots,
      pluginConfig,
      sessionUltraActive,
    )

    const deltaBlocks = []
    if (current.permKey !== snap.keys.permKey) {
      deltaBlocks.push({ type: 'text', text: snap.sections.permissionsText })
    }
    if (current.collabKey !== snap.keys.collabKey) {
      deltaBlocks.push({ type: 'text', text: snap.sections.collabText })
    }
    if (snap.keys.persistKey !== null && current.persistKey !== snap.keys.persistKey) {
      deltaBlocks.push({ type: 'text', text: snap.sections.persistentText })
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

    if (deltaBlocks.length === 0) {
      return decision
    }

    const worldMsg = createUserMessage({
      content: [
        {
          type: 'text',
          text: deltaBlocks.map((b) => b.text).join('\n'),
        },
      ],
      source: {
        kind: WORLD_STATE_SOURCE_KIND,
        keys: snap.keys,
      },
    })

    return {
      ...decision,
      messages: [worldMsg, ...decision.messages],
    }
  })
}
