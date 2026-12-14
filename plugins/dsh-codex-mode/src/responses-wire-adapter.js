import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { importDshPackage } from './dsh-deps.js'

/**
 * Exact byte-for-byte Lark grammar for `exec` freeform `type: "custom"` tool
 * captured from native `codex-cli 0.177.4` (`/v1/responses`).
 */
export const CODEX_EXEC_LARK_GRAMMAR =
  '\n' +
  'start: pragma_source | plain_source\n' +
  'pragma_source: PRAGMA_LINE NEWLINE SOURCE\n' +
  'plain_source: SOURCE\n' +
  '\n' +
  'PRAGMA_LINE: /[ \\t]*\\/\\/ @exec:[^\\r\\n]*/\n' +
  'NEWLINE: /\\r?\\n/\n' +
  'SOURCE: /[\\s\\S]+/\n'

/**
 * Shared process-wide registry mapping DSH attachment IDs (`sha256:<hex>`) to original
 * lossless image payloads (`{ dataUrl, mimeType, detail }`) registered by `view-image.js`
 * and `code-mode.js` (`image()`).
 */
export const WIRE_IMAGE_REGISTRY_SYM = Symbol.for('dsh.codexMode.wireImageRegistry')
const MAX_WIRE_IMAGE_REGISTRY_ENTRIES = 256

function getWireImageRegistry() {
  let registry = globalThis[WIRE_IMAGE_REGISTRY_SYM]
  if (!(registry instanceof Map)) {
    registry = new Map()
    globalThis[WIRE_IMAGE_REGISTRY_SYM] = registry
  }
  return registry
}

/**
 * Record the original lossless image bytes & requested detail for a DSH attachment ID
 * so the OpenAI Responses wire adapter can bypass DSH's lossy WebP transcoding and
 * hardcoded `detail: "auto"`.
 *
 * @param {string} attachmentId
 * @param {{ dataUrl?: string, base64?: string, mimeType?: string, detail?: string | null }} entry
 */
export function registerOriginalImageWirePayload(attachmentId, entry) {
  if (typeof attachmentId !== 'string' || attachmentId.length === 0 || !entry || typeof entry !== 'object') {
    return
  }
  const mimeType = typeof entry.mimeType === 'string' && entry.mimeType.length > 0 ? entry.mimeType : 'image/png'
  const dataUrl =
    typeof entry.dataUrl === 'string' && entry.dataUrl.startsWith('data:')
      ? entry.dataUrl
      : typeof entry.base64 === 'string' && entry.base64.length > 0
        ? `data:${mimeType};base64,${entry.base64}`
        : null
  if (!dataUrl) return

  const detail =
    typeof entry.detail === 'string' && entry.detail.trim().length > 0 ? entry.detail.trim() : null

  const registry = getWireImageRegistry()
  if (registry.has(attachmentId)) {
    registry.delete(attachmentId)
  } else if (registry.size >= MAX_WIRE_IMAGE_REGISTRY_ENTRIES) {
    const oldestKey = registry.keys().next().value
    if (oldestKey !== undefined) registry.delete(oldestKey)
  }
  registry.set(attachmentId, { dataUrl, mimeType, detail })
}

/**
 * @param {string} attachmentId
 * @returns {{ dataUrl: string, mimeType: string, detail: string | null } | undefined}
 */
export function getOriginalImageWirePayload(attachmentId) {
  if (typeof attachmentId !== 'string' || attachmentId.length === 0) return undefined
  return getWireImageRegistry().get(attachmentId)
}

export function clearOriginalImageWireRegistry() {
  getWireImageRegistry().clear()
}

// Namespace membership & ordering matching native `codex-cli 0.177.4`
const FUNCTIONS_NAMESPACE_ORDER = [
  'exec',
  'wait',
  'request_user_input_async',
  'send_message_to_user_async',
  'list_agent_models',
]
const CLOCK_NAMESPACE_TOOLS = new Set(['sleep', 'curr_time'])
const COLLABORATION_NAMESPACE_TOOLS = new Set([
  'followup_task',
  'interrupt_agent',
  'list_agents',
  'send_message',
  'spawn_agent',
  'wait_agent',
  'stop_agent',
])

// WorldState XML tags that native `codex-cli 0.177.4` sends with `role: "developer"` vs `role: "user"`.
const DEVELOPER_WORLD_STATE_TAGS = new Set([
  'permissions instructions',
  'skills_instructions',
  'collaboration_mode',
  'multi_agent_role',
  'multi_agent_mode',
  'tools',
])
const USER_WORLD_STATE_TAGS = new Set(['environment_context'])
const ALL_WORLD_STATE_TAGS = [...DEVELOPER_WORLD_STATE_TAGS, ...USER_WORLD_STATE_TAGS]

// Matches DSH's synthetic image attachment handle text injected by `dsh-llm-pi-ai`.
const DSH_IMAGE_HANDLE_LINE_RE =
  /(?:^|\n{1,2})Image "[^"\n]*" \((sha256:[0-9a-f]{64})\); request preview [^\n]*?Normalized copy \(read-only; may be resized or re-encoded\):[^\n]*/gim

