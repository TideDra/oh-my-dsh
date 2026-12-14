import { runInNewContext } from 'node:vm'
import { basename, extname } from 'node:path'
import { Buffer } from 'node:buffer'
import { importDshPackage } from './dsh-deps.js'
import { DEFAULT_MAX_OUTPUT_TOKENS, truncateMiddleByTokens } from './truncation.js'
import { VERBATIM_CODEX_ADDITIONAL_TOOLS } from './prompts.js'
import { killUnifiedExecSession } from './unified-exec.js'
import { registerWireImagePayload } from './view-image.js'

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
export const ToolCatalogFormat = Object.freeze({
  Legacy: 'legacy',
  Structured: 'structured',
})

export const MAX_MIXED_MODE_DECLARATION_BYTES = 64_000
export const OMITTED_EXEC_TOOLS_GUIDANCE =
  'Check `ALL_TOOLS` for the signatures and instructions of exec-only tools omitted here.'
export const DEFERRED_NESTED_TOOLS_GUIDANCE = [
  'Some deferred nested tools may be omitted from this description. They are still available on the global `tools` object and listed in `ALL_TOOLS`.',
  'To find one, filter `ALL_TOOLS` by `name` and `description`.',
  '',
  'Tool availability can change between calls.',
].join('\n')
export const TOOL_SEARCH_GUIDANCE =
  'Use `await tools.tool_search({query: "...", limit: 8})` for BM25-ranked discovery of deferred tools (up to `limit` matches; 8 by default). It returns `{tools: [{name, description}]}` with callable names and full TypeScript declarations. Print results with `text()` and inspect unfamiliar declarations before calling `tools[result.name](arguments)` in a later execution.'
const LEGACY_IMAGE_HELPER_DESCRIPTION =
  '`image(imageUrlOrItem: string | { image_url: string; detail?: "auto" | "low" | "high" | "original" | null } | ImageContent, detail?: "auto" | "low" | "high" | "original" | null)`: Appends an image item. `image_url` should be a base64-encoded `data:` URL. To forward an MCP tool image, pass an individual `ImageContent` block from `result.content`, for example `image(result.content[0])`. MCP image blocks may request detail with `_meta: { "codex/imageDetail": "original" }`. When provided, the second `detail` argument overrides any detail embedded in the first argument.'
const UNIFIED_IMAGE_HELPER_DESCRIPTION =
  '`image(imageUrlOrItem: string | { image_url: string } | ImageContent)`: Appends an image item. `image_url` should be a base64-encoded `data:` URL. To forward an MCP tool image, pass an individual `ImageContent` block from `result.content`, for example `image(result.content[0])`.'
const EXEC_DESCRIPTION_INTRO = [
  'Run JavaScript code to orchestrate/compose tool calls',
  '- Evaluates the provided JavaScript code in a fresh V8 isolate as an async module.',
  '- All nested tools are available on the global `tools` object, for example `await tools.exec_command(...)`. Tool names are exposed as normalized JavaScript identifiers, for example `await tools.mcp__ologs__get_profile(...)`.',
].join('\n')
export const LEGACY_NESTED_TOOL_TYPES = `- Nested tool methods take either a string or an object as their input argument.
- Nested tools return either an object or a string, based on the description.`
export const SIGNATURE_NESTED_TOOL_TYPES =
  '- Nested tools take a string or an object. Each tool’s signature shows its argument and return types.'
const EXEC_DESCRIPTION_BODY_TEMPLATE = [
  '- Runs raw JavaScript -- no Node, no file system, no network access, no console.',
  '- Accepts raw JavaScript source text, not JSON, quoted strings, or markdown code fences.',
  '- You may optionally start the tool input with a first-line pragma like `// @exec: {"yield_time_ms": 10000, "max_output_tokens": 1000}`.',
  '- `yield_time_ms` asks `exec` to yield early if the script is still running. Defaults to {{ default_exec_yield_time_ms }} ms.',
  '- `max_output_tokens` sets the token budget for direct `exec` results. Defaults to 10000 tokens.',
  "- When the JS code is fully evaluated, the isolate's lifetime ends and unawaited promises are silently discarded.",
].join('\n')
const EXEC_HELPERS_TEMPLATE = [
  '- Global helpers:',
  '- `exit()`: Immediately ends the current script successfully (like an early return from the top level).',
  '- `text(value: string | number | boolean | undefined | null)`: Appends a text item. Non-string values are stringified with `JSON.stringify(...)` when possible.',
  '- {{ image_helper }}',
  '- `audio(audioUrlOrItem: string | { audio_url: string } | AudioContent)`: Appends an audio item. `audio_url` should be a base64-encoded `data:` URL. To forward an MCP tool audio block, pass an individual `AudioContent` block from `result.content`, for example `audio(result.content[0])`.',
  '- `generatedImage(result: { image_url: string; output_hint?: string })`: Appends an image-generation result and its optional output hint. HTTP(S) URLs are not supported.',
  '- `store(key: string, value: any)`: stores a serializable value under a string key for later `exec` calls in the same session.',
  '- `load(key: string)`: returns the stored value for a string key, or `undefined` if it is missing.',
  '- `notify(value: string | number | boolean | undefined | null)`: immediately injects an extra `custom_tool_call_output` for the current `exec` call. Values are stringified like `text(...)`.',
  '- `setTimeout(callback: () => void, delayMs?: number)`: schedules a callback to run later and returns a timeout id. Pending timeouts do not keep `exec` alive by themselves; await an explicit promise if you need to wait for one.',
  '- `clearTimeout(timeoutId?: number)`: cancels a timeout created by `setTimeout`.',
].join('\n')
export const LEGACY_ALL_TOOLS =
  '- `ALL_TOOLS`: metadata for the enabled nested tools as `{ name, description }` entries.'
