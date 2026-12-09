import { runInNewContext } from 'node:vm'
import { basename, extname } from 'node:path'
import { Buffer } from 'node:buffer'
import { importDshPackage } from './dsh-deps.js'
import { DEFAULT_MAX_OUTPUT_TOKENS, truncateMiddleByTokens } from './truncation.js'
import { VERBATIM_CODEX_ADDITIONAL_TOOLS } from './prompts.js'
import { killUnifiedExecSession } from './unified-exec.js'

const DEFAULT_EXEC_CELL_YIELD_MS = 30_000
const DEFAULT_WAIT_CELL_YIELD_MS = 10_000
const MIN_CELL_YIELD_MS = 50
const MAX_CELL_YIELD_MS = 300_000
const MAX_ACTIVE_CELLS = 32

const IMAGE_EXTENSIONS = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10]
const JPEG_SIGNATURE = [255, 216, 255]

function matchesBytes(data, offset, expected) {
  if (data.byteLength < offset + expected.length) return false
  return expected.every((byte, idx) => data[offset + idx] === byte)
}

function matchesAscii(data, offset, value) {
  if (data.byteLength < offset + value.length) return false
  for (let i = 0; i < value.length; i++) {
    if (data[offset + i] !== value.charCodeAt(i)) return false
  }
  return true
}

function sniffImageMediaType(data) {
  if (matchesBytes(data, 0, PNG_SIGNATURE)) return 'image/png'
  if (matchesBytes(data, 0, JPEG_SIGNATURE)) return 'image/jpeg'
  if (matchesAscii(data, 0, 'GIF87a') || matchesAscii(data, 0, 'GIF89a')) return 'image/gif'
  if (matchesAscii(data, 0, 'RIFF') && matchesAscii(data, 8, 'WEBP')) return 'image/webp'
  return undefined
}

function extractVerbatimCodeModeSpecs() {
  const fnNs = VERBATIM_CODEX_ADDITIONAL_TOOLS.find((t) => t.name === 'functions')
  const execTool = fnNs?.tools?.find((t) => t.name === 'exec')
  const waitTool = fnNs?.tools?.find((t) => t.name === 'wait')
  return {
    execDescription: execTool?.description ?? '',
    waitDescription: waitTool?.description ?? '',
    waitParameters: waitTool?.parameters ?? {},
  }
}

const { execDescription: VERBATIM_EXEC_DESCRIPTION, waitDescription: VERBATIM_WAIT_DESCRIPTION } =
  extractVerbatimCodeModeSpecs()

/**
 * Verbatim `ALL_TOOLS` metadata inside the `exec` JavaScript sandbox, matching
 * `codex-rs/code-mode` nested tool metadata.
 */
const VERBATIM_ALL_TOOLS = Object.freeze([
  Object.freeze({
    name: 'apply_patch',
    description:
      'The `apply_patch` tool can be used to edit files. This is a FREEFORM tool, so do not wrap the patch in JSON.',
  }),
  Object.freeze({
    name: 'clock__curr_time',
    description: 'Return the current time in UTC.',
  }),
  Object.freeze({
    name: 'exec_command',
    description: 'Runs a command in a PTY, returning output or a session ID for ongoing interaction.',
  }),
  Object.freeze({
    name: 'view_image',
    description:
      'View a local image file from the filesystem when visual inspection is needed. Use this for images already available on disk.',
  }),
  Object.freeze({
    name: 'write_stdin',
    description: 'Writes characters to an existing unified exec session and returns recent output.',
  }),
])

/**
 * Parse optional first-line `// @exec: {"yield_time_ms": 10000, "max_output_tokens": 1000}` pragma
 * from `exec` source code (`codex-rs/code-mode-protocol`).
 *
 * @param {string} rawSource
 */
export function parseExecSourceAndPragma(rawSource) {
  if (typeof rawSource !== 'string' || rawSource.trim().length === 0) {
    throw new Error(
      'exec expects raw JavaScript source text (non-empty). Provide JS only, optionally with first-line `// @exec: {"yield_time_ms": 10000, "max_output_tokens": 1000}`.',
    )
  }
  const match = /^[ \t]*\/\/ @exec:[ \t]*([^\r\n]*)(?:\r?\n([\s\S]*))?$/u.exec(rawSource)
  if (match === null) {
    return {
      yieldTimeMs: DEFAULT_EXEC_CELL_YIELD_MS,
      maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
      source: rawSource,
    }
  }
  const pragmaJson = match[1].trim()
  const body = match[2] ?? ''
  if (body.trim().length === 0) {
    throw new Error(
      'exec pragma line must be followed by JavaScript source on subsequent lines',
    )
  }
  let parsed
  try {
    parsed = JSON.parse(pragmaJson)
  } catch (err) {
    throw new Error(`invalid // @exec pragma JSON: ${err instanceof Error ? err.message : String(err)}`)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('// @exec pragma must be a JSON object')
  }
  const yieldTimeMs =
    typeof parsed.yield_time_ms === 'number' && Number.isFinite(parsed.yield_time_ms)
      ? Math.min(Math.max(Math.trunc(parsed.yield_time_ms), MIN_CELL_YIELD_MS), MAX_CELL_YIELD_MS)
      : DEFAULT_EXEC_CELL_YIELD_MS
  const maxOutputTokens =
    typeof parsed.max_output_tokens === 'number' && Number.isFinite(parsed.max_output_tokens)
      ? Math.max(0, Math.trunc(parsed.max_output_tokens))
      : DEFAULT_MAX_OUTPUT_TOKENS

  return {
    yieldTimeMs,
    maxOutputTokens,
    source: body,
  }
}