// Matches DSH's stray built-in working-directory `<system-reminder>` block.
const STRAY_CWD_SYSTEM_REMINDER_RE =
  /^\s*<system-reminder>\s*The following information describes your current session:\s*Current working directory:\s*"[^"]*"\.\s*<\/system-reminder>\s*$/s

/**
 * Determine whether a fetch URL targets an OpenAI Responses API endpoint (`/responses`).
 * Non-Responses endpoints (`/chat/completions`, `/messages`, Gemini, etc.) return `false`.
 *
 * @param {string | URL | Request} input
 * @returns {boolean}
 */
export function isResponsesEndpointUrl(input) {
  try {
    const raw =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : typeof input?.url === 'string'
            ? input.url
            : ''
    if (!raw) return false
    const parsed = new URL(raw, 'http://localhost')
    const pathname = parsed.pathname.replace(/\/+$/, '')
    return pathname === '/responses' || pathname.endsWith('/responses')
  } catch {
    return false
  }
}

/**
 * Derive a deterministic, prompt-cache-stable ID (`at_<uuid-like>`) for `additional_tools`
 * or `ctco_<uuid-like>` for `custom_tool_call_output`.
 *
 * @param {string} prefix
 * @param {string} seed
 * @returns {string}
 */
function stablePrefixedId(prefix, seed) {
  const hex = createHash('sha256').update(`${prefix}:${seed}`).digest('hex')
  const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
  return `${prefix}_${uuid}`
}

/**
 * Convert a single Responses tool definition to native `codex-cli 0.177.4` wire format:
 * - `exec` -> `type: "custom"` with exact Lark grammar (`pragma_source | plain_source`)
 * - other function tools -> `type: "function"` with `strict: false` and `additionalProperties: false`
 *
 * @param {Record<string, any>} tool
 * @returns {Record<string, any>}
 */
export function convertCodexResponsesTool(tool) {
  if (!tool || typeof tool !== 'object') return tool
  if (tool.name === 'exec' && (tool.type === 'function' || tool.type === 'custom')) {
    return {
      type: 'custom',
      name: 'exec',
      description: tool.description ?? '',
      format: {
        type: 'grammar',
        syntax: 'lark',
        definition: CODEX_EXEC_LARK_GRAMMAR,
      },
    }
  }
  if (tool.type === 'function') {
    const parameters =
      tool.parameters && typeof tool.parameters === 'object'
        ? {
            ...tool.parameters,
            ...(tool.parameters.type === 'object' && tool.parameters.additionalProperties === undefined
              ? { additionalProperties: false }
              : {}),
          }
        : tool.parameters
    return {
      ...tool,
      ...(parameters !== undefined ? { parameters } : {}),
      strict: tool.strict ?? false,
    }
  }
  return tool
}

/**
 * Group Responses tools into native `codex-cli 0.177.4` `additional_tools` namespaces:
 * 1. `functions` (`description: ""`)
 * 2. `clock` (`description: "Tools for reading and waiting on time."`)
 * 3. `collaboration` (`description: "Tools for spawning and managing sub-agents."`)
 *
 * @param {Array<Record<string, any>>} tools
 * @param {{ sessionKey?: string, stableId?: string }} [options]
 */
export function buildCodexAdditionalToolsItem(tools, options = {}) {
  const functionsTools = []
  const clockTools = []
  const collaborationTools = []

  for (const rawTool of tools) {
    if (!rawTool || typeof rawTool !== 'object') continue
    const converted = convertCodexResponsesTool(rawTool)
    const toolName = converted.name
    if (CLOCK_NAMESPACE_TOOLS.has(toolName)) {
      clockTools.push(converted)
    } else if (COLLABORATION_NAMESPACE_TOOLS.has(toolName)) {
      collaborationTools.push(converted)
    } else {
      functionsTools.push(converted)
    }
  }

  functionsTools.sort((a, b) => {
    const ia = FUNCTIONS_NAMESPACE_ORDER.indexOf(a.name)
    const ib = FUNCTIONS_NAMESPACE_ORDER.indexOf(b.name)
    if (ia !== -1 && ib !== -1) return ia - ib
    if (ia !== -1) return -1
    if (ib !== -1) return 1
    return String(a.name).localeCompare(String(b.name))
  })
  clockTools.sort((a, b) => String(a.name).localeCompare(String(b.name)))
  collaborationTools.sort((a, b) => String(a.name).localeCompare(String(b.name)))

  const namespaces = []
  if (functionsTools.length > 0) {
    namespaces.push({
      type: 'namespace',
      name: 'functions',
      description: '',
      tools: functionsTools,
    })
  }
  if (clockTools.length > 0) {
    namespaces.push({
      type: 'namespace',
      name: 'clock',
      description: 'Tools for reading and waiting on time.',
      tools: clockTools,
    })
  }
  if (collaborationTools.length > 0) {
    namespaces.push({
      type: 'namespace',
      name: 'collaboration',
      description: 'Tools for spawning and managing sub-agents.',
      tools: collaborationTools,
    })
  }

  const id =
    options.stableId ??
    (options.sessionKey ? stablePrefixedId('at', options.sessionKey) : `at_${randomUUID()}`)

  return {
    type: 'additional_tools',
    id,
    role: 'developer',
    tools: namespaces,
  }
}

