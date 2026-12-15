import { lstatSync, mkdirSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'

export const AGY_TOOL_OUTPUT_MAX_BYTES = 10_240
export const AGY_READ_FILE_MAX_LINES = 800
export const AGY_READ_FILE_MAX_BYTES = 46_080

/**
 * Format a Date (or epoch ms) as UTC RFC3339 second-precision timestamp (`2026-11-16T08:09:55Z`),
 * matching `agy 1.5.9`'s Go `time.RFC3339` output byte-for-byte.
 */
export function formatAgyTimestamp(dateOrMs = Date.now()) {
  const d = dateOrMs instanceof Date ? dateOrMs : new Date(dateOrMs)
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

/**
 * Prepend `agy 1.5.9`'s standard two-line synchronous execution header:
 * `Created At: <RFC3339>\nCompleted At: <RFC3339>\n<body>`
 */
export function formatAgyTimedOutput(body, createdAt = Date.now(), completedAt = Date.now()) {
  const startIso = typeof createdAt === 'string' ? createdAt : formatAgyTimestamp(createdAt)
  const endIso = typeof completedAt === 'string' ? completedAt : formatAgyTimestamp(completedAt)
  return `Created At: ${startIso}\nCompleted At: ${endIso}\n${body}`
}

/**
 * Format a tool execution error matching `agy 1.5.9` -> `gemini-bridge-proxy.mjs` OpenAI wire payload:
 * `{"error":"Encountered error in tool execution: <reason>"}`
 */
export function formatAgyToolErrorWire(reason) {
  const clean = String(reason || 'unknown tool error').replace(
    /^Encountered error in tool execution:\s*/,
    '',
  )
  return JSON.stringify({
    error: `Encountered error in tool execution: ${clean}`,
  })
}

/**
 * Format a JSON Schema tool argument validation error matching `agy 1.5.9` byte-for-byte:
 * `{"error":"Encountered error in tool validation: invalid arguments:\n- at '<ptr>': <msg>"}`
 */
export function formatAgyToolValidationErrorWire(issues) {
  const lines = Array.isArray(issues) ? issues : [String(issues || 'invalid arguments')]
  return JSON.stringify({
    error: `Encountered error in tool validation: invalid arguments:\n${lines.map((l) => `- ${l}`).join('\n')}`,
  })
}

function utf8ExpectedSeqLen(leadByte) {
  if ((leadByte & 0x80) === 0x00) return 1
  if ((leadByte & 0xe0) === 0xc0) return 2
  if ((leadByte & 0xf0) === 0xe0) return 3
  if ((leadByte & 0xf8) === 0xf0) return 4
  return 1
}

/**
 * Slice the first `maxBytes` UTF-8 bytes of `buf` without cutting inside a multi-byte sequence
 * (handles both un-sliced buffers where `buf[maxBytes]` is inspectable AND pre-sliced buffers
 * ending in an incomplete 2/3/4-byte UTF-8 sequence).
 */
export function utf8SafeHead(buf, maxBytes) {
  if (maxBytes <= 0 || !buf || buf.length === 0) return Buffer.alloc(0)
  let end = Math.min(buf.length, maxBytes)
  if (end < buf.length) {
    while (end > 0 && (buf[end] & 0xc0) === 0x80) {
      end--
    }
  }
  // Also guard against trailing incomplete multi-byte sequence at `end` (e.g. pre-sliced buffers)
  let leadIdx = end - 1
  let contCount = 0
  while (leadIdx >= 0 && contCount < 3 && (buf[leadIdx] & 0xc0) === 0x80) {
    leadIdx--
    contCount++
  }
  if (leadIdx >= 0 && (buf[leadIdx] & 0x80) !== 0) {
    const expected = utf8ExpectedSeqLen(buf[leadIdx])
    const actual = end - leadIdx
    if ((buf[leadIdx] & 0xc0) === 0x80 || actual < expected) {
      end = leadIdx
    }
  }
  return buf.subarray(0, end)
}

/**
 * Slice the last `maxBytes` UTF-8 bytes of `buf` without cutting inside a multi-byte sequence.
 */
export function utf8SafeTail(buf, maxBytes) {
  if (maxBytes <= 0 || !buf || buf.length === 0) return Buffer.alloc(0)
  let start = Math.max(0, buf.length - maxBytes)
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) {
    start++
  }
  return buf.subarray(start)
}

// Background previews retain only the last 1,000 UTF-8 bytes, counting a
// partially omitted line too. The full file and final completion are separate.
export function taskLogPreview(text) {
  const raw = Buffer.from(text)
  if (raw.length <= 1000) return text
  const tail = utf8SafeTail(raw, 1000)
  const end = raw.length - tail.length
  let lines = raw[end - 1] === 10 ? 0 : 1
  for (let i = 0; i < end; i++) if (raw[i] === 10) lines++
  return `<truncated ${lines} lines>\n${tail.toString('utf8')}`
}

export function formatTaskDuration(elapsedMs) {
  if (elapsedMs < 950) return `${Math.max(0, Math.round(elapsedMs / 100) * 100)}ms`
  return `${Math.round(elapsedMs / 1000)}s`
}

/**
 * Apply `agy 1.5.9`'s global middle-truncation algorithm (`tool-output-max-bytes = 10,240`)
 * verified against `p07_docker_cmd_tasks/req_0002.json`:
 * - If `byteLength(fullText) <= 10,240`, returns `fullText` unchanged.
 * - Otherwise writes `fullText` verbatim to `<artifactDir>/.system_generated/steps/<stepIndex>/output.txt`
 *   and returns:
 *     `The tool's output was truncated due to being too long. You can find the full output in a file at file://<outputTxtPath>.\n\nHere is a preview with the middle of the output truncated:\n<head>\n<truncated <omitted> of <total> bytes from the middle of the output>\n<tail>`
 *   guaranteed `<= maxBytes` (`10,240` bytes).
 */
export function truncateAgyToolOutput(fullText, {
  artifactDir,
  stepIndex = 1,
  maxBytes = AGY_TOOL_OUTPUT_MAX_BYTES,
} = {}) {
  const buf = Buffer.from(String(fullText ?? ''), 'utf8')
  const totalBytes = buf.length
  if (totalBytes <= maxBytes) {
    return {
      text: fullText,
      truncated: false,
      outputFilePath: null,
    }
  }

  let outputFilePath = join(
    artifactDir,
    '.system_generated',
    'steps',
    String(stepIndex),
    'output.txt',
  )
  try {
    mkdirSync(dirname(outputFilePath), { recursive: true })
    writeFileSync(outputFilePath, buf, { flag: 'wx', mode: 0o600 })
  } catch (error) {
    // output_truncation.go:212-223 reuses the original step file. If a
    // spill is unavailable, do not advertise a file the model cannot read.
    if (error?.code !== 'EEXIST' || !lstatSync(outputFilePath, { throwIfNoEntry: false })?.isFile()) {
      outputFilePath = null
    }
  }

  const location = outputFilePath ? ` You can find the full output in a file at ${pathToFileURL(outputFilePath).href}.` : ''
  const preamble = `The tool's output was truncated due to being too long.${location}\n\n` +
    'Here is a preview with the middle of the output truncated:\n'
  const preambleBytes = Buffer.byteLength(preamble, 'utf8')

  // Worst-case marker length uses `totalBytes` digits twice (`<truncated TOTAL of TOTAL bytes...>`)
  const worstMarker = `\n<truncated ${totalBytes} of ${totalBytes} bytes from the middle of the output>\n`
  const worstMarkerBytes = Buffer.byteLength(worstMarker, 'utf8')

  const remainingBudget = Math.max(0, maxBytes - preambleBytes - worstMarkerBytes)
  // go_utils/truncation.go:134-136 passes the same floor to both cuts.
  const half = Math.floor(remainingBudget / 2)
  const headBuf = utf8SafeHead(buf, half)
  const tailBuf = utf8SafeTail(buf, half)
  const omittedBytes = Math.max(0, totalBytes - headBuf.length - tailBuf.length)

  const marker = `<truncated ${omittedBytes} of ${totalBytes} bytes from the middle of the output>`
  const preview = [headBuf.toString('utf8'), marker, tailBuf.toString('utf8')].filter(Boolean).join('\n')
  const combined = preamble + preview

  return {
    text: combined,
    truncated: true,
    outputFilePath,
    omittedBytes,
    totalBytes,
  }
}
