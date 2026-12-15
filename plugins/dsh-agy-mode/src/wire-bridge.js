import { AsyncLocalStorage } from 'node:async_hooks'
import { AGY_FINISH_FEEDBACK } from './finish.js'
import { overrideMethod } from './dsh-deps.js'
import childWire from './agy-child.json' with { type: 'json' }
import { formatUserRequestEnvelope } from './prompts.js'
import { AGY_EMPTY_MODEL_OUTPUT_ERROR_TEXT, classifyAgyProviderFinish } from './envelopes.js'
import { AGY_MAIN_15_TOOL_NAMES, AGY_RESEARCH_6_TOOL_NAMES } from './schemas.js'
import { getAgySessionByConversationId } from './session-state.js'

const MAIN_ORDER_INDEX = new Map(
  [...AGY_MAIN_15_TOOL_NAMES.slice(0, -1), 'post_message', 'read_board', 'swarm_wait', 'ask_question', 'finish'].map((name, idx) => [name, idx]),
)
const RESEARCH_ORDER_INDEX = new Map(
  [...AGY_RESEARCH_6_TOOL_NAMES, 'finish'].map((name, idx) => [name, idx]),
)

const childOrder = {
  research: RESEARCH_ORDER_INDEX,
  custom: new Map([...childWire.customOrder, 'finish'].map((name, i) => [name, i])),
  'image-generator': new Map([...childWire.imageOrder, 'finish'].map((name, i) => [name, i])),
}