/**
 * Parse a `role: "user"` text payload that consists EXCLUSIVELY of top-level Codex WorldState
 * XML blocks (`<permissions instructions>`, `<skills_instructions>`, `<collaboration_mode>`,
 * `<multi_agent_role>`, `<multi_agent_mode>`, `<tools>`, `<environment_context>`).
 *
 * Returns `null` if ANY non-whitespace text exists outside recognized WorldState blocks
 * (ensuring normal user prompts that happen to mention XML tags are never altered).
 *
 * @param {string} text
 * @returns {Array<{ role: 'developer' | 'user', tag: string, text: string }> | null}
 */
export function splitCodexWorldStateBlocks(text) {
  if (typeof text !== 'string') return null
  const trimmed = text.trim()
  if (trimmed.length === 0 || !trimmed.startsWith('<')) return null

  const blocks = []
  let pos = 0
  const len = trimmed.length

  while (pos < len) {
    while (pos < len && /\s/.test(trimmed[pos])) pos++
    if (pos >= len) break
    if (trimmed[pos] !== '<') return null

    let matchedTag = null
    for (const tag of ALL_WORLD_STATE_TAGS) {
      const openToken = `<${tag}>`
      if (trimmed.startsWith(openToken, pos)) {
        matchedTag = tag
        break
      }
    }
    if (!matchedTag) return null

    const openToken = `<${matchedTag}>`
    const closeToken = `</${matchedTag}>`
    let depth = 1
    let scanPos = pos + openToken.length
    let endPos = -1
    while (scanPos < len) {
      const nextOpen = trimmed.indexOf(openToken, scanPos)
      const nextClose = trimmed.indexOf(closeToken, scanPos)
      if (nextClose === -1) return null
      if (nextOpen !== -1 && nextOpen < nextClose) {
        depth += 1
        scanPos = nextOpen + openToken.length
      } else {
        depth -= 1
        scanPos = nextClose + closeToken.length
        if (depth === 0) {
          endPos = scanPos
          break
        }
      }
    }
    if (endPos === -1) return null
    const blockText = trimmed.slice(pos, endPos)
    blocks.push({
      role: DEVELOPER_WORLD_STATE_TAGS.has(matchedTag) ? 'developer' : 'user',
      tag: matchedTag,
      text: blockText,
    })
    pos = endPos
  }

  return blocks.length > 0 ? blocks : null
}

/**
 * Extract plain text from a Responses `message` item if it contains only text parts.
 *
 * @param {Record<string, any>} item
 * @returns {string | null}
 */
function extractPlainMessageText(item) {
  if (typeof item.content === 'string') return item.content
  if (!Array.isArray(item.content) || item.content.length === 0) return null
  const texts = []
  for (const part of item.content) {
    if (!part || typeof part !== 'object') return null
    if (part.type !== 'input_text' || typeof part.text !== 'string') return null
    texts.push(part.text)
  }
  return texts.join('\n\n')
}

/**
 * Restore original lossless PNG bytes and requested `detail` on `input_image` parts
 * (bypassing DSH's lossy WebP transcoding and hardcoded `detail: "auto"`), and strip
 * DSH's synthetic `Image "..." (sha256:...) ... Normalized copy ...` boilerplate text
 * when a registered image is matched.
 *
 * @param {Array<Record<string, any>>} parts
 * @returns {Array<Record<string, any>>}
 */
