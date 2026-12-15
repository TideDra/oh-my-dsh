import { importDshPackage } from './dsh-deps.js'
import {
  CODEX_COMPACTION_SUMMARIZATION_PROMPT,
  CODEX_COMPACTION_SUMMARY_PREFIX,
  getModelCatalogEntry,
} from './prompts.js'

/**
 * Maximum estimated tokens per retained unsampled subagent mail message during compaction.
 * Matches `MAX_RETAINED_AGENT_MESSAGE_TOKENS = 10_000` in `codex-rs/core/src/compact_pending_input.rs` (0.177.4).
 */
export const MAX_RETAINED_AGENT_MESSAGE_TOKENS = 10_000

/**
 * Per-session real sampling checkpoint (`sampledThroughSeq`) advanced ONLY when a
 * regular (non-compaction) model inference request is dispatched to `ctx.llm`.
 * Never advanced by compactor calls or by late-committing assistant outputs.
 *
 * @type {Map<string, number>}
 */
const SAMPLED_THROUGH_SYM = Symbol.for('dsh.codexMode.sampledThroughBySession')
const GLOBAL_SAMPLED_THROUGH_BY_SESSION =
  globalThis[SAMPLED_THROUGH_SYM] ?? (globalThis[SAMPLED_THROUGH_SYM] = new Map())

/**
 * Return the recorded regular-inference `sampledThroughSeq` for `sessionId`,
 * or `undefined` if no regular inference request has been observed for this session yet.
 *
 * @param {string | undefined | null} sessionId
 * @returns {number | undefined}
 */
export function getSessionSampledThrough(sessionId) {
  if (sessionId === undefined || sessionId === null) return undefined
  return GLOBAL_SAMPLED_THROUGH_BY_SESSION.get(String(sessionId))
}

/**
 * Monotonically record a regular-inference sampling checkpoint sequence for `sessionId`.
 *
 * @param {string} sessionId
 * @param {number} seq
 */
export function recordSessionSampledThrough(sessionId, seq) {
  if (sessionId === undefined || sessionId === null) return
  if (typeof seq !== 'number' || !Number.isFinite(seq)) return
  const key = String(sessionId)
  const prev = GLOBAL_SAMPLED_THROUGH_BY_SESSION.get(key)
  if (prev === undefined || seq > prev) {
    GLOBAL_SAMPLED_THROUGH_BY_SESSION.set(key, seq)
  }
}

/**
 * Test-only helper to clear recorded per-session sampling checkpoints.
 */
export function resetSampledThroughForTests() {
  GLOBAL_SAMPLED_THROUGH_BY_SESSION.clear()
}

const SUBAGENT_MAIL_HEADER_RE =
  /Message Type:\s*(?:NEW_TASK|MESSAGE|FINAL_ANSWER)\r?\nTask name:\s*[^\r\n]+\r?\nSender:\s*[^\r\n]+/u

function extractTextFromItem(item) {
  if (typeof item === 'string') return item
  if (!item || typeof item !== 'object') return ''
  if (typeof item.text === 'string') return item.text
  if (typeof item.payload === 'string') return item.payload
  if (typeof item.content === 'string') return item.content
  if (Array.isArray(item.content)) {
    return item.content
      .map((block) => (typeof block === 'string' ? block : typeof block?.text === 'string' ? block.text : ''))
      .filter(Boolean)
      .join('\n')
  }
  if (item.item && typeof item.item === 'object') {
    return extractTextFromItem(item.item)
  }
  return ''
}

/**
 * Approximate token count matching Codex's `approx_token_count` (UTF-8 bytes / 4, rounded up).
 */
export function estimateItemTokenCount(item) {
  const text = extractTextFromItem(item)
  if (text.length === 0) return 0
  return Math.ceil(Buffer.byteLength(text, 'utf8') / 4)
}

