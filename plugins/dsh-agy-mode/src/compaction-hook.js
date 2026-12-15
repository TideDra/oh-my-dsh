import { streamCheckpoint } from './wire-bridge.js'
import { checkpointArtifacts } from './artifacts.js'
import { importDshPackage, overrideMethod } from './dsh-deps.js'
import {
  AGY_COMPACTION_ON_DEMAND_SUFFIX,
  AGY_COMPACTION_SUMMARIZER_PROMPT_BASE,
  formatContextSummaryMessage,
  formatUserRequestEnvelope,
} from './prompts.js'
import { getAgySessionByAgentId } from './session-state.js'
import { formatAgyTimestamp } from './truncation.js'

// 1.5.30 direct Gemini API. Both automatic and on-demand summaries use
// the same per-model output budget. Unknown providers keep the DSH policy.
const NATIVE_SUMMARY_LIMITS = new Map([
  ['gemini-4-hydrogen', 16384],
  ['gemini-4-argon', 16384],
  ['gemini-3.8-flash', 16384],
  ['gemini-4-carbon', 32768],
  ['gemini-4-neon', 32768],
])

export function resolveCompactOverride(input, capacity) {
  if (!Number.isSafeInteger(capacity) || capacity <= 0) return null
  // cli/store/context_window.go:43-138 uses integer tokens or a
  // decimal rational with a K/M/% suffix. Floor only after scaling.
  const match = /^(\d+)(?:\.(\d+))?([KM%]?)$/i.exec(String(input ?? '').trim())
  if (!match || (!match[3] && match[2])) return null
  const [, whole, fraction = '', suffix] = match
  const unit = suffix.toUpperCase()
  const scale = unit === '%' ? BigInt(capacity) : unit === 'K' ? 1000n : unit === 'M' ? 1000000n : 1n
  const denominator = (10n ** BigInt(fraction.length)) * (unit === '%' ? 100n : 1n)
  const numerator = BigInt(whole + fraction)
  if (unit === '%' && numerator > denominator) return null
  const tokens = numerator * scale / denominator
  return tokens > 0n && tokens <= capacity ? Number(tokens) : null
}

// Keep DSH's meter, output headroom, balanced ranges and overflow recovery.
// Resolve the optional native limit against the actual step's model, without
// modifying shared configuration or retaining one model's window on a switch.
function installPressureOverride(service, input) {
  const original = service.compactPressure
  if (typeof original !== 'function') return () => {}
  const wrapper = async function (agent, header, signal, requireBelow) {
    const args = [agent, header, signal, requireBelow]
    if (!getAgySessionByAgentId(agent.id)) return original.apply(this, args)
    const { provider, model } = header.config
    if (!input && !NATIVE_SUMMARY_LIMITS.has(model)) return original.apply(this, args)
    const current = agent.session.requestContext?.()
    const capacity = current?.provider === provider && current.model === model && current.contextWindow
      ? current.contextWindow
      : (await this.ctx.llm.resolveModelInfo(provider, model, signal)).context?.contextWindow
    const native = NATIVE_SUMMARY_LIMITS.has(model) && capacity >= 512000 ? 512000 : null
    const tokens = resolveCompactOverride(input, capacity) ?? native
    if (tokens == null) return original.apply(this, args)
    // The native checkpointer consumes the last completed step too. A
    // single large response can exceed the override on its own. Retaining
    // that response would repeatedly compact only the preceding summary.
    // DSH validates the inclusive range and pairing again on commit.
    const scoped = Object.create(this, {
      config: { value: { ...this.config, thresholdRatio: tokens / capacity, retainTokens: 0 } },
      compactRegion: { value: (start, end, owner, abort) =>
        this.compactRegion(start, owner.session.surface.nodes.at(-1) ?? end, owner, abort) },
    })
    return original.apply(scoped, args)
  }
  return overrideMethod(service, 'compactPressure', wrapper)
}

/**
 * Install Antigravity's verbatim Checkpointer / `/compact` two-stage summarization hook
 * (`agy_1.5.9_compaction_summarizer_prompt.txt` -> `<CONTEXT_SUMMARY>...</CONTEXT_SUMMARY>`)
 * over the mounted `ctx.compaction` service (`@deepseek-ai/dsh-compaction-basic`).
 *
 * Strictly checks `getAgySessionByAgentId(agent.id)`: if the calling session is NOT an
 * Antigravity session, delegates directly to `originalSummarize`, guaranteeing zero impact
 * on any other preset!
 */
