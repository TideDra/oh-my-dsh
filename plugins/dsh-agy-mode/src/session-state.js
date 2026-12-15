import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  discoverAgyRules,
  discoverAgySkills,
  ensureBuiltinSkillsMaterialized,
  resolveAgyAppDataDir,
} from './customization.js'
import {
  buildAgyCustomSubagentSystemInstruction,
  buildAgyMainSystemInstruction,
  buildAgyResearchSubagentSystemInstruction,
  formatSystemMessageEnvelope,
} from './prompts.js'
import { resolveAgyOsName } from './schemas.js'
import { AgyTranscriptLogger } from './transcript.js'
import { formatAgyTimestamp } from './truncation.js'

/**
 * Process-local Antigravity session registry.
 * Registers ZERO global Cordis services so unloading or switching presets in Web UI
 * leaves `leakedServices() === []` and never affects `standard`, `cordis`, or `codex`!
 */
const SESSION_BY_AGENT_ID = new Map()
const SESSION_BY_CONV_ID = new Map()

/**
 * Strip DSH's `session-` prefix when present so Conversation IDs match `agy 1.5.9`'s raw UUIDs
 * (`c72630fa-ab23-4223-9b92-0f595b5d5e17`), while resolving both forms in lookups.
 */
export function toAgyConversationId(rawSessionId) {
  const s = String(rawSessionId ?? '')
  if (s.startsWith('session-') && s.length > 'session-'.length) {
    return s.slice('session-'.length)
  }
  return s || randomUUID()
}

export function getAgySessionByAgentId(agentId) {
  return SESSION_BY_AGENT_ID.get(String(agentId ?? ''))
}

export function getAgySessionByConversationId(idOrSessionId) {
  const key = String(idOrSessionId ?? '')
  return (
    SESSION_BY_CONV_ID.get(key) ??
    SESSION_BY_AGENT_ID.get(key) ??
    SESSION_BY_CONV_ID.get(toAgyConversationId(key))
  )
}

export function isRegisteredAgySession(idOrSessionId) {
  return getAgySessionByConversationId(idOrSessionId) !== undefined
}

// Some providers commit output cut off at the token cap as an ordinary
// assistant message with a typed finish chunk. DSH retains it for the UI.
// Index just its stable ID, both on the live stream and on cold resume.
export function indexAgyTruncatedReply(ids, data) {
  const id = data.message?.id
  if (!id || !Array.isArray(data.stream)) return false
  const finish = data.stream.findLast(r => r.type === 'chunk' && r.chunk?.type === 'finish')
  if (finish?.chunk.reason?.kind !== 'max-tokens') return false
  ids.add(id)
  return true
}

// Tool call IDs can repeat across batches. Key exceptional replay cases by
// the durable DSH message ID and reconstruct them from the same events on
// resume. Never infer success, denial or dispatch failure from user text.
export function indexAgyToolResult(index, { message, meta, error }) {
  if (!message?.id) return
  if (message.isError) {
    if (error?.code === 'UNKNOWN_TOOL') index.set(message.id, 'unknown')
    return
  }
  const kind = meta?.agyFinish
  if (kind === 'object' || kind === 'wrapped') {
    index.set(message.id, 'finish')
    return kind
  }
}

/**
 * Create or return the immutable-prefix Antigravity session record for `agent`.
 */