function getHistorySequence(item, fallbackIndex) {
  const metaSeq = item?.metadata?.history_sequence ?? item?.metadata?.historySequence
  if (typeof metaSeq === 'number' && Number.isFinite(metaSeq)) {
    return metaSeq
  }
  if (typeof item?.history_sequence === 'number' && Number.isFinite(item.history_sequence)) {
    return item.history_sequence
  }
  if (typeof item?.historySequence === 'number' && Number.isFinite(item.historySequence)) {
    return item.historySequence
  }
  return fallbackIndex
}

function getExplicitSampledThrough(item, fallbackIndex) {
  if (!item || typeof item !== 'object') return null
  const candidates = [
    item.metadata?.sampled_through_sequence,
    item.metadata?.sampledThroughSequence,
    item.metadata?.sampled_through,
    item.metadata?.sampledThrough,
    item.sampled_through_sequence,
    item.sampledThroughSequence,
    item.sampled_through,
    item.sampledThrough,
  ]
  for (const val of candidates) {
    if (typeof val === 'number' && Number.isFinite(val)) {
      return val
    }
  }
  const inner = item.item && typeof item.item === 'object' ? item.item : item
  if (
    inner.type === 'sampling_checkpoint' ||
    item.metadata?.is_sampling_checkpoint === true ||
    item.metadata?.sampling_checkpoint === true
  ) {
    const cpSeq =
      inner.checkpoint_sequence ??
      inner.sequence ??
      item.metadata?.checkpoint_sequence ??
      getHistorySequence(item, fallbackIndex)
    if (typeof cpSeq === 'number' && Number.isFinite(cpSeq)) {
      return cpSeq
    }
  }
  return null
}

/**
 * Detect whether a history item is a subagent `AgentMessage` delivery envelope.
 */
export function isAgentMessageItem(item) {
  if (!item || typeof item !== 'object') return false
  const inner = item.item && typeof item.item === 'object' ? item.item : item
  if (inner.type === 'agent_message' || inner.type === 'AgentMessage') {
    return true
  }
  if (
    inner.source?.kind === 'codex-subagent-mail' ||
    inner.source?.kind === 'codex-collab-message' ||
    inner.source?.kind === 'codex-collab-final-answer' ||
    inner.source?.kind === 'codex-collab-followup' ||
    item.metadata?.kind === 'agent_message'
  ) {
    return true
  }
  if (inner.role === 'user') {
    const text = extractTextFromItem(inner)
    if (SUBAGENT_MAIL_HEADER_RE.test(text)) {
      return true
    }
  }
  return false
}

function isRegularInferenceCheckpointItem(item) {
  if (!item || typeof item !== 'object') return false
  const inner = item.item && typeof item.item === 'object' ? item.item : item
  if (
    item.metadata?.is_checkpoint === false ||
    item.metadata?.non_checkpoint === true ||
    inner.source?.kind === 'compaction' ||
    inner.source?.kind === 'replay'
  ) {
    return false
  }
  return inner.role === 'assistant' || inner.type === 'assistant_message'
}

function isUserSteerItem(item) {
  if (!item || typeof item !== 'object') return false
  const inner = item.item && typeof item.item === 'object' ? item.item : item
  if (inner.role !== 'user') return false
  if (inner.source?.kind === 'codex-world-state') return false
  if (isAgentMessageItem(item)) return false
  return extractTextFromItem(inner).trim().length > 0
}

/**
 * Determine the highest `history_sequence` acknowledged by a regular inference checkpoint.
 * Matches `sampled_through` in `codex-rs/core/src/context_manager/sampling.rs` (0.177.4):
 * - When any item in `history` carries an explicit sampling checkpoint (`sampled_through_sequence`,
 *   `metadata.sampled_through`, or a `sampling_checkpoint` item), returns the maximum explicit
 *   checkpoint and NEVER lets later non-checkpoint output advance it.
 * - Falls back to the highest regular assistant message sequence only for legacy histories that
 *   carry no explicit sampling checkpoint metadata.
 */