export async function installAgyCompactionHook(ctx) {
  const [{ BlockAssembler, LlmError, contentHasImage }, { deepFreeze }] = await Promise.all([
    importDshPackage('@deepseek-ai/dsh-llm', ctx),
    importDshPackage('@deepseek-ai/dsh-util-values', ctx),
  ])

  const patchCompactionInstance = (compactionSvc) => {
    if (!compactionSvc || typeof compactionSvc.summarize !== 'function') return undefined
    const restorePressure = installPressureOverride(compactionSvc, process.env.AGY_CLI_AUTO_COMPACT_OVERRIDE)
    const originalSummarize = compactionSvc.summarize

    const summarize = async function agyCheckpointerSummarize(input, agent, signal) {
      const state = getAgySessionByAgentId(agent?.id)
      if (!state) {
        return originalSummarize.call(compactionSvc, input, agent, signal)
      }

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
        return originalSummarize.call(compactionSvc, input, agent, signal)
      }

      const llmSvc = ctx.get('llm') ?? compactionSvc.ctx?.llm
      if (!llmSvc) {
        return originalSummarize.call(compactionSvc, input, agent, signal)
      }

      const opening = agent.session.snapshotEvents().findLast(event => event.type === 'compaction/start')
      const isManualCompact = opening?.data.turn === null
      const time = formatAgyTimestamp(opening?.time ?? Date.now())
      const summarizerPrompt = isManualCompact
        ? `${AGY_COMPACTION_SUMMARIZER_PROMPT_BASE}${AGY_COMPACTION_ON_DEMAND_SUFFIX}`
        : AGY_COMPACTION_SUMMARIZER_PROMPT_BASE + '\n'

      // Reuse the same model, reasoning effort, system prefix and tools as
      // the native checkpointer. DSH consumes the summary as text only.
      const messages = [
        ...input.messages,
        ...(isManualCompact ? [{
          role: 'user', content: [{ type: 'text', text: formatUserRequestEnvelope({
            rawPrompt: '/compact', timestampIso: time,
          }) }],
        }] : []),
        deepFreeze({
          role: 'user',
          content: [{ type: 'text', text: summarizerPrompt }],
        }),
      ]
      const modelLimit = NATIVE_SUMMARY_LIMITS.get(target.model) ?? (isManualCompact ? 16384 : 32768)
      const maxTokens = Math.min(cfg.maxTokens ?? 32768, modelLimit)
      const options = {
        provider: target.provider,
        model: target.model,
        messages,
        ...(input.tools?.length ? { tools: input.tools } : {}),
        ...(target.reasoningEffort ? { reasoningEffort: target.reasoningEffort } : {}),
        maxTokens,
        sessionId: agent.session.id,
        purpose: 'compaction',
        ...(signal === undefined ? {} : { signal }),
      }

      // context_summary.go:556-592 validates a *complete* generation.
      // Retry only a tool-bearing or blank summary, without replaying
      // its calls or repeatedly accumulating the feedback suffix.
      let assembler, rawOutput, summaryXml
      for (let attempt = 0; attempt < 5; attempt++) {
        signal?.throwIfAborted()
        assembler = new BlockAssembler()
        const prompt = attempt
          ? summarizerPrompt + '\n\nCompaction failed. Please return a text response for the context summary with 0 tool calls.'
          : summarizerPrompt
        const request = attempt ? {
          ...options,
          messages: [...messages.slice(0, -1), deepFreeze({ role: 'user', content: [{ type: 'text', text: prompt }] })],
        } : options
        await streamCheckpoint(llmSvc, request, assembler)
        const finish = assembler.finish
        if (finish.kind === 'aborted' || (finish.kind === 'error' && finish.failure.code !== 'EMPTY_RESPONSE')) {
          throw new LlmError(finish.failure.message, finish.failure.code, finish.failure)
        }
        rawOutput = assembler.blocks()
        if (contentHasImage(rawOutput)) {
          throw new LlmError('compaction summary cannot contain image output', 'UNSUPPORTED_CONTENT')
        }
        summaryXml = rawOutput.filter(b => b.type === 'text').map(b => b.text).join('')
        const hasCalls = rawOutput.some(b => b.type === 'tool-call')
        if (summaryXml.trim() && !hasCalls) break
        if (attempt === 4) {
          // DSH commits a destructive replacement. Keep the prior context
          // if all generations were invalid instead of committing a blank.
          const error = new Error(hasCalls ? 'summarization returned tool calls' : 'summarization produced no text summary content')
          if (finish.kind === 'max-tokens') error.code = 'MAX_TOKENS'
          throw error
        }
      }
      const generatedAtIso = formatAgyTimestamp()

      // Stage 2: Reconstruct `<CONTEXT_SUMMARY>` with recent `# User Requests` + `# Previous Session Summary` + `# Conversation Logs`
      const contextSummaryText = formatContextSummaryMessage({
        generatedAtIso,
        recentUserRequests: isManualCompact ? [...state.recentUserRequests, '/compact'] : state.recentUserRequests,
        summaryXml,
        artifacts: await checkpointArtifacts(state.artifactDir, signal),
        tasks: [...state.tasks.values()],
        subagents: [...state.directSubagents.values()],
      })

      return {
        summary: [{ type: 'text', text: contextSummaryText }],
        rawOutput,
        llmStreamCall: true,
        provider: options.provider,
        model: options.model,
        maxTokens,
        ...(assembler.usage === undefined ? {} : { usage: assembler.usage }),
      }
    }

    const restoreSummary = overrideMethod(compactionSvc, 'summarize', summarize)
    return () => {
      restorePressure()
      restoreSummary()
    }
  }

  ctx.inject(['compaction'], (compCtx) => {
    const restore = patchCompactionInstance(compCtx.get('compaction'))
    if (restore) {
      compCtx.effect(() => restore, 'agy-mode.compactionCheckpointerHook()')
    }
  })
}
