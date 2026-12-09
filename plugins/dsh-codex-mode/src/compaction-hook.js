import { importDshPackage } from './dsh-deps.js'
import {
  CODEX_COMPACTION_SUMMARIZATION_PROMPT,
  CODEX_COMPACTION_SUMMARY_PREFIX,
} from './prompts.js'

/**
 * Install Codex CLI's verbatim Context Compaction (`codex-rs/prompts/templates/compact/prompt.md` +
 * `summary_prefix.md`) over the mounted `ctx.compaction` service (`@deepseek-ai/dsh-compaction-basic`).
 *
 * When `ctx.compaction` runs `summarize(input, agent, signal)` at the configured threshold
 * (`thresholdRatio: 0.95` matching Codex's `effective_context_window_percent = 95`), this overrides
 * `summarize` so the auxiliary LLM call uses Codex's exact `SUMMARIZATION_PROMPT` and prefixes the
 * handoff summary with Codex's exact `SUMMARY_PREFIX`.
 *
 * Notice: Registers NO new Cordis service (`ctx.compaction` is mutated within its existing isolated
 * preset realm or Host plane, with clean restoration on plugin disposal), so `leakedServices()` stays 0!
 */
export async function installCodexCompactionPromptHook(ctx) {
  const [{ BlockAssembler, LlmError, contentHasImage }, { deepFreeze }] = await Promise.all([
    importDshPackage('@deepseek-ai/dsh-llm', ctx),
    importDshPackage('@deepseek-ai/dsh-util-values', ctx),
  ])

  const patchCompactionInstance = (compactionSvc) => {
    if (!compactionSvc || typeof compactionSvc.summarize !== 'function') return undefined
    const originalSummarize = compactionSvc.summarize.bind(compactionSvc)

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
      const options = {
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
      for await (const chunk of llmSvc.stream(options)) {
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
      const codexFramedSummary = [
        {
          type: 'text',
          text: `${CODEX_COMPACTION_SUMMARY_PREFIX}\n${combined}`,
        },
      ]

      return {
        summary: codexFramedSummary,
        rawOutput,
        llmStreamCall: true,
        provider: options.provider,
        model: options.model,
        maxTokens,
        ...(assembler.usage === undefined ? {} : { usage: assembler.usage }),
      }
    }

    return () => {
      compactionSvc.summarize = originalSummarize
    }
  }

  ctx.inject(['compaction'], (compCtx) => {
    const restore = patchCompactionInstance(compCtx.get('compaction'))
    if (restore) {
      compCtx.effect(() => restore, 'codex-mode.compactionPromptHook()')
    }
  })
}
