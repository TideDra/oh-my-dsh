import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readSync } from 'node:fs'
import { dirname, join } from 'node:path'

// run_workflow_trajectory.go:79-111 picks newest matching steps within
// the JSON array budget, then restores chronological order.
const TRAJECTORY_MAX_BYTES = 16 * 1024 * 1024
const COMPACT_CONTENT_MAX_BYTES = 4096
const COMPACT_TOOL_ARG_MAX_BYTES = 2048

export function nativeTaskStatus(status) {
  return { COMPLETED: 'DONE', FAILED: 'ERROR', CANCELLED: 'CANCELED' }[status] ?? status
}

// Scan from the most recent committed record. Split bytes on LF before
// decoding so a multibyte code point can safely straddle two buffers.
function* newestSteps(file) {
  const fd = openSync(file, 'r')
  try {
    let end = fstatSync(fd).size
    let parts = []
    const record = () => {
      const bytes = parts.length === 1 ? parts[0] : Buffer.concat(parts.reverse())
      parts = []
      try { return JSON.parse(bytes.toString('utf8')) } catch { return null }
    }
    while (end > 0) {
      const start = Math.max(0, end - 65536)
      const chunk = Buffer.allocUnsafe(end - start)
      let read = 0
      while (read < chunk.length) {
        const n = readSync(fd, chunk, read, chunk.length - read, start + read)
        if (!n) return
        read += n
      }
      let right = chunk.length
      for (let i = right - 1; i >= 0; i--) {
        if (chunk[i] !== 10) continue
        if (i + 1 < right) parts.push(chunk.subarray(i + 1, right))
        if (parts.length) yield record()
        right = i
      }
      if (right) parts.push(chunk.subarray(0, right))
      end = start
    }
    if (parts.length) yield record()
  } finally {
    closeSync(fd)
  }
}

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
        for (const record of newestSteps(this.fullPath)) {
          if (Number.isSafeInteger(record?.step_index) && record.step_index >= 0) {
            this.nextStepIndex = record.step_index + 1
            break
          }
        }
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
    tasks,
    last = null,
    types = null,
    tools = null,
    minIndex = null,
    maxIndex = null,
  } = {}) {
    if (!existsSync(this.fullPath)) return []
    const typeSet = Array.isArray(types) && types.length > 0 ? new Set(types.map(t => t.toUpperCase())) : null
    const toolSet = Array.isArray(tools) && tools.length > 0 ? new Set(tools) : null
    const out = []
    let size = 2 // empty JSON array
    try {
      for (const rec of newestSteps(this.fullPath)) {
        const idx = rec?.step_index
        if (typeof idx !== 'number' || idx >= beforeStepIndex) continue
        if (typeof minIndex === 'number' && idx < minIndex) break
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
        const cleared = stepObj.status === 'CLEARED'
        if (rec.type === 'GENERIC') {
          stepObj.tool = rec.tool_name ?? null
          stepObj.args = rec.tool_args ?? {}
          const task = tasks?.get(this.conversationId + '/task-' + idx)
          const active = !cleared && task?.stepIndex === idx && task.toolName === rec.tool_name
          if (active) stepObj.status = nativeTaskStatus(task.status)
          // workflowStepAt reads the tool result, never the initial
          // handoff acknowledgement or the rendered validation error.
          const data = active ? task.trajectoryOutput : rec.content
          if (stepObj.status === 'DONE' && data) {
            const chars = data.length > 200000 ? [...data] : null
            stepObj.output = chars?.length > 200000 ? chars.slice(0, 200000).join('') + '…[truncated]' : data
          }
        } else if (rec.content && (rec.type === 'USER_INPUT' || rec.type === 'PLANNER_RESPONSE')) {
          stepObj.text = rec.content
        } else if (rec.type === 'SYSTEM_MESSAGE' && !cleared && rec.content) {
          const payload = rec.content.match(/\n<SYSTEM_MESSAGE>\n([\s\S]*)\n<\/SYSTEM_MESSAGE>$/)
          stepObj.text = payload?.[1] ?? rec.content
        }
        const encoded = JSON.stringify(stepObj)
        // Go encoding/json additionally escapes HTML and JS line separators.
        size += Buffer.byteLength(encoded) + (out.length ? 1 : 0)
        if (size <= TRAJECTORY_MAX_BYTES) {
          for (const [ch] of encoded.matchAll(/[<>&\u2028\u2029]/g)) {
            size += 6 - Buffer.byteLength(ch)
            if (size > TRAJECTORY_MAX_BYTES) break
          }
        }
        if (size > TRAJECTORY_MAX_BYTES) break
        out.push(stepObj)
        if (last > 0 && out.length === last) break
      }
    } catch {
      return []
    }
    return out.reverse()
  }
}
