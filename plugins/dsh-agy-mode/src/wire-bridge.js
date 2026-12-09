import { AGY_MAIN_15_TOOL_NAMES, AGY_RESEARCH_6_TOOL_NAMES } from './schemas.js'
import { getAgySessionByConversationId, isRegisteredAgySession } from './session-state.js'

const MAIN_ORDER_INDEX = new Map(
  [...AGY_MAIN_15_TOOL_NAMES, 'finish'].map((name, idx) => [name, idx]),
)
const RESEARCH_ORDER_INDEX = new Map(
  [...AGY_RESEARCH_6_TOOL_NAMES, 'finish'].map((name, idx) => [name, idx]),
)

export function sortToolsToNativeAgyOrder(toolsArray, subagentRoleKind) {
  if (!Array.isArray(toolsArray) || toolsArray.length <= 1) return toolsArray
  const orderMap = subagentRoleKind === 'research' ? RESEARCH_ORDER_INDEX : MAIN_ORDER_INDEX
  return [...toolsArray].sort((a, b) => {
    const nameA = a?.function?.name ?? a?.name ?? ''
    const nameB = b?.function?.name ?? b?.name ?? ''
    const idxA = orderMap.has(nameA) ? orderMap.get(nameA) : 999
    const idxB = orderMap.has(nameB) ? orderMap.get(nameB) : 999
    if (idxA !== idxB) return idxA - idxB
    return nameA < nameB ? -1 : nameA > nameB ? 1 : 0
  })
}

/**
 * Distinguish mid-task Antigravity reactive wakeups / system continuations (`<SYSTEM_MESSAGE>`,
 * `MAX_TOKENS` cutoff continuation, or hoisted tool-result image carriers) from a genuine new
 * human user turn (`<USER_REQUEST>`).
 *
 * CRITICAL (`FG-02`): In Antigravity's Reactive Wakeup architecture, the model intentionally ends a
 * step without tool calls while waiting on background tasks or `schedule` timers, and is resumed
 * within the SAME task by `<SYSTEM_MESSAGE>` (or resumed after `MAX_TOKENS` cutoff). Treating
 * `<SYSTEM_MESSAGE>` as a historical task boundary stripped prior `reasoning_opaque` signatures,
 * destroying ~50%+ of the Prompt Cache and triggering upstream `Stream ended without finish_reason`!
 */
function isMidTaskSystemOrToolContinuation(msg) {
  if (msg?.role !== 'user') return false
  const text =
    typeof msg.content === 'string'
      ? msg.content
      : Array.isArray(msg.content)
        ? msg.content
            .filter((b) => b?.type === 'text' && typeof b.text === 'string')
            .map((b) => b.text)
            .join('\n')
        : ''
  const trimmed = text.trimStart()
  if (
    trimmed.startsWith('The following is a <SYSTEM_MESSAGE>') ||
    trimmed.startsWith('<SYSTEM_MESSAGE>') ||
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
    trimmed.startsWith(
      'Error: model output error: model output must contain either output text or tool calls, these cannot both be empty, please try again',
    ) ||
    trimmed.startsWith('AgentTeams message from ') ||
    trimmed.startsWith('AgentTeams inbox receipt: ') ||
    trimmed.startsWith('Attached image(s) from tool result:')
  ) {
    return true
  }
  if (
    trimmed.length === 0 &&
    Array.isArray(msg.content) &&
    msg.content.some((b) => b?.type === 'image')
  ) {
    return true
  }
  return false
}

function makeTurnSignatureKey(reasoningText, visibleText) {
  return `${String(reasoningText ?? '').trim()}\u0000${String(visibleText ?? '').trim()}`
}

function isGenuineHumanUserTurn(msg) {
  return msg?.role === 'user' && !isMidTaskSystemOrToolContinuation(msg)
}

/**
 * Build CAPI-compliant assistant replay plans (`FG-02` + `QA-01`):
 * - Active task turns (`i > lastHistoricalBoundary`, including across `<SYSTEM_MESSAGE>` reactive
 *   wakeups and `MAX_TOKENS` continuations): replay `reasoning_opaque` (and `reasoning_text` whenever
 *   non-empty), matching `agy 1.5.9` & `eval/gemini-bridge-proxy.mjs`!
 * - Completed historical turns (`i <= lastHistoricalBoundary`, i.e., before a final non-tool-call
 *   assistant reply followed by a genuine new human `<USER_REQUEST>` turn): omit both `reasoning_text`
 *   and `reasoning_opaque` per VS Code Copilot CAPI's `continuesCurrentTask` gate.
 */
