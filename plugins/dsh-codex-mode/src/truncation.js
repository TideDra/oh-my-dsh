import { Buffer } from 'node:buffer'

/**
 * Maximum process output retained per read delta in memory (1 MiB, matching Codex CLI
 * `UNIFIED_EXEC_OUTPUT_MAX_BYTES = 1024 * 1024` in `codex-rs/core/src/unified_exec/mod.rs`).
 */
export const UNIFIED_EXEC_OUTPUT_MAX_BYTES = 1024 * 1024

/**
 * Default token cap per tool call (`TruncationPolicy::Tokens(10_000)` in Codex CLI).
 */
export const DEFAULT_MAX_OUTPUT_TOKENS = 10_000

/**
 * Fast byte-to-token ratio matching `APPROX_BYTES_PER_TOKEN = 4` in `codex-rs/utils/output-truncation`.
 */
export const APPROX_BYTES_PER_TOKEN = 4

/**
 * Symmetric head+tail ring buffer mirroring `codex-rs/utils/head-tail-buffer`.
 * Retains the first 50% (`headBudget`) verbatim and rolls the latest 50% (`tailBudget`)
 * so giant logs never blow up memory while preserving both the initial error and final summary.
 */
export class HeadTailBuffer {
  /** @param {number} maxBytes */
  constructor(maxBytes = UNIFIED_EXEC_OUTPUT_MAX_BYTES) {
    this.maxBytes = Math.max(1024, Math.trunc(maxBytes))
    this.headBudget = Math.floor(this.maxBytes / 2)
    this.tailBudget = this.maxBytes - this.headBudget
    /** @type {Buffer[]} */
    this.headChunks = []
    this.headBytes = 0
    /** @type {Buffer[]} */
    this.tailChunks = []
    this.tailBytes = 0
    this.omittedBytes = 0
  }

  get totalRetainedBytes() {
    return this.headBytes + this.tailBytes
  }

  /**
   * Append raw bytes or UTF-8 string into the buffer.
   * @param {Buffer | Uint8Array | string} chunk
   */
  push(chunk) {
    const buf = Buffer.isBuffer(chunk)
      ? chunk
      : typeof chunk === 'string'
        ? Buffer.from(chunk, 'utf8')
        : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    if (buf.length === 0) return

    let offset = 0
    if (this.headBytes < this.headBudget) {
      const take = Math.min(this.headBudget - this.headBytes, buf.length)
      this.headChunks.push(buf.subarray(0, take))
      this.headBytes += take
      offset = take
    }

    if (offset < buf.length) {
      const rest = buf.subarray(offset)
      if (this.tailBudget === 0) {
        this.omittedBytes += rest.length
        return
      }
      if (rest.length >= this.tailBudget) {
        this.omittedBytes += this.tailBytes + (rest.length - this.tailBudget)
        this.tailChunks = [Buffer.from(rest.subarray(rest.length - this.tailBudget))]
        this.tailBytes = this.tailBudget
      } else {
        this.tailChunks.push(Buffer.from(rest))
        this.tailBytes += rest.length
        while (this.tailBytes > this.tailBudget && this.tailChunks.length > 0) {
          const overflow = this.tailBytes - this.tailBudget
          const first = this.tailChunks[0]
          if (first.length <= overflow) {
            this.tailChunks.shift()
            this.tailBytes -= first.length
            this.omittedBytes += first.length
          } else {
            this.tailChunks[0] = first.subarray(overflow)
            this.tailBytes -= overflow
            this.omittedBytes += overflow
          }
        }
      }
    }
  }

  /**
   * Drain and reset the accumulated delta, decoding safely on UTF-8 boundaries.
   * @returns {{ text: string, omittedBytes: number, hadData: boolean }}
   */
  drain() {
    if (this.headBytes === 0 && this.tailBytes === 0 && this.omittedBytes === 0) {
      return { text: '', omittedBytes: 0, hadData: false }
    }
    const omitted = this.omittedBytes
    let text
    if (omitted === 0) {
      const combined = Buffer.concat([...this.headChunks, ...this.tailChunks], this.headBytes + this.tailBytes)
      text = combined.toString('utf8')
    } else {
      const headBuf = Buffer.concat(this.headChunks, this.headBytes)
      const tailBuf = Buffer.concat(this.tailChunks, this.tailBytes)
      const headStr = decodeValidUtf8Prefix(headBuf)
      const tailStr = decodeValidUtf8Suffix(tailBuf)
      text = `${headStr}\n... ${omitted} bytes omitted ...\n${tailStr}`
    }
    this.headChunks = []
    this.headBytes = 0
    this.tailChunks = []
    this.tailBytes = 0
    this.omittedBytes = 0
    return { text, omittedBytes: omitted, hadData: true }
  }
}

