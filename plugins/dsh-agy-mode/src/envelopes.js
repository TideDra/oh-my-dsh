import { AGY_FINISH_FEEDBACK } from './finish.js'
import { boardReminder } from './swarm-board.js'
import { importDshPackage } from './dsh-deps.js'
import { formatHumanModelSelectionLabel, formatUserRequestEnvelope } from './prompts.js'
import {
  deliverAgySystemMessage,
  ensureAgySessionState,
  getAgySessionByAgentId,
  indexAgyToolResult,
  indexAgyTruncatedReply,
  hasPendingHighPrioritySystemMessage,
  hasPendingNonDaemonWork,
  notifySessionWakeup,
} from './session-state.js'
import { formatAgyTimestamp } from './truncation.js'

/**
 * Verbatim `agy 1.5.26` empty-output (`0` text & `0` tool calls on normal `STOP`) `ERROR_MESSAGE`
 * retry prompt.
 */
export const AGY_EMPTY_MODEL_OUTPUT_ERROR_TEXT =
  'Error: model output error: model output must contain either output text or tool calls, these cannot both be empty, please try again'
export const AGY_DEFAULT_MAX_EMPTY_OUTPUT_RETRIES = 120

/**
 * Verbatim `agy 1.5.26` output-retry budget (`4` retries / `5` total attempts:
 * `Retries remaining: 3`, `2`, `1`, `0`).
 */
export const AGY_DEFAULT_MAX_OUTPUT_RETRIES = 4

export const AGY_SAFETY_BLOCK_FINISH_REASONS = Object.freeze(
  new Set([
    'SAFETY',
    'PROHIBITED_CONTENT',
    'RECITATION',
    'BLOCKLIST',
    'SPII',
    'ESCALATION',
    'MODEL_ARMOR',
    'PUP_LIMITED_DISABLED',
    'IMAGE_SAFETY',
    'IMAGE_OTHER',
    'IMAGE_RECITATION',
    'IMAGE_PROHIBITED_CONTENT',
    'CONTENT_FILTER',
    'CONTENT-FILTER',
  ]),
)

/**
 * Classify a raw provider `finishReason` / `finish_reason` / `blockReason` into one of
 * `agy 1.5.26`'s structured output-retry categories (`max_tokens`, `safety_block`,
 * `malformed_function_call`) or `null` for normal completion.
 */
export function classifyAgyFinishReason(rawReason, blockReasonMessage = '') {
  if (typeof rawReason !== 'string' || rawReason.trim().length === 0) return null
  const normalized = rawReason.trim().toUpperCase()
  const detail = typeof blockReasonMessage === 'string' ? blockReasonMessage : ''
  if (['CONTINUATION', 'MAX_TOKENS', 'MAX-TOKENS', 'LENGTH'].includes(normalized)) {
    return { kind: 'max_tokens', rawReason: rawReason.trim(), blockReasonMessage: detail }
  }
  if (AGY_SAFETY_BLOCK_FINISH_REASONS.has(normalized)) {
    return {
      kind: 'safety_block',
      rawReason: rawReason.trim(),
      blockReasonMessage: detail,
    }
  }
  if (normalized === 'MALFORMED_FUNCTION_CALL' || normalized === 'UNEXPECTED_TOOL_CALL') {
    return { kind: 'malformed_function_call', rawReason: rawReason.trim(), blockReasonMessage: detail }
  }
  return null
}

/**
 * Classify combined provider stream finish metadata (`promptFeedback.blockReason` +
 * `choice.finish_reason`). Per `agy 1.5.26`, ANY non-empty `promptFeedback.blockReason`
 * (including `OTHER`) classifies as a content safety/policy block and takes precedence even
 * if a subsequent chunk carries `finish_reason: "stop"`.
 */
export function classifyAgyProviderFinish({
  finishReason = null,
  blockReason = null,
  blockReasonMessage = '',
} = {}) {
  const trimmedBlockReason = typeof blockReason === 'string' ? blockReason.trim() : ''
  if (
    trimmedBlockReason.length > 0 &&
    !['BLOCKED_REASON_UNSPECIFIED', 'BLOCK_REASON_UNSPECIFIED'].includes(trimmedBlockReason.toUpperCase())
  ) {
    return {
      kind: 'safety_block',
      rawReason: trimmedBlockReason,
      blockReasonMessage: typeof blockReasonMessage === 'string' ? blockReasonMessage.trim() : '',
    }
  }
  const reason = classifyAgyFinishReason(finishReason, blockReasonMessage)
  if (reason || typeof finishReason !== 'string') return reason
  const normalized = finishReason.trim().toUpperCase()
  if (!normalized || ['STOP', 'END', 'FUNCTION_CALL', 'TOOL_CALLS', 'FINISH_REASON_UNSPECIFIED', 'MISSING_THOUGHT_SIGNATURE'].includes(normalized)) {
    return null
  }
  // Only a provider's explicit finish_reason belongs here. Connection and
  // request failures stay under the host's normal retry policy.
  const generated = ['LANGUAGE', 'MALFORMED_RESPONSE', 'TOO_MANY_TOOL_CALLS'].includes(normalized)
  return { kind: generated ? 'generation_error' : 'provider_stop', rawReason: normalized, blockReasonMessage }
}

/**
 * Best-effort classification of an `LlmFailure` when the provider adapter does not pass raw SSE
 * `finish_reason` through `wire-bridge.js` (e.g., `dsh-copilot-live` or non-PiAi adapters).
 */