export const SIGNATURE_ALL_TOOLS =
  '- `ALL_TOOLS`: metadata for the enabled nested tools as `{ name, description, signature }` entries.'
const EXEC_YIELD_CONTROL_GUIDANCE =
  '- `yield_control()`: yields the accumulated output to the model immediately while the script keeps running.'
const MCP_TYPESCRIPT_PREAMBLE = `type Role = "user" | "assistant";
type MetaObject = Record<string, unknown>;
type Annotations = {
  audience?: Role[];
  priority?: number;
  lastModified?: string;
};
type Icon = {
  src: string;
  mimeType?: string;
  sizes?: string[];
  theme?: "light" | "dark";
};
type TextResourceContents = {
  uri: string;
  mimeType?: string;
  _meta?: MetaObject;
  text: string;
};
type BlobResourceContents = {
  uri: string;
  mimeType?: string;
  _meta?: MetaObject;
  blob: string;
};
type TextContent = {
  type: "text";
  text: string;
  annotations?: Annotations;
  _meta?: MetaObject;
};
type ImageContent = {
  type: "image";
  data: string;
  mimeType: string;
  annotations?: Annotations;
  _meta?: MetaObject;
};
type AudioContent = {
  type: "audio";
  data: string;
  mimeType: string;
  annotations?: Annotations;
  _meta?: MetaObject;
};
type ResourceLink = {
  icons?: Icon[];
  name: string;
  title?: string;
  uri: string;
  description?: string;
  mimeType?: string;
  annotations?: Annotations;
  size?: number;
  _meta?: MetaObject;
  type: "resource_link";
};
type EmbeddedResource = {
  type: "resource";
  resource: TextResourceContents | BlobResourceContents;
  annotations?: Annotations;
  _meta?: MetaObject;
};
type ContentBlock =
  | TextContent
  | ImageContent
  | AudioContent
  | ResourceLink
  | EmbeddedResource;
type CallToolResult<TStructured = { [key: string]: unknown }> = {
  _meta?: MetaObject;
  content: ContentBlock[];
  isError?: boolean;
  structuredContent?: TStructured;
  [key: string]: unknown;
};`

/**
 * Normalize a tool key into a valid JavaScript identifier matching
 * `codex-rs/code-mode-protocol/src/description.rs:normalize_code_mode_identifier`.
 *
 * @param {string} toolKey
 */
export function normalizeCodeModeIdentifier(toolKey) {
  let identifier = ''
  for (let i = 0; i < toolKey.length; i++) {
    const ch = toolKey[i]
    const isValid = i === 0 ? /^[A-Za-z_$]$/u.test(ch) : /^[A-Za-z0-9_$]$/u.test(ch)
    identifier += isValid ? ch : '_'
  }
  return identifier.length === 0 ? '_' : identifier
}

function extractHelperSignature(helper) {
  if (!helper.startsWith('`')) return null
  const idx = helper.indexOf('`:')
  if (idx === -1) return null
  return helper.slice(1, idx)
}

function renderToolHeading(globalName, rawName) {
  return globalName === rawName
    ? '### `' + globalName + '`'
    : '### `' + globalName + '` (`' + rawName + '`)'
}

export function renderCodeModeSignature(definition) {
  if (typeof definition.signature === 'string' && definition.signature.length > 0) {
    return definition.signature
  }
  const globalName = normalizeCodeModeIdentifier(definition.name)
  const inputName = definition.kind === 'freeform' ? 'input' : 'args'
  const inputType =
    definition.kind === 'freeform'
      ? 'string'
      : typeof definition.inputType === 'string'
        ? definition.inputType
        : 'unknown'
  const outputType = typeof definition.outputType === 'string' ? definition.outputType : 'unknown'
  return globalName + '(' + inputName + ': ' + inputType + '): Promise<' + outputType + '>;'
}