/**
 * Trim incomplete trailing UTF-8 multi-byte sequence before decoding.
 * @param {Buffer} buf
 */
export function decodeValidUtf8Prefix(buf) {
  if (buf.length === 0) return ''
  let end = buf.length
  let continuation = 0
  while (end > 0 && continuation < 4 && (buf[end - 1] & 0b1100_0000) === 0b1000_0000) {
    end--
    continuation++
  }
  if (end > 0 && continuation < 4) {
    const lead = buf[end - 1]
    const expectedLen =
      (lead & 0b1000_0000) === 0 ? 1 :
      (lead & 0b1110_0000) === 0b1100_0000 ? 2 :
      (lead & 0b1111_0000) === 0b1110_0000 ? 3 :
      (lead & 0b1111_1000) === 0b1111_0000 ? 4 : 1
    if (continuation + 1 < expectedLen) {
      end--
    } else {
      end += continuation
    }
  } else {
    end = buf.length
  }
  return buf.subarray(0, end).toString('utf8')
}

/**
 * Trim orphaned leading UTF-8 continuation bytes before decoding.
 * @param {Buffer} buf
 */
export function decodeValidUtf8Suffix(buf) {
  if (buf.length === 0) return ''
  let start = 0
  while (start < buf.length && start < 4 && (buf[start] & 0b1100_0000) === 0b1000_0000) {
    start++
  }
  return buf.subarray(start).toString('utf8')
}

/**
 * Count lines matching Codex `count_lines`.
 * @param {string} text
 */
function countLines(text) {
  if (text.length === 0) return 0
  let lines = text.endsWith('\n') ? 0 : 1
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) lines++
  }
  return lines
}

/**
 * Symmetric 50% head / 50% tail token-budget truncation matching
 * `codex-rs/utils/output-truncation` (`formatted_truncate_text` with `TruncationPolicy::Tokens`).
 *
 * @param {string} text
 * @param {number} maxOutputTokens
 * @returns {{ text: string, truncated: boolean, originalTokenCount: number }}
 */
export function truncateMiddleByTokens(text, maxOutputTokens = DEFAULT_MAX_OUTPUT_TOKENS) {
  const effectiveTokens = Number.isFinite(maxOutputTokens) && maxOutputTokens >= 0
    ? Math.trunc(maxOutputTokens)
    : DEFAULT_MAX_OUTPUT_TOKENS
  const buf = Buffer.from(text, 'utf8')
  const originalTokenCount = Math.ceil(buf.length / APPROX_BYTES_PER_TOKEN)
  const maxBytes = effectiveTokens * APPROX_BYTES_PER_TOKEN

  if (buf.length <= maxBytes) {
    return { text, truncated: false, originalTokenCount }
  }

  const totalLines = countLines(text)
  if (maxBytes === 0) {
    return {
      text: `Warning: truncated output (original token count: ${originalTokenCount})\nTotal output lines: ${totalLines}\n\n…${originalTokenCount} tokens truncated…`,
      truncated: true,
      originalTokenCount,
    }
  }

  const leftBudget = Math.floor(maxBytes / 2)
  const rightBudget = maxBytes - leftBudget

  const prefix = decodeValidUtf8Prefix(buf.subarray(0, leftBudget))
  const suffix = decodeValidUtf8Suffix(buf.subarray(buf.length - rightBudget))
  const keptBytes = Buffer.byteLength(prefix, 'utf8') + Buffer.byteLength(suffix, 'utf8')
  const removedTokens = Math.max(1, Math.ceil((buf.length - keptBytes) / APPROX_BYTES_PER_TOKEN))

  const formatted =
    `Warning: truncated output (original token count: ${originalTokenCount})\n` +
    `Total output lines: ${totalLines}\n\n` +
    `${prefix}…${removedTokens} tokens truncated…${suffix}`

  return {
    text: formatted,
    truncated: true,
    originalTokenCount,
  }
}

/**
 * Format the HeadTailBuffer byte-omission marker matching `codex_utils_head_tail_buffer::format_output_omission_marker`.
 * @param {number} omittedBytes
 */
export function formatOutputOmissionMarker(omittedBytes) {
  return `... ${omittedBytes} bytes omitted ...`
}

/**
 * Raw middle truncation without the `Warning: truncated output` header, matching
 * `codex_utils_output_truncation::truncate_text` with `TruncationPolicy::Tokens`.
 *
 * @param {string} text
 * @param {number} maxOutputTokens
 */