export function ensureAgySessionState(ctx, agent, pluginConfig = {}, overrideSpec = null) {
  const agentKey = String(agent.id)
  const existing = SESSION_BY_AGENT_ID.get(agentKey)
  if (existing && !existing.disposed && existing.agent === agent) return existing

  const conversationId = overrideSpec?.conversationId ?? toAgyConversationId(agentKey)
  const cwd =
    overrideSpec?.cwd ??
    (ctx.workingDirectory ? ctx.workingDirectory.get(agent.session) : process.cwd())
  const workspaces =
    Array.isArray(overrideSpec?.workspaces) && overrideSpec.workspaces.length > 0
      ? [...overrideSpec.workspaces]
      : [cwd]
  const explicitDir = overrideSpec?.appDataDir ?? pluginConfig.appDataDir ??
    process.env.AGY_APP_DATA_DIR ?? process.env.DSH_AGY_APP_DATA_DIR
  const profile = ctx.get?.('profileContext')
  const legacyDir = resolveAgyAppDataDir()
  // Avoid refreshing built-ins inside a user's independent native install.
  // Leave prior sessions on their existing paths; children inherit the root.
  const isolated = ['web', 'desktop'].includes(profile?.name) && profile.dir &&
    !existsSync(join(legacyDir, 'brain', conversationId))
  const appDataDir = resolveAgyAppDataDir(explicitDir || (isolated ? join(profile.dir, 'agy') : legacyDir))
  const osVersion = resolveAgyOsName()
  const enableSkills = overrideSpec?.enableSkills ?? (pluginConfig.enableSkills ?? true)

  if (!enableSkills) ensureBuiltinSkillsMaterialized(appDataDir)
  const artifactDir = join(appDataDir, 'brain', conversationId)
  try {
    mkdirSync(join(artifactDir, 'scratch'), { recursive: true })
    mkdirSync(join(artifactDir, '.system_generated', 'tasks'), { recursive: true })
    mkdirSync(join(artifactDir, '.system_generated', 'steps'), { recursive: true })
  } catch {
    // Ignore directory creation errors on read-only filesystems
  }

  const skills = enableSkills
    ? discoverAgySkills({
        cwd,
        workspaces,
        appDataDir,
        globalConfigDir: pluginConfig.globalConfigDir,
      })
    : []
  const rules = discoverAgyRules({
    cwd,
    workspaces,
    globalConfigDir: pluginConfig.globalConfigDir,
  })

  const subagentRoleKind = overrideSpec?.subagentKind ?? 'main' // 'main' | 'self' | 'research' | 'custom'
  const callerId = overrideSpec?.callerId ?? null
  const callerName = overrideSpec?.callerName ?? 'parent'

  let staticSystemInstruction
  if (subagentRoleKind === 'research') {
    staticSystemInstruction = buildAgyResearchSubagentSystemInstruction({
      osVersion,
      workspaces,
      cwd,
      appDataDir,
      conversationId,
      callerId,
      callerName,
    })
  } else if (subagentRoleKind === 'custom' || subagentRoleKind === 'image-generator') {
    staticSystemInstruction = buildAgyCustomSubagentSystemInstruction({
      systemPrompt: overrideSpec?.customSystemPrompt,
      imageGenerator: subagentRoleKind === 'image-generator',
      enableSubagents: overrideSpec?.allowedTools?.includes('invoke_subagent'),
      osVersion,
      workspaces,
      cwd,
      appDataDir,
      conversationId,
      callerId,
      callerName,
    })
  } else {
    staticSystemInstruction = buildAgyMainSystemInstruction({
      osVersion,
      workspaces,
      cwd,
      appDataDir,
      conversationId,
      skills,
      swarmName: overrideSpec?.swarmName,
      enableSkills,
      rules,
      callerId: subagentRoleKind === 'self' ? callerId : null,
      callerName,
    })
  }

  const transcript = new AgyTranscriptLogger({ appDataDir, conversationId })

  // Restore human prompts and model labels from committed DSH events.
  // Queued messages remain owned by the DSH inbox.
  const toolReplay = new Map()
  const truncatedReplies = new Set()
  const recentUserRequests = []
  let lastModelLabel = null
  if (!overrideSpec && typeof agent.session?.snapshotEvents === 'function') {
    for (const event of agent.session.snapshotEvents()) {
      if (event.type === 'tool/result') indexAgyToolResult(toolReplay, event.data)
      if (event.type === 'assistant/message') indexAgyTruncatedReply(truncatedReplies, event.data)
      if (event.type === 'user/message' && event.data.source?.kind === 'user') {
        const part = event.data.content?.find?.(b => b.type === 'text')
        if (!part) continue
        const tag = event.data.source.agyEnvelope
        const raw = part.text.match(/^<USER_REQUEST>\n([\s\S]*)\n<\/USER_REQUEST>\n<ADDITIONAL_METADATA>/)?.[1]
        recentUserRequests.push(raw ?? part.text)
        if (tag?.currentModelLabel) lastModelLabel = tag.currentModelLabel
      }
      if (event.type === 'compaction/summary' && event.data.sourceCommandId) {
        recentUserRequests.push('/compact')
      }
    }
  }

  const state = {
    // A preset id is shared by all retained DSH revisions. The mount context is unique.
    owner: ctx,
    agent,
    agentId: agentKey,
    conversationId,
    cwd,
    workspaces,
    appDataDir,
    artifactDir,
    osVersion,
    enableSkills,
    skills,
    rules,
    subagentRoleKind,
    callerId,
    allowedToolsSet: overrideSpec?.allowedTools ? new Set(overrideSpec.allowedTools) : null,
    finishToolSpec: overrideSpec?.finishToolSpec ?? null,
    toolReplay,
    truncatedReplies,
    finishResult: undefined,
    finishCalled: false,
    staticSystemInstruction,
    transcript,
    recentUserRequests: recentUserRequests.slice(-25),
    lastModelLabel,
    agentMode: pluginConfig.defaultAgentMode === 'plan' ? 'plan' : 'auto',
    nextTaskSeq: 1,
    tasks: new Map(), // taskId -> TaskRecord
    customSubagentDefs: new Map(), // Name -> { name, description, systemPrompt, enableWriteTools, enableSubagentTools, enableMCPTools }
    directSubagents: new Map(), // childConvId -> ChildSubagentRecord
    sentMessagesThisTurn: 0,
    turnHitMaxTokens: false,
    lastStepWasMaxTokens: false,
    outputRetryCount: 0,
    emptyOutputRetryCount: 0,
    pendingSystemMessages: [], // Array<{ sender, priority, content, timestampIso, envelopeText }>
    wakeupWaiters: new Set(),
    currentSteps: null, // latest `update_steps` checklist for this turn
    swarm: overrideSpec?.swarm ?? null,
    swarmName: overrideSpec?.swarmName ?? 'coordinator',
    boardTools: Boolean(overrideSpec?.swarm),
    lastReadSeq: overrideSpec?.briefSeq ?? 0,
    disposed: false,
  }

  SESSION_BY_AGENT_ID.set(agentKey, state)
  SESSION_BY_CONV_ID.set(conversationId, state)
  return state
}