export function restoreOriginalImagesInParts(parts) {
  if (!Array.isArray(parts) || parts.length === 0) return parts

  const registry = getWireImageRegistry()
  const hasAnyImage = parts.some((p) => p && typeof p === 'object' && p.type === 'input_image')
  if (!hasAnyImage || registry.size === 0) return parts

  // Collect sha256 attachment IDs referenced in DSH boilerplate text blocks in order.
  const referencedIds = []
  for (const part of parts) {
    if (part?.type === 'input_text' && typeof part.text === 'string') {
      for (const m of part.text.matchAll(new RegExp(DSH_IMAGE_HANDLE_LINE_RE.source, 'gim'))) {
        if (m[1]) referencedIds.push(m[1].toLowerCase())
      }
    }
  }

  const matchedIds = new Set()
  const consumedRefIndices = new Set()
  let refCursor = 0
  const advanceRefCursor = () => {
    while (refCursor < referencedIds.length && consumedRefIndices.has(refCursor)) {
      refCursor++
    }
  }
  const updatedParts = parts.map((part) => {
    if (!part || typeof part !== 'object' || part.type !== 'input_image') return part
    let entry
    let matchedId = null

    // 1. Try matching by sha256 of the data URL payload (works when attachmentId === sha256(webp))
    if (typeof part.image_url === 'string' && part.image_url.startsWith('data:')) {
      const commaIdx = part.image_url.indexOf(',')
      if (commaIdx !== -1 && part.image_url.slice(0, commaIdx).includes(';base64')) {
        try {
          const rawBuf = Buffer.from(part.image_url.slice(commaIdx + 1), 'base64')
          const digestId = `sha256:${createHash('sha256').update(rawBuf).digest('hex')}`
          const found = registry.get(digestId)
          if (found) {
            entry = found
            matchedId = digestId
            // Mark the matching reference slot consumed so later fallback images never reuse this entry
            for (let i = 0; i < referencedIds.length; i++) {
              if (!consumedRefIndices.has(i) && referencedIds[i] === digestId) {
                consumedRefIndices.add(i)
                break
              }
            }
            advanceRefCursor()
          }
        } catch {}
      }
    }

    // 2. Fallback to next unconsumed attachmentId extracted from preceding DSH Image handle text
    if (!entry) {
      advanceRefCursor()
      if (refCursor < referencedIds.length) {
        const idx = refCursor++
        consumedRefIndices.add(idx)
        const candidateId = referencedIds[idx]
        const found = registry.get(candidateId)
        if (found) {
          entry = found
          matchedId = candidateId
        }
      }
    }

    if (!entry) return part
    if (matchedId) matchedIds.add(matchedId)

    const nextImage = {
      type: 'input_image',
      image_url: entry.dataUrl,
    }
    if (typeof entry.detail === 'string' && entry.detail.length > 0) {
      nextImage.detail = entry.detail
    }
    return nextImage
  })

  if (matchedIds.size === 0) return updatedParts

  // Strip the synthetic DSH Image handle boilerplate lines for images we restored.
  const cleanedParts = []
  for (const part of updatedParts) {
    if (part?.type === 'input_text' && typeof part.text === 'string') {
      const cleaned = part.text.replace(
        new RegExp(DSH_IMAGE_HANDLE_LINE_RE.source, 'gim'),
        (full, sha) => (sha && matchedIds.has(sha.toLowerCase()) ? '' : full),
      )
      if (cleaned.length > 0) {
        cleanedParts.push({ ...part, text: cleaned })
      }
      continue
    }
    cleanedParts.push(part)
  }
  return cleanedParts
}

/**
 * Parse `exec` function-call arguments JSON into raw JavaScript source text.
 *
 * @param {unknown} rawArgs
 * @returns {string}
 */
function extractExecRawInput(rawArgs) {
  if (typeof rawArgs === 'string') {
    try {
      const parsed = JSON.parse(rawArgs)
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.code === 'string') return parsed.code
        if (typeof parsed.input === 'string') return parsed.input
      }
    } catch {
      return rawArgs
    }
    return rawArgs
  }
  if (rawArgs && typeof rawArgs === 'object') {
    if (typeof rawArgs.code === 'string') return rawArgs.code
    if (typeof rawArgs.input === 'string') return rawArgs.input
  }
  return ''
}

/**
 * Transform an OpenAI Responses `/v1/responses` JSON request body to 1:1 align with
 * native `codex-cli 0.177.4`:
 * 1. P0: Emit `exec` as `type: "custom"` (Lark grammar) & group tools into `additional_tools`
 *    namespaces (`functions` / `clock` / `collaboration`); replay `exec` history as
 *    `custom_tool_call` + `custom_tool_call_output`.
 * 2. P1: Emit `text: { verbosity: "low" }`, `reasoning: { effort, context: "all_turns" }`
 *    (removing stray `reasoning.summary: "auto"`), omit hard-coded `max_output_tokens`
 *    (unless explicitly configured), and set `parallel_tool_calls: false` & `tool_choice: "auto"`.
 * 3. P1: Serialize Codex WorldState developer context items (`<permissions instructions>`,
 *    `<collaboration_mode>`, `<multi_agent_role>`, `<multi_agent_mode>`, `<skills_instructions>`,
 *    `<tools>`) with `role: "developer"`, keeping `<environment_context>` as `role: "user"`,
 *    and drop any stray DSH working-directory `<system-reminder>`.
 * 4. P1: Restore lossless PNG `input_image` payloads & `detail` from `wireImageRegistry`.
 *
 * @param {Record<string, any>} body
 * @param {{
 *   sessionKey?: string,
 *   useAdditionalTools?: boolean,
 *   verbosity?: string,
 *   reasoningContext?: string,
 *   reasoningSummary?: string,
 *   preserveMaxOutputTokens?: boolean,
 *   maxOutputTokens?: number,
 * }} [options]
 * @returns {Record<string, any>}
 */