export function sampledThrough(history, options = {}) {
  if (
    typeof options?.sampledThroughOverride === 'number' &&
    Number.isFinite(options.sampledThroughOverride)
  ) {
    return options.sampledThroughOverride
  }
  if (!Array.isArray(history) || history.length === 0) return -1

  let hasExplicitCheckpoint = false
  let maxExplicit = -Infinity
  for (let i = 0; i < history.length; i += 1) {
    const explicit = getExplicitSampledThrough(history[i], i)
    if (explicit !== null) {
      hasExplicitCheckpoint = true
      if (explicit > maxExplicit) maxExplicit = explicit
    }
  }
  if (hasExplicitCheckpoint) {
    return maxExplicit
  }

  let maxSeq = -1
  for (let i = 0; i < history.length; i += 1) {
    const item = history[i]
    if (isRegularInferenceCheckpointItem(item)) {
      const seq = getHistorySequence(item, i)
      if (seq > maxSeq) maxSeq = seq
    }
  }
  return maxSeq
}

/**
 * Find the sequence number of the first unsampled `AgentMessage` (`sequence > sampled_through`).
 * Matches `pending_mail_sequence` in `codex-rs/core/src/compact_pending_input.rs`.
 */
export function pendingMailSequence(history, options = {}) {
  if (!Array.isArray(history) || history.length === 0) return null
  const sampled = sampledThrough(history, options)
  for (let i = 0; i < history.length; i += 1) {
    const item = history[i]
    if (!isAgentMessageItem(item)) continue
    const seq = getHistorySequence(item, i)
    if (seq > sampled) {
      return seq
    }
  }
  return null
}

/**
 * Whether `envelope` is an unsampled `AgentMessage` at or after `firstSequence`
 * within `MAX_RETAINED_AGENT_MESSAGE_TOKENS` (10,000 tokens).
 * Matches `is_retained_pending_mail` in `codex-rs/core/src/compact_pending_input.rs`.
 */
export function isRetainedPendingMail(envelope, firstSequence, fallbackIndex = -1) {
  if (typeof firstSequence !== 'number' || !isAgentMessageItem(envelope)) {
    return false
  }
  const seq = getHistorySequence(envelope, fallbackIndex)
  if (seq < firstSequence) {
    return false
  }
  return estimateItemTokenCount(envelope) <= MAX_RETAINED_AGENT_MESSAGE_TOKENS
}

/**
 * Extract bounded unsampled subagent mail and subsequent user steer messages from `history`
 * so they are preserved after the compaction summary rather than silently dropped.
 */
export function extractRetainedPendingMail(history, options = {}) {
  if (!Array.isArray(history) || history.length === 0) {
    return { pendingSequence: null, pendingMail: [], pendingSteer: [], retainedItems: [] }
  }
  const first = pendingMailSequence(history, options)
  const sampled = sampledThrough(history, options)

  const pendingMail = []
  const pendingSteer = []
  const retainedItems = []

  for (let i = 0; i < history.length; i += 1) {
    const item = history[i]
    const seq = getHistorySequence(item, i)
    if (first !== null && isRetainedPendingMail(item, first, i)) {
      pendingMail.push(item)
      retainedItems.push(item)
    } else if (
      (sampled >= 0 || first !== null) &&
      seq > sampled &&
      (first === null || seq >= first) &&
      isUserSteerItem(item) &&
      estimateItemTokenCount(item) <= MAX_RETAINED_AGENT_MESSAGE_TOKENS
    ) {
      pendingSteer.push(item)
      retainedItems.push(item)
    }
  }

  return {
    pendingSequence: first,
    pendingMail,
    pendingSteer,
    retainedItems,
  }
}

/**
 * Insert the compaction `summary` item immediately before the first retained item whose
 * `history_sequence >= pendingSequence` (or at the end when `pendingSequence` is `null`).
 * Matches `insert_summary` in `codex-rs/core/src/compact_pending_input.rs`.
 */
export function insertCompactionSummaryBeforePending(retained, summary, pendingSequence) {
  const list = Array.isArray(retained) ? [...retained] : []
  let position = list.length
  if (typeof pendingSequence === 'number') {
    const idx = list.findIndex((envelope, index) => {
      const seq = getHistorySequence(envelope, index)
      return seq >= pendingSequence
    })
    if (idx !== -1) {
      position = idx
    }
  }
  list.splice(position, 0, summary)
  return list
}