// Native task IDs use the index in the Cortex transcript: one planner
// step, then one slot per requested tool in declaration order. A direct DSH
// invocation has no planner slot and uses a fresh sequence number instead.
export function allocateTaskIndex(state, callId) {
  const planned = state.activeStepIndexes?.get(callId)
  const index = planned != null && !state.tasks.has(`${state.conversationId}/task-${planned}`)
    ? planned
    : state.nextTaskSeq
  state.nextTaskSeq = Math.max(index + 1, state.nextTaskSeq)
  return index
}

export function notifySessionWakeup(state) {
  for (const resolveWaiter of [...state.wakeupWaiters]) {
    try {
      resolveWaiter()
    } catch {}
  }
}

/**
 * Enqueue a `<SYSTEM_MESSAGE>` into `targetState`, cancelling any matching `TimerCondition`
 * one-shot timers (`"any"` or matching `sender`), and
 * waking the target agent if it is parked in `turn-stopping` or `idle`.
 */
export function deliverAgySystemMessage(
  targetState,
  { sender, content, priority = 'MESSAGE_PRIORITY_HIGH', timestampIso = formatAgyTimestamp() },
  createUserMessageFn,
) {
  if (!targetState || targetState.disposed) return false

  // Cancel any active one-shot schedule timers whose TimerCondition matches this message!
  for (const task of targetState.tasks.values()) {
    if (
      task.kind === 'schedule_timer' &&
      task.status === 'RUNNING' &&
      task.timerCondition &&
      task.timerCondition !== 'never'
    ) {
      if (task.timerCondition === 'any' || task.timerCondition === String(sender)) {
        if (typeof task.cancelEarly === 'function') {
          task.cancelEarly()
        }
      }
    }
  }

  const envelopeText = formatSystemMessageEnvelope({
    timestampIso,
    sender,
    priority,
    content,
  })

  // DSH may still be generating a response or executing siblings.
  // Log this message once the owning loop actually admits it.
  targetState.pendingSystemMessages.push({
    sender,
    priority,
    content,
    timestampIso,
    envelopeText,
  })

  notifySessionWakeup(targetState)

  // Only high-priority reactive events wake a completely idle agent outside a turn via `followup(...)`;
  // `MESSAGE_PRIORITY_LOW` notices (such as `manage_task(kill)` confirmation) drain passively at the
  // next step boundary without waking an idle session on their own.
  if (priority === 'MESSAGE_PRIORITY_HIGH') {
    queueMicrotask(() => {
      if (targetState.disposed || targetState.pendingSystemMessages.length === 0) return
      const hasHigh = targetState.pendingSystemMessages.some(
        (m) => m.priority === 'MESSAGE_PRIORITY_HIGH',
      )
      if (!hasHigh) return
      const agent = targetState.agent
      if (
        agent &&
        agent.status === 'idle' &&
        typeof agent.followup === 'function' &&
        createUserMessageFn
      ) {
        const drained = targetState.pendingSystemMessages.splice(0)
        for (const item of drained) {
          agent.followup(
            createUserMessageFn({
              content: [{ type: 'text', text: item.envelopeText }],
              source: { kind: 'agy-system-message', sender: item.sender, priority: item.priority },
            }),
          )
        }
      }
    })
  }

  return true
}