function buildCapiAssistantReplayPlans(contextMessages = [], state) {
  let lastHistoricalBoundary = -1
  for (let i = 0; i < contextMessages.length; i++) {
    const msg = contextMessages[i]
    if (msg?.role !== 'assistant' || !Array.isArray(msg.content)) continue
    const hasToolCalls = msg.content.some((block) => block?.type === 'toolCall')
    if (!hasToolCalls && contextMessages.slice(i + 1).some((later) => isGenuineHumanUserTurn(later))) {
      lastHistoricalBoundary = i
    }
  }

  const byToolCallId = state?.opaqueTurnRecords?.byToolCallId
  const bySignatureKey = state?.opaqueTurnRecords?.bySignatureKey
  const byThinkingKey = state?.opaqueTurnRecords?.byThinkingKey
  const signatureKeyCursors = new Map()
  const plans = []

  for (let i = 0; i < contextMessages.length; i++) {
    const message = contextMessages[i]
    if (message?.role !== 'assistant' || !Array.isArray(message.content)) continue
    const visibleTextParts = []
    const thinkingTexts = []
    let hasToolCalls = false
    let matchedRecord = null

    for (const block of message.content) {
      if (block?.type === 'text' && typeof block.text === 'string') {
        if (block.text.trim().length > 0) visibleTextParts.push(block.text)
      } else if (block?.type === 'thinking' && typeof block.thinking === 'string') {
        if (block.thinking.trim().length > 0) thinkingTexts.push(block.thinking)
      } else if (block?.type === 'toolCall') {
        hasToolCalls = true
        if (block.id && byToolCallId?.has(block.id)) {
          matchedRecord ??= byToolCallId.get(block.id)
        }
      }
    }

    const hasText = visibleTextParts.length > 0
    if (!hasText && !hasToolCalls) continue

    const joinedThinking = thinkingTexts.join('\n')
    const joinedVisibleText = visibleTextParts.join('')

    if (!matchedRecord && bySignatureKey) {
      const sigKey = makeTurnSignatureKey(joinedThinking, joinedVisibleText)
      const candidates = bySignatureKey.get(sigKey)
      if (Array.isArray(candidates) && candidates.length > 0) {
        const cursor = signatureKeyCursors.get(sigKey) ?? 0
        matchedRecord = candidates[Math.min(cursor, candidates.length - 1)]
        signatureKeyCursors.set(sigKey, cursor + 1)
      }
    }
    if (!matchedRecord && joinedThinking.trim().length > 0 && byThinkingKey?.has(joinedThinking.trim())) {
      matchedRecord = byThinkingKey.get(joinedThinking.trim())
    }

    plans.push({
      isHistorical: i <= lastHistoricalBoundary,
      reasoningOpaque: matchedRecord?.opaque,
      reasoningText: joinedThinking || matchedRecord?.reasoningText || '',
    })
  }

  return plans
}

/**
 * Install the zero-`fetch`-patching Antigravity Wire Bridge using ONLY official DSH & public `pi-ai` hooks:
 * 1. Orders assembled tool schemas in `agy 1.5.9`'s exact native 14-tool order (`read_file` .. `ask_question`,
 *    or `research` 6 tools) AND strips host `working-directory:current` runtime-context (`contexts: []`, `FG-06`)
 *    at `ctx.systemPrompt.assemble` + `ctx.systemPrompt.refreshContext` strictly for owned Antigravity agents!
 * 2. NEVER monkey-patches `globalThis.fetch` and NEVER touches `CopilotLiveAdapter` (`dsh-copilot-live`).
 * 3. For raw `@deepseek-ai/dsh-llm-pi-ai` (`PiAiAdapter`) `openai-completions` routes that do NOT already
 *    supply `onPayload`, attaches public `pi-ai` `onPayload` + `onProviderStreamEvent` hooks preserving
 *    `reasoning_opaque` across all active tool & `<SYSTEM_MESSAGE>` wakeup steps (`FG-02`).
 */