export function transformResponsesRequestBody(body, options = {}) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.input)) {
    return body
  }

  const next = { ...body }
  const sessionKey =
    options.sessionKey ??
    (typeof next.prompt_cache_key === 'string' && next.prompt_cache_key.length > 0
      ? next.prompt_cache_key
      : undefined)

  // 1. Transform `input` items
  const execCallIds = new Set()
  const transformedInput = []
  let hasAdditionalTools = false

  for (const item of next.input) {
    if (!item || typeof item !== 'object') {
      transformedInput.push(item)
      continue
    }

    if (item.type === 'additional_tools') {
      hasAdditionalTools = true
      transformedInput.push(item)
      continue
    }

    // Normalize base `role: "developer"` string message to native `{ type: "message", role: "developer", content: [{ type: "input_text", text }] }`
    if (item.role === 'developer' && typeof item.content === 'string') {
      transformedInput.push({
        type: 'message',
        role: 'developer',
        content: [{ type: 'input_text', text: item.content }],
      })
      continue
    }

    // Check `role: "user"` messages for Codex WorldState blocks or stray DSH `<system-reminder>`
    if (item.role === 'user') {
      const plainText = extractPlainMessageText(item)
      if (plainText !== null) {
        if (STRAY_CWD_SYSTEM_REMINDER_RE.test(plainText)) {
          continue
        }
        const worldBlocks = splitCodexWorldStateBlocks(plainText)
        if (worldBlocks) {
          for (const wb of worldBlocks) {
            transformedInput.push({
              type: 'message',
              role: wb.role,
              content: [{ type: 'input_text', text: wb.text }],
            })
          }
          continue
        }
      }
      if (Array.isArray(item.content)) {
        transformedInput.push({
          ...item,
          content: restoreOriginalImagesInParts(item.content),
        })
        continue
      }
      transformedInput.push(item)
      continue
    }

    // Convert replayed `exec` `function_call` -> `custom_tool_call`
    if (item.type === 'function_call' && item.name === 'exec') {
      if (typeof item.call_id === 'string') {
        execCallIds.add(item.call_id)
      }
      const customCall = {
        type: 'custom_tool_call',
        status: item.status ?? 'completed',
        call_id: item.call_id,
        name: 'exec',
        input: extractExecRawInput(item.arguments),
      }
      if (typeof item.id === 'string' && item.id.startsWith('ctc_')) {
        customCall.id = item.id
      }
      transformedInput.push(customCall)
      continue
    }

    if (item.type === 'custom_tool_call' && item.name === 'exec' && typeof item.call_id === 'string') {
      execCallIds.add(item.call_id)
      transformedInput.push(item)
      continue
    }

    // Convert replayed `exec` `function_call_output` -> `custom_tool_call_output`
    if (item.type === 'function_call_output' && execCallIds.has(item.call_id)) {
      const rawOutput = item.output
      const outputParts = Array.isArray(rawOutput)
        ? restoreOriginalImagesInParts(rawOutput)
        : [{ type: 'input_text', text: typeof rawOutput === 'string' ? rawOutput : String(rawOutput ?? '') }]
      transformedInput.push({
        type: 'custom_tool_call_output',
        id:
          typeof item.id === 'string' && item.id.startsWith('ctco_')
            ? item.id
            : stablePrefixedId('ctco', String(item.call_id)),
        call_id: item.call_id,
        output: outputParts,
      })
      continue
    }

    // Restore lossless PNGs in non-exec `function_call_output` (e.g. Direct mode `view_image`)
    if (
      (item.type === 'function_call_output' || item.type === 'custom_tool_call_output') &&
      Array.isArray(item.output)
    ) {
      transformedInput.push({
        ...item,
        output: restoreOriginalImagesInParts(item.output),
      })
      continue
    }

    transformedInput.push(item)
  }

  // 2. Transform `tools` -> `additional_tools` namespaces at `input[0]` (or in-place `custom` if disabled)
  const useAdditionalTools = options.useAdditionalTools ?? true
  const hasTools = Array.isArray(next.tools) && next.tools.length > 0
  if (hasTools) {
    if (useAdditionalTools && !hasAdditionalTools) {
      const additionalToolsItem = buildCodexAdditionalToolsItem(next.tools, { sessionKey })
      transformedInput.unshift(additionalToolsItem)
      delete next.tools
      hasAdditionalTools = true
    } else {
      next.tools = next.tools.map(convertCodexResponsesTool)
    }
  }
  next.input = transformedInput

  // 3. Top-level Responses API parameters matching native `codex-cli 0.177.4`
  const verbosity = options.verbosity ?? 'low'
  if (verbosity) {
    next.text = {
      ...(next.text && typeof next.text === 'object' ? next.text : {}),
      verbosity: next.text?.verbosity ?? verbosity,
    }
  }

  if (next.reasoning && typeof next.reasoning === 'object') {
    const reasoning = { ...next.reasoning }
    const hasActiveEffort =
      typeof reasoning.effort === 'string' &&
      reasoning.effort.length > 0 &&
      reasoning.effort !== 'none'
    if (hasActiveEffort) {
      if (options.reasoningSummary !== undefined) {
        reasoning.summary = options.reasoningSummary
      } else if (reasoning.summary === 'auto') {
        delete reasoning.summary
      }
      const reasoningContext = options.reasoningContext ?? 'all_turns'
      if (reasoningContext && reasoning.context === undefined) {
        reasoning.context = reasoningContext
      }
    }
    next.reasoning = reasoning
  }

  if (typeof options.maxOutputTokens === 'number' && options.maxOutputTokens > 0) {
    next.max_output_tokens = options.maxOutputTokens
  } else if (options.preserveMaxOutputTokens !== true) {
    delete next.max_output_tokens
  }

  if (next.parallel_tool_calls === undefined) {
    next.parallel_tool_calls = false
  }
  if (next.tool_choice === undefined && (hasTools || hasAdditionalTools)) {
    next.tool_choice = 'auto'
  }

  return next
}