function renderDescriptionWithSignature(description, signature) {
  return (
    description +
    '\n\nexec tool declaration:\n```ts\ndeclare const tools: { ' +
    signature +
    ' };\n```'
  )
}

/**
 * Build the `exec` tool description and stable `ExecDefinitions` matching
 * `codex-rs/code-mode-protocol/src/description.rs:build_exec_tool_description_and_definitions`
 * (`rust-v0.177.4`).
 */
export function buildExecToolDescriptionAndDefinitions({
  enabledTools = [],
  deferredTools = [],
  namespaceDescriptions = {},
  defaultExecYieldTimeMs = DEFAULT_EXEC_CELL_YIELD_MS,
  codeModeOnly = true,
  imageDetailVisibility = 'visible',
  deferredToolDiscovery = 'catalog',
  incrementalExecEnabled = false,
  catalogFormat = ToolCatalogFormat.Legacy,
  messages = null,
} = {}) {
  void deferredTools
  const sections = []
  const imageHelper =
    imageDetailVisibility === 'hidden'
      ? UNIFIED_IMAGE_HELPER_DESCRIPTION
      : LEGACY_IMAGE_HELPER_DESCRIPTION
  const [nestedToolTypes, allTools] =
    catalogFormat === ToolCatalogFormat.Structured
      ? [SIGNATURE_NESTED_TOOL_TYPES, SIGNATURE_ALL_TOOLS]
      : [LEGACY_NESTED_TOOL_TYPES, LEGACY_ALL_TOOLS]
  const yieldTime = String(defaultExecYieldTimeMs)
  const render = (template) =>
    template
      .replaceAll('{{ default_exec_yield_time_ms }}', yieldTime)
      .replaceAll('{{ image_helper }}', imageHelper)

  const definitions = {
    entries: [],
    helperSignatures: '',
  }

  const descriptionOverride = messages?.exec?.description
  if (typeof descriptionOverride === 'string') {
    const rendered = render(descriptionOverride)
    if (rendered.length > 0) sections.push(rendered)
    if (catalogFormat === ToolCatalogFormat.Structured) {
      sections.push(allTools)
    }
    if (incrementalExecEnabled && descriptionOverride.includes('{{ image_helper }}')) {
      definitions.helperSignatures = extractHelperSignature(imageHelper) ?? ''
    }
  } else {
    const body = render(EXEC_DESCRIPTION_BODY_TEMPLATE)
    sections.push(EXEC_DESCRIPTION_INTRO + '\n' + nestedToolTypes + '\n' + body)
    const helpers = render(EXEC_HELPERS_TEMPLATE) + '\n' + allTools + '\n' + EXEC_YIELD_CONTROL_GUIDANCE
    if (incrementalExecEnabled) {
      definitions.helperSignatures = helpers
        .split('\n')
        .map((line) => (line.startsWith('- ') ? extractHelperSignature(line.slice(2)) : null))
        .filter((sig) => sig !== null)
        .join('\n')
    }
    sections.push(helpers)
  }

  if (incrementalExecEnabled && catalogFormat === ToolCatalogFormat.Structured) {
    if (definitions.helperSignatures.length > 0) {
      definitions.helperSignatures += '\n'
    }
    definitions.helperSignatures += 'ALL_TOOLS:signature'
  }

  const defaultGuidance =
    deferredToolDiscovery === 'ranked_search' && !codeModeOnly
      ? DEFERRED_NESTED_TOOLS_GUIDANCE + '\n\n' + TOOL_SEARCH_GUIDANCE
      : DEFERRED_NESTED_TOOLS_GUIDANCE
  const guidance =
    typeof messages?.deferredNestedToolsGuidance === 'string'
      ? messages.deferredNestedToolsGuidance
      : defaultGuidance
  if (guidance.length > 0) {
    sections.push(guidance)
  }

  if (!codeModeOnly && enabledTools.length === 0) {
    return { description: sections.join('\n\n'), definitions }
  }

  const preamble =
    typeof messages?.mcpTypescriptPreamble === 'string'
      ? messages.mcpTypescriptPreamble
      : MCP_TYPESCRIPT_PREAMBLE
  const sharedTypes =
    preamble.length > 0 ? 'Shared MCP Types:\n```ts\n' + preamble + '\n```' : null

  const nsMap =
    namespaceDescriptions instanceof Map
      ? namespaceDescriptions
      : new Map(Object.entries(namespaceDescriptions ?? {}))

  let remainingBytes = Math.max(
    0,
    MAX_MIXED_MODE_DECLARATION_BYTES -
      (Buffer.byteLength(OMITTED_EXEC_TOOLS_GUIDANCE, 'utf8') + 2) -
      (sharedTypes ? Buffer.byteLength(sharedTypes, 'utf8') + 2 : 0),
  )
  let omittedTools = false
  const nestedToolSections = []

  if (enabledTools.length > 0) {
    let currentNamespace = null
    const seenNamespaces = new Set()

    for (const tool of enabledTools) {
      const rawName = tool.name
      const signature = renderCodeModeSignature(tool)
      const nestedDesc = renderDescriptionWithSignature(tool.description ?? '', signature).trim()
      const nsKey = tool.namespace ?? tool.toolName?.namespace ?? null
      const nsDescObj = nsKey ? nsMap.get(nsKey) : undefined
      const nextNamespace = nsDescObj?.name ?? null

      let header = null
      if (nsDescObj) {
        const nsText = String(nsDescObj.description ?? '').trim()
        if (nsText.length > 0) {
          const newEntry = incrementalExecEnabled && !seenNamespaces.has(nsDescObj.name)
          if (newEntry) seenNamespaces.add(nsDescObj.name)
          const newGroup = nextNamespace !== currentNamespace
          if (newEntry || newGroup) {
            const desc = '## ' + nsDescObj.name + '\n' + nsText
            if (newEntry) {
              definitions.entries.push({
                key: 'Namespace instructions: ' + nsDescObj.name,
                description: desc,
              })
            }
            if (newGroup) {
              header = desc
            }
          }
        }
      }

      const globalName = normalizeCodeModeIdentifier(rawName)
      const heading = renderToolHeading(globalName, rawName)
      const renderedEntry = nestedDesc.length === 0 ? heading : heading + '\n' + nestedDesc

      if (!codeModeOnly) {
        const bytes =
          (header ? Buffer.byteLength(header, 'utf8') + 2 : 0) +
          Buffer.byteLength(renderedEntry, 'utf8') +
          2
        if (bytes > remainingBytes) {
          omittedTools = true
          continue
        }
        remainingBytes -= bytes
      }

      currentNamespace = nextNamespace
      if (header !== null) nestedToolSections.push(header)
      if (incrementalExecEnabled) {
        definitions.entries.push({
          key: 'Tool: tools.' + globalName,
          description: renderedEntry,
        })
      }
      nestedToolSections.push(renderedEntry)
    }
  }

  if (omittedTools) {
    sections.push(OMITTED_EXEC_TOOLS_GUIDANCE)
  }
  if (codeModeOnly || nestedToolSections.length > 0) {
    if (sharedTypes !== null) sections.push(sharedTypes)
    sections.push(...nestedToolSections)
  }

  return {
    description: sections.join('\n\n'),
    definitions,
  }
}