export function hasPendingHighPrioritySystemMessage(state) {
  if (!state || state.disposed) return false
  return state.pendingSystemMessages.some((m) => m.priority === 'MESSAGE_PRIORITY_HIGH')
}

/**
 * Whether `state` currently has any active NON-DAEMON background tasks (`run_command`, `schedule`,
 * `run_workflow`) or running direct subagents that are expected to send a reactive wakeup.
 * (`IsDaemon: true` tasks NEVER block turn/process completion!)
 */
export function hasPendingNonDaemonWork(state) {
  if (!state || state.disposed) return false
  for (const task of state.tasks.values()) {
    if ((task.status === 'RUNNING' || task.closing) && !task.isDaemon) {
      return true
    }
  }
  for (const child of state.directSubagents.values()) {
    if (child.state === 'running') {
      return true
    }
  }
  return false
}

/**
 * Dispose a session's non-daemon process groups, timers, and child subagents cleanly while
 * leaving `IsDaemon: true` background processes 100% untouched!
 */
export async function cleanupAgySessionState(state, { killNonDaemonTasks = true } = {}) {
  if (!state || state.disposed) return
  state.disposed = true

  for (const task of state.tasks.values()) {
    if (task.closing) await task.closing
    if (task.status !== 'RUNNING') continue
    if (task.isDaemon) {
      // CRITICAL: Detach & preserve `IsDaemon: true` processes across session/CLI exit!
      if (typeof task.detachForExit === 'function') {
        try {
          task.detachForExit()
        } catch {}
      }
      continue
    }
    if (killNonDaemonTasks && typeof task.terminate === 'function') {
      try {
        await task.terminate('CANCELLED')
      } catch {}
    }
  }

  for (const child of state.directSubagents.values()) {
    if (typeof child.killTree === 'function') {
      try {
        await child.killTree()
      } catch {}
    }
  }

  notifySessionWakeup(state)
  if (SESSION_BY_AGENT_ID.get(state.agentId) === state) SESSION_BY_AGENT_ID.delete(state.agentId)
  if (SESSION_BY_CONV_ID.get(state.conversationId) === state) SESSION_BY_CONV_ID.delete(state.conversationId)
}

export function listAllActiveAgySessions(owner) {
  return [...SESSION_BY_AGENT_ID.values()].filter(state => !owner || state.owner === owner)
}