export function sortToolsToNativeAgyOrder(toolsArray, subagentRoleKind) {
  if (!Array.isArray(toolsArray) || toolsArray.length <= 1) return toolsArray
  const orderMap = childOrder[subagentRoleKind] ?? MAIN_ORDER_INDEX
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

// Store opaque provider state on the corresponding DSH replay block. Identical
// visible text or repeated tool call IDs must never alias another response.
const OPAQUE_PREFIX = 'agy-reasoning-opaque:'
const signatureFields = { toolCall: 'thoughtSignature', text: 'textSignature', thinking: 'thinkingSignature' }

// pi-ai's streamSimple receives a session ID but drops the DSH purpose.
// Bind only this async summary stream, including concurrent sessions,
// without guessing from the model, token cap, or user-supplied text.
const summarySession = new AsyncLocalStorage()
export function streamCheckpoint(llm, request, assembler) {
  return summarySession.run(String(request.sessionId), async () => {
    for await (const chunk of llm.stream(request)) assembler.push(chunk)
  })
}

// pi-ai keeps the final fragment of reasoning_opaque on a thinking block.
// Only the Gemini relay here supplies a fragmented signature, and no
// text/call block exists on a thinking-only STOP. Preserve all other
// adapter fields (including redactions and non-opaque signatures).
function geminiThoughtSignature(block) {
  if (block.type !== 'thinking' || block.redacted || !block.thinking ||
      typeof block.thinkingSignature !== 'string' || !block.thinkingSignature.startsWith('{')) return
  try {
    const value = JSON.parse(block.thinkingSignature)
    if (value?.field === 'reasoning_text' && typeof value.reasoning_opaque === 'string' &&
        value.reasoning_opaque) return value
  } catch { /* another provider's replay format */ }
}

async function* captureReplay(source, readOpaque, state, checkpoint, gemini) {
  for await (const event of source) {
    if (event.type === 'done') {
      const rejected = classifyAgyProviderFinish({
        finishReason: state.lastProviderFinishReason,
        blockReason: state.lastProviderBlockReason,
      })
      if (rejected && !(checkpoint && rejected.kind === 'max_tokens')) {
        // Commit an attempt, not a successful assistant message. Otherwise
        // partial content and even incomplete calls reappear in history.
        yield { type: 'error', reason: 'error', error: {
          ...event.message, stopReason: 'error', errorMessage: `Provider finish_reason: ${rejected.rawReason}`,
        } }
        return
      }
    }
    const opaque = event.type === 'done' && readOpaque()
    if (!opaque || !Array.isArray(event.message?.content)) {
      yield event
      continue
    }
    const content = [...event.message.content]
    const index = content.findIndex(b => (b.type === 'toolCall' || (b.type === 'text' && b.text?.trim())) &&
      !b[signatureFields[b.type]])
    if (index < 0) {
      const signature = gemini && content.length === 1 && geminiThoughtSignature(content[0])
      if (signature && signature.reasoning_opaque !== opaque && opaque.endsWith(signature.reasoning_opaque)) {
        content[0] = { ...content[0], thinkingSignature: JSON.stringify({ ...signature, reasoning_opaque: opaque }) }
        yield { ...event, message: { ...event.message, content } }
      } else yield event
      continue
    }
    const block = content[index]
    content[index] = { ...block, [signatureFields[block.type]]: OPAQUE_PREFIX + opaque }
    yield { ...event, message: { ...event.message, content } }
  }
}

// Extract our own replay metadata before handing the history to pi-ai. Leave
// provider-owned signatures alone. Never serialise incompatible thinking on a
// model switch, even if the new model is another Gemini variant.
export function prepareAgyReplay(context, model) {
  const plans = []
  const recoveries = []
  const original = context?.messages ?? []
  let lastHuman = -1
  for (let i = original.length - 1; i >= 0; i--) {
    if (original[i].role === 'user' && !isMidTaskSystemOrToolContinuation(original[i])) {
      lastHuman = i
      break
    }
  }
  const messages = original.map((message, index) => {
    // pi-ai omits assistant messages without visible text/calls. Bind a
    // genuine signed thought to the immediately following empty-STOP
    // diagnostic. Never shift the cursor used by subsequent tool calls.
    if (isEmptyFeedback(message)) {
      const prev = original[index - 1]
      const block = prev?.role === 'assistant' && prev.provider === model.provider &&
        prev.model === model.id && prev.api === model.api && prev.content?.length === 1 && prev.content[0]
      const signature = block && geminiThoughtSignature(block)
      recoveries.push(signature ? {
        role: 'assistant', content: null, reasoning_text: block.thinking,
        reasoning_opaque: signature.reasoning_opaque,
      } : null)
    }
    if (message?.role !== 'assistant' || !Array.isArray(message.content)) return message
    const sameModel = message.provider === model.provider && message.model === model.id &&
      message.api === model.api
    const hasCalls = message.content.some(b => b.type === 'toolCall')
    let opaque
    const content = []
    for (const block of message.content) {
      if (!sameModel && block.type === 'thinking') continue
      const field = signatureFields[block.type]
      const value = block[field]
      if (typeof value === 'string' && value.startsWith(OPAQUE_PREFIX)) {
        if (sameModel) opaque ??= value.slice(OPAQUE_PREFIX.length)
        const cleaned = { ...block }
        delete cleaned[field]
        content.push(cleaned)
      } else content.push(block)
    }
    if (hasCalls || content.some(b => b.type === 'text' && b.text?.trim())) {
      plans.push({
        sameModel,
        hasCalls,
        reasoningOpaque: opaque,
        reasoningText: content.filter(b => b.type === 'thinking').map(b => b.thinking).join('\n'),
        index,
      })
    }
    return { ...message, content }
  })
  let lastHistoricalBoundary = -1
  for (const plan of plans) {
    if (!plan.hasCalls && plan.index < lastHuman) lastHistoricalBoundary = plan.index
  }
  for (const plan of plans) plan.isHistorical = plan.index <= lastHistoricalBoundary
  return { context: { ...context, messages }, plans, recoveries }
}

function isEmptyFeedback(message) {
  if (message?.role !== 'user') return false
  const content = message.content
  return typeof content === 'string' ? content === AGY_EMPTY_MODEL_OUTPUT_ERROR_TEXT :
    content?.length === 1 && content[0].type === 'text' && content[0].text === AGY_EMPTY_MODEL_OUTPUT_ERROR_TEXT
}

function restoreGeminiThoughts(messages, recoveries) {
  if (!recoveries.some(Boolean) || messages.filter(isEmptyFeedback).length !== recoveries.length) return messages
  let index = 0
  return messages.flatMap((message, i) => {
    if (!isEmptyFeedback(message)) return [message]
    const thought = recoveries[index++]
    return thought && messages[i - 1]?.role !== 'assistant' ? [thought, message] : [message]
  })
}

// DSH titles, search, copy and forks consume the original user event. Only
// the provider sees the envelope. Store the exact timestamp/mode decision
// alongside the raw message so later replay never consults the current mode.
function shapeRequest(options, owner) {
  if (!options?.sessionId || (options.purpose && options.purpose !== 'compaction')) return options
  const state = getAgySessionByConversationId(options.sessionId)
  if (!state || state.disposed || state.owner !== owner) return options
  const admitted = state.truncatedReplies.size
    ? options.messages.filter(m => m.role !== 'assistant' || !state.truncatedReplies.has(m.id))
    : options.messages
  let changed = admitted.length !== options.messages.length
  // A call ID can recur across responses. Bind each result to its own
  // assistant batch, keeping the persisted DSH event and NDJSON intact.
  const calls = new Map()
  const messages = admitted.map(message => {
    if (message.role === 'assistant') {
      calls.clear()
      for (const block of message.content) {
        if (block.type === 'tool-call') calls.set(block.id, block.name)
      }
    }
    if (message.role === 'tool' && calls.has(message.toolCallId)) {
      const name = calls.get(message.toolCallId)
      calls.delete(message.toolCallId)
      const kind = state.toolReplay.get(message.id)
      const single = message.content.length === 1 && message.content[0].type === 'text'
      const text = single && message.content[0].text
      let replacement
      if (kind === 'unknown' && message.isError && text === `Error: unknown tool "${name}"`) {
        replacement = JSON.stringify({
          error: `Encountered error in tool validation: unknown tool: ${JSON.stringify(name)} — check spelling`,
        })
      } else if (kind === 'finish' && name === 'finish' && single && !message.isError) {
        replacement = AGY_FINISH_FEEDBACK
      }
      if (replacement) {
        changed = true
        return { ...message, content: [{ ...message.content[0], text: replacement }] }
      }
    }
    if (message.source?.kind === 'compact-checkpoint' && Array.isArray(message.content)) {
      const summary = message.content.find(part => part.type === 'text' &&
        part.text.startsWith('<CONTEXT_SUMMARY>') && part.text.endsWith('</CONTEXT_SUMMARY>'))
      if (summary) {
        changed = true
        return { ...message, content: [summary] }
      }
    }
    const tag = message.role === 'user' && message.source?.agyEnvelope
    if (!tag || tag.version !== 1 || !Array.isArray(message.content)) return message
    const first = message.content.findIndex(part => part.type === 'text')
    if (first < 0) return message
    const content = [...message.content]
    const rawPrompt = content[first].text
    content[first] = { ...content[first], text: formatUserRequestEnvelope({ ...tag, rawPrompt }) }
    changed = true
    return { ...message, content }
  })
  // Gemini attaches a pending system notification to the last tool
  // response when no intervening assistant output separates them. Keep
  // media carriers and DSH's own injected context in their original order.
  const projected = []
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]
    const priorSource = messages[i-1]?.source
    const modelTag = priorSource?.agyEnvelope
    // DSH keeps its model change on disk. When the immediately preceding
    // AGY message already explains the switch, project that notice once.
    if (message.source?.kind === 'model-selection' && message.source?.form === 'notice' &&
        (priorSource?.agyModelSwitch || (modelTag?.currentModelLabel &&
          modelTag.previousModelLabel !== modelTag.currentModelLabel))) {
      changed = true
      continue
    }
    const prior = projected.at(-1)
    const part = message.content?.[0]
    if (prior?.role === 'tool' && prior.content.length === 1 &&
        prior.content[0].type === 'text' && message.role === 'user' &&
        message.source?.kind === 'agy-system-message' &&
        message.content.length === 1 && part.type === 'text') {
      const current = prior.content[0]
      let text = current.text + '\n\n' + part.text
      // The model receives an error string within the structured error
      // object. Appending XML after the JSON would break the wire contract.
      if (current.text.startsWith('{"error":"Encountered error in tool ')) {
        try {
          const error = JSON.parse(current.text)
          text = JSON.stringify({ ...error, error: error.error + '\n\n' + part.text })
        } catch { /* ordinary text */ }
      }
      projected[projected.length - 1] = { ...prior, content: [{ ...current, text }] }
      changed = true
    } else projected.push(message)
  }
  return changed ? { ...options, messages: projected } : options
}