/**
 * Default nested tool definitions for Codex CLI `rust-v0.177.4` CodeMode.
 */
const VIEW_IMAGE_UNIFIED_SIGNATURE = `view_image(args: {
  // Local filesystem path to an image file.
  path: string;
}): Promise<{
  // Data URL for the loaded image.
  image_url: string;
}>;`

const VIEW_IMAGE_LEGACY_SIGNATURE =
  'view_image(args: { path: string; detail?: "high" | "original" }): Promise<{ detail: "high" | "original"; image_url: string }>;'

const BASE_CODE_MODE_TOOLS = Object.freeze([
  Object.freeze({
    name: 'apply_patch',
    kind: 'freeform',
    description:
      'The `apply_patch` tool can be used to edit files. This is a FREEFORM tool, so do not wrap the patch in JSON.',
    signature: 'apply_patch(input: string): Promise<unknown>;',
  }),
  Object.freeze({
    name: 'exec_command',
    kind: 'function',
    description: 'Runs a command in a PTY, returning output or a session ID for ongoing interaction.',
    signature: `exec_command(args: {
  // Shell command to execute.
  cmd: string;
  // User-facing approval question for \`require_escalated\`; omit otherwise.
  justification?: string;
  // Request login-shell startup. Omit to inherit.
  login?: boolean;
  // Output token budget. Defaults to 10000 tokens; larger requests may be capped by policy.
  max_output_tokens?: number;
  // Reusable approval prefix for \`cmd\`, only with \`sandbox_permissions: "require_escalated"\`; for example ["git", "pull"].
  prefix_rule?: Array<string>;
  // Per-command sandbox override. Defaults to \`use_default\`; use \`require_escalated\` for unsandboxed execution.
  sandbox_permissions?: "use_default" | "require_escalated";
  // Shell binary to launch. Defaults to the user's default shell.
  shell?: string;
  // True allocates a PTY for the command; false or omitted uses plain pipes.
  tty?: boolean;
  // Working directory for the command. Defaults to the turn cwd.
  workdir?: string;
  // Wait before yielding output. Defaults to 10000 ms; effective range is 250-30000 ms.
  yield_time_ms?: number;
}): Promise<{
  // Chunk identifier included when the response reports one.
  chunk_id?: string;
  // Process exit code when the command finished during this call.
  exit_code?: number;
  // Approximate token count before output truncation.
  original_token_count?: number;
  // Command output text, possibly truncated.
  output: string;
  // Session identifier to pass to write_stdin when the process is still running.
  session_id?: number;
  // Elapsed wall time spent waiting for output in seconds.
  wall_time_seconds: number;
}>;`,
  }),
  Object.freeze({
    name: 'view_image',
    kind: 'function',
    description:
      'View a local image file from the filesystem when visual inspection is needed. Use this for images already available on disk.',
    signature: VIEW_IMAGE_UNIFIED_SIGNATURE,
  }),
  Object.freeze({
    name: 'write_stdin',
    kind: 'function',
    description: 'Writes characters to an existing unified exec session and returns recent output.',
    signature: `write_stdin(args: {
  // Bytes to write to stdin. Defaults to empty, which polls without writing.
  chars?: string;
  // Output token budget. Defaults to 10000 tokens; larger requests may be capped by policy.
  max_output_tokens?: number;
  // Identifier of the running unified exec session.
  session_id: number;
  // Wait before yielding output. Non-empty writes default to 250 ms and cap at 30000 ms; empty polls wait 5000-300000 ms by default.
  yield_time_ms?: number;
}): Promise<{
  // Chunk identifier included when the response reports one.
  chunk_id?: string;
  // Process exit code when the command finished during this call.
  exit_code?: number;
  // Approximate token count before output truncation.
  original_token_count?: number;
  // Command output text, possibly truncated.
  output: string;
  // Session identifier to pass to write_stdin when the process is still running.
  session_id?: number;
  // Elapsed wall time spent waiting for output in seconds.
  wall_time_seconds: number;
}>;`,
  }),
  Object.freeze({
    name: 'clock__curr_time',
    namespace: 'clock',
    kind: 'function',
    description: 'Return the current time in UTC.',
    signature: `clock__curr_time(args: {}): Promise<{
  // Current UTC time formatted as YYYY-MM-DD HH:MM:SS UTC.
  current_time: string;
}>;`,
  }),
])