/**
 * Resolve coordinated live-mailbox items for compaction without causing duplicate delivery:
 * - If `options.drainPendingMailboxItems` is provided, atomically drain and retain bounded items.
 * - If both `options.getPendingMailboxItems` and `options.ackPendingMailboxItems` are provided,
 *   snapshot bounded items and acknowledge/dequeue them so `agent/pre-step` will not re-deliver.
 * - If ONLY a read-only `options.getPendingMailboxItems` snapshot is provided (without ack/dequeue),
 *   do NOT duplicate those live un-drained envelopes into the compaction summary because
 *   `agent/pre-step` will drain and deliver them once on the next step.
 */
export function collectCoordinatedLiveMailboxItems(agent, options = {}) {
  if (typeof options.drainPendingMailboxItems === 'function') {
    const drained = options.drainPendingMailboxItems(agent) ?? []
    const retained = drained.filter(
      (item) => estimateItemTokenCount(item) <= MAX_RETAINED_AGENT_MESSAGE_TOKENS,
    )
    return { retained, deferredLiveMailboxCount: 0 }
  }
  if (
    typeof options.getPendingMailboxItems === 'function' &&
    typeof options.ackPendingMailboxItems === 'function'
  ) {
    const snap = options.getPendingMailboxItems(agent) ?? []
    const retained = snap.filter(
      (item) => estimateItemTokenCount(item) <= MAX_RETAINED_AGENT_MESSAGE_TOKENS,
    )
    if (retained.length > 0) {
      options.ackPendingMailboxItems(agent, retained)
    }
    return { retained, deferredLiveMailboxCount: 0 }
  }
  if (typeof options.getPendingMailboxItems === 'function') {
    const snap = options.getPendingMailboxItems(agent) ?? []
    return { retained: [], deferredLiveMailboxCount: snap.length }
  }
  return { retained: [], deferredLiveMailboxCount: 0 }
}

/**
 * Install Codex CLI's verbatim Context Compaction (`codex-rs/prompts/templates/compact/prompt.md` +
 * `summary_prefix.md` + `compact_pending_input.rs`) over the mounted `ctx.compaction` service
 * (`@deepseek-ai/dsh-compaction-basic`).
 *
 * When `ctx.compaction` runs `summarize(input, agent, signal)` at the configured threshold
 * (90% of the input budget), this overrides
 * `summarize` so the auxiliary LLM call uses Codex's exact `SUMMARIZATION_PROMPT`, prefixes the
 * handoff summary with Codex's exact `SUMMARY_PREFIX`, and retains bounded unsampled subagent mail
 * and queued user steer messages (up to 10,000 tokens each) as distinct items positioned after the
 * compaction summary without duplicating un-drained live mailbox queues.
 *
 * Notice: Registers NO new Cordis service (`ctx.compaction` is mutated within its existing isolated
 * preset realm or Host plane, with clean restoration on plugin disposal), so `leakedServices()` stays 0!
 */
/**
 * Extract bounded unsampled pending subagent mail & trailing user steer messages from
 * a committed compaction's `shadowedSeqs` using the real session `sampledThroughSeq`
 * (never inferring sampling from assistant output order when `sampledThroughSeq` is supplied).
 *
 * Returns original `UserMessage` objects ready to be re-committed as distinct surface items
 * after the compaction summary checkpoint.
 */