/**
 * Normalize DSH `llm/stream` chunks produced by `@earendil-works/pi-ai` when parsing
 * OpenAI Responses `custom_tool_call` SSE events for `exec`.
 *
 * Because `dsh-llm-pi-ai` withholds `supportsOpenAIGrammarTools`, `pi-ai` parses
 * `custom_tool_call` into `{ input: "<js source>" }`. This wrapper transparently rewrites
 * `{"input":"` -> `{"code":"` on `exec` `tool-call-delta` and `block-end` chunks so DSH's
 * tool validator, session log, and `exec.execute({ code })` see standard `{"code": "..."}`.
 *
 * @param {AsyncIterable<any>} source
 * @param {{ runInContext?: <T>(fn: () => T) => T, onFinish?: () => void }} [hooks]
 * @returns {AsyncIterable<any>}
 */
export async function* wrapExecCustomToolCallChunks(source, hooks = {}) {
  const runInContext = hooks.runInContext ?? ((fn) => fn())
  const iterator = runInContext(() => source[Symbol.asyncIterator]())
  /** @type {Map<number, { name: string, sawDelta: boolean, rewrotePrefix: boolean }>} */
  const toolSlots = new Map()
  let finished = false

  try {
    while (true) {
      const step = await runInContext(() => iterator.next())
      if (step.done) {
        finished = true
        return
      }
      const chunk = step.value
      if (!chunk || typeof chunk !== 'object') {
        yield chunk
        continue
      }

      if (chunk.type === 'tool-call-delta' && typeof chunk.index === 'number') {
        let slot = toolSlots.get(chunk.index)
        if (!slot) {
          slot = {
            name: typeof chunk.name === 'string' ? chunk.name : '',
            sawDelta: false,
            rewrotePrefix: false,
          }
          toolSlots.set(chunk.index, slot)
        } else if (typeof chunk.name === 'string' && chunk.name.length > 0 && !slot.name) {
          slot.name = chunk.name
        }

        if (slot.name === 'exec' && !slot.rewrotePrefix && typeof chunk.argumentsDelta === 'string') {
          const delta = chunk.argumentsDelta
          if (!slot.sawDelta && delta.startsWith('{"input":"')) {
            slot.sawDelta = true
            slot.rewrotePrefix = true
            yield {
              ...chunk,
              argumentsDelta: `{"code":"${delta.slice('{"input":"'.length)}`,
            }
            continue
          }
          slot.sawDelta = true
        }
        yield chunk
        continue
      }

      if (
        chunk.type === 'block-end' &&
        chunk.block?.type === 'tool-call' &&
        chunk.block?.name === 'exec' &&
        typeof chunk.block?.arguments === 'string'
      ) {
        toolSlots.delete(chunk.index)
        let rewrittenArgs = chunk.block.arguments
        try {
          const parsed = JSON.parse(chunk.block.arguments)
          if (
            parsed &&
            typeof parsed === 'object' &&
            !Array.isArray(parsed) &&
            typeof parsed.input === 'string' &&
            parsed.code === undefined
          ) {
            rewrittenArgs = JSON.stringify({ code: parsed.input })
          }
        } catch {}
        if (rewrittenArgs !== chunk.block.arguments) {
          yield {
            ...chunk,
            block: {
              ...chunk.block,
              arguments: rewrittenArgs,
            },
          }
          continue
        }
      }

      yield chunk
    }
  } finally {
    hooks.onFinish?.(finished)
    if (!finished && typeof iterator.return === 'function') {
      try {
        await runInContext(() => iterator.return(undefined))
      } catch {}
    }
  }
}

// ============================================================================
// Scoped AsyncLocalStorage + reference-counted `globalThis.fetch` hook
// ============================================================================

const FETCH_HOOK_SYM = Symbol.for('dsh.codexMode.responsesWireFetchHook')

function getFetchHookState() {
  let state = globalThis[FETCH_HOOK_SYM]
  if (!state) {
    state = {
      als: new AsyncLocalStorage(),
      refCount: 0,
      originalFetch: null,
      wrappedFetch: null,
    }
    globalThis[FETCH_HOOK_SYM] = state
  }
  return state
}

function decodeBodyToString(body) {
  if (typeof body === 'string') return body
  if (body instanceof Uint8Array || Buffer.isBuffer(body)) {
    return Buffer.from(body).toString('utf8')
  }
  if (body instanceof ArrayBuffer) {
    return Buffer.from(body).toString('utf8')
  }
  return null
}