function stringifyTextValue(value) {
  if (typeof value === 'string') return value
  if (value === undefined) return 'undefined'
  try {
    const encoded = JSON.stringify(value)
    return encoded === undefined ? String(value) : encoded
  } catch {
    return String(value)
  }
}

function parseDataUrl(dataUrl) {
  const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([\s\S]+)$/u.exec(String(dataUrl).trim())
  if (m === null) {
    throw new Error('image() expects a base64-encoded `data:image/...;base64,...` URL')
  }
  return {
    mediaType: m[1].toLowerCase(),
    data: Buffer.from(m[2], 'base64'),
  }
}

function formatUtcCurrentTime(date = new Date()) {
  return `${date.toISOString().slice(0, 19).replace('T', ' ')} UTC`
}

class EarlyExitSignal {
  constructor() {
    this.isEarlyExit = true
  }
}

/**
 * Return a fresh unreferenced Promise that never settles. Used to park async continuations
 * inside a `CodeModeCell` after `terminate()` so loops (`while (session) { try { await tools.write_stdin(...) } catch {} }`)
 * halt immediately with zero microtask wakeups and are garbage-collected once the cell is dropped.
 */
function createNeverSettledPromise() {
  return new Promise(() => {})
}

/**
 * One live or completed `exec` JavaScript cell supporting background yielding (`wait`)
 * and `yield_control()`, matching `codex-rs/code-mode-runtime`.
 */
class CodeModeCell {
  constructor({ cellId, source, sessionStore, createNestedTools, onImageUrl, abortController }) {
    this.cellId = cellId
    this.source = source
    this.sessionStore = sessionStore
    this.createNestedTools = createNestedTools
    this.onImageUrl = onImageUrl
    this.abortController = abortController
    /** @type {Array<{ kind: 'text', text: string } | { kind: 'image_url', imageUrl: string, detail: string }>} */
    this.pendingItems = []
    this.status = 'running' // 'running' | 'completed' | 'failed' | 'terminated'
    /** @type {string | null} */
    this.errorText = null
    /** @type {Set<() => void>} */
    this.waiters = new Set()
    /** @type {Set<ReturnType<typeof setTimeout>>} */
    this.timers = new Set()
    this.nextTimerId = 1
    /** @type {Map<number, ReturnType<typeof setTimeout>>} */
    this.timerById = new Map()
  }

  isAlive() {
    return this.status === 'running' && !this.abortController.signal.aborted
  }

  wakeWaiters() {
    for (const w of this.waiters) w()
  }

  clearAllTimers() {
    for (const t of this.timers) clearTimeout(t)
    this.timers.clear()
    this.timerById.clear()
  }

  terminate() {
    if (this.status !== 'running') return
    this.status = 'terminated'
    this.clearAllTimers()
    this.abortController.abort(new Error('Script terminated'))
    this.wakeWaiters()
  }