// The host freezes its loop requests. Shape a detached copy at its adapter
// projection boundary without replacing provider routing or the stream.
export function installEnvelopeProjection(ctx) {
  const llm = ctx.get('llm')
  if (typeof llm?.forAdapter !== 'function') return false
  const original = llm.forAdapter
  const project = function (options, adapter) {
    return shapeRequest(original.call(this, options, adapter), ctx)
  }
  ctx.effect(() => overrideMethod(llm, 'forAdapter', project), 'agy-mode.envelopeProjection()')
  return true
}

/**
 * Install the zero-`fetch`-patching Antigravity Wire Bridge using ONLY official DSH & public `pi-ai` hooks:
 * 1. Orders assembled tool schemas in `agy 1.5.30`'s native order (`read_file` .. `ask_question`,
 *    or `research` 6 tools) AND strips host `working-directory:current` runtime-context (`contexts: []`, `FG-06`)
 *    at `ctx.systemPrompt.assemble` + `ctx.systemPrompt.refreshContext` strictly for owned Antigravity agents!
 * 2. NEVER monkey-patches `globalThis.fetch` and NEVER touches `CopilotLiveAdapter` (`dsh-copilot-live`).
 * 3. For raw `@deepseek-ai/dsh-llm-pi-ai` (`PiAiAdapter`) `openai-completions` routes that do NOT already
 *    supply `onPayload`, attaches public `pi-ai` `onPayload` + `onProviderStreamEvent` hooks preserving
 *    `reasoning_opaque` across all active tool & `<SYSTEM_MESSAGE>` wakeup steps (`FG-02`).
 */