export function extractUnsampledPendingSurfaceEvents(session, shadowedSeqs, sampledThroughSeq) {
  if (!session || !Array.isArray(shadowedSeqs) || shadowedSeqs.length === 0) {
    return { pendingSequence: null, retainedMessages: [], pendingMailCount: 0, pendingSteerCount: 0 }
  }
  const events = session.snapshotEvents?.()
  if (!Array.isArray(events) || events.length === 0) {
    return { pendingSequence: null, retainedMessages: [], pendingMailCount: 0, pendingSteerCount: 0 }
  }
  const bySeq = new Map()
  for (const ev of events) {
    if (ev && typeof ev.seq === 'number') bySeq.set(ev.seq, ev)
  }

  const records = []
  for (const seq of shadowedSeqs) {
    const ev = bySeq.get(seq)
    if (!ev) continue
    if (ev.type === 'user/message' && ev.data && typeof ev.data === 'object') {
      records.push({
        ...ev.data,
        history_sequence: ev.seq,
        _origUserMessage: ev.data,
      })
    } else if (ev.type === 'assistant/message' && ev.data?.message) {
      records.push({
        ...ev.data.message,
        history_sequence: ev.seq,
      })
    }
  }

  const effectiveSampled =
    typeof sampledThroughSeq === 'number' && Number.isFinite(sampledThroughSeq)
      ? sampledThroughSeq
      : -1
  const extracted = extractRetainedPendingMail(records, {
    sampledThroughOverride: effectiveSampled,
  })
  const retainedMessages = extracted.retainedItems
    .map((item) => item._origUserMessage)
    .filter((msg) => msg && typeof msg === 'object' && msg.role === 'user')

  return {
    pendingSequence: extracted.pendingSequence,
    retainedMessages,
    pendingMailCount: extracted.pendingMail.length,
    pendingSteerCount: extracted.pendingSteer.length,
  }
}

// DSH checks its own threshold again after pruning. Give just this check
// enough headroom to enforce the Codex limit, without mutating the service,
// other sessions, or the request header used by the usage meter.
function withPressureLimit(service, target, window, reserved, threshold) {
  const config = service.config
  if (!Array.isArray(config?.modelPolicies)) return service
  const policy = config.modelPolicies.find(p => p.provider === target.provider && p.model === target.model)
  const headroomTokens = window - reserved - threshold
  if (headroomTokens <= (policy?.headroomTokens ?? config.headroomTokens)) return service
  const override = { provider: target.provider, model: target.model, ...policy, headroomTokens }
  const modelPolicies = [override, ...config.modelPolicies.filter(p => p !== policy)]
  return Object.create(service, { config: { value: { ...config, modelPolicies } } })
}