  start() {
    const cell = this
    const sandboxGlobal = Object.create(null)

    const textFn = (value) => {
      if (cell.status !== 'running') return
      cell.pendingItems.push({ kind: 'text', text: stringifyTextValue(value) })
    }

    const notifyFn = (value) => {
      const s = stringifyTextValue(value)
      if (s.length === 0) throw new Error('notify expects non-empty text')
      if (cell.status !== 'running') return
      cell.pendingItems.push({ kind: 'text', text: s })
    }

    const imageFn = (imageUrlOrItem, detailOverride) => {
      if (cell.status !== 'running') return
      let imageUrl
      let detail = 'auto'
      if (typeof imageUrlOrItem === 'string') {
        imageUrl = imageUrlOrItem
      } else if (typeof imageUrlOrItem === 'object' && imageUrlOrItem !== null) {
        if (typeof imageUrlOrItem.image_url === 'string') {
          imageUrl = imageUrlOrItem.image_url
          if (typeof imageUrlOrItem.detail === 'string') detail = imageUrlOrItem.detail
        } else if (imageUrlOrItem.type === 'image' && typeof imageUrlOrItem.data === 'string') {
          const mime = imageUrlOrItem.mimeType || 'image/png'
          imageUrl = imageUrlOrItem.data.startsWith('data:')
            ? imageUrlOrItem.data
            : `data:${mime};base64,${imageUrlOrItem.data}`
          if (typeof imageUrlOrItem._meta?.['codex/imageDetail'] === 'string') {
            detail = imageUrlOrItem._meta['codex/imageDetail']
          }
        }
      }
      if (typeof detailOverride === 'string') {
        detail = detailOverride
      }
      if (typeof imageUrl !== 'string' || !imageUrl.startsWith('data:')) {
        throw new Error('image() expects a base64-encoded `data:` URL or ImageContent item')
      }
      cell.pendingItems.push({ kind: 'image_url', imageUrl, detail })
    }

    const generatedImageFn = (result) => {
      if (typeof result !== 'object' || result === null || typeof result.image_url !== 'string') {
        throw new Error('generatedImage expects an image generation result object')
      }
      if (/^https?:/iu.test(result.image_url)) {
        throw new Error('HTTP(S) URLs are not supported in generatedImage')
      }
      if (result.output_hint !== undefined && typeof result.output_hint !== 'string') {
        throw new Error('generatedImage output_hint must be a string when provided')
      }
      imageFn(result.image_url, 'auto')
      if (result.output_hint) textFn(result.output_hint)
    }

    const audioFn = () => {
      throw new Error('audio output is not supported by this model endpoint')
    }

    const storeFn = (key, value) => {
      if (typeof key !== 'string') throw new TypeError('store key must be a string')
      const serialized = JSON.stringify(value)
      if (serialized === undefined) {
        cell.sessionStore.set(key, undefined)
      } else {
        cell.sessionStore.set(key, JSON.parse(serialized))
      }
    }

    const loadFn = (key) => {
      if (typeof key !== 'string') throw new TypeError('load key must be a string')
      if (!cell.sessionStore.has(key)) return undefined
      const raw = cell.sessionStore.get(key)
      return raw === undefined ? undefined : structuredClone(raw)
    }

    const exitFn = () => {
      throw new EarlyExitSignal()
    }

    const yieldControlFn = () => {
      cell.yieldRequested = true
      cell.wakeWaiters()
    }

    const setTimeoutFn = (cb, delayMs = 0) => {
      if (typeof cb !== 'function') throw new TypeError('setTimeout requires a callback function')
      const id = cell.nextTimerId++
      const handle = setTimeout(() => {
        cell.timers.delete(handle)
        cell.timerById.delete(id)
        if (cell.status === 'running') {
          try {
            cb()
          } catch (err) {
            if (!(err instanceof EarlyExitSignal) && cell.status === 'running') {
              cell.status = 'failed'
              cell.errorText = err instanceof Error ? (err.stack || err.message) : String(err)
              cell.clearAllTimers()
              cell.wakeWaiters()
            }
          }
        }
      }, Math.max(0, Number(delayMs) || 0))
      handle.unref?.()
      cell.timers.add(handle)
      cell.timerById.set(id, handle)
      return id
    }

    const clearTimeoutFn = (id) => {
      if (typeof id !== 'number') return
      const handle = cell.timerById.get(id)
      if (handle !== undefined) {
        clearTimeout(handle)
        cell.timers.delete(handle)
        cell.timerById.delete(id)
      }
    }

    // Verbatim promise combinators from `codex-code-mode-host`
    function as_settled(promises) {
      let ready = []
      let pending = 0
      let wake
      let closed = false

      function settle(result) {
        pending--
        if (closed) return
        ready.push(result)
        if (wake) {
          const resolve = wake
          wake = undefined
          resolve()
        }
      }

      const keyed = promises instanceof Map
      let position = 0
      try {
        for (const entry of promises) {
          const [index, promise] = keyed ? entry : [position++, entry]
          pending++
          Promise.resolve(promise).then(
            (value) => settle({ index, status: 'fulfilled', value }),
            (reason) => settle({ index, status: 'rejected', reason }),
          )
        }
      } catch (error) {
        closed = true
        throw error
      }

      return (async function* () {
        const onCellAbort = () => {
          closed = true
          ready = []
          if (wake) {
            const resolve = wake
            wake = undefined
            resolve()
          }
        }
        cell.abortController.signal.addEventListener('abort', onCellAbort, { once: true })
        try {
          while (pending > 0 || ready.length > 0) {
            if (!cell.isAlive()) {
              await createNeverSettledPromise()
            }
            if (ready.length === 0) {
              await new Promise((resolve) => {
                wake = resolve
              })
            }
            if (!cell.isAlive()) {
              await createNeverSettledPromise()
            }
            const batch = ready
            ready = []
            yield* batch
          }
        } finally {
          cell.abortController.signal.removeEventListener('abort', onCellAbort)
          closed = true
          ready = []
        }
      })()
    }

    async function stream_settled(promises, emit) {
      if (typeof emit !== 'function') {
        throw new TypeError('stream_settled requires a callback')
      }
      for await (const result of as_settled(promises)) {
        if (!cell.isAlive()) {
          await createNeverSettledPromise()
        }
        await emit(result)
      }
    }

    const nestedTools = this.createNestedTools(
      () => cell.abortController.signal,
      () => cell.isAlive(),
    )

    Object.assign(sandboxGlobal, {
      tools: nestedTools,
      ALL_TOOLS: VERBATIM_ALL_TOOLS,
      text: textFn,
      image: imageFn,
      audio: audioFn,
      generatedImage: generatedImageFn,
      store: storeFn,
      load: loadFn,
      notify: notifyFn,
      exit: exitFn,
      yield_control: yieldControlFn,
      setTimeout: setTimeoutFn,
      clearTimeout: clearTimeoutFn,
      as_settled,
      stream_settled,
      URL,
      URLSearchParams,
      TextEncoder,
      TextDecoder,
      atob,
      btoa,
      structuredClone,
    })

    const wrappedSource = `(async () => {\n${this.source}\n})()`
    let promise
    try {
      promise = runInNewContext(wrappedSource, sandboxGlobal, {
        filename: `codex-exec-cell-${this.cellId}.mjs`,
        timeout: MAX_CELL_YIELD_MS,
      })
    } catch (syncErr) {
      if (syncErr instanceof EarlyExitSignal || syncErr?.isEarlyExit) {
        this.status = 'completed'
      } else {
        this.status = 'failed'
        this.errorText = syncErr instanceof Error ? (syncErr.stack || syncErr.message) : String(syncErr)
      }
      this.clearAllTimers()
      this.wakeWaiters()
      return
    }

    Promise.resolve(promise).then(
      () => {
        if (this.status === 'running') {
          this.status = 'completed'
          this.clearAllTimers()
          this.wakeWaiters()
        }
      },
      (err) => {
        if (this.status !== 'running') return
        if (err instanceof EarlyExitSignal || err?.isEarlyExit) {
          this.status = 'completed'
        } else {
          this.status = 'failed'
          this.errorText = err instanceof Error ? err.message || String(err) : String(err)
        }
        this.clearAllTimers()
        this.wakeWaiters()
      },
    )
  }