export function installAgyWireBridge(ctx, isOwnedAgyAgent = () => false, syncToolsForAgent = null) {
  // 1. Scoped native tool declaration order + zero host `working-directory:current` leakage (`FG-06`)
  const service = ctx.systemPrompt
  if (typeof service?.assemble === 'function') {
    const origAssemble = service.assemble
    const origRefreshContext = service.refreshContext
    let active = true

    const wrappedAssemble = async function agyScopedSystemPromptAssemble(assembleCtx = {}) {
      const agent = assembleCtx?.agent ?? assembleCtx?.scope
      if (agent && isOwnedAgyAgent(agent) && typeof syncToolsForAgent === 'function') {
        try {
          syncToolsForAgent(agent)
        } catch {}
      }
      const res = await origAssemble.call(this, assembleCtx)
      if (!active || !agent || !isOwnedAgyAgent(agent)) {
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

    const wrappedRefreshContext = typeof origRefreshContext === 'function'
      ? function agyScopedRefreshContext(assembly, refreshCtx = {}) {
          const res = origRefreshContext.call(this, assembly, refreshCtx)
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

    ctx.effect(() => {
      const restore = overrideMethod(service, 'assemble', wrappedAssemble)
      return () => {
        active = false
        restore()
      }
    }, 'agy-mode.toolOrder()')
    if (wrappedRefreshContext) {
      ctx.effect(() => overrideMethod(service, 'refreshContext', wrappedRefreshContext), 'agy-mode.context()')
    }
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
      const rawStreamSimple = models.streamSimple
      const origStreamSimple = rawStreamSimple.bind(models)

      const wrappedStreamSimple = function agyPiAiStreamSimple(model, context, streamOptions) {
        if (
          !bridgeActive ||
          model?.api !== 'openai-completions' ||
          !streamOptions?.sessionId ||
          typeof streamOptions.onPayload === 'function' ||
          typeof streamOptions.onProviderStreamEvent === 'function'
        ) {
          return origStreamSimple(model, context, streamOptions)
        }

        const session = getAgySessionByConversationId(streamOptions.sessionId)
        if (!session || session.disposed || session.owner !== ctx) {
          return origStreamSimple(model, context, streamOptions)
        }

        const checkpoint = summarySession.getStore() === String(streamOptions.sessionId)
        const state = checkpoint ? { subagentRoleKind: session.subagentRoleKind } : session
        state.lastProviderFinishReason = null
        state.lastProviderBlockReason = null
        state.lastProviderBlockReasonMessage = ''
        let incomingOpaque = ''
        const gemini = /(?:^|\/)gemini-/i.test(String(model?.id ?? ''))
        const replay = prepareAgyReplay(context, model)

        // Strip DSH `llm-pi-ai` `requestImageHandleText` (`Image "..." (sha256:...)`) boilerplate
        // appended onto multimodal `read_file` toolResult blocks so the wire matches `agy 1.5.9` byte-for-byte!
        const cleanedContext = Array.isArray(replay.context.messages)
          ? {
              ...replay.context,
              messages: replay.context.messages.map((m) => {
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

        const source = origStreamSimple(model, cleanedContext, {
          ...streamOptions,
          async onPayload(original) {
            if (!original || typeof original !== 'object') return original
            const payload = { ...original }

            if (Array.isArray(payload.tools) && payload.tools.length > 1) {
              payload.tools = sortToolsToNativeAgyOrder(payload.tools, state.subagentRoleKind)
            }

            if (Array.isArray(payload.messages)) {
              const keepHistoricalThinking = gemini
              const replayPlans = replay.plans
              let assistantCursor = 0
              payload.messages = payload.messages.map((msg, idx) => {
                if (idx === 0 && msg?.role === 'developer') {
                  return { ...msg, role: 'system' }
                }
                // The Gemini bridge emits a string for one plain text part.
                // Keep multimodal arrays and provider-specific block metadata intact.
                if (msg?.role === 'user' && Array.isArray(msg.content) && msg.content.length === 1) {
                  const part = msg.content[0]
                  if (part?.type === 'text' && typeof part.text === 'string' && Object.keys(part).length === 2) {
                    return { ...msg, content: part.text }
                  }
                }
                if (msg?.role !== 'assistant') return msg

                const plan = replayPlans[assistantCursor++]
                const next = { ...msg }
                let mutated = false
                const allowThinkingReplay = plan?.sameModel && (!plan.isHistorical || keepHistoricalThinking)

                if (plan?.reasoningOpaque && allowThinkingReplay) {
                  next.reasoning_opaque = plan.reasoningOpaque
                  const effectiveReasoningText =
                    typeof next.reasoning_text === 'string' && next.reasoning_text.length > 0
                      ? next.reasoning_text
                      : plan.reasoningText
                  // The native Gemini CLI keeps the signature and drops thought
                  // text on function-call steps. Text-only steps keep both.
                  if (!(keepHistoricalThinking && plan.hasCalls) && effectiveReasoningText?.trim()) {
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
              if (gemini) payload.messages = restoreGeminiThoughts(payload.messages, replay.recoveries)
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
              } else if (
                !incomingOpaque &&
                typeof choice?.message?.reasoning_opaque === 'string' &&
                choice.message.reasoning_opaque.length > 0
              ) {
                incomingOpaque = choice.message.reasoning_opaque
              }
              if (choice?.finish_reason) {
                state.lastProviderFinishReason = String(choice.finish_reason)
                // response.go:112-115. Pi expects the OpenAI spelling of
                // a normal stop, even if a Gemini relay sends the raw enum.
                if (/^(?:STOP|FINISH_REASON_UNSPECIFIED|MISSING_THOUGHT_SIGNATURE)$/.test(choice.finish_reason)) {
                  choice.finish_reason = 'stop'
                }
                if (
                  typeof choice?.finish_reason_message === 'string' &&
                  choice.finish_reason_message.length > 0
                ) {
                  state.lastProviderBlockReasonMessage = choice.finish_reason_message
                }
              }
            }
          },
        })
        return captureReplay(source, () => incomingOpaque, state, checkpoint, gemini)
      }

      cleanups.push(overrideMethod(models, 'streamSimple', wrappedStreamSimple))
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
        const rawCurrent = adapter.current
        const origCurrent = rawCurrent.bind(adapter)
        const wrappedCurrent = function agyPiAiCurrent() {
          const snapshot = origCurrent()
          if (bridgeActive && snapshot?.models) {
            wrapModelsCollection(snapshot.models)
          }
          return snapshot
        }
        cleanups.push(overrideMethod(adapter, 'current', wrappedCurrent))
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