function buildSpawnAgentSignature({ exposeServiceTier = false, exposeEnvironmentIds = false } = {}) {
  const fields = [
    'task_name: string',
    'message: string',
    'fork_turns?: string',
    'model?: string',
    'reasoning_effort?: string',
  ]
  if (exposeServiceTier) fields.push('service_tier?: string')
  if (exposeEnvironmentIds) fields.push('environment_ids?: string[]')
  return 'spawn_agent(args: { ' + fields.join('; ') + ' }): Promise<{ task_name: string }>;'
}

const MULTI_AGENT_V2_CODE_MODE_TOOLS = Object.freeze([
  Object.freeze({
    name: 'followup_task',
    kind: 'function',
    description:
      'Send a follow-up task to an existing non-root target agent and trigger a turn if it is idle. If the target is already running, deliver the task promptly at message boundaries while sampling, or after the pending tool call completes.',
    signature: 'followup_task(args: { target: string; message: string }): Promise<{ submission_id: string }>;',
  }),
  Object.freeze({
    name: 'interrupt_agent',
    kind: 'function',
    description:
      "Interrupt an agent's current turn, if any, and return its previous status. The agent remains available for messages and follow-up tasks.",
    signature: 'interrupt_agent(args: { target: string }): Promise<{ previous_status: string }>;',
  }),
  Object.freeze({
    name: 'list_agents',
    kind: 'function',
    description:
      'List live agents in the current root thread tree. Optionally filter by task-path prefix.',
    signature:
      'list_agents(args?: { path_prefix?: string }): Promise<{ agents: Array<{ agent_name: string; agent_status: string; last_task_message: string | null }> }>;',
  }),
  Object.freeze({
    name: 'send_message',
    kind: 'function',
    description:
      'Send a message to an existing agent. The message will be delivered promptly. Does not trigger a new turn.',
    signature: 'send_message(args: { target: string; message: string }): Promise<{ submission_id: string }>;',
  }),
  Object.freeze({
    name: 'spawn_agent',
    kind: 'function',
    description: 'Spawn a sub-agent for a well-scoped task.',
    signature: buildSpawnAgentSignature({ exposeServiceTier: false, exposeEnvironmentIds: false }),
  }),
  Object.freeze({
    name: 'wait_agent',
    kind: 'function',
    description:
      'Wait for a mailbox update from any live agent, including queued messages and final-status notifications.',
    signature: 'wait_agent(args?: { timeout_ms?: number }): Promise<{ message: string; timed_out: boolean }>;',
  }),
])

const LIST_AGENT_MODELS_CODE_MODE_TOOL = Object.freeze({
  name: 'list_agent_models',
  kind: 'function',
  description:
    'List currently available spawn_agent models, descriptions, supported reasoning efforts, defaults, and any selectable service tiers. No arguments.',
  signature: 'list_agent_models(args?: {}): Promise<string>;',
})