  /**
   * Wait until cell settles, `yield_control()` is called, or `yieldTimeMs` elapses.
   */
  async waitSlice(yieldTimeMs, callerSignal) {
    const start = performance.now()
    this.yieldRequested = false
    if (this.status === 'running' && yieldTimeMs > 0) {
      await new Promise((resolve) => {
        let done = false
        let timer
        const finish = () => {
          if (done) return
          done = true
          if (timer !== undefined) clearTimeout(timer)
          this.waiters.delete(onWake)
          callerSignal?.removeEventListener('abort', onAbort)
          resolve()
        }
        const onWake = () => {
          if (this.status !== 'running' || this.yieldRequested) finish()
        }
        const onAbort = () => finish()
        this.waiters.add(onWake)
        if (callerSignal !== undefined) {
          if (callerSignal.aborted) {
            finish()
            return
          }
          callerSignal.addEventListener('abort', onAbort, { once: true })
        }
        timer = setTimeout(finish, yieldTimeMs)
      })
    }
    const wallSeconds = (performance.now() - start) / 1000
    const drained = this.pendingItems.splice(0, this.pendingItems.length)
    return {
      status: this.status,
      wallSeconds,
      items: drained,
      errorText: this.errorText,
    }
  }
}

/**
 * Format CodeMode cell output blocks matching `codex-rs/core/src/tools/code_mode`
 * and `ref-codex-30` `custom_tool_call_output` verbatim:
 *
 * Header block:
 * - `Script completed\nWall time X.X seconds\nOutput:\n`
 * - `Script failed\nWall time X.X seconds\nOutput:\n`
 * - `Script running with cell ID <id>\nWall time X.X seconds\nOutput:\n`
 * - `Script terminated\nWall time X.X seconds\nOutput:\n`
 * Followed by accumulated text/image blocks and optional `Script error:\n<err>`.
 */