export function truncateTextRaw(text, maxOutputTokens = DEFAULT_MAX_OUTPUT_TOKENS) {
  const effectiveTokens =
    Number.isFinite(maxOutputTokens) && maxOutputTokens >= 0
      ? Math.trunc(maxOutputTokens)
      : DEFAULT_MAX_OUTPUT_TOKENS
  const buf = Buffer.from(text, "utf8")
  const maxBytes = effectiveTokens * APPROX_BYTES_PER_TOKEN
  if (buf.length <= maxBytes) {
    return text
  }
  if (maxBytes === 0) {
    const originalTokenCount = Math.ceil(buf.length / APPROX_BYTES_PER_TOKEN)
    return `…${originalTokenCount} tokens truncated…`
  }
  const leftBudget = Math.floor(maxBytes / 2)
  const rightBudget = maxBytes - leftBudget
  const prefix = decodeValidUtf8Prefix(buf.subarray(0, leftBudget))
  const suffix = decodeValidUtf8Suffix(buf.subarray(buf.length - rightBudget))
  const keptBytes = Buffer.byteLength(prefix, "utf8") + Buffer.byteLength(suffix, "utf8")
  const removedTokens = Math.max(1, Math.ceil((buf.length - keptBytes) / APPROX_BYTES_PER_TOKEN))
  return `${prefix}…${removedTokens} tokens truncated…${suffix}`
}

/**
 * Captured output stream + omitted byte count from `HeadTailBuffer`, matching
 * `codex-rs/core/src/unified_exec/output.rs` (`CapturedStream`) in `rust-v0.177.4`.
 * Ensures `... <N> bytes omitted ...` notices survive middle-token truncation.
 */
export class CapturedStream {
  /**
   * @param {string} text
   * @param {number} [omittedBytes]
   */
  constructor(text = "", omittedBytes = 0) {
    this.text = String(text)
    this.omittedBytes = Math.max(0, Math.trunc(Number(omittedBytes) || 0))
  }

  /**
   * Render captured output under an optional token budget, mirroring `CapturedStream::render`.
   *
   * @param {number | null | undefined} maxOutputTokens
   * @param {number | null | undefined} [originalTokens]
   * @returns {{ text: string, truncated: boolean, originalTokenCount: number }}
   */
  render(maxOutputTokens = DEFAULT_MAX_OUTPUT_TOKENS, originalTokens = undefined) {
    const hasPolicy = maxOutputTokens !== undefined && maxOutputTokens !== null
    const bufLen = Buffer.byteLength(this.text, "utf8")
    const approxTokens = Math.ceil(bufLen / APPROX_BYTES_PER_TOKEN)

    if (this.omittedBytes === 0) {
      if (!hasPolicy) {
        return { text: this.text, truncated: false, originalTokenCount: approxTokens }
      }
      return truncateMiddleByTokens(this.text, maxOutputTokens)
    }

    const effectiveTokens = hasPolicy
      ? Number.isFinite(maxOutputTokens) && maxOutputTokens >= 0
        ? Math.trunc(maxOutputTokens)
        : DEFAULT_MAX_OUTPUT_TOKENS
      : Infinity
    const byteBudget = hasPolicy ? effectiveTokens * APPROX_BYTES_PER_TOKEN : Infinity
    const truncatedBody = hasPolicy ? truncateTextRaw(this.text, effectiveTokens) : this.text
    const marker = formatOutputOmissionMarker(this.omittedBytes)
    const notice = truncatedBody.includes(marker) ? "" : `${marker}\n`

    if (!hasPolicy || bufLen <= byteBudget) {
      return {
        text: notice.length === 0 ? truncatedBody : `${notice}${truncatedBody}`,
        truncated: false,
        originalTokenCount: originalTokens ?? approxTokens,
      }
    }

    const tokens = originalTokens ?? approxTokens
    return {
      text: `Warning: truncated output (original token count: ${tokens})\n${notice}\n${truncatedBody}`,
      truncated: true,
      originalTokenCount: tokens,
    }
  }
}

/**
 * Convenience helper wrapping `new CapturedStream(text, omittedBytes).render(...)`.
 *
 * @param {{ text: string, omittedBytes?: number, maxOutputTokens?: number | null, originalTokens?: number }} params
 */
export function renderCapturedStream({
  text,
  omittedBytes = 0,
  maxOutputTokens = DEFAULT_MAX_OUTPUT_TOKENS,
  originalTokens = undefined,
}) {
  return new CapturedStream(text, omittedBytes).render(maxOutputTokens, originalTokens)
}