const STOP_AGENT_CODE_MODE_TOOL = Object.freeze({
  name: 'stop_agent',
  kind: 'function',
  description:
    "Stop a worker's current turn and release its slot. A message resumes the worker. If one is already queued, the worker can reclaim the slot immediately. Target your own path to finish after this batch unless new input is waiting or a send failed.",
  signature: 'stop_agent(args: { target: string }): Promise<string>;',
})

const COLLAB_TOOL_NAMES = Object.freeze([
  'followup_task',
  'interrupt_agent',
  'list_agent_models',
  'list_agents',
  'send_message',
  'spawn_agent',
  'stop_agent',
  'wait_agent',
])

const COLLAB_TOOL_DEFAULTS_BY_NAME = new Map([
  ...MULTI_AGENT_V2_CODE_MODE_TOOLS.map((t) => [t.name, t]),
  [LIST_AGENT_MODELS_CODE_MODE_TOOL.name, LIST_AGENT_MODELS_CODE_MODE_TOOL],
  [STOP_AGENT_CODE_MODE_TOOL.name, STOP_AGENT_CODE_MODE_TOOL],
])

/**
 * Derive the exact CodeMode TypeScript signature for a registered collaboration tool
 * from its live parameter schema so gated parameters (`service_tier`, `environment_ids`)
 * are NEVER advertised unless actually enabled on the registered tool.
 *
 * @param {string} toolName
 * @param {any} [toolDef]
 */
export function deriveCollabToolSignature(toolName, toolDef) {
  if (toolName === 'spawn_agent') {
    const props = toolDef?.parameters?.properties ?? {}
    return buildSpawnAgentSignature({
      exposeServiceTier: Object.hasOwn(props, 'service_tier'),
      exposeEnvironmentIds: Object.hasOwn(props, 'environment_ids'),
    })
  }
  const preset = COLLAB_TOOL_DEFAULTS_BY_NAME.get(toolName)
  if (preset) return preset.signature
  return normalizeCodeModeIdentifier(toolName) + '(args?: Record<string, unknown>): Promise<unknown>;'
}

/**
 * Models in Codex CLI `rust-v0.177.4` `models.json` whose `experimental_supported_tools`
 * includes `"multi_agent_v2_in_code_mode"`.
 *
 * @param {string | undefined} modelId
 */
export function isMultiAgentInCodeModeModel(modelId) {
  if (typeof modelId !== 'string') return false
  const lower = modelId.trim().toLowerCase()
  return (
    lower.includes('gpt-6.3-astra') ||
    lower.includes('gpt-6.2-sol') ||
    lower.includes('gpt-6.2-astra')
  )
}

/**
 * Build the `ALL_TOOLS` array exposed inside a `CodeModeCell` sandbox.
 * When `extraTools` is provided (runtime path), ONLY those actually registered tools are
 * included, guaranteeing 1:1 parity between `ALL_TOOLS`, `exec` description, and `tools.*`.
 */
export function buildAllToolsMetadata({
  catalogFormat = ToolCatalogFormat.Legacy,
  includeMultiAgentV2 = false,
  includeListAgentModels = false,
  includeStopAgent = false,
  exposeServiceTier = false,
  exposeEnvironmentIds = false,
  extraTools = null,
} = {}) {
  const entries = [...BASE_CODE_MODE_TOOLS]
  if (Array.isArray(extraTools)) {
    entries.push(...extraTools)
  } else if (includeMultiAgentV2) {
    for (const t of MULTI_AGENT_V2_CODE_MODE_TOOLS) {
      if (t.name === 'spawn_agent') {
        entries.push({
          ...t,
          signature: buildSpawnAgentSignature({ exposeServiceTier, exposeEnvironmentIds }),
        })
      } else {
        entries.push(t)
      }
    }
    if (includeListAgentModels) {
      entries.push(LIST_AGENT_MODELS_CODE_MODE_TOOL)
    }
    if (includeStopAgent) {
      entries.push(STOP_AGENT_CODE_MODE_TOOL)
    }
  }
  entries.sort((a, b) => {
    const nsA = a.namespace ?? ''
    const nsB = b.namespace ?? ''
    if (nsA !== nsB) {
      if (nsA === '') return -1
      if (nsB === '') return 1
      return nsA.localeCompare(nsB)
    }
    return a.name.localeCompare(b.name)
  })
  return Object.freeze(
    entries.map((entry) =>
      Object.freeze(
        catalogFormat === ToolCatalogFormat.Structured
          ? { name: entry.name, description: entry.description, signature: entry.signature }
          : { name: entry.name, description: entry.description },
      ),
    ),
  )
}

/**
 * Verbatim `ALL_TOOLS` metadata inside the `exec` JavaScript sandbox, matching
 * `codex-rs/code-mode` nested tool metadata.
 */
