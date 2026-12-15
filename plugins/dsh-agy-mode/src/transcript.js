import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const COMPACT_CONTENT_MAX_BYTES = 4096
const COMPACT_TOOL_ARG_MAX_BYTES = 2048

function truncateUtf8String(str, maxBytes) {
  if (typeof str !== 'string') return { value: str, truncated: false }
  const buf = Buffer.from(str, 'utf8')
  if (buf.length <= maxBytes) return { value: str, truncated: false }
  let end = maxBytes
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--
  return {
    value: `${buf.subarray(0, end).toString('utf8')}...[truncated]`,
    truncated: true,
  }
}

/**
 * Dual-tier Cortex Conversation Transcript writer (`transcript.jsonl` + `transcript_full.jsonl`)
 * under `<appDataDir>/brain/<conversationId>/.system_generated/logs/`.
 *
 * Matches `<conversation_transcript>` in `agy 1.5.9`'s `systemInstruction` AND provides
 * live step history to `run_workflow`'s `await trajectory(...)` primitive.
 */
export class AgyTranscriptLogger {
  constructor({ appDataDir, conversationId }) {
    this.appDataDir = appDataDir
    this.conversationId = conversationId
    this.artifactDir = join(appDataDir, 'brain', conversationId)
    this.logsDir = join(this.artifactDir, '.system_generated', 'logs')
    this.compactPath = join(this.logsDir, 'transcript.jsonl')
    this.fullPath = join(this.logsDir, 'transcript_full.jsonl')
    this.nextStepIndex = 0

    if (existsSync(this.fullPath)) {
      try {
        const existing = readFileSync(this.fullPath, 'utf8')
          .split('\n')
          .filter((l) => l.trim().length > 0)
        this.nextStepIndex = existing.length
      } catch {
        this.nextStepIndex = 0
      }
    }
  }

  allocateStepIndex() {
    const idx = this.nextStepIndex
    this.nextStepIndex += 1
    return idx
  }

  peekNextStepIndex() {
    return this.nextStepIndex
  }

  appendStep({
    stepIndex,
    source,
    type,
    status = 'DONE',
    createdAt = new Date().toISOString(),
    content,
    thinking,
    toolCalls,
    toolName,
    toolArgs,
    error,
    media,
    model,
    inputTokens,
    cacheReadTokens,
    outputTokens,
  }) {
    const idx = typeof stepIndex === 'number' ? stepIndex : this.allocateStepIndex()
    if (idx >= this.nextStepIndex) {
      this.nextStepIndex = idx + 1
    }

    const fullEntry = {
      step_index: idx,
      source,
      type,
      status,
      created_at: createdAt,
    }
    if (content !== undefined) fullEntry.content = content
    if (thinking !== undefined && thinking !== '') fullEntry.thinking = thinking
    if (Array.isArray(toolCalls) && toolCalls.length > 0) fullEntry.tool_calls = toolCalls
    if (toolName !== undefined) fullEntry.tool_name = toolName
    if (toolArgs !== undefined) fullEntry.tool_args = toolArgs
    if (error !== undefined) fullEntry.error = error
    if (Array.isArray(media) && media.length > 0) fullEntry.media = media
    if (model !== undefined) fullEntry.model = model
    if (typeof inputTokens === 'number') fullEntry.input_tokens = inputTokens
    if (typeof cacheReadTokens === 'number') fullEntry.cache_read_tokens = cacheReadTokens
    if (typeof outputTokens === 'number') fullEntry.output_tokens = outputTokens

    const compactEntry = structuredClone(fullEntry)
    const truncatedFields = []

    if (typeof compactEntry.content === 'string') {
      const res = truncateUtf8String(compactEntry.content, COMPACT_CONTENT_MAX_BYTES)
      if (res.truncated) {
        compactEntry.content = res.value
        truncatedFields.push('content')
      }
    }
    if (typeof compactEntry.thinking === 'string') {
      const res = truncateUtf8String(compactEntry.thinking, COMPACT_CONTENT_MAX_BYTES)
      if (res.truncated) {
        compactEntry.thinking = res.value
        truncatedFields.push('thinking')
      }
    }
    if (Array.isArray(compactEntry.tool_calls)) {
      const rawCalls = JSON.stringify(compactEntry.tool_calls)
      if (Buffer.byteLength(rawCalls, 'utf8') > COMPACT_TOOL_ARG_MAX_BYTES) {
        compactEntry.tool_calls = compactEntry.tool_calls.map((tc) => {
          const argStr =
            typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments ?? {})
          const tr = truncateUtf8String(argStr, COMPACT_TOOL_ARG_MAX_BYTES)
          return tr.truncated ? { ...tc, arguments: tr.value } : tc
        })
        truncatedFields.push('tool_calls')
      }
    }
    if (truncatedFields.length > 0) {
      compactEntry.truncated_fields = truncatedFields
    }

    try {
      mkdirSync(dirname(this.fullPath), { recursive: true })
      appendFileSync(this.fullPath, `${JSON.stringify(fullEntry)}\n`, 'utf8')
      appendFileSync(this.compactPath, `${JSON.stringify(compactEntry)}\n`, 'utf8')
    } catch {
      // Ignore write failures in strictly read-only environments
    }

    return idx
  }

  /**
   * Read steps recorded up to `beforeStepIndex` for `run_workflow`'s `await trajectory(...)` primitive.
   */
  readTrajectory({
    beforeStepIndex = Infinity,
    last = null,
    types = null,
    tools = null,
    minIndex = null,
    maxIndex = null,
  } = {}) {
    if (!existsSync(this.fullPath)) return []
    const typeSet = Array.isArray(types) && types.length > 0 ? new Set(types) : null
    const toolSet = Array.isArray(tools) && tools.length > 0 ? new Set(tools) : null
    const out = []
    try {
      const lines = readFileSync(this.fullPath, 'utf8')
        .split('\n')
        .filter((l) => l.trim().length > 0)
      for (const ln of lines) {
        let rec
        try {
          rec = JSON.parse(ln)
        } catch {
          continue
        }
        const idx = rec.step_index
        if (typeof idx !== 'number' || idx >= beforeStepIndex) continue
        if (typeof minIndex === 'number' && idx < minIndex) continue
        if (typeof maxIndex === 'number' && idx > maxIndex) continue
        if (typeSet && !typeSet.has(rec.type)) continue
        if (toolSet) {
          if (rec.type !== 'GENERIC' || !toolSet.has(rec.tool_name)) continue
        }
        const stepObj = {
          index: idx,
          type: rec.type,
          status: rec.status ?? 'DONE',
        }
        if (rec.type === 'GENERIC') {
          stepObj.tool = rec.tool_name ?? null
          stepObj.args = rec.tool_args ?? {}
          if (rec.content && rec.status !== 'ERROR' && rec.status !== 'CLEARED') {
            const data = String(rec.content)
            const chars = data.length > 200000 ? [...data] : null
            stepObj.output = chars?.length > 200000 ? chars.slice(0, 200000).join('') + '…[truncated]' : data
          }
        } else if (rec.content) {
          stepObj.text = rec.content
        }
        out.push(stepObj)
      }
    } catch {
      return []
    }
    if (typeof last === 'number' && last >= 0 && out.length > last) {
      return out.slice(out.length - last)
    }
    return out
  }
}