export function classifyAgyFailureMessage(failure) {
  if (!failure || typeof failure !== 'object') return null
  // Copilot's explicit protocol error is handled by its own retry policy.
  if (failure.code === 'PROVIDER_FINISH_ERROR') return null
  const blockReasonClass = classifyAgyProviderFinish({
    blockReason: failure.blockReason,
    blockReasonMessage: failure.blockReasonMessage,
  })
  if (blockReasonClass) return blockReasonClass
  const direct =
    classifyAgyFinishReason(failure.finishReason, failure.blockReasonMessage) ??
    classifyAgyFinishReason(failure.reason, failure.blockReasonMessage) ??
    classifyAgyFinishReason(failure.code, failure.blockReasonMessage)
  if (direct) return direct

  const msg = String(failure.message ?? '')
  if (msg.length === 0) return null

  const safetyPattern =
    /\b(PROHIBITED_CONTENT|IMAGE_PROHIBITED_CONTENT|IMAGE_RECITATION|IMAGE_OTHER|IMAGE_SAFETY|RECITATION|BLOCKLIST|SPII|content_filter|content-filter)\b/i
  const safetyFinishMatch = msg.match(
    /(?:finish_?reason|block_?reason|stop_?reason)\s*[:=]\s*["']?(SAFETY|PROHIBITED_CONTENT|RECITATION|BLOCKLIST|SPII|IMAGE_SAFETY|IMAGE_OTHER|IMAGE_RECITATION|IMAGE_PROHIBITED_CONTENT|content_filter|content-filter)["']?/i,
  )
  const safetyMatch = safetyFinishMatch ?? msg.match(safetyPattern)
  if (safetyMatch || /blocked by content safety filters/i.test(msg)) {
    return {
      kind: 'safety_block',
      rawReason: safetyMatch ? safetyMatch[1] : 'SAFETY',
      blockReasonMessage:
        typeof failure.blockReasonMessage === 'string' ? failure.blockReasonMessage.trim() : '',
    }
  }

  const rawStop = msg.match(/Provider finish_reason:\s*([A-Z_0-9-]+)/i)
  if (rawStop) return classifyAgyProviderFinish({ finishReason: rawStop[1] })
  if (/\b(?:MALFORMED_FUNCTION_CALL|UNEXPECTED_TOOL_CALL)\b/i.test(msg)) {
    return { kind: 'malformed_function_call', rawReason: 'MALFORMED_FUNCTION_CALL' }
  }

  if (/(?:finish_?reason|stop_?reason)\s*[:=]\s*["']?(MAX_TOKENS|length)["']?/i.test(msg)) {
    return { kind: 'max_tokens', rawReason: 'MAX_TOKENS' }
  }

  return null
}

/**
 * Verbatim `agy 1.5.26` automatic `FinishReason: MAX_TOKENS` continuation message (`3 -> 2 -> 1 -> 0`).
 */
export function formatAgyMaxTokensContinuationPrompt(retriesRemaining) {
  return (
    'Error: A response attempt was discarded because its combined reasoning and output exceeded the output token limit\n' +
    'Please keep your reasoning and response shorter\n' +
    `Retries remaining: ${retriesRemaining}`
  )
}

export function formatAgyMaxTokensExhaustedError(maxRetries = AGY_DEFAULT_MAX_OUTPUT_RETRIES) {
  return (
    'A response attempt was discarded because its combined reasoning and output exceeded the output token limit\n' +
    `Output retries exhausted after ${maxRetries} attempts`
  )
}

/**
 * Verbatim `agy 1.5.26` content safety / policy block retry prompt (`3 -> 2 -> 1 -> 0`).
 */
export function formatAgySafetyBlockContinuationPrompt(retriesRemaining, blockReasonMessage = '') {
  const detail = typeof blockReasonMessage === 'string' && blockReasonMessage.length > 0
    ? `: ${blockReasonMessage}`
    : ''
  return (
    `Error: A response attempt was blocked by content safety filters${detail}\n` +
    'Please provide a response that complies with content policies, or briefly explain to the user why you cannot help with this request\n' +
    `Retries remaining: ${retriesRemaining}`
  )
}

export function formatAgySafetyBlockExhaustedError(
  blockReasonMessage = '',
  maxRetries = AGY_DEFAULT_MAX_OUTPUT_RETRIES,
) {
  const detail = typeof blockReasonMessage === 'string' && blockReasonMessage.length > 0
    ? `: ${blockReasonMessage}`
    : ''
  return (
    `A response attempt was blocked by content safety filters${detail}\n` +
    `Output retries exhausted after ${maxRetries} attempts`
  )
}

export function formatAgyMalformedFunctionCallContinuationPrompt(retriesRemaining) {
  return (
    'Error: A response attempt was discarded because it contained an improperly formatted function call\n' +
    'Please use a properly formatted function call\n' +
    `Retries remaining: ${retriesRemaining}`
  )
}

export function formatAgyMalformedFunctionCallExhaustedError(
  maxRetries = AGY_DEFAULT_MAX_OUTPUT_RETRIES,
) {
  return (
    'A response attempt was discarded because it contained an improperly formatted function call\n' +
    `Output retries exhausted after ${maxRetries} attempts`
  )
}

// Native 1.5.30 shares four retries across ALL rejected candidates. A
// generation/unknown stop replays an identical request, with no extra user
// message. Token, policy and function-call failures add a specific message.
export function resolveAgyRejectedOutput(reason, used, maxOutputRetries = AGY_DEFAULT_MAX_OUTPUT_RETRIES) {
  const left = maxOutputRetries - used - 1
  const { kind, blockReasonMessage, rawReason } = reason
  let text, source, exhausted
  if (kind === 'max_tokens') {
    text = formatAgyMaxTokensContinuationPrompt(left)
    source = { kind: 'agy-max-tokens-continue', retriesRemaining: left }
    exhausted = formatAgyMaxTokensExhaustedError(maxOutputRetries)
  } else if (kind === 'safety_block') {
    text = formatAgySafetyBlockContinuationPrompt(left, blockReasonMessage)
    source = { kind: 'agy-safety-block-retry', retriesRemaining: left, reason: rawReason }
    exhausted = formatAgySafetyBlockExhaustedError(blockReasonMessage, maxOutputRetries)
  } else if (kind === 'malformed_function_call') {
    text = formatAgyMalformedFunctionCallContinuationPrompt(left)
    source = { kind: 'agy-malformed-call-retry', retriesRemaining: left }
    exhausted = formatAgyMalformedFunctionCallExhaustedError(maxOutputRetries)
  } else {
    const detail = kind === 'generation_error' ? 'a generation error' : 'an unspecified provider stop reason'
    exhausted = `A response attempt was discarded due to ${detail}\nOutput retries exhausted after ${maxOutputRetries} attempts`
  }
  // OneHarness run.go:304-318 appends the provider's stop detail to
  // the first line before checking the shared retry budget.
  if (blockReasonMessage && kind !== 'safety_block') {
    const withDetail = line => line.replace('\n', () => ': ' + blockReasonMessage + '\n')
    if (text) text = withDetail(text)
    exhausted = withDetail(exhausted)
  }
  return used >= maxOutputRetries ? { exhausted } : { text, source }
}

// run_stream.go:372-396. A rejected candidate has a planner step in
// the trajectory, even when no feedback is sent to the model.
function plannerError(reason) {
  if (!reason) return undefined
  const message = {
    max_tokens: 'response exceeded the output token limit',
    safety_block: 'response was blocked by content safety filters',
    malformed_function_call: 'response contained an improperly formatted function call',
    generation_error: 'response encountered a generation error',
  }[reason.kind] ?? 'response stopped due to an unspecified provider reason'
  return reason.blockReasonMessage ? message + ': ' + reason.blockReasonMessage : message
}

function extractPlainTextFromContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
}

function isAlreadyWrappedAgyEnvelope(text) {
  const trimmed = String(text ?? '').trimStart()
  return (
    trimmed.startsWith('<USER_REQUEST>') ||
    trimmed.startsWith('The following is a <SYSTEM_MESSAGE>') ||
    trimmed.startsWith('<CONTEXT_SUMMARY>') ||
    trimmed.startsWith(
      'Error: A response attempt was discarded because its combined reasoning and output exceeded the output token limit',
    ) ||
    trimmed.startsWith(
      'Error: A response attempt was discarded because it exceeded the output token limit',
    ) ||
    trimmed.startsWith(
      'Error: Your previous response was cut off because it exceeded the output token limit',
    ) ||
    trimmed.startsWith('Error: A response attempt was blocked by content safety filters') ||
    trimmed.startsWith(
      'Error: A response attempt was discarded because it contained an improperly formatted function call',
    ) ||
    trimmed.startsWith(AGY_EMPTY_MODEL_OUTPUT_ERROR_TEXT)
  )
}

/**
 * Enforce `max-media-attachments` (`15` in official `agy 1.5.9` `builtinfixtures_experiments.json`)
 * when an explicit `maxPromptImages` count limit is configured. No non-native byte-budget or
 * 413 halving heuristics are applied.
 */
export function enforcePromptImageCapOnSession(session, maxPromptImages = 15) {
  if (!session || !maxPromptImages || maxPromptImages <= 0) return 0
  const nodes = session.surface?.nodes
  if (!Array.isArray(nodes) || nodes.length === 0) return 0

  const retainedOccurrences = []

  for (const seq of nodes) {
    const event = session.eventAt(seq)
    if (!event || (event.type !== 'user/message' && event.type !== 'tool/result')) continue
    let message
    try {
      message = session.deriveEventMessage(event)
    } catch {
      continue
    }
    if (!message || !Array.isArray(message.content)) continue
    let imageIndex = 0
    for (const block of message.content) {
      if (block && block.type === 'image') {
        if (block.offloaded !== true) {
          retainedOccurrences.push({ seq, imageIndex })
        }
        imageIndex += 1
      }
    }
  }

  if (retainedOccurrences.length <= maxPromptImages) return 0
  const evictCount = retainedOccurrences.length - maxPromptImages

  const bySeq = new Map()
  for (let i = 0; i < evictCount; i++) {
    const { seq, imageIndex } = retainedOccurrences[i]
    let arr = bySeq.get(seq)
    if (!arr) {
      arr = []
      bySeq.set(seq, arr)
    }
    arr.push(imageIndex)
  }

  const targets = [...bySeq.entries()].map(([seq, imageIndexes]) => ({ seq, imageIndexes }))
  if (targets.length > 0) {
    try {
      session.append('image/offload', { targets })
      return evictCount
    } catch {
      return 0
    }
  }
  return 0
}

/**
 * Install Antigravity's scoped `/agy-mode auto|plan` projection + command (Web `preset-agy` switch)
 * AND the `agent/pre-step`, `agent/turn-stopping`, `session/event`, and `agent/request-error`
 * lifecycle hooks.
 */
export async function registerAgyEnvelopesAndLifecycle(ctx, pluginConfig = {}, scopeGuardFn) {
  const [{ z }, { brandString }, { createUserMessage, lastAssistantStreamChunk, assembleAssistantStream, LlmError }, { SessionSeq }] =
    await Promise.all([
      importDshPackage('zod', ctx),
      importDshPackage('@deepseek-ai/dsh-brand', ctx),
      importDshPackage('@deepseek-ai/dsh-llm', ctx),
      importDshPackage('@deepseek-ai/dsh-session', ctx),
    ])

  const maxPromptImages = Number(pluginConfig.maxPromptImages ?? 15)

  const parseAgyModeCommandAction = (rawInput) => {
    const token = String(rawInput ?? '').trim().toLowerCase()
    if (token === '' || token === 'toggle') return 'toggle'
    if (token === 'plan' || token === 'on' || token === 'true') return 'plan'
    if (token === 'auto' || token === 'off' || token === 'false') return 'auto'
    if (token === 'status') return 'status'
    return 'invalid'
  }

  // Optional scoped `/agy-mode auto|plan` command & wire projection for Web `preset-agy`
  let modeProjectionHandle = null
  if (pluginConfig.enablePlanToggle && ctx.get('sessionProjections')) {
    const defaultMode = pluginConfig.defaultAgentMode === 'plan' ? 'plan' : 'auto'
    const modeStateSchema = z.object({
      mode: z.enum(['auto', 'plan']),
      pendingCommand: z
        .object({
          commandId: z.string(),
          nextMode: z.enum(['auto', 'plan']),
        })
        .nullable(),
    })
    const modeViewSchema = z.object({
      mode: z.enum(['auto', 'plan']),
      pending: z.boolean(),
    })

    modeProjectionHandle = await ctx.sessionProjections.register({
      key: 'agyAgentMode',
      stateVersion: 1,
      stateSchema: modeStateSchema,
      init: () => ({
        mode: defaultMode,
        pendingCommand: null,
      }),
      apply(state, event) {
        if (event.type === 'command/run' && event.data?.name === 'agy-mode') {
          const action = parseAgyModeCommandAction(event.data.args)
          if (action === 'status' || action === 'invalid') return state
          const nextMode =
            action === 'plan'
              ? 'plan'
              : action === 'auto'
                ? 'auto'
                : state.mode === 'plan'
                  ? 'auto'
                  : 'plan'
          return {
            ...state,
            pendingCommand: {
              commandId: String(event.data.commandId),
              nextMode,
            },
          }
        }
        if (
          event.type === 'command/done' &&
          state.pendingCommand !== null &&
          String(event.data?.commandId) === state.pendingCommand.commandId
        ) {
          if (event.data?.kind === 'success') {
            return {
              mode: state.pendingCommand.nextMode,
              pendingCommand: null,
            }
          }
          return {
            ...state,
            pendingCommand: null,
          }
        }
        return state
      },
      wire: {
        viewSchema: modeViewSchema,
        summary: false,
        view(state) {
          const effective = state.pendingCommand?.nextMode ?? state.mode
          return {
            mode: effective,
            pending: state.pendingCommand !== null,
          }
        },
      },
    })

    ctx.inject(['commands'], (cmdCtx) => {
      cmdCtx.commands.register({
        definitionId: brandString('@local/dsh-agy-mode:agy-mode'),
        name: 'agy-mode',
        description: 'Switch Antigravity session mode between auto and plan (auto | plan | status)',
        input: {
          hint: '[auto|plan|status]',
        },
        handler: ({ agent, rawInput }) => {
          const state = ensureAgySessionState(ctx, agent, pluginConfig)
          const currentMode = modeProjectionHandle
            ? modeProjectionHandle.stateOf(agent.session).mode
            : state.agentMode
          const action = parseAgyModeCommandAction(rawInput)
          if (action === 'invalid') {
            return {
              kind: 'error',
              text: 'Usage: /agy-mode [auto|plan|status]',
            }
          }
          if (action === 'status') {
            return {
              kind: 'success',
              text: `Antigravity agent mode is currently "${currentMode}".`,
            }
          }
          const nextMode =
            action === 'plan'
              ? 'plan'
              : action === 'auto'
                ? 'auto'
                : currentMode === 'plan'
                  ? 'auto'
                  : 'plan'
          state.agentMode = nextMode
          return {
            kind: 'success',
            text:
              nextMode === 'plan'
                ? 'Antigravity Plan mode is on.'
                : 'Antigravity Auto mode is on.',
          }
        },
      })
    })
  }

  // Scoped `/grill-me [task]` slash command: queues an ordinary user turn whose
  // wire projection expands Antigravity's native `<GRILL_ME>` interview instructions.
  ctx.inject(['commands'], (cmdCtx) => {
    cmdCtx.commands.register({
      definitionId: brandString('@local/dsh-agy-mode:grill-me'),
      name: 'grill-me',
      description: 'Interview you one question at a time to clarify requirements before starting work',
      input: {
        hint: '[task]',
        attachments: true,
      },
      handler: ({ agent, rawInput, attachments }) => {
        const task = String(rawInput ?? '').trim()
        const text = task ? `/grill-me ${task}` : '/grill-me'
        agent.followup(
          createUserMessage({
            content: [...(attachments ?? []), { type: 'text', text }],
            source: { kind: 'user' },
          }),
        )
        return { kind: 'success' }
      },
    })
  })

  // Suppress DSH's V1 `"Background subagent <uuid> finished..."` inbox notices for Agy sessions
  // (Agy subagents communicate strictly via `<SYSTEM_MESSAGE>` `send_message`!)
  ctx.on('agent/inbox/inserted', ({ agent, message }) => {
    if (!agent || !scopeGuardFn(agent)) return
    const state = getAgySessionByAgentId(agent.id)
    if (message?.source?.kind === 'subagent-settled') {
      try {
        agent.inbox?.remove?.(message.id)
      } catch {}
      return
    }
    if (state && message?.source?.kind === 'user') {
      notifySessionWakeup(state)
    }
  })

  // On DSH 0.2.3 an input queued BEFORE cancellation (keepInbox) or
  // a failed step survives in the durable inbox, but the aborted driver
  // does not consume it. Wake that driver only after the host reaches idle.
  // Never dequeue, reorder, or reinsert the user's existing message.
  ctx.on('agent/status', ({ agent, status }) => {
    if (status !== 'idle' || !scopeGuardFn(agent)) return
    const state = getAgySessionByAgentId(agent.id)
    const retained = state?.queuedAfterFailure
    if (!retained) return
    state.queuedAfterFailure = null
    queueMicrotask(() => {
      if (state.disposed || agent.status !== 'idle' || agent.lifetimeSignal?.aborted) return
      if (agent.inbox.nextTurn.some(m => m.id === retained)) agent.wakeDriver?.()
    })
  })

  // Record `PLANNER_RESPONSE` & `GENERIC` tool outcomes into `<appDataDir>/brain/<convId>/.system_generated/logs/`,
  // handle `FinishReason: MAX_TOKENS` 4-retry continuation (`FG-03`), and detect idle subagents.
  ctx.on('session/event', (session, event) => {
    const state = getAgySessionByAgentId(session?.id)
    if (!state || state.disposed || state.owner !== ctx || state.agent.session !== session) return

    if (event.type === 'compaction/summary') {
      // Only report a checkpoint after DSH accepts a useful reduction.
      if (event.data.sourceCommandId) state.recentUserRequests.push('/compact')
      state.transcript.appendStep({
        source: 'SYSTEM', type: 'CHECKPOINT', status: 'DONE',
        createdAt: formatAgyTimestamp(event.time),
        content: extractPlainTextFromContent(event.data.summary),
        inputTokens: event.data.usage?.inputTokens, outputTokens: event.data.usage?.outputTokens,
      })
      return
    }

    if (event.type === 'user/message' && event.data.source?.kind === 'agy-system-message') {
      state.transcript.appendStep({
        source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE',
        createdAt: formatAgyTimestamp(event.time), content: extractPlainTextFromContent(event.data.content),
      })
      return
    }
    // A forced invocation becomes a user-input step only when admitted.
    // It must not reset the current structured task's reminder counter.
    if (event.type === 'user/message' && event.data.source?.kind === 'agy-finish-reminder') {
      state.transcript.appendStep({
        source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE',
        createdAt: formatAgyTimestamp(event.time), content: extractPlainTextFromContent(event.data.content),
      })
      return
    }
    if (event.type === 'step/start') state.hasStartedStep = true
    if (event.type === 'turn/start') {
      state.hasStartedStep = false
      state.queuedAfterFailure = null
      if (state.swarm?.members.size && !state.boardTools) {
        state.boardTools = true
        pluginConfig.syncToolsForAgent?.(state.agent)
      }
      state.sentMessagesThisTurn = 0
      state.turnHitMaxTokens = false
      state.lastProviderFinishReason = null
      state.lastProviderBlockReason = null
      state.lastProviderBlockReasonMessage = ''
      state.currentSteps = null
      const parentState = state.subagentRoleKind === 'swarm' ? state.swarm?.owner : state.callerId
        ? getAgySessionByAgentId(`session-${state.callerId}`) ?? getAgySessionByAgentId(state.callerId)
        : null
      const childRec = parentState?.directSubagents?.get(state.conversationId)
      if (childRec) {
        childRec.state = 'running'
      }
      return
    }

    if (event.type === 'tool/call') {
      const callId = event.data?.callId
      if (typeof callId === 'string' && callId.length > 0) {
        state.recordedToolCallsById ??= new Map()
        let parsedArgs = {}
        const rawArgs = event.data?.arguments
        if (typeof rawArgs === 'string' && rawArgs.length > 0) {
          try {
            parsedArgs = JSON.parse(rawArgs)
          } catch {
            parsedArgs = { _raw: rawArgs }
          }
        } else if (rawArgs && typeof rawArgs === 'object') {
          parsedArgs = rawArgs
        }
        state.recordedToolCallsById.set(callId, {
          name: event.data?.name,
          args: parsedArgs,
        })
      }
      return
    }

    if (event.type === 'assistant/message') {
      const msg = event.data?.message
      const usage = event.data?.usage ?? {}
      const providerFinish = classifyAgyProviderFinish({
        finishReason: state.lastProviderFinishReason,
        blockReason: state.lastProviderBlockReason,
        blockReasonMessage: state.lastProviderBlockReasonMessage,
      })
      const hitMaxTokens = indexAgyTruncatedReply(state.truncatedReplies, event.data) ||
        providerFinish?.kind === 'max_tokens'
      const hitSafetyBlock = providerFinish?.kind === 'safety_block'
      const hitMalformedCall = providerFinish?.kind === 'malformed_function_call'

      if (hitMaxTokens) {
        state.turnHitMaxTokens = true
        state.lastStepWasMaxTokens = true
      } else {
        state.lastStepWasMaxTokens = false
      }

      const contentBlocks = Array.isArray(msg?.content) ? msg.content : []
      const text = contentBlocks
        .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text)
        .join('')
      if (!hitMaxTokens && !providerFinish) state.lastAssistantText = text
      const thinking = contentBlocks
        .filter((b) => b && b.type === 'reasoning' && typeof b.text === 'string')
        .map((b) => b.text)
        .join('\n')
      const toolCalls = contentBlocks
        .filter((b) => b && b.type === 'tool-call')
        .map((b) => ({
          id: b.id,
          name: b.name,
          arguments: b.arguments,
        }))

      // machine_hooks.go:359 clears the rejected-output count on a
      // normal stop, even if the independent empty-output hook will retry.
      if (!hitMaxTokens && !hitSafetyBlock && !hitMalformedCall && !providerFinish) {
        state.outputRetryCount = 0
        if (text.length || toolCalls.length) state.emptyOutputRetryCount = 0
      }

      const firstToolIndex = state.transcript.peekNextStepIndex() + 1
      state.activeStepIndexes = new Map(toolCalls.map((tc, index) => [tc.id, firstToolIndex + index]))
      if (toolCalls.length > 0) {
        state.recordedToolCallsById ??= new Map()
        for (const tc of toolCalls) {
          if (!tc.id || state.recordedToolCallsById.has(tc.id)) continue
          let parsedArgs = {}
          if (typeof tc.arguments === 'string' && tc.arguments.length > 0) {
            try {
              parsedArgs = JSON.parse(tc.arguments)
            } catch {
              parsedArgs = { _raw: tc.arguments }
            }
          } else if (tc.arguments && typeof tc.arguments === 'object') {
            parsedArgs = tc.arguments
          }
          state.recordedToolCallsById.set(tc.id, { name: tc.name, args: parsedArgs })
        }
      }

      const rejection = providerFinish ?? (hitMaxTokens ? { kind: 'max_tokens' } : null)
      state.transcript.appendStep({
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: rejection ? 'ERROR' : 'DONE',
        error: plannerError(rejection),
        createdAt: new Date(event.time || Date.now()).toISOString(),
        content: text,
        thinking: thinking || undefined,
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
        model: msg?.source?.model,
        inputTokens: usage.inputTokens,
        cacheReadTokens: usage.cacheReadTokens,
        outputTokens: usage.outputTokens,
      })
      return
    }

    if (event.type === 'tool/result') {
      const msg = event.data?.message
      const callId = msg?.toolCallId ?? msg?.source?.callId
      const callMeta =
        callId && state.recordedToolCallsById ? state.recordedToolCallsById.get(callId) : undefined
      const text = extractPlainTextFromContent(msg?.content)
      // Publish the last successful finish in model order after DSH has
      // applied policy, cancellation and output validation to each call.
      const kind = indexAgyToolResult(state.toolReplay, event.data)
      if (kind && callMeta?.name === 'finish') {
        state.finishResult = kind === 'wrapped' ? callMeta.args.result : callMeta.args
        state.finishCalled = true
      }
      let invalid
      if (event.data?.error?.code === 'UNKNOWN_TOOL' && callMeta) {
        invalid = 'unknown tool: ' + JSON.stringify(callMeta.name) + ' — check spelling'
      } else if (!kind && !msg?.isError && text.startsWith('{"error":"Encountered error in tool validation: ')) {
        try { invalid = JSON.parse(text).error.slice('Encountered error in tool validation: '.length) } catch {}
      }
      const canceled = !msg?.isError && callMeta?.name === 'run_command' &&
        text === '{"error":"Tool execution was canceled"}'
      const isErr = Boolean(msg?.isError) || (!kind && text.startsWith('{"error":"Encountered error'))
      const index = state.activeStepIndexes?.get(callId)
      const task = index == null ? undefined : state.tasks.get(state.conversationId + '/task-' + index)
      const running = task?.status === 'RUNNING' && task.toolName === callMeta?.name
      const errDetail = invalid ?? event.data?.error?.reason ?? event.data?.error?.message ?? event.data?.error?.code
      state.transcript.appendStep({
        source: 'MODEL',
        type: 'GENERIC',
        status: invalid ? 'INVALID' : canceled ? 'CANCELED' : isErr ? 'ERROR' : running ? 'RUNNING' : 'DONE',
        createdAt: new Date(event.time || Date.now()).toISOString(),
        content: kind ? AGY_FINISH_FEEDBACK : text,
        toolName: callMeta?.name ?? msg?.toolName,
        toolArgs: callMeta?.args,
        error: errDetail,
      })
      return
    }

    if (event.type === 'turn/end') {
      state.turnHitMaxTokens = false
      const reason = event.data.reason
      if (state.hasStartedStep && (reason?.kind === 'error' ||
          (reason?.kind === 'aborted' && reason.reason?.kind === 'user'))) {
        state.queuedAfterFailure = state.agent.inbox.nextTurn.find(m => m.source?.kind === 'user')?.id
      }

      // If this session is a child subagent, update its status in parent's `directSubagents`
      if (state.callerId) {
        const ownerId = state.subagentRoleKind === 'swarm' ? state.swarm.owner.conversationId : state.callerId
        for (const candidateParentId of [ownerId, `session-${ownerId}`]) {
          const parentState = getAgySessionByAgentId(candidateParentId)
          const childRec = parentState?.directSubagents?.get(state.conversationId)
          if (childRec) {
            childRec.state = 'idle'
            childRec.lastStepTime = formatAgyTimestamp(event.time)
            if (state.subagentRoleKind !== 'swarm' && state.sentMessagesThisTurn === 0 && !childRec.killed) {
              deliverAgySystemMessage(
                parentState,
                {
                  sender: 'system',
                  content: `Subagent ${state.conversationId} has gone idle.` +
                    (state.lastAssistantText ? ` This was the subagent's most recent response: ${state.lastAssistantText}` : ''),
                },
                createUserMessage,
              )
            } else {
              notifySessionWakeup(parentState)
            }
            break
          }
        }
      }
    }
  })

  const maxEmptyOutputRetries = Number(
    pluginConfig.maxEmptyOutputRetries ?? AGY_DEFAULT_MAX_EMPTY_OUTPUT_RETRIES,
  )
  const maxOutputRetries = Number(
    pluginConfig.maxOutputRetries ?? AGY_DEFAULT_MAX_OUTPUT_RETRIES,
  )

  const waitRetryBackoff = (signal) =>
    new Promise((resolve) => {
      if (signal?.aborted) return resolve()
      const timer = setTimeout(() => {
        signal?.removeEventListener?.('abort', onAbort)
        resolve()
      }, 250)
      function onAbort() {
        clearTimeout(timer)
        resolve()
      }
      signal?.addEventListener?.('abort', onAbort, { once: true })
    })

  const appendAgyRetryMessageAndWait = async (state, agent, signal, { text, errorText, source }) => {
    const nowIso = formatAgyTimestamp()
    state.transcript.appendStep({
      source: 'SYSTEM',
      type: 'ERROR_MESSAGE',
      status: 'DONE',
      error: errorText ?? text.replace(/^Error: /, ''),
      createdAt: nowIso,
      content: text,
    })
    agent.session.append(
      'user/message',
      createUserMessage({
        content: [{ type: 'text', text }],
        source,
      }),
      { surfaceOp: 'append' },
    )
    await waitRetryBackoff(signal)
  }

  const appendAgyEmptyOutputErrorAndWait = async (state, agent, signal) => {
    state.emptyOutputRetryCount = (state.emptyOutputRetryCount ?? 0) + 1
    await appendAgyRetryMessageAndWait(state, agent, signal, {
      text: AGY_EMPTY_MODEL_OUTPUT_ERROR_TEXT,
      errorText:
        'model output error: model output must contain either output text or tool calls, these cannot both be empty, please try again',
      source: {
        kind: 'agy-empty-output-retry',
        attempt: state.emptyOutputRetryCount,
      },
    })
  }

  const nextOutputRetry = (state, reason, failure) => {
    const used = state.outputRetryCount ?? 0
    const result = resolveAgyRejectedOutput(reason, used, maxOutputRetries)
    if (result.exhausted) {
      // The fifth rejection is the terminal planner error. Do not append
      // another feedback step or fall through to the host retry policy.
      throw LlmError.fromFailure({ code: 'UNKNOWN', ...failure, message: result.exhausted })
    }
    state.outputRetryCount = used + 1
    return result
  }

  ctx.on(
    'agent/request-error',
    async ({ agent, failure, signal }, next) => {
      if (!agent || !scopeGuardFn(agent) || signal?.aborted) return next()
      const state = ensureAgySessionState(ctx, agent, pluginConfig)
      if (!state || state.disposed) return next()

      const terminal = state.lastProviderFinishReason
      const providerFinish = classifyAgyProviderFinish({
        finishReason: terminal,
        blockReason: state.lastProviderBlockReason,
        blockReasonMessage: state.lastProviderBlockReasonMessage,
      })
      state.lastProviderFinishReason = null
      state.lastProviderBlockReason = null
      state.lastProviderBlockReasonMessage = ''

      const finishClass = providerFinish ?? classifyAgyFailureMessage(failure)
      // DSH commits failed generations as assistant/attempt. Only a real
      // candidate gets a planner slot, never a connection failure. Keep
      // this local to the trajectory, outside model history and dispatch.
      const latestSeq = Number(agent.session?.seq ?? 0) - 1
      const latest = latestSeq >= 0 ? agent.session.eventAt(SessionSeq(latestSeq)) : null
      if (latest?.type === 'assistant/attempt' &&
          (finishClass || (failure?.code === 'EMPTY_RESPONSE' && terminal))) {
        const stream = latest.data.stream ?? []
        const usage = lastAssistantStreamChunk(stream, 'usage')?.usage
        const blocks = assembleAssistantStream(stream).interruptedBlocks()
        state.transcript.appendStep({
          source: 'MODEL', type: 'PLANNER_RESPONSE', status: finishClass ? 'ERROR' : 'DONE',
          createdAt: formatAgyTimestamp(latest.time), model: agent.model?.current()?.model,
          error: plannerError(finishClass),
          content: extractPlainTextFromContent(blocks) || undefined,
          inputTokens: usage?.inputTokens, outputTokens: usage?.outputTokens,
          cacheReadTokens: usage?.cacheReadTokens,
        })
      }
      if (finishClass) {
        const retry = nextOutputRetry(state, finishClass, failure)
        if (retry.text) await appendAgyRetryMessageAndWait(state, agent, signal, retry)
        else await waitRetryBackoff(signal)
        return signal.aborted || state.disposed ? undefined : { kind: 'retry' }
      }

      const code = failure?.code
      const msg = String(failure?.message ?? '')
      let isEmptyModelOutput = code === 'EMPTY_RESPONSE'

      if (
        !isEmptyModelOutput &&
        code === 'TRANSPORT' &&
        msg.includes('Stream ended without finish_reason')
      ) {
        if (latest?.type === 'assistant/attempt') {
          const stream = Array.isArray(latest.data?.stream) ? latest.data.stream : []
          const hasAnyContentChunk = stream.some(
            (r) =>
              r?.type === 'chunk' &&
              r.chunk?.type !== 'usage' &&
              r.chunk?.type !== 'finish',
          )
          if (!hasAnyContentChunk) {
            isEmptyModelOutput = true
          }
        }
      }

      // DSH can report an empty STOP via request-error without committing
      // assistant/message. A transport drop alone has no terminal code.
      if (isEmptyModelOutput && terminal) state.outputRetryCount = 0
      if (isEmptyModelOutput && (state.emptyOutputRetryCount ?? 0) < maxEmptyOutputRetries) {
        await appendAgyEmptyOutputErrorAndWait(state, agent, signal)
        if (signal?.aborted || state.disposed) return undefined
        return { kind: 'retry' }
      }

      return next()
    },
    { prepend: true },
  )

  // Main inbound envelope wrapper (`<USER_REQUEST>` + `<ADDITIONAL_METADATA>` + `<USER_SETTINGS_CHANGE>`
  // + queued `<SYSTEM_MESSAGE>` drain + `max-media-attachments` cap + `repeat-tool-reminder` filter)
  ctx.on('agent/pre-step', async ({ agent, signal, modelSelection }, next) => {
    if (!agent || !scopeGuardFn(agent)) return next()
    await ctx.workingDirectory?.ensure?.(agent, signal)
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision

    const state = ensureAgySessionState(ctx, agent, pluginConfig)
    if (modeProjectionHandle) {
      const projState = modeProjectionHandle.stateOf(agent.session)
      state.agentMode = projState.pendingCommand?.nextMode ?? projState.mode
    }

    // Enforce `max-media-attachments` (`15` in `agy 1.5.9`) when configured; in Web `dsh-copilot-live`,
    // the provider's own `maxRequestImages` (`10`) handles transport-level image windowing natively.
    if (maxPromptImages > 0) {
      enforcePromptImageCapOnSession(agent.session, maxPromptImages)
    }

    const modelId =
      modelSelection?.model ??
      agent.session.requestHeader()?.config?.model ??
      agent.options?.model ??
      ctx.get('agentDefaultModel')?.currentSelection?.()?.model ??
      'gemini-4-hydrogen'
    const reasoningEffort =
      modelSelection?.reasoningEffort ??
      agent.session.requestHeader()?.config?.reasoningEffort ??
      agent.options?.reasoningEffort ??
      ctx.get('agentDefaultModel')?.currentSelection?.()?.reasoningEffort ??
      'xhigh'

    const currentModelLabel = formatHumanModelSelectionLabel(modelId, reasoningEffort)

    const transformedMessages = []
    for (const msg of decision.messages) {
      const srcKind = msg?.source?.kind
      if (
        srcKind === 'repeat-tool-reminder' ||
        srcKind === 'runtime-context' ||
        srcKind === 'agy-mode-toggle'
      ) {
        continue
      }

      if (
        srcKind === 'agy-system-message' ||
        srcKind === 'agy-max-tokens-continue' ||
        srcKind === 'agy-safety-block-retry' ||
        srcKind === 'agy-malformed-call-retry' ||
        srcKind === 'agy-empty-output-retry'
      ) {
        transformedMessages.push(msg)
        continue
      }

      const content = Array.isArray(msg.content) ? msg.content : []
      const firstTextIdx = content.findIndex((b) => b && b.type === 'text' && typeof b.text === 'string')
      if (firstTextIdx === -1) {
        transformedMessages.push(msg)
        continue
      }

      const rawText = content[firstTextIdx].text
      if (isAlreadyWrappedAgyEnvelope(rawText)) {
        if (
          rawText.trimStart().startsWith('<USER_REQUEST>') &&
          (srcKind === undefined || srcKind === 'user')
        ) {
          state.outputRetryCount = 0
          state.emptyOutputRetryCount = 0
        }
        transformedMessages.push(msg)
        continue
      }

      // Only genuine human inputs (`source.kind === 'user'`) are wrapped in `<USER_REQUEST>`.
      // System/plugin injections (e.g. `skill-invocation`, `agent-instructions`, `session-reference`)
      // retain their non-`user` source kind so Web Chat folds them as Context Injection rows!
      if (srcKind !== undefined && srcKind !== 'user') {
        transformedMessages.push(msg)
        continue
      }

      // Reset all output-retry budgets for every genuine new human user request!
      state.outputRetryCount = 0
      state.emptyOutputRetryCount = 0

      state.finishReminderCount = 0
      state.finishCalled = false
      state.finishResult = undefined
      state.recentUserRequests.push(rawText)
      if (state.recentUserRequests.length > 25) {
        state.recentUserRequests.splice(0, state.recentUserRequests.length - 25)
      }

      const nowIso = formatAgyTimestamp()
      const hasSlashPlan = /(?:^|\s)\/plan(?:\s|$)/.test(rawText)
      const hasSlashGrillMe = /(?:^|\s)\/grill-me(?:\s|$)/.test(rawText)
      const expandPlanMode = hasSlashPlan || state.agentMode === 'plan'

      const envelope = {
        version: 1,
        timestampIso: nowIso,
        expandPlanMode,
        ...(hasSlashGrillMe ? { expandGrillMe: true } : {}),
        previousModelLabel: state.lastModelLabel,
        currentModelLabel: state.subagentRoleKind === 'main' ? currentModelLabel : null,
      }
      state.lastModelLabel = currentModelLabel

      state.transcript.appendStep({
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        createdAt: nowIso,
        content: rawText,
      })

      if (pluginConfig.projectEnvelopes) {
        transformedMessages.push(createUserMessage({
          content,
          source: { ...msg.source, kind: 'user', agyEnvelope: envelope },
        }))
        continue
      }
      // Hosts without a detached adapter projection keep legacy envelopes.
      const wrappedText = formatUserRequestEnvelope({ ...envelope, rawPrompt: rawText })
      const nextContent = content.map((b, idx) =>
        idx === firstTextIdx ? { type: 'text', text: wrappedText } : b,
      )
      transformedMessages.push(
        createUserMessage({
          content: nextContent,
          source: msg.source ?? { kind: 'user' },
        }),
      )
    }

    if (transformedMessages.some(m => m.source?.kind === 'agy-board')) {
      const reminder = boardReminder(state)
      if (reminder) transformedMessages.push(createUserMessage({
        content: [{ type: 'text', text: reminder }], source: { kind: 'agy-system-message', sender: 'system' },
      }))
    }

    // Drain any arrived asynchronous `<SYSTEM_MESSAGE>` envelopes into this step
    if (state.pendingSystemMessages.length > 0) {
      const drained = state.pendingSystemMessages.splice(0)
      for (const item of drained) {
        transformedMessages.push(
          createUserMessage({
            content: [{ type: 'text', text: item.envelopeText }],
            source: { kind: 'agy-system-message', sender: item.sender, priority: item.priority,
              ...(item.agyModelSwitch ? { agyModelSwitch: true } : {}) },
          }),
        )
      }
    }

    return {
      ...decision,
      messages: transformedMessages,
    }
  })

  // Reactive Wakeup (`<messaging>`):
  // Hold turn completion while non-daemon background commands, timers, workflows, or subagents are running,
  // then `agent.steer(...)` when a high-priority `<SYSTEM_MESSAGE>` arrives!
  //
  // CRITICAL (`FG-01` & `FG-03`):
  // 1. If `state.turnHitMaxTokens` is `true`, let this turn close immediately so `turn/end` opens a
  //    clean new turn (`turnEnds = null`) with `agy 1.5.9`'s `MAX_TOKENS` continuation message instead
  //    of steering into a turn poisoned by DSH's sticky `turnEnds.kind === "max-tokens"`.
  // 2. Do NOT `.unref()` `pollGuard` while awaiting `hasPendingNonDaemonWork(state)`, preventing Node.js
  //    event-loop starvation (`exit 0`) when waiting on `schedule` timers or closing background handles!
  ctx.on('agent/turn-stopping', async ({ agent, signal }) => {
    if (!agent || !scopeGuardFn(agent) || signal?.aborted) return
    const state = getAgySessionByAgentId(agent.id)
    if (!state || state.disposed) return

    // Inspect the committed durable events of the current turn directly on `agent.session`
    // (zero race with async `session/event` dispatch!):
    const providerFinish = classifyAgyProviderFinish({
      finishReason: state.lastProviderFinishReason,
      blockReason: state.lastProviderBlockReason,
      blockReasonMessage: state.lastProviderBlockReasonMessage,
    })
    state.lastProviderFinishReason = null
    state.lastProviderBlockReason = null
    state.lastProviderBlockReasonMessage = ''

    let latestAsstHitMaxTokens = false
    let latestAsstSafetyBlock = null
    let latestAsstMalformedCall = false
    let latestAsstWasEmpty = false
    let anyAsstInTurnHitMaxTokens = false
    let sawLatestAsst = false
    const totalSeq = Number(agent.session?.seq ?? 0)
    for (let s = totalSeq - 1; s >= 0; s--) {
      const ev = agent.session.eventAt(SessionSeq(s))
      if (!ev) continue
      if (ev.type === 'turn/start') break
      if (ev.type === 'assistant/message') {
        const fin = lastAssistantStreamChunk(ev.data?.stream ?? [], 'finish')
        const finReasonClass =
          classifyAgyFinishReason(fin?.reason?.rawReason ?? fin?.reason?.kind) ??
          classifyAgyFailureMessage(fin?.reason?.failure)
        const activeClass = !sawLatestAsst ? (providerFinish ?? finReasonClass) : finReasonClass
        const isMaxTok = fin?.reason?.kind === 'max-tokens' || activeClass?.kind === 'max_tokens'
        const safetyClass = activeClass?.kind === 'safety_block' ? activeClass : null
        const isMalformed = activeClass?.kind === 'malformed_function_call'
        const blocks = Array.isArray(ev.data?.message?.content) ? ev.data.message.content : []
        const hasVisibleText = blocks.some(
          (b) => b?.type === 'text' && typeof b.text === 'string' && b.text.length > 0,
        )
        const hasToolCalls = blocks.some((b) => b?.type === 'tool-call')
        if (!sawLatestAsst) {
          sawLatestAsst = true
          latestAsstHitMaxTokens = isMaxTok
          latestAsstSafetyBlock = safetyClass
          latestAsstMalformedCall = isMalformed
          // CRITICAL (`agy 1.5.26`): Check safety/policy block, MAX_TOKENS, and malformed function
          // call BEFORE empty-output detection so blocked empty candidates NEVER loop!
          latestAsstWasEmpty =
            !isMaxTok && !safetyClass && !isMalformed && !hasVisibleText && !hasToolCalls
        }
        if (isMaxTok) {
          anyAsstInTurnHitMaxTokens = true
        }
      }
    }

    if (
      sawLatestAsst &&
      !latestAsstHitMaxTokens &&
      !latestAsstSafetyBlock &&
      !latestAsstMalformedCall &&
      !providerFinish
    ) {
      state.outputRetryCount = 0
    }

    const drainPendingSystemMessagesViaFollowup = () => {
      if (state.pendingSystemMessages.length > 0 && typeof agent.followup === 'function') {
        const drained = state.pendingSystemMessages.splice(0)
        for (const item of drained) {
          agent.followup(
            createUserMessage({
              content: [{ type: 'text', text: item.envelopeText }],
              source: {
                kind: 'agy-system-message',
                sender: item.sender,
                priority: item.priority,
              },
            }),
          )
        }
      }
    }

    // Adapters that commit a partial assistant message (e.g. Copilot
    // length) require a fresh turn. pi-ai rejections use request-error.
    const rejected = latestAsstSafetyBlock ??
      (latestAsstMalformedCall ? { kind: 'malformed_function_call' } :
        latestAsstHitMaxTokens ? { kind: 'max_tokens' } : null)
    if (rejected) {
      const retry = nextOutputRetry(state, rejected)
      if (retry?.text && typeof agent.followup === 'function') {
        state.transcript.appendStep({
          source: 'SYSTEM', type: 'ERROR_MESSAGE', status: 'DONE',
          createdAt: formatAgyTimestamp(), content: retry.text, error: retry.text.replace(/^Error: /, ''),
        })
        agent.followup(createUserMessage({
          content: [{ type: 'text', text: retry.text }], source: retry.source,
        }))
        drainPendingSystemMessagesViaFollowup()
      }
      return
    }

    // 4. Thought-only / empty `assistant/message` on normal `STOP` (`0` visible text & `0` tool calls):
    //    Enqueue `AGY_EMPTY_MODEL_OUTPUT_ERROR_TEXT` into the next step so the model retries!
    if (
      latestAsstWasEmpty &&
      (state.emptyOutputRetryCount ?? 0) < maxEmptyOutputRetries &&
      typeof agent.steer === 'function'
    ) {
      state.emptyOutputRetryCount = (state.emptyOutputRetryCount ?? 0) + 1
      const nowIso = formatAgyTimestamp()
      state.transcript.appendStep({
        source: 'SYSTEM',
        type: 'ERROR_MESSAGE',
        status: 'DONE',
        error:
          'model output error: model output must contain either output text or tool calls, these cannot both be empty, please try again',
        createdAt: nowIso,
        content: AGY_EMPTY_MODEL_OUTPUT_ERROR_TEXT,
      })
      await waitRetryBackoff(signal)
      if (!signal?.aborted && !state.disposed) {
        agent.steer(
          createUserMessage({
            content: [{ type: 'text', text: AGY_EMPTY_MODEL_OUTPUT_ERROR_TEXT }],
            source: {
              kind: 'agy-empty-output-retry',
              attempt: state.emptyOutputRetryCount,
            },
          }),
        )
      }
      return
    }

    const hasWaitingUserInput = () => {
      const nextTurnLen = agent.inbox?.nextTurn?.length ?? 0
      const nextStepLen = agent.inbox?.nextStep?.length ?? 0
      return nextTurnLen > 0 || nextStepLen > 0
    }

    // Native 1.5.30 repeats this exact tool-free-turn reminder up to
    // three times for structured output (root and workflow agents).
    const needsFinish = state.finishToolSpec || (state.subagentRoleKind === 'main' && pluginConfig.jsonSchema)
    if (needsFinish && !state.finishCalled && sawLatestAsst && !latestAsstWasEmpty &&
        (state.finishReminderCount ?? 0) < 3 && !hasWaitingUserInput() &&
        !hasPendingNonDaemonWork(state) && !hasPendingHighPrioritySystemMessage(state)) {
      state.finishReminderCount = (state.finishReminderCount ?? 0) + 1
      const text = formatUserRequestEnvelope({
        rawPrompt: "You did not call any tools. You should continue calling tools until you've completed your task. If you have completed your task call the finish tool.",
        timestampIso: formatAgyTimestamp(),
      })
      agent.steer(createUserMessage({
        content: [{ type: 'text', text }], source: { kind: 'agy-finish-reminder' },
      }))
      return
    }

    while (
      !hasPendingHighPrioritySystemMessage(state) &&
      hasPendingNonDaemonWork(state) &&
      !signal.aborted &&
      !state.disposed &&
      !hasWaitingUserInput()
    ) {
      await new Promise((resolve) => {
        let settled = false
        const done = () => {
          if (settled) return
          settled = true
          state.wakeupWaiters.delete(done)
          signal?.removeEventListener?.('abort', done)
          clearTimeout(pollGuard)
          resolve()
        }
        state.wakeupWaiters.add(done)
        signal?.addEventListener?.('abort', done, { once: true })
        const pollGuard = setTimeout(done, 1000)
      })
    }

    if (signal?.aborted || state.disposed) return
    if (hasPendingHighPrioritySystemMessage(state)) {
      const drained = state.pendingSystemMessages.splice(0)
      // If an earlier step in this turn had hit `max-tokens`, enqueue via `followup` into a fresh turn
      // so DSH's sticky `turnEnds.kind === "max-tokens"` cannot prematurely kill the session!
      const deliverFn =
        anyAsstInTurnHitMaxTokens && typeof agent.followup === 'function'
          ? agent.followup.bind(agent)
          : typeof agent.steer === 'function'
            ? agent.steer.bind(agent)
            : null
      if (deliverFn) {
        for (const item of drained) {
          deliverFn(
            createUserMessage({
              content: [{ type: 'text', text: item.envelopeText }],
              source: { kind: 'agy-system-message', sender: item.sender, priority: item.priority,
              ...(item.agyModelSwitch ? { agyModelSwitch: true } : {}) },
            }),
          )
        }
      }
    }
  })
}