function retainGlobalFetchHook() {
  const state = getFetchHookState()
  if (state.refCount === 0 && typeof globalThis.fetch === 'function') {
    const originalFetch = globalThis.fetch
    const wrappedFetch = async function codexResponsesWireFetch(input, init) {
      const store = state.als.getStore()
      if (!store) {
        return originalFetch.call(this, input, init)
      }

      const method = String(init?.method ?? input?.method ?? 'GET').toUpperCase()
      if (method !== 'POST' || !isResponsesEndpointUrl(input)) {
        return originalFetch.call(this, input, init)
      }

      let nextInit = init ? { ...init } : {}
      const rawBody = decodeBodyToString(nextInit.body)
      if (rawBody !== null) {
        try {
          const parsed = JSON.parse(rawBody)
          if (parsed && typeof parsed === 'object' && Array.isArray(parsed.input)) {
            const transformed = transformResponsesRequestBody(parsed, store.options)
            nextInit.body = JSON.stringify(transformed)
            // Drop stale content-length if present so undici recomputes it for the new body
            if (nextInit.headers) {
              if (nextInit.headers instanceof Headers) {
                nextInit.headers = new Headers(nextInit.headers)
                nextInit.headers.delete('content-length')
              } else if (Array.isArray(nextInit.headers)) {
                nextInit.headers = nextInit.headers.filter(
                  ([k]) => String(k).toLowerCase() !== 'content-length',
                )
              } else if (typeof nextInit.headers === 'object') {
                const cloned = {}
                for (const [k, v] of Object.entries(nextInit.headers)) {
                  if (k.toLowerCase() !== 'content-length') cloned[k] = v
                }
                nextInit.headers = cloned
              }
            }
          }
        } catch {
          // Leave non-JSON bodies untouched
        }
      }

      // P2: Tie the underlying HTTP fetch stream to an explicit AbortController that
      // immediately cancels both the request and any open response body on abort/SIGTERM.
      const streamController = new AbortController()
      const entry = { controller: streamController, response: null }
      store.activeEntries.add(entry)
      store.instanceEntries.add(entry)

      const signals = [streamController.signal]
      if (nextInit.signal) signals.push(nextInit.signal)
      if (store.requestSignal) signals.push(store.requestSignal)
      const combinedSignal = signals.length === 1 ? signals[0] : AbortSignal.any(signals)
      nextInit.signal = combinedSignal

      const onCombinedAbort = () => {
        try {
          entry.response?.body?.cancel?.().catch(() => {})
        } catch {}
      }
      if (combinedSignal.aborted) {
        onCombinedAbort()
      } else {
        combinedSignal.addEventListener('abort', onCombinedAbort, { once: true })
      }

      try {
        const response = await originalFetch.call(this, input, nextInit)
        entry.response = response
        if (combinedSignal.aborted) {
          try {
            response.body?.cancel?.().catch(() => {})
          } catch {}
        }
        return response
      } catch (err) {
        combinedSignal.removeEventListener('abort', onCombinedAbort)
        store.activeEntries.delete(entry)
        store.instanceEntries.delete(entry)
        throw err
      }
    }

    state.originalFetch = originalFetch
    state.wrappedFetch = wrappedFetch
    globalThis.fetch = wrappedFetch
  }
  state.refCount += 1

  let released = false
  return () => {
    if (released) return
    released = true
    state.refCount = Math.max(0, state.refCount - 1)
    if (state.refCount === 0 && state.originalFetch) {
      if (globalThis.fetch === state.wrappedFetch) {
        globalThis.fetch = state.originalFetch
      }
      state.originalFetch = null
      state.wrappedFetch = null
    }
  }
}

function abortActiveEntries(entries, reason) {
  for (const entry of Array.from(entries)) {
    entries.delete(entry)
    try {
      if (!entry.controller.signal.aborted) {
        entry.controller.abort(reason)
      }
    } catch {}
    try {
      entry.response?.body?.cancel?.().catch(() => {})
    } catch {}
  }
}

/**
 * Install the scoped Codex Responses wire adapter on `ctx`.
 *
 * Strictly isolated to `dsh-codex-mode` requests:
 * - In Web preset mode (`scopeOf(ctx) !== undefined`), only intercepts `llm/stream` calls
 *   belonging to sessions owned by this preset scope (zero impact on `standard`, `creator`,
 *   `agy`, or other presets).
 * - In Headless mode (`scopeOf(ctx) === undefined`), intercepts primary `codex-mode`
 *   OpenAI Responses calls and immediately aborts in-flight HTTP SSE streams on
 *   `AbortSignal`, `SIGTERM`, `SIGINT`, `SIGHUP`, or `stdout` `EPIPE`.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Record<string, any>} [config]
 */