async function renderCodeModeSlice({ slice, cellId, maxOutputTokens, onImageUrl }) {
  let headerLine
  switch (slice.status) {
    case 'completed':
      headerLine = 'Script completed'
      break
    case 'failed':
      headerLine = 'Script failed'
      break
    case 'terminated':
      headerLine = 'Script terminated'
      break
    default:
      headerLine = `Script running with cell ID ${cellId}`
      break
  }

  const headerText = `${headerLine}\nWall time ${slice.wallSeconds.toFixed(1)} seconds\nOutput:\n`
  /** @type {Array<{ type: 'text', text: string } | { type: 'image', attachment: any }>} */
  const blocks = []

  // Collect text runs and preserve ordering around images, truncating total text to maxOutputTokens
  const combinedTexts = []
  const imageEntries = []
  for (const item of slice.items) {
    if (item.kind === 'text') {
      combinedTexts.push(item.text)
    } else if (item.kind === 'image_url') {
      const attachment = await onImageUrl(item.imageUrl)
      if (attachment !== null) {
        imageEntries.push(attachment)
      }
    }
  }

  let bodyText = combinedTexts.join('\n')
  if (combinedTexts.length > 0 && !bodyText.endsWith('\n')) {
    bodyText += '\n'
  }
  if (bodyText.length > 0) {
    const truncated = truncateMiddleByTokens(bodyText, maxOutputTokens)
    blocks.push({ type: 'text', text: headerText + truncated.text })
  } else {
    blocks.push({ type: 'text', text: headerText })
  }

  if (slice.status === 'failed' && slice.errorText) {
    blocks.push({
      type: 'text',
      text: `\nScript error:\n${slice.errorText}`,
    })
  }

  for (const attachment of imageEntries) {
    blocks.push({
      type: 'image',
      attachment,
    })
  }

  // Merge adjacent text blocks cleanly for DSH tool output rendering
  const merged = []
  for (const b of blocks) {
    const prev = merged.at(-1)
    if (b.type === 'text' && prev?.type === 'text') {
      prev.text += b.text
    } else {
      merged.push(b)
    }
  }
  return merged
}

/**
 * Register Codex CLI's `CodeModeOnly` tools (`exec` + `wait`) on `ctx.tools`.
 * When `whenCondition` is supplied, these tools activate only for matching model routes
 * (e.g. `gpt-6*`, `gpt-5.6*`).
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{ when?: (context: any) => boolean }} [options]
 */