export function installAgyWireBridge(ctx, isOwnedAgyAgent = () => false, syncToolsForAgent = null) {
  // 1. Scoped native tool declaration order + zero host `working-directory:current` leakage (`FG-06`)
  if (ctx.systemPrompt && typeof ctx.systemPrompt.assemble === 'function') {
    const origAssemble = ctx.systemPrompt.assemble.bind(ctx.systemPrompt)
    const origRefreshContext =
      typeof ctx.systemPrompt.refreshContext === 'function'
        ? ctx.systemPrompt.refreshContext.bind(ctx.systemPrompt)
        : null

    const wrappedAssemble = async function agyScopedSystemPromptAssemble(assembleCtx = {}) {
      const agent = assembleCtx?.agent ?? assembleCtx?.scope
      if (agent && isOwnedAgyAgent(agent) && typeof syncToolsForAgent === 'function') {
        try {
          syncToolsForAgent(agent)
        } catch {}
      }
      const res = await origAssemble(assembleCtx)
      if (!agent || !isOwnedAgyAgent(agent)) {
        return res
      }
      const state = getAgySessionByConversationId(agent.id)
      return {
        ...res,
        contexts: [],
        ...(Array.isArray(res?.tools) && res.tools.length > 1
          ? { tools: sortToolsToNativeAgyOrder(res.tools, state?.subagentRoleKind) }
          : {}),
      }
    }

    const wrappedRefreshContext = origRefreshContext
      ? function agyScopedRefreshContext(assembly, refreshCtx = {}) {
          const res = origRefreshContext(assembly, refreshCtx)
          const agent = refreshCtx?.agent ?? refreshCtx?.scope
          if (!agent || !isOwnedAgyAgent(agent)) {
            return res
          }
          return {
            ...res,
            contexts: [],
          }
        }
      : null

    ctx.systemPrompt.assemble = wrappedAssemble
    if (wrappedRefreshContext) {
      ctx.systemPrompt.refreshContext = wrappedRefreshContext
    }

    ctx.effect(() => () => {
      if (ctx.systemPrompt.assemble === wrappedAssemble) {
        ctx.systemPrompt.assemble = origAssemble
      }
      if (wrappedRefreshContext && ctx.systemPrompt.refreshContext === wrappedRefreshContext) {
        ctx.systemPrompt.refreshContext = origRefreshContext
      }
    }, 'agy-mode.nativeToolOrderAndCleanContextAssemble()')
  }

  // 2. Public `pi-ai` `onPayload` + `onProviderStreamEvent` hooks ONLY on raw `PiAiAdapter` routes
  ctx.inject(['llm'], (llmCtx) => {
    let bridgeActive = true
    const patchedPiAiAdapters = new WeakSet()
    const patchedModelsCollections = new WeakSet()
    const cleanups = []

    const wrapModelsCollection = (models) => {
      if (!models || typeof models.streamSimple !== 'function' || patchedModelsCollections.has(models)) {
        return
      }
      patchedModelsCollections.add(models)
      const origStreamSimple = models.streamSimple.bind(models)

      const wrappedStreamSimple = function agyPiAiStreamSimple(model, context, streamOptions) {
        if (
          !bridgeActive ||
          model?.api !== 'openai-completions' ||
          !streamOptions?.sessionId ||
          !isRegisteredAgySession(streamOptions.sessionId) ||
          typeof streamOptions.onPayload === 'function' ||
          typeof streamOptions.onProviderStreamEvent === 'function'
        ) {
          return origStreamSimple(model, context, streamOptions)
        }

        const state = getAgySessionByConversationId(streamOptions.sessionId)
        if (!state) {
          return origStreamSimple(model, context, streamOptions)
        }

        state.opaqueTurnRecords ??= {
          byToolCallId: new Map(),
          bySignatureKey: new Map(),
          byThinkingKey: new Map(),
        }
        state.lastProviderFinishReason = null
        state.lastProviderBlockReason = null
        state.lastProviderBlockReasonMessage = ''

        let incomingOpaque = ''
        let incomingReasoningText = ''
        let incomingContentText = ''
        const turnToolCallIds = []
        let committedRecord = null
        let sawFinishReason = false

        const commitOrUpdateTurnOpaque = () => {
          if (!incomingOpaque) return
          const trimmedReasoning = incomingReasoningText.trim()
          if (committedRecord) {
            committedRecord.opaque = incomingOpaque
            committedRecord.reasoningText = trimmedReasoning
            committedRecord.contentText = incomingContentText
            for (const tcId of turnToolCallIds) {
              state.opaqueTurnRecords.byToolCallId.set(tcId, committedRecord)
            }
            if (trimmedReasoning.length > 0) {
              state.opaqueTurnRecords.byThinkingKey.set(trimmedReasoning, committedRecord)
            }
            return
          }
          const rec = {
            opaque: incomingOpaque,
            reasoningText: trimmedReasoning,
            contentText: incomingContentText,
          }
          committedRecord = rec
          for (const tcId of turnToolCallIds) {
            state.opaqueTurnRecords.byToolCallId.set(tcId, rec)
          }
          if (trimmedReasoning.length > 0) {
            state.opaqueTurnRecords.byThinkingKey.set(trimmedReasoning, rec)
          }
          // Always index by normalized `(reasoningText, visibleContentText)` as well so pure-text
          // reactive-wait turns (`turnToolCallIds = []`, even when `incomingReasoningText === ""`!)
          // NEVER lose their `reasoning_opaque` signature across `<SYSTEM_MESSAGE>` wakeups (`FG-02`)!
          const sigKey = makeTurnSignatureKey(trimmedReasoning, incomingContentText)
          let bucket = state.opaqueTurnRecords.bySignatureKey.get(sigKey)
          if (!bucket) {
            bucket = []
            state.opaqueTurnRecords.bySignatureKey.set(sigKey, bucket)
          }
          bucket.push(rec)
        }

        // Strip DSH `llm-pi-ai` `requestImageHandleText` (`Image "..." (sha256:...)`) boilerplate
        // appended onto multimodal `read_file` toolResult blocks so the wire matches `agy 1.5.9` byte-for-byte!
        const cleanedContext = Array.isArray(context?.messages)
          ? {
              ...context,
              messages: context.messages.map((m) => {
                if (m?.role !== 'toolResult' || m.toolName !== 'read_file' || !Array.isArray(m.content)) {
                  return m
                }
                const filtered = m.content.filter(
                  (b) =>
                    !(
                      b?.type === 'text' &&
                      typeof b.text === 'string' &&
                      /^Image\s+(?:"[^"]*"\s+)?\(sha256:[0-9a-f]{64}\);/.test(b.text)
                    ),
                )
                return filtered.length === m.content.length ? m : { ...m, content: filtered }
              }),
            }
          : context

        return origStreamSimple(model, cleanedContext, {
          ...streamOptions,
          async onPayload(original) {
            if (!original || typeof original !== 'object') return original
            const payload = { ...original }

            if (Array.isArray(payload.tools) && payload.tools.length > 1) {
              payload.tools = sortToolsToNativeAgyOrder(payload.tools, state.subagentRoleKind)
            }

            if (Array.isArray(payload.messages)) {
              const keepHistoricalThinking = /(?:^|\/)gemini-/i.test(String(model?.id ?? ''))
              const replayPlans = buildCapiAssistantReplayPlans(cleanedContext?.messages ?? [], state)
              let assistantCursor = 0
              payload.messages = payload.messages.map((msg, idx) => {
                if (idx === 0 && msg?.role === 'developer') {
                  return { ...msg, role: 'system' }
                }
                if (msg?.role !== 'assistant') return msg

                const plan = replayPlans[assistantCursor++]
                const next = { ...msg }
                let mutated = false
                const allowThinkingReplay = plan ? !plan.isHistorical || keepHistoricalThinking : false

                if (plan?.reasoningOpaque && allowThinkingReplay) {
                  next.reasoning_opaque = plan.reasoningOpaque
                  const effectiveReasoningText =
                    typeof next.reasoning_text === 'string' && next.reasoning_text.length > 0
                      ? next.reasoning_text
                      : plan.reasoningText
                  if (typeof effectiveReasoningText === 'string' && effectiveReasoningText.length > 0) {
                    next.reasoning_text = effectiveReasoningText
                  } else if ('reasoning_text' in next) {
                    delete next.reasoning_text
                  }
                  delete next.reasoning
                  delete next.reasoning_content
                  mutated = true
                } else {
                  for (const field of [
                    'reasoning_text',
                    'reasoning_opaque',
                    'reasoning',
                    'reasoning_content',
                  ]) {
                    if (
                      field in next &&
                      (!allowThinkingReplay ||
                        (field === 'reasoning_text' && !('reasoning_opaque' in next)))
                    ) {
                      delete next[field]
                      mutated = true
                    }
                  }
                }
                return mutated ? next : msg
              })
            }

            return payload
          },
          async onProviderStreamEvent(chunk) {
            const promptFeedback = chunk?.promptFeedback ?? chunk?.prompt_feedback
            const promptBlockReason = promptFeedback?.blockReason ?? promptFeedback?.block_reason
            if (typeof promptBlockReason === 'string' && promptBlockReason.trim().length > 0) {
              state.lastProviderBlockReason = promptBlockReason.trim()
              const promptBlockMsg =
                promptFeedback?.blockReasonMessage ?? promptFeedback?.block_reason_message
              if (typeof promptBlockMsg === 'string' && promptBlockMsg.trim().length > 0) {
                state.lastProviderBlockReasonMessage = promptBlockMsg.trim()
              }
            }
            for (const choice of chunk?.choices ?? []) {
              const delta = choice?.delta
              if (delta && typeof delta === 'object') {
                if (typeof delta.reasoning_opaque === 'string' && delta.reasoning_opaque.length > 0) {
                  incomingOpaque += delta.reasoning_opaque
                }
                const rDelta =
                  typeof delta.reasoning_text === 'string'
                    ? delta.reasoning_text
                    : typeof delta.reasoning_content === 'string'
                      ? delta.reasoning_content
                      : typeof delta.reasoning === 'string'
                        ? delta.reasoning
                        : ''
                if (rDelta.length > 0) {
                  incomingReasoningText += rDelta
                }
                if (typeof delta.content === 'string' && delta.content.length > 0) {
                  incomingContentText += delta.content
                }
                if (Array.isArray(delta.tool_calls)) {
                  for (const tc of delta.tool_calls) {
                    if (
                      typeof tc?.id === 'string' &&
                      tc.id.length > 0 &&
                      !turnToolCallIds.includes(tc.id)
                    ) {
                      turnToolCallIds.push(tc.id)
                    }
                  }
                }
              } else if (
                !incomingOpaque &&
                typeof choice?.message?.reasoning_opaque === 'string' &&
                choice.message.reasoning_opaque.length > 0
              ) {
                incomingOpaque = choice.message.reasoning_opaque
              }
              if (choice?.finish_reason) {
                sawFinishReason = true
                state.lastProviderFinishReason = String(choice.finish_reason)
                if (
                  typeof choice?.finish_reason_message === 'string' &&
                  choice.finish_reason_message.length > 0
                ) {
                  state.lastProviderBlockReasonMessage = choice.finish_reason_message
                }
              }
              if (incomingOpaque && sawFinishReason) {
                commitOrUpdateTurnOpaque()
              }
            }
          },
        })
      }

      models.streamSimple = wrappedStreamSimple
      cleanups.push(() => {
        if (models.streamSimple === wrappedStreamSimple) {
          models.streamSimple = origStreamSimple
        }
      })
    }

    const scanRegisteredAdapters = () => {
      if (!bridgeActive) return
      const adapterMap = llmCtx.llm?.adapters
      if (!adapterMap || typeof adapterMap.values !== 'function') return
      for (const reg of adapterMap.values()) {
        const adapter = reg?.adapter
        if (
          !adapter ||
          adapter.constructor?.name !== 'PiAiAdapter' ||
          typeof adapter.current !== 'function' ||
          patchedPiAiAdapters.has(adapter)
        ) {
          continue
        }
        patchedPiAiAdapters.add(adapter)
        const origCurrent = adapter.current.bind(adapter)
        const wrappedCurrent = function agyPiAiCurrent() {
          const snapshot = origCurrent()
          if (bridgeActive && snapshot?.models) {
            wrapModelsCollection(snapshot.models)
          }
          return snapshot
        }
        adapter.current = wrappedCurrent
        cleanups.push(() => {
          if (adapter.current === wrappedCurrent) {
            adapter.current = origCurrent
          }
        })
        try {
          const existingSnap = origCurrent()
          if (existingSnap?.models) wrapModelsCollection(existingSnap.models)
        } catch {}
      }
    }

    scanRegisteredAdapters()
    const offAdaptersUpdated = llmCtx.on('llm/adapters-updated', () => {
      scanRegisteredAdapters()
    })

    llmCtx.effect(() => () => {
      bridgeActive = false
      offAdaptersUpdated?.()
      while (cleanups.length > 0) {
        const fn = cleanups.pop()
        try {
          fn?.()
        } catch {}
      }
    }, 'agy-mode.wireBridgePiAiHooks()')
  })
}