export async function installCodexResponsesWireAdapter(ctx, config = {}) {
  const { scopeOf } = await importDshPackage('@deepseek-ai/dsh-scope', ctx).catch(() => ({ scopeOf: () => undefined }))
  const myScope = scopeOf(ctx)
  const isScoped = myScope !== undefined

  const ownedSessionIds = new Set()
  const instanceEntries = new Set()

  if (isScoped) {
    ctx.on('agent/created', ({ agent }) => {
      if (agent?.session?.id !== undefined) {
        ownedSessionIds.add(String(agent.session.id))
      }
    })
    ctx.on('agent/disposed', ({ agent }) => {
      if (agent?.session?.id !== undefined) {
        ownedSessionIds.delete(String(agent.session.id))
      }
    })
  }

  const isOwnedCodexRequest = (request) => {
    if (!request || typeof request !== 'object') return false
    // Never rewrite auxiliary calls like session-title or compaction summarizers
    if (request.purpose !== undefined) return false
    if (!isScoped) return true
    if (request.sessionId !== undefined && ownedSessionIds.has(String(request.sessionId))) {
      return true
    }
    const liveAgent =
      request.sessionId !== undefined ? ctx.get('agents')?.get?.(request.sessionId) : undefined
    if (liveAgent && scopeOf(liveAgent) === myScope) {
      ownedSessionIds.add(String(request.sessionId))
      return true
    }
    return false
  }

  const state = getFetchHookState()
  const releaseFetchHook = retainGlobalFetchHook()

  const wireOptionsBase = {
    useAdditionalTools: config.useAdditionalTools ?? true,
    verbosity: config.verbosity ?? 'low',
    reasoningContext: config.reasoningContext ?? 'all_turns',
    ...(config.reasoningSummary !== undefined ? { reasoningSummary: config.reasoningSummary } : {}),
    preserveMaxOutputTokens: config.preserveMaxOutputTokens ?? false,
    ...(typeof config.maxOutputTokens === 'number' ? { maxOutputTokens: config.maxOutputTokens } : {}),
  }

  ctx.on(
    'llm/stream',
    (request, next) => {
      if (!isOwnedCodexRequest(request)) {
        return next()
      }

      const activeEntries = new Set()
      const store = {
        options: {
          ...wireOptionsBase,
          ...(request.sessionId !== undefined ? { sessionKey: String(request.sessionId) } : {}),
        },
        requestSignal: request.signal,
        activeEntries,
        instanceEntries,
      }

      const onRequestAbort = () => {
        abortActiveEntries(activeEntries, request.signal?.reason ?? new Error('LLM stream aborted'))
      }
      if (request.signal) {
        if (request.signal.aborted) {
          onRequestAbort()
        } else {
          request.signal.addEventListener('abort', onRequestAbort, { once: true })
        }
      }

      const runInContext = (fn) => state.als.run(store, fn)
      const underlying = runInContext(() => next())
      if (!underlying || typeof underlying[Symbol.asyncIterator] !== 'function') {
        if (request.signal) request.signal.removeEventListener('abort', onRequestAbort)
        return underlying
      }

      return wrapExecCustomToolCallChunks(underlying, {
        runInContext,
        onFinish: (streamFinished) => {
          if (request.signal) {
            request.signal.removeEventListener('abort', onRequestAbort)
          }
          for (const e of Array.from(activeEntries)) {
            instanceEntries.delete(e)
          }
          if (!streamFinished) {
            abortActiveEntries(activeEntries, new Error('LLM stream aborted before completion'))
          } else {
            activeEntries.clear()
          }
        },
      })
    },
    { global: true },
  )

  // P2: In headless mode, immediately abort all in-flight HTTP SSE streams on process termination signals
  const signalCleanupFns = []
  if (!isScoped) {
    const abortOnSignal = (sig) => {
      abortActiveEntries(instanceEntries, new Error(`Process received ${sig}`))
    }
    for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
      const handler = () => {
        abortOnSignal(sig)
        // If we are the sole listener for this signal, restore default termination
        // right after aborting in-flight HTTP streams so the process never hangs.
        if (process.listenerCount(sig) <= 1) {
          process.off(sig, handler)
          setTimeout(() => {
            try {
              process.kill(process.pid, sig)
            } catch {
              process.exit(sig === 'SIGINT' ? 130 : sig === 'SIGHUP' ? 129 : 143)
            }
          }, 25).unref()
        }
      }
      process.on(sig, handler)
      signalCleanupFns.push(() => process.off(sig, handler))
    }
    const onStdoutError = (err) => {
      if (err?.code === 'EPIPE') {
        abortOnSignal('SIGPIPE/EPIPE')
      }
    }
    if (process.stdout && typeof process.stdout.on === 'function') {
      process.stdout.on('error', onStdoutError)
      signalCleanupFns.push(() => process.stdout.off('error', onStdoutError))
    }
  }

  ctx.effect(() => () => {
    abortActiveEntries(instanceEntries, new Error('codex-mode responses wire adapter disposed'))
    for (const cleanup of signalCleanupFns) {
      try {
        cleanup()
      } catch {}
    }
    releaseFetchHook()
  }, 'codex-mode.responsesWireAdapter()')
}