export async function installCodexCompactionPromptHook(ctx, options = {}) {
  const [{ BlockAssembler, LlmError, contentHasImage, isAgentLoopRequest }, { deepFreeze }] = await Promise.all([
    importDshPackage('@deepseek-ai/dsh-llm', ctx),
    importDshPackage('@deepseek-ai/dsh-util-values', ctx),
  ])

  const patchCompactionInstance = (compactionSvc) => {
    if (!compactionSvc || typeof compactionSvc.summarize !== 'function') return undefined
    const originalSummarize = compactionSvc.summarize.bind(compactionSvc)
    // Only gate ordinary pressure checks. Keep provider-confirmed overflows and
    // route changes on DSH's own recovery path, without changing request headers.
    const originalCheck = compactionSvc.compactIfNeeded
    if (typeof originalCheck === 'function' && (options.nativePressure !== false || options.copilotPressure)) {
      compactionSvc.compactIfNeeded = async function (agent, trigger, signal) {
        const session = agent.session
        const header = session.requestHeader()
        const target = header?.config
        const live = target?.provider === 'github-copilot-live'
        const copilot = live || target?.provider === 'github-copilot'
        const gated = copilot || (options.nativePressure !== false && getModelCatalogEntry(target?.model))
        if (trigger === 'pressure' && gated && this.ctx?.tokenMeter && this.ctx?.llm) {
          const info = await this.ctx.llm.resolveModelInfo(target.provider, target.model, signal)
          const window = info.context?.contextWindow
          if (window) {
            const output = info.defaultMaxTokens ?? 0
            const prompt = live ? ctx.bail?.('copilot-live/max-prompt-tokens', target.model) : undefined
            const input = copilot ? Math.min(prompt ?? Infinity, window - output) : window
            if (input > 0) {
              const threshold = Math.floor(input * 0.9)
              if (this.ctx.tokenMeter.measure(session, header).totalTokens < threshold) return null
              if (copilot) {
                const scoped = withPressureLimit(this, target, window, target.maxTokens ?? output, threshold)
                return originalCheck.call(scoped, agent, trigger, signal)
              }
            }
          }
        }
        return originalCheck.call(this, agent, trigger, signal)
      }
    }

    compactionSvc.summarize = async function codexVerbatimSummarize(input, agent, signal) {
      const latest = agent.session.requestHeader()?.config
      const cfg = compactionSvc.config ?? {}
      const configured =
        typeof cfg.summarizationProvider === 'string' && cfg.summarizationProvider.length > 0
          ? { provider: cfg.summarizationProvider, model: cfg.summarizationModel }
          : undefined
      const agentTarget =
        agent.options?.provider && agent.options?.model
          ? { provider: agent.options.provider, model: agent.options.model }
          : undefined
      const target = configured ?? latest ?? agentTarget
      if (target === undefined) {
        return originalSummarize(input, agent, signal)
      }

      const assembler = new BlockAssembler()
      const messages = [
        ...input.messages,
        deepFreeze({
          role: 'user',
          content: [{ type: 'text', text: CODEX_COMPACTION_SUMMARIZATION_PROMPT }],
        }),
      ]
      const maxTokens = cfg.maxTokens ?? 65536
      const llmOptions = {
        provider: target.provider,
        model: target.model,
        messages,
        toolHistory: agent.session.toolHistory(),
        ...(input.tools === undefined ? {} : { tools: [...input.tools] }),
        maxTokens,
        sessionId: agent.session.id,
        purpose: 'compaction',
        ...(signal === undefined ? {} : { signal }),
      }

      const llmSvc = ctx.get('llm') ?? compactionSvc.ctx?.llm
      if (!llmSvc) {
        return originalSummarize(input, agent, signal)
      }
      for await (const chunk of llmSvc.stream(llmOptions)) {
        assembler.push(chunk)
      }
      const finish = assembler.finish
      if (finish.kind === 'error' || finish.kind === 'aborted') {
        throw new LlmError(finish.failure.message, finish.failure.code, finish.failure)
      }
      if (finish.kind === 'max-tokens') {
        const err = new Error('summarization truncated at the token cap (incomplete checkpoint)')
        err.code = 'MAX_TOKENS'
        throw err
      }
      const rawOutput = assembler.blocks()
      if (contentHasImage(rawOutput)) {
        throw new LlmError('compaction summary cannot contain image output', 'UNSUPPORTED_CONTENT')
      }
      const textBlocks = rawOutput.filter((b) => b.type === 'text')
      const combined = textBlocks.map((b) => b.text).join('\n').trim()
      if (combined.length === 0) {
        throw new Error('summarization produced no text summary content')
      }

      // Prepend Codex's exact verbatim `SUMMARY_PREFIX` (`compact/summary_prefix.md`)
      const summaryBlock = {
        type: 'text',
        text: `${CODEX_COMPACTION_SUMMARY_PREFIX}\n${combined}`,
      }

      // Keep the compaction summary purely the verbatim Codex handoff prose;
      // distinct unsampled pending mail / steer items are preserved as separate committed
      // session `user/message` events positioned AFTER the summary checkpoint by our
      // `compactRegion` / `compactNow` commit wrapper (never flattened into summary text!).
      const recordedSampled = getSessionSampledThrough(agent?.session?.id)
      const pendingFromHistory = extractRetainedPendingMail(
        input.messages,
        recordedSampled !== undefined ? { sampledThroughOverride: recordedSampled } : {},
      )
      const liveMailbox = collectCoordinatedLiveMailboxItems(agent, options)

      const seenTexts = new Set()
      const distinctPendingItems = []
      for (const item of [...pendingFromHistory.retainedItems, ...liveMailbox.retained]) {
        const text = extractTextFromItem(item).trim()
        if (text.length === 0 || seenTexts.has(text)) continue
        seenTexts.add(text)
        distinctPendingItems.push(item)
      }

      return {
        summary: [summaryBlock],
        rawOutput,
        llmStreamCall: true,
        provider: llmOptions.provider,
        model: llmOptions.model,
        maxTokens,
        ...(distinctPendingItems.length > 0 || liveMailbox.deferredLiveMailboxCount > 0
          ? {
              retainedPendingItems: distinctPendingItems,
              retainedPendingInput: {
                pendingSequence: pendingFromHistory.pendingSequence,
                mailCount: pendingFromHistory.pendingMail.length + liveMailbox.retained.length,
                steerCount: pendingFromHistory.pendingSteer.length,
                deferredLiveMailboxCount: liveMailbox.deferredLiveMailboxCount,
              },
            }
          : {}),
        ...(assembler.usage === undefined ? {} : { usage: assembler.usage }),
      }
    }

    const recommitUnsampledPendingItems = (agent, result) => {
      if (!result || !agent?.session || !Array.isArray(result.shadowedSeqs)) return result
      const session = agent.session
      const sampledSeq = getSessionSampledThrough(session.id)
      const preserved = extractUnsampledPendingSurfaceEvents(
        session,
        result.shadowedSeqs,
        sampledSeq,
      )
      if (preserved.retainedMessages.length === 0) return result

      const surfaceNodes = Array.isArray(session.surface?.nodes) ? [...session.surface.nodes] : []
      const eventsBySeq = new Map(
        (session.snapshotEvents?.() ?? []).map((ev) => [ev.seq, ev]),
      )

      // Locate the compaction summary checkpoint we just committed so retained shadowed
      // pending items are positioned immediately AFTER the summary and BEFORE any
      // unshadowed later tail events (e.g. caller steer retained by retainTokens > 0).
      let checkpointIdx = -1
      for (let i = surfaceNodes.length - 1; i >= 0; i -= 1) {
        const seq = typeof surfaceNodes[i] === 'number' ? surfaceNodes[i] : surfaceNodes[i]?.seq
        const ev = eventsBySeq.get(seq)
        if (ev?.type === 'user/message' && ev.data?.source?.kind === 'compact-checkpoint') {
          checkpointIdx = i
          break
        }
      }

      const tailSeqs =
        checkpointIdx >= 0 && checkpointIdx < surfaceNodes.length - 1
          ? surfaceNodes
              .slice(checkpointIdx + 1)
              .map((n) => (typeof n === 'number' ? n : n?.seq))
              .filter((s) => typeof s === 'number')
          : []
      const tailEvents = tailSeqs
        .map((seq) => eventsBySeq.get(seq))
        .filter((ev) => ev !== undefined)

      const appendedSeqs = []
      if (tailSeqs.length > 0 && tailEvents.length === tailSeqs.length) {
        // Atomically replace the unshadowed tail span with [EARLIER_PENDING..., ...UNSHADOWED_TAIL]
        // so the resulting surface order is strictly [..., SUMMARY, EARLIER_MAIL, LATER_TAIL].
        const firstCloned = structuredClone(preserved.retainedMessages[0])
        const firstAppended = session.append('user/message', firstCloned, {
          surfaceOp: {
            op: 'replace',
            startSeq: tailSeqs[0],
            endSeq: tailSeqs[tailSeqs.length - 1],
          },
          sourceEventSeqs: [...tailSeqs],
        })
        if (typeof firstAppended?.seq === 'number') {
          appendedSeqs.push(firstAppended.seq)
        }
        for (let i = 1; i < preserved.retainedMessages.length; i += 1) {
          const cloned = structuredClone(preserved.retainedMessages[i])
          const appended = session.append('user/message', cloned, { surfaceOp: 'append' })
          if (typeof appended?.seq === 'number') {
            appendedSeqs.push(appended.seq)
          }
        }
        for (const tailEv of tailEvents) {
          if (
            tailEv.type === 'assistant/message' &&
            typeof tailEv.data?.turn === 'number' &&
            typeof tailEv.data?.step === 'number'
          ) {
            session.append('step/start', { turn: tailEv.data.turn, step: tailEv.data.step })
            session.append('assistant/message', structuredClone(tailEv.data), {
              surfaceOp: 'append',
            })
            session.append('step/end', { turn: tailEv.data.turn, step: tailEv.data.step })
          } else {
            session.append(tailEv.type, structuredClone(tailEv.data), { surfaceOp: 'append' })
          }
        }
      } else {
        for (const origMsg of preserved.retainedMessages) {
          const cloned = structuredClone(origMsg)
          const appended = session.append('user/message', cloned, { surfaceOp: 'append' })
          if (typeof appended?.seq === 'number') {
            appendedSeqs.push(appended.seq)
          }
        }
      }

      return {
        ...result,
        preservedPendingSeqs: appendedSeqs,
      }
    }

    const originalCompactRegion =
      typeof compactionSvc.compactRegion === 'function'
        ? compactionSvc.compactRegion.bind(compactionSvc)
        : null
    if (originalCompactRegion) {
      compactionSvc.compactRegion = async function codexCompactRegion(start, end, agent, signal) {
        const result = await originalCompactRegion(start, end, agent, signal)
        return recommitUnsampledPendingItems(agent, result)
      }
    }

    const originalCompactNow =
      typeof compactionSvc.compactNow === 'function'
        ? compactionSvc.compactNow.bind(compactionSvc)
        : null
    if (originalCompactNow) {
      compactionSvc.compactNow = async function codexCompactNow(agent, signal, sourceCommandId) {
        const result = await originalCompactNow(agent, signal, sourceCommandId)
        const updated = recommitUnsampledPendingItems(agent, result)
        if (updated?.preservedPendingSeqs?.length > 0 && typeof ctx.get('sessions')?.flush === 'function') {
          try {
            await ctx.get('sessions').flush(agent.session)
          } catch {}
        }
        return updated
      }
    }

    return () => {
      if (originalCheck) compactionSvc.compactIfNeeded = originalCheck
      compactionSvc.summarize = originalSummarize
      if (originalCompactRegion) compactionSvc.compactRegion = originalCompactRegion
      if (originalCompactNow) compactionSvc.compactNow = originalCompactNow
    }
  }

  // Real runtime sampling-checkpoint producer: hook DSH's `llm/stream` waterfall and
  // strictly allowlist ONLY primary `dsh-agent-loop` inference requests (`isAgentLoopRequest(request)`).
  // Auxiliary calls (`purpose: 'session-title'`, `'compaction'`, etc.) NEVER advance `sampledThroughSeq`.
  const recordRegularInferenceRequest = (request) => {
    if (!request || !isAgentLoopRequest(request) || request.purpose !== undefined || !request.sessionId) return
    const sessionId = request.sessionId
    const liveAgent = ctx.get('agents')?.get?.(sessionId)
    const session = liveAgent?.session ?? ctx.get('sessions')?.get?.(sessionId)
    if (!session) return
    const present = session.surface?.nodes
    if (Array.isArray(present) && present.length > 0) {
      let maxSeq = -1
      for (const node of present) {
        const seq = typeof node === 'number' ? node : node?.seq
        if (typeof seq === 'number' && seq > maxSeq) {
          maxSeq = seq
        }
      }
      if (maxSeq >= 0) {
        recordSessionSampledThrough(session.id, maxSeq)
      }
    }
  }

  ctx.on(
    'llm/stream',
    (request, next) => {
      recordRegularInferenceRequest(request)
      return next()
    },
    { global: true },
  )

  ctx.on('agent/disposed', ({ agent }) => {
    if (agent?.session?.id !== undefined) {
      GLOBAL_SAMPLED_THROUGH_BY_SESSION.delete(String(agent.session.id))
    }
  })

  ctx.inject(['compaction'], (compCtx) => {
    const restore = patchCompactionInstance(compCtx.get('compaction'))
    if (restore) {
      compCtx.effect(() => restore, 'codex-mode.compactionPromptHook()')
    }
  })
}