const VERBATIM_ALL_TOOLS = buildAllToolsMetadata({
  catalogFormat: ToolCatalogFormat.Legacy,
  includeMultiAgentV2: false,
})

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
  constructor({
    cellId,
    source,
    sessionStore,
    createNestedTools,
    allTools = VERBATIM_ALL_TOOLS,
    onImageUrl,
    abortController,
  }) {
    this.cellId = cellId
    this.source = source
    this.sessionStore = sessionStore
    this.createNestedTools = createNestedTools
    this.allTools = allTools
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
      let detail = null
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
      ALL_TOOLS: this.allTools,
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
      const attachment = await onImageUrl(item.imageUrl, item.detail)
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
    const dataUrl = `data:${mediaType};base64,${base64}`
    const explicitDetail =
      args.detail === 'original' || args.detail === 'high' || args.detail === 'low'
        ? args.detail
        : undefined
    if (options.unifiedImageBudget === false) {
      return {
        detail: explicitDetail ?? 'high',
        image_url: dataUrl,
      }
    }
    return explicitDetail !== undefined
      ? { detail: explicitDetail, image_url: dataUrl }
      : { image_url: dataUrl }
  }

  async function saveDataUrlAsAttachment(dataUrl, detail = null) {
    const attachments = ctx.get('attachments')
    if (attachments === undefined) return null
    const { mediaType, data } = parseDataUrl(dataUrl)
    const ref = await attachments.saveImage({
      data,
      mediaType,
      name: `codemode-image.${mediaType.split('/')[1] || 'png'}`,
    })
    registerWireImagePayload(ref.attachmentId, {
      dataUrl: `data:${mediaType};base64,${Buffer.from(data).toString('base64')}`,
      mimeType: mediaType,
      detail:
        detail === 'original' || detail === 'high' || detail === 'low'
          ? detail
          : null,
      bytes: data.byteLength,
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

    if (shouldExposeMultiAgentInCodeMode(exec, { preferAssembledCache: true })) {
      for (const entry of resolveRegisteredCollabTools(exec.agent)) {
        const collabName = entry.name
        const collabDef = entry.def
        toolsObj[collabName] = guardCellAsync(async (arg = {}) => {
          const normalizedArg = arg === undefined || arg === null ? {} : arg
          if (typeof normalizedArg !== 'object' || Array.isArray(normalizedArg)) {
            throw new Error('tool `' + collabName + '` expects a JSON object for arguments')
          }
          const val = await collabDef.execute(normalizedArg, subExec())
          if (collabName === 'list_agent_models' || collabName === 'stop_agent') {
            return typeof val?.text === 'string' ? val.text : stringifyTextValue(val)
          }
          return val
        })
      }
    }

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

  const effectiveCatalogFormat =
    options.catalogFormat === ToolCatalogFormat.Structured || options.codeModeAllToolsSchema === true
      ? ToolCatalogFormat.Structured
      : ToolCatalogFormat.Legacy
  const deferCurrentTimeTool = options.deferCurrentTimeTool === true

  /** Track the latest step-assembled multi_agent_v2_in_code_mode decision per Agent
   * so `exec` description, `ALL_TOOLS`, and `tools.*` always match 1:1 on that step. */
  const lastAssembledMultiAgentByAgent = new WeakMap()

  function shouldExposeMultiAgentInCodeMode(stepCtx, { preferAssembledCache = false } = {}) {
    if (options.multiAgentToolsInCodeMode === true) return true
    if (options.multiAgentToolsInCodeMode === false) return false
    const agent = stepCtx?.agent ?? stepCtx?.scope
    if (
      preferAssembledCache &&
      !stepCtx?.modelSelection?.model &&
      agent &&
      typeof agent === 'object' &&
      lastAssembledMultiAgentByAgent.has(agent)
    ) {
      return lastAssembledMultiAgentByAgent.get(agent)
    }
    if (typeof options.isMultiAgentInCodeMode === 'function') {
      return Boolean(options.isMultiAgentInCodeMode(stepCtx))
    }
    return false
  }

  function resolveRegisteredCollabTools(agent) {
    const resolved = []
    for (const collabName of COLLAB_TOOL_NAMES) {
      let collabDef
      try {
        collabDef =
          options.toolHost?.getLocalTool?.(collabName) ?? ctx.tools.get(collabName, agent)
      } catch {
        collabDef = undefined
      }
      if (collabDef === undefined) continue
      const fallback = COLLAB_TOOL_DEFAULTS_BY_NAME.get(collabName)
      resolved.push({
        name: collabName,
        kind: 'function',
        description:
          typeof collabDef.description === 'string' && collabDef.description.length > 0
            ? collabDef.description
            : (fallback?.description ?? ''),
        signature: deriveCollabToolSignature(collabName, collabDef),
        def: collabDef,
      })
    }
    return resolved
  }

  function buildDynamicExecDescription(stepCtx) {
    const includeMultiAgent = shouldExposeMultiAgentInCodeMode(stepCtx)
    const agent = stepCtx?.agent ?? stepCtx?.scope
    if (agent && typeof agent === 'object') {
      lastAssembledMultiAgentByAgent.set(agent, includeMultiAgent)
    }
    const useUnifiedImageBudget = options.unifiedImageBudget !== false
    const baseTools = BASE_CODE_MODE_TOOLS.map((t) =>
      t.name === 'view_image' && !useUnifiedImageBudget
        ? { ...t, signature: VIEW_IMAGE_LEGACY_SIGNATURE }
        : t,
    )
    const enabledTools = baseTools.filter(
      (t) => !(deferCurrentTimeTool && t.name === 'clock__curr_time'),
    )
    const deferredTools = deferCurrentTimeTool
      ? baseTools.filter((t) => t.name === 'clock__curr_time')
      : []
    if (includeMultiAgent) {
      const collabEntries = resolveRegisteredCollabTools(stepCtx?.agent ?? stepCtx?.scope)
      for (const entry of collabEntries) {
        enabledTools.push({
          name: entry.name,
          kind: entry.kind,
          description: entry.description,
          signature: entry.signature,
        })
      }
    }
    // Native `codex-rs` places un-namespaced tools first (alphabetically) and namespaced
    // tools (e.g. `## clock`) after them.
    enabledTools.sort((a, b) => {
      const nsA = a.namespace ?? ''
      const nsB = b.namespace ?? ''
      if (nsA !== nsB) {
        if (nsA === '') return -1
        if (nsB === '') return 1
        return nsA.localeCompare(nsB)
      }
      return a.name.localeCompare(b.name)
    })
    const built = buildExecToolDescriptionAndDefinitions({
      enabledTools,
      deferredTools,
      namespaceDescriptions: {
        clock: { name: 'clock', description: 'Tools for reading and waiting on time.' },
      },
      defaultExecYieldTimeMs: DEFAULT_EXEC_CELL_YIELD_MS,
      codeModeOnly: options.codeModeOnly ?? true,
      imageDetailVisibility: useUnifiedImageBudget ? 'hidden' : 'visible',
      deferredToolDiscovery: 'catalog',
      incrementalExecEnabled: options.incrementalExecEnabled === true,
      catalogFormat: effectiveCatalogFormat,
    })
    return built.description
  }

  const execToolDescription = buildDynamicExecDescription({})

  // Dynamically refresh the `exec` tool description per step/model (so `gpt-6.3-astra`,
  // `gpt-6.2-sol`, and `gpt-6.2-astra` automatically advertise the exact registered
  // Multi-Agent V2 tools in `exec`, while `gpt-6-luna` / `gpt-6.1-sol` stay byte-identical).
  if (ctx.systemPrompt && typeof ctx.systemPrompt.assemble === 'function') {
    const origAssembleForCodeMode = ctx.systemPrompt.assemble.bind(ctx.systemPrompt)
    const wrappedCodeModeAssemble = async function codexCodeModeExecDescriptionAssemble(assembleCtx = {}) {
      const result = await origAssembleForCodeMode(assembleCtx)
      if (!result || !Array.isArray(result.tools)) return result
      const hasExec = result.tools.some((t) => t?.name === 'exec')
      if (!hasExec) return result
      const dynamicDescription = buildDynamicExecDescription(assembleCtx)
      return {
        ...result,
        tools: result.tools.map((t) =>
          t?.name === 'exec' ? { ...t, description: dynamicDescription } : t,
        ),
      }
    }
    ctx.systemPrompt.assemble = wrappedCodeModeAssemble
    ctx.effect(() => () => {
      if (ctx.systemPrompt.assemble === wrappedCodeModeAssemble) {
        ctx.systemPrompt.assemble = origAssembleForCodeMode
      }
    }, 'codex-mode.codeModeExecDescriptionAssemble()')
  }

  registerTool(
    defineTool({
      name: 'exec',
      description: execToolDescription,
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
        const { yieldTimeMs, maxOutputTokens, source } = parseExecSourceAndPragma(args.code ?? args.input)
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
        const cellMultiAgent = shouldExposeMultiAgentInCodeMode(exec, { preferAssembledCache: true })
        const registeredCollabTools = cellMultiAgent
          ? resolveRegisteredCollabTools(exec.agent)
          : []
        const cellAllTools = buildAllToolsMetadata({
          catalogFormat: effectiveCatalogFormat,
          extraTools: registeredCollabTools,
        })
        const cell = new CodeModeCell({
          cellId,
          source,
          sessionStore: state.store,
          createNestedTools: (getSignal, isRunning) => buildNestedTools(exec, getSignal, isRunning),
          allTools: cellAllTools,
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