export async function registerCodeModeTools(ctx, options = {}) {
  const [{ defineTool }, { FsError }, { AttachmentId }] = await Promise.all([
    importDshPackage('@deepseek-ai/dsh-tools', ctx),
    importDshPackage('@deepseek-ai/dsh-fs', ctx),
    importDshPackage('@deepseek-ai/dsh-attachment', ctx),
  ])

  /** Per-session `store(k, v)` / `load(k)` map and active background cells */
  const sessionStates = new Map()
  const fallbackState = {
    nextCellId: 1,
    store: new Map(),
    cells: new Map(),
  }

  function stateFor(exec) {
    if (exec.agent === undefined) return fallbackState
    const key = exec.agent.session.id
    let st = sessionStates.get(key)
    if (st === undefined) {
      st = {
        nextCellId: 1,
        store: new Map(),
        cells: new Map(),
      }
      sessionStates.set(key, st)
    }
    return st
  }

  ctx.on('agent/disposed', ({ agent }) => {
    const st = sessionStates.get(agent.session.id)
    if (st !== undefined) {
      for (const cell of st.cells.values()) cell.terminate()
      st.cells.clear()
      sessionStates.delete(agent.session.id)
    }
  })

  ctx.effect(() => () => {
    for (const st of sessionStates.values()) {
      for (const cell of st.cells.values()) cell.terminate()
      st.cells.clear()
    }
    sessionStates.clear()
    for (const cell of fallbackState.cells.values()) cell.terminate()
    fallbackState.cells.clear()
  })

  /**
   * Read local image bytes into a `data:<mime>;base64,...` URL matching Codex `tools.view_image`
   * inside `exec` (`{ detail: "high" | "original", image_url: "data:..." }`).
   */
  async function nestedViewImage(rawArgs, exec, getSignal) {
    const args = typeof rawArgs === 'string' ? { path: rawArgs } : (rawArgs ?? {})
    if (typeof args.path !== 'string' || args.path.trim().length === 0) {
      throw new Error('tool `view_image` expects an object with a non-empty `path` string')
    }
    const rawPath = args.path.trim()
    const signal = getSignal()
    const cwd =
      exec.agent === undefined
        ? process.cwd()
        : await ctx.workingDirectory.ensure(exec.agent, signal)
    const target = await ctx.fs.resolve(rawPath, { cwd, signal })
    const info = await ctx.fs.stat(target, signal)
    if (info === undefined) {
      throw new Error(
        `unable to locate image at \`${target.displayPath}\`: No such file or directory (os error 2)`,
      )
    }
    if (info.type !== 'file') {
      throw new FsError(`cannot view "${target.displayPath}": not a regular file`, 'FS_NOT_REGULAR_FILE')
    }
    const ext = extname(rawPath).toLowerCase()
    const data = await ctx.fs.readBytes(target, signal, 20 * 1024 * 1024)
    const mediaType = IMAGE_EXTENSIONS[ext] ?? sniffImageMediaType(data)
    if (mediaType === undefined) {
      throw new Error(`unsupported or unrecognized image format at \`${target.displayPath}\``)
    }
    const base64 = Buffer.from(data).toString('base64')
    const detail = args.detail === 'original' ? 'original' : 'high'
    return {
      detail,
      image_url: `data:${mediaType};base64,${base64}`,
    }
  }

  async function saveDataUrlAsAttachment(dataUrl) {
    const attachments = ctx.get('attachments')
    if (attachments === undefined) return null
    const { mediaType, data } = parseDataUrl(dataUrl)
    const ref = await attachments.saveImage({
      data,
      mediaType,
      name: `codemode-image.${mediaType.split('/')[1] || 'png'}`,
    })
    return {
      attachmentId: AttachmentId(ref.attachmentId),
      mediaType: ref.mediaType,
      bytes: ref.bytes,
      width: ref.width,
      height: ref.height,
      ...(ref.name === undefined ? {} : { name: ref.name }),
      ...(ref.originalDimensions === undefined ? {} : { originalDimensions: { ...ref.originalDimensions } }),
    }
  }

  /**
   * Build `globalThis.tools` object for one `exec` cell, delegating directly to the underlying
   * `exec_command`, `write_stdin`, `apply_patch`, `view_image`, `clock__curr_time`, and `sleep` handlers.
   *
   * Every nested async call is guarded by `guardCellAsync`: once a cell leaves `'running'`
   * (e.g. `wait({ cell_id, terminate: true })`, cell eviction, or agent disposal), any pending
   * or subsequent nested tool call parks on an unreferenced never-settling Promise instead of
   * resolving/rejecting into a tight V8 microtask `while (...)` spin loop on the host thread.
   */
  function buildNestedTools(exec, getSignal, isRunning = () => !getSignal().aborted) {
    const subExec = () => ({
      ...exec,
      signal: getSignal(),
    })

    const guardCellAsync = (fn, onAbandonedValue) => async (...args) => {
      const sig = getSignal()
      if (!isRunning() || sig.aborted) {
        return createNeverSettledPromise()
      }
      let val
      try {
        val = await fn(...args)
      } catch (err) {
        if (!isRunning() || sig.aborted) {
          return createNeverSettledPromise()
        }
        throw err
      }
      if (!isRunning() || sig.aborted) {
        onAbandonedValue?.(val)
        return createNeverSettledPromise()
      }
      return val
    }

    const toolsObj = Object.create(null)

    toolsObj.apply_patch = guardCellAsync(async (arg) => {
      let patchText
      if (typeof arg === 'string') {
        patchText = arg
      } else if (typeof arg === 'object' && arg !== null && typeof arg.input === 'string') {
        patchText = arg.input
      } else {
        throw new Error('tool `apply_patch` expects a string input')
      }
      const patchDef =
        options.toolHost?.getLocalTool?.('apply_patch') ?? ctx.tools.get('apply_patch', exec.agent)
      if (patchDef === undefined) {
        throw new Error('nested tool `apply_patch` is unavailable')
      }
      const val = await patchDef.execute({ input: patchText }, subExec())
      const rendered = patchDef.output.render({ input: patchText }, val)
      return rendered
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('\n')
    })

    toolsObj.exec_command = guardCellAsync(
      async (arg) => {
        if (typeof arg !== 'object' || arg === null || Array.isArray(arg)) {
          throw new Error('tool `exec_command` expects a JSON object for arguments')
        }
        const execDef =
          options.toolHost?.getLocalTool?.('exec_command') ??
          ctx.tools.get('exec_command', exec.agent)
        if (execDef === undefined) {
          throw new Error('nested tool `exec_command` is unavailable')
        }
        const val = await execDef.execute(arg, subExec())
        return {
          chunk_id: val.chunkId,
          wall_time_seconds: val.wallSeconds,
          ...(val.exited ? { exit_code: val.exitCode ?? 0 } : {}),
          ...(val.sessionId !== null ? { session_id: val.sessionId } : {}),
          ...(val.originalTokenCount !== undefined
            ? { original_token_count: val.originalTokenCount }
            : {}),
          output: val.output,
        }
      },
      (abandoned) => {
        if (abandoned && typeof abandoned.session_id === 'number') {
          killUnifiedExecSession(exec.agent, abandoned.session_id)
        }
      },
    )

    toolsObj.write_stdin = guardCellAsync(async (arg) => {
      if (typeof arg !== 'object' || arg === null || Array.isArray(arg)) {
        throw new Error('tool `write_stdin` expects a JSON object for arguments')
      }
      const writeDef =
        options.toolHost?.getLocalTool?.('write_stdin') ?? ctx.tools.get('write_stdin', exec.agent)
      if (writeDef === undefined) {
        throw new Error('nested tool `write_stdin` is unavailable')
      }
      const val = await writeDef.execute(arg, subExec())
      return {
        chunk_id: val.chunkId,
        wall_time_seconds: val.wallSeconds,
        ...(val.exited ? { exit_code: val.exitCode ?? 0 } : {}),
        ...(val.sessionId !== null ? { session_id: val.sessionId } : {}),
        ...(val.originalTokenCount !== undefined
          ? { original_token_count: val.originalTokenCount }
          : {}),
        output: val.output,
      }
    })

    toolsObj.view_image = guardCellAsync(async (arg) => nestedViewImage(arg, exec, getSignal))

    toolsObj.clock__curr_time = guardCellAsync(async () => ({
      current_time: formatUtcCurrentTime(new Date()),
    }))

    // Defensive compatibility if a script invokes `tools.sleep({ duration_ms })` directly
    toolsObj.sleep = guardCellAsync(async (arg) => {
      if (typeof arg !== 'object' || arg === null || typeof arg.duration_ms !== 'number') {
        throw new Error('tool `sleep` expects `{ duration_ms: number }`')
      }
      const ms = Math.min(Math.max(1, Math.trunc(arg.duration_ms)), 43_200_000)
      const start = performance.now()
      const sig = getSignal()
      await new Promise((resolve, reject) => {
        if (sig.aborted) {
          reject(new Error('Sleep interrupted by abort'))
          return
        }
        const onAbort = () => {
          clearTimeout(t)
          reject(new Error('Sleep interrupted by abort'))
        }
        const t = setTimeout(() => {
          sig.removeEventListener('abort', onAbort)
          resolve()
        }, ms)
        sig.addEventListener('abort', onAbort, { once: true })
      })
      const elapsed = (performance.now() - start) / 1000
      return `Wall time: ${elapsed.toFixed(4)} seconds\n`
    })

    return Object.freeze(toolsObj)
  }

  const CELL_RESULT_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    properties: {
      status: { type: 'string', required: true },
      cellId: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
      blocks: {
        type: 'array',
        required: true,
        items: {
          oneOf: [
            {
              type: 'object',
              additionalProperties: false,
              properties: {
                type: { type: 'string', const: 'text', required: true },
                text: { type: 'string', required: true },
              },
            },
            {
              type: 'object',
              additionalProperties: false,
              properties: {
                type: { type: 'string', const: 'image', required: true },
                attachment: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    attachmentId: { type: 'string', required: true },
                    mediaType: { type: 'string', required: true },
                    bytes: { type: 'integer', required: true },
                    width: { type: 'integer', required: true },
                    height: { type: 'integer', required: true },
                    name: { type: 'string' },
                    originalDimensions: {
                      type: 'object',
                      additionalProperties: false,
                      properties: {
                        width: { type: 'integer', required: true },
                        height: { type: 'integer', required: true },
                      },
                    },
                  },
                },
              },
            },
          ],
        },
      },
    },
  }

  const registerTool = (def, predicate) => {
    if (options.toolHost?.register) {
      options.toolHost.register(def, predicate)
    } else if (predicate) {
      ctx.tools.register(def, { when: predicate })
    } else {
      ctx.tools.register(def)
    }
  }

  registerTool(
    defineTool({
      name: 'exec',
      description: VERBATIM_EXEC_DESCRIPTION,
      parameters: {
        code: {
          type: 'string',
          required: true,
          description:
            'Raw JavaScript source text to evaluate as an async module (optionally prefixed with `// @exec: {"yield_time_ms": 10000, "max_output_tokens": 1000}`).',
        },
      },
      output: {
        schema: CELL_RESULT_SCHEMA,
        render: (_args, value) =>
          value.blocks.map((b) =>
            b.type === 'text'
              ? { type: 'text', text: b.text }
              : {
                  type: 'image',
                  attachment: {
                    ...b.attachment,
                    attachmentId: AttachmentId(b.attachment.attachmentId),
                  },
                },
          ),
      },
      isConcurrencySafe: () => true,
      async execute(args, exec) {
        const { yieldTimeMs, maxOutputTokens, source } = parseExecSourceAndPragma(args.code)
        const state = stateFor(exec)
        if (state.cells.size >= MAX_ACTIVE_CELLS) {
          const oldestKey = state.cells.keys().next().value
          if (oldestKey !== undefined) {
            state.cells.get(oldestKey)?.terminate()
            state.cells.delete(oldestKey)
          }
        }
        const cellId = String(state.nextCellId++)
        const cellAbort = new AbortController()
        const cell = new CodeModeCell({
          cellId,
          source,
          sessionStore: state.store,
          createNestedTools: (getSignal, isRunning) => buildNestedTools(exec, getSignal, isRunning),
          onImageUrl: saveDataUrlAsAttachment,
          abortController: cellAbort,
        })

        cell.start()
        const slice = await cell.waitSlice(yieldTimeMs, exec.signal)
        if (slice.status === 'running') {
          state.cells.set(cellId, cell)
        } else {
          cell.clearAllTimers()
        }

        const renderedBlocks = await renderCodeModeSlice({
          slice,
          cellId,
          maxOutputTokens,
          onImageUrl: saveDataUrlAsAttachment,
        })

        return {
          status: slice.status,
          cellId: slice.status === 'running' ? cellId : null,
          blocks: renderedBlocks,
        }
      },
      presentCall(args) {
        const firstLine = (args.code ?? '').split('\n').find((l) => l.trim().length > 0) ?? 'exec'
        return {
          card: 'terminal',
          title: `exec: ${firstLine.slice(0, 80)}`,
        }
      },
      presentResult(_args, result) {
        if (result.isError) return undefined
        const text = result.content
          .filter((b) => b.type === 'text')
          .map((b) => b.text)
          .join('\n')
        return {
          card: 'terminal',
          title: 'exec output',
          output: text,
        }
      },
    }),
    options.when,
  )

  registerTool(
    defineTool({
      name: 'wait',
      description: VERBATIM_WAIT_DESCRIPTION,
      parameters: {
        cell_id: {
          type: 'string',
          required: true,
          description: 'Identifier of the running exec cell.',
        },
        max_tokens: {
          type: 'number',
          description: 'Output token budget for this wait call. Defaults to 10000 tokens.',
        },
        terminate: {
          type: 'boolean',
          description: 'True stops the running exec cell; false or omitted waits for output.',
        },
        yield_time_ms: {
          type: 'number',
          description: 'Wait before yielding more output. Defaults to 10000 ms.',
        },
      },
      output: {
        schema: CELL_RESULT_SCHEMA,
        render: (_args, value) =>
          value.blocks.map((b) =>
            b.type === 'text'
              ? { type: 'text', text: b.text }
              : {
                  type: 'image',
                  attachment: {
                    ...b.attachment,
                    attachmentId: AttachmentId(b.attachment.attachmentId),
                  },
                },
          ),
      },
      isConcurrencySafe: (args) => args.terminate !== true,
      async execute(args, exec) {
        const state = stateFor(exec)
        const cell = state.cells.get(String(args.cell_id))
        if (cell === undefined) {
          throw new Error(`wait: unknown or already finished cell_id ${JSON.stringify(args.cell_id)}`)
        }
        const maxTokens =
          typeof args.max_tokens === 'number' && Number.isFinite(args.max_tokens)
            ? Math.max(0, Math.trunc(args.max_tokens))
            : DEFAULT_MAX_OUTPUT_TOKENS

        if (args.terminate === true) {
          cell.terminate()
          const slice = await cell.waitSlice(0, exec.signal)
          state.cells.delete(String(args.cell_id))
          const renderedBlocks = await renderCodeModeSlice({
            slice,
            cellId: cell.cellId,
            maxOutputTokens: maxTokens,
            onImageUrl: saveDataUrlAsAttachment,
          })
          return {
            status: 'terminated',
            cellId: null,
            blocks: renderedBlocks,
          }
        }

        const yieldTimeMs =
          typeof args.yield_time_ms === 'number' && Number.isFinite(args.yield_time_ms)
            ? Math.min(Math.max(Math.trunc(args.yield_time_ms), MIN_CELL_YIELD_MS), MAX_CELL_YIELD_MS)
            : DEFAULT_WAIT_CELL_YIELD_MS

        const slice = await cell.waitSlice(yieldTimeMs, exec.signal)
        if (slice.status !== 'running') {
          state.cells.delete(String(args.cell_id))
        }
        const renderedBlocks = await renderCodeModeSlice({
          slice,
          cellId: cell.cellId,
          maxOutputTokens: maxTokens,
          onImageUrl: saveDataUrlAsAttachment,
        })
        return {
          status: slice.status,
          cellId: slice.status === 'running' ? cell.cellId : null,
          blocks: renderedBlocks,
        }
      },
      presentCall(args) {
        return {
          card: 'terminal',
          title: args.terminate ? `Terminate cell ${args.cell_id}` : `Wait cell ${args.cell_id}`,
        }
      },
    }),
    options.when,
  )
}
