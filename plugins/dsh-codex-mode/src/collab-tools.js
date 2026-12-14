import { importDshPackage } from './dsh-deps.js'
import {
  MULTI_AGENT_CHILD_FORK_HANDOFF_TEXT,
  VERBATIM_CODEX_ADDITIONAL_TOOLS,
} from './prompts.js'

const MIN_WAIT_TIMEOUT_MS = 10_000
const DEFAULT_WAIT_TIMEOUT_MS = 30_000
const MAX_WAIT_TIMEOUT_MS = 3_600_000
const MAX_SLEEP_DURATION_MS = 43_200_000

const TASK_NAME_SEGMENT_RE = /^[a-z0-9_-]+$/u

function extractCollabAndClockSpecs() {
  const fnNs = VERBATIM_CODEX_ADDITIONAL_TOOLS.find((t) => t.name === 'functions')
  const collabNs = VERBATIM_CODEX_ADDITIONAL_TOOLS.find((t) => t.name === 'collaboration')
  const clockNs = VERBATIM_CODEX_ADDITIONAL_TOOLS.find((t) => t.name === 'clock')
  const byName = new Map((collabNs?.tools ?? []).map((t) => [t.name, t]))
  const sleepSpec = clockNs?.tools?.find((t) => t.name === 'sleep')
  const reqInputSpec = fnNs?.tools?.find((t) => t.name === 'request_user_input')
  const reqInputAsyncSpec = fnNs?.tools?.find((t) => t.name === 'request_user_input_async')
  return { byName, sleepSpec, reqInputSpec, reqInputAsyncSpec }
}

const {
  byName: VERBATIM_COLLAB_SPECS,
  sleepSpec: VERBATIM_SLEEP_SPEC,
  reqInputSpec: VERBATIM_REQ_INPUT_SPEC,
  reqInputAsyncSpec: VERBATIM_REQ_INPUT_ASYNC_SPEC,
} = extractCollabAndClockSpecs()

/**
 * Shared process-local collaboration registry so `<environment_context>` (`<subagents>`)
 * and `clock.sleep` activity-wake can observe live subagents without leaking a Cordis service.
 */
const GLOBAL_PATH_BY_SESSION = new Map()
/**
 * @typedef {{
 *   messageType: 'MESSAGE' | 'FINAL_ANSWER',
 *   senderPath: string,
 *   recipientPath: string,
 *   payload: string,
 * }} CodexMailboxEnvelope
 */
/**
 * @type {Map<string, {
 *   taskName: string,
 *   sessionId: string,
 *   rootSessionId: string,
 *   parentSessionId: string,
 *   parentPath: string,
 *   agentType: string,
 *   status: string,
 *   lastTurnSummary: string | null,
 *   queuedMessages: string[],
 *   currentEpochId: number,
 *   lastSettledTurnNumber: number | null,
 *   settledEpochIds: Set<number>,
 *   settledRunIds: Set<string>,
 *   settledTurnSeqs: Set<number>,
 * }>}
 */
const GLOBAL_RECORD_BY_PATH = new Map()
/** @type {Map<string, CodexMailboxEnvelope[]>} */
const GLOBAL_PENDING_ENVELOPES_BY_SESSION = new Map()
/** @type {Map<string, Set<() => void>>} */
const GLOBAL_MAILBOX_WAITERS = new Map()
/** @type {Map<string, number>} */
const GLOBAL_ACTIVE_WAIT_AGENT_COUNT = new Map()
/** @type {Set<string>} */
const HYDRATED_ROOT_SESSIONS = new Set()
/** @type {Map<string, Promise<void>>} */
const HYDRATING_ROOT_PROMISES = new Map()

/**
 * Test-only helper to simulate a cold host restart / HMR reload of the collaboration registry.
 */
export function resetCollaborationRegistryForTests() {
  GLOBAL_PATH_BY_SESSION.clear()
  GLOBAL_RECORD_BY_PATH.clear()
  GLOBAL_PENDING_ENVELOPES_BY_SESSION.clear()
  HYDRATED_ROOT_SESSIONS.clear()
  HYDRATING_ROOT_PROMISES.clear()
}

export function normalizeStopReasonStatus(stopReason) {
  const raw =
    typeof stopReason === 'string'
      ? stopReason
      : typeof stopReason === 'object' && stopReason !== null && typeof stopReason.kind === 'string'
        ? stopReason.kind
        : ''
  if (raw === 'completed') return 'completed'
  if (raw === 'aborted' || raw === 'interrupted') return 'interrupted'
  return 'errored'
}

function getPendingEnvelopes(sessionId) {
  const key = String(sessionId)
  let queue = GLOBAL_PENDING_ENVELOPES_BY_SESSION.get(key)
  if (queue === undefined) {
    queue = []
    GLOBAL_PENDING_ENVELOPES_BY_SESSION.set(key, queue)
  }
  return queue
}

/**
 * Read-only snapshot of pending unsampled subagent mailbox envelopes for `sessionId`,
 * used by `src/compaction-hook.js` (`compact_pending_input.rs` parity).
 *
 * @param {string} sessionId
 * @returns {CodexMailboxEnvelope[]}
 */
export function getPendingEnvelopesSnapshot(sessionId) {
  const queue = GLOBAL_PENDING_ENVELOPES_BY_SESSION.get(String(sessionId))
  return queue ? queue.map((env) => ({ ...env })) : []
}

const MAX_SPAWN_AGENT_MODEL_OVERRIDES = 20
const MAX_REASONING_EFFORT_CHARS_IN_SPAWN_AGENT_DESCRIPTION = 64

/**
 * Verbatim `rust-v0.177.4` picker-visible GPT-6 model catalog extracted from
 * `codex-rs/models-manager/models.json`, used by `list_agent_models`.
 */
export const DEFAULT_SPAWN_AGENT_MODELS_0177 = Object.freeze([
  Object.freeze({
    model: 'gpt-6.3-astra',
    description: 'Our most capable and intuitive model.',
    defaultReasoningEffort: 'low',
    supportedReasoningEfforts: Object.freeze(['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']),
    serviceTiers: Object.freeze(['priority']),
    showInPicker: true,
    multiAgentVersion: 'v2',
  }),
  Object.freeze({
    model: 'gpt-6.2-sol',
    description: 'Fast, go-to model for coding and everyday work.',
    defaultReasoningEffort: 'low',
    supportedReasoningEfforts: Object.freeze(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']),
    serviceTiers: Object.freeze(['priority']),
    showInPicker: true,
    multiAgentVersion: 'v2',
  }),
  Object.freeze({
    model: 'gpt-6.2-astra',
    description: 'Previous generation model for complex coding and professional work.',
    defaultReasoningEffort: 'low',
    supportedReasoningEfforts: Object.freeze(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']),
    serviceTiers: Object.freeze(['priority']),
    showInPicker: true,
    multiAgentVersion: 'v2',
  }),
  Object.freeze({
    model: 'gpt-6.1-terra',
    description: 'Efficient model that excels at visual understanding and computer use.',
    defaultReasoningEffort: 'low',
    supportedReasoningEfforts: Object.freeze(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']),
    serviceTiers: Object.freeze(['priority']),
    showInPicker: true,
    multiAgentVersion: 'v2',
  }),
  Object.freeze({
    model: 'gpt-6.1-sol',
    description: 'Previous generation model for coding and everyday work.',
    defaultReasoningEffort: 'low',
    supportedReasoningEfforts: Object.freeze(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']),
    serviceTiers: Object.freeze(['priority']),
    showInPicker: true,
    multiAgentVersion: 'v2',
  }),
  Object.freeze({
    model: 'gpt-6-astra',
    description: 'Previous generation model for complex coding and professional work.',
    defaultReasoningEffort: 'low',
    supportedReasoningEfforts: Object.freeze(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']),
    serviceTiers: Object.freeze(['priority']),
    showInPicker: true,
    multiAgentVersion: 'v2',
  }),
  Object.freeze({
    model: 'gpt-6-sol',
    description: 'Legacy model for coding and everyday work.',
    defaultReasoningEffort: 'medium',
    supportedReasoningEfforts: Object.freeze(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']),
    serviceTiers: Object.freeze(['priority']),
    showInPicker: true,
    multiAgentVersion: 'v2',
  }),
  Object.freeze({
    model: 'gpt-6-luna',
    description: 'Fast and affordable model for easier tasks.',
    defaultReasoningEffort: 'medium',
    supportedReasoningEfforts: Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']),
    serviceTiers: Object.freeze(['priority']),
    showInPicker: true,
    multiAgentVersion: 'v2',
  }),
])

/**
 * Format available `spawn_agent` model overrides matching
 * `codex-rs/core/src/tools/handlers/multi_agents_spec.rs:spawn_agent_models_description`
 * (`rust-v0.177.4`).
 *
 * @param {Array<any>} [models]
 * @param {{ multiAgentVersion?: string, exposeServiceTier?: boolean }} [opts]
 */
export function formatSpawnAgentModelsDescription(
  models = DEFAULT_SPAWN_AGENT_MODELS_0177,
  { multiAgentVersion = 'v2', exposeServiceTier = false } = {},
) {
  const visible = (Array.isArray(models) ? models : [])
    .filter((m) => m && m.showInPicker !== false)
    .filter((m) => !m.multiAgentVersion || m.multiAgentVersion === multiAgentVersion)
    .slice(0, MAX_SPAWN_AGENT_MODEL_OVERRIDES)

  if (visible.length === 0) {
    return 'No picker-visible model overrides are currently loaded.'
  }

  const lines = visible.map((m) => {
    const defaultEffort = m.defaultReasoningEffort ?? m.default_reasoning_effort ?? ''
    const rawEfforts = m.supportedReasoningEfforts ?? m.supported_reasoning_efforts ?? []
    const efforts = rawEfforts
      .map((entry) => {
        const raw = typeof entry === 'string' ? entry : String(entry?.effort ?? '')
        const clipped = raw.slice(0, MAX_REASONING_EFFORT_CHARS_IN_SPAWN_AGENT_DESCRIPTION)
        return clipped === defaultEffort ? clipped + ' (default)' : clipped
      })
      .filter((s) => s.length > 0)
      .join(', ')
    const reasoningSuffix = efforts.length === 0 ? '' : ' Reasoning efforts: ' + efforts + '.'

    const rawTiers = exposeServiceTier ? (m.serviceTiers ?? m.service_tiers ?? []) : []
    const tiers = rawTiers
      .map((t) => (typeof t === 'string' ? t : String(t?.id ?? '')))
      .filter((s) => s.length > 0)
      .join(', ')
    const tiersSuffix = tiers.length === 0 ? '' : ' Service tiers: ' + tiers + '.'

    const slug = m.model ?? m.slug ?? ''
    const desc = m.description ?? ''
    return '- `' + slug + '`: ' + desc + reasoningSuffix + tiersSuffix
  })

  return (
    'Available model overrides (optional; inherited parent model is preferred):\n' +
    lines.join('\n')
  )
}

function hasActiveWaitAgent(sessionId) {
  return (GLOBAL_ACTIVE_WAIT_AGENT_COUNT.get(String(sessionId)) ?? 0) > 0
}

/**
 * Return active/known child task paths for `parentSessionId` (for `<environment_context>` `<subagents>`).
 * @param {string} parentSessionId
 * @returns {string[]}
 */
export function listActiveSubagentPaths(parentSessionId) {
  const out = []
  for (const rec of GLOBAL_RECORD_BY_PATH.values()) {
    if (rec.parentSessionId === parentSessionId && rec.status === 'running') {
      out.push(rec.taskName)
    }
  }
  return out.sort()
}

export function subscribeParentActivity(parentSessionId, callback) {
  let set = GLOBAL_MAILBOX_WAITERS.get(parentSessionId)
  if (!set) {
    set = new Set()
    GLOBAL_MAILBOX_WAITERS.set(parentSessionId, set)
  }
  set.add(callback)
  return () => {
    set.delete(callback)
    if (set.size === 0) GLOBAL_MAILBOX_WAITERS.delete(parentSessionId)
  }
}

function notifyMailbox(parentSessionId) {
  const set = GLOBAL_MAILBOX_WAITERS.get(parentSessionId)
  if (set !== undefined) {
    for (const wake of set) wake()
  }
}

export function resolveCanonicalTaskPath(callerPath, rawTaskName) {
  if (typeof rawTaskName !== 'string' || rawTaskName.trim().length === 0) {
    throw new Error('task_name must be a non-empty string')
  }
  const trimmed = rawTaskName.trim()
  if (trimmed.endsWith('/')) {
    throw new Error(`task_name must not end with '/': ${JSON.stringify(rawTaskName)}`)
  }
  const full = trimmed.startsWith('/root/')
    ? trimmed
    : trimmed === '/root'
      ? '/root'
      : `${callerPath === '/' ? '/root' : callerPath}/${trimmed}`

  if (full === '/root') {
    return '/root'
  }
  if (!full.startsWith('/root/')) {
    throw new Error(`task_name must resolve under /root: ${JSON.stringify(rawTaskName)}`)
  }
  const segments = full.slice('/root/'.length).split('/')
  for (const seg of segments) {
    if (!TASK_NAME_SEGMENT_RE.test(seg) || seg === 'root') {
      throw new Error(
        `invalid task_name segment ${JSON.stringify(seg)}: use only lowercase ASCII letters, digits, underscores, and hyphens`,
      )
    }
  }
  return full
}

function formatEnvelope({ messageType, recipient, author, payload }) {
  return `Message Type: ${messageType}\nTask name: ${recipient}\nSender: ${author}\nPayload:\n${payload}`
}

function clampWaitTimeout(rawMs) {
  if (typeof rawMs !== 'number' || !Number.isFinite(rawMs)) return DEFAULT_WAIT_TIMEOUT_MS
  return Math.min(Math.max(Math.trunc(rawMs), MIN_WAIT_TIMEOUT_MS), MAX_WAIT_TIMEOUT_MS)
}

function extractTextFromBlocks(blocks) {
  if (!Array.isArray(blocks)) return ''
  return blocks
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
}

/**
 * Register Codex CLI's top-level `sleep` (`clock.sleep`) tool (`DirectModelOnly` on GPT-6).
 * Pauses up to `duration_ms` (`1..=43_200_000`), waking early if subagent mailbox activity
 * or caller abort occurs (`codex-rs/core/src/tools/handlers/sleep.rs`).
 */
export async function registerClockSleepTool(ctx, options = {}) {
  const { defineTool } = await importDshPackage('@deepseek-ai/dsh-tools', ctx)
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
      name: 'sleep',
      description:
        VERBATIM_SLEEP_SPEC?.description ??
        'Pause execution for the requested duration in milliseconds, or return early when new input arrives.',
      parameters: {
        duration_ms: {
          type: 'number',
          required: true,
          description: 'How long to sleep in milliseconds. Must be between 1 and 43200000.',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            wallSeconds: { type: 'number', required: true },
            interrupted: { type: 'boolean', required: true },
            text: { type: 'string', required: true },
          },
        },
        render: (_args, val) => [{ type: 'text', text: val.text }],
      },
      isConcurrencySafe: () => true,
      async execute(args, exec) {
        if (
          typeof args.duration_ms !== 'number' ||
          !Number.isFinite(args.duration_ms) ||
          args.duration_ms < 1 ||
          args.duration_ms > MAX_SLEEP_DURATION_MS
        ) {
          throw new Error(
            `sleep: duration_ms must be between 1 and ${MAX_SLEEP_DURATION_MS} (got ${args.duration_ms})`,
          )
        }
        const durationMs = Math.trunc(args.duration_ms)
        const start = performance.now()
        let interruptedByInput = false
        const parentId = exec.agent ? String(exec.agent.id) : null

        await new Promise((resolve) => {
          let done = false
          let timer
          let unsubActivity
          const finish = (early) => {
            if (done) return
            done = true
            interruptedByInput = early
            if (timer !== undefined) clearTimeout(timer)
            unsubActivity?.()
            exec.signal?.removeEventListener('abort', onAbort)
            resolve()
          }
          const onAbort = () => finish(true)
          if (parentId !== null) {
            unsubActivity = subscribeParentActivity(parentId, () => finish(true))
          }
          if (exec.signal?.aborted) {
            finish(true)
            return
          }
          exec.signal?.addEventListener('abort', onAbort, { once: true })
          timer = setTimeout(() => finish(false), durationMs)
        })

        const wallSeconds = (performance.now() - start) / 1000
        const prefix = interruptedByInput ? 'Sleep interrupted by new input.\n' : ''
        return {
          wallSeconds,
          interrupted: interruptedByInput,
          text: `${prefix}Wall time: ${wallSeconds.toFixed(4)} seconds\n`,
        }
      },
    }),
    options.when,
  )
}

/**
 * Register Codex CLI's `curr_time` (`clock.curr_time`) Direct tool for models supporting `"clock"`
 * when operating in `Direct` mode (`codex-rs/core/src/tools/handlers/current_time.rs`).
 */
export async function registerClockCurrTimeTool(ctx, options = {}) {
  const { defineTool } = await importDshPackage('@deepseek-ai/dsh-tools', ctx)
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
      name: 'curr_time',
      description: 'Return the current time in UTC.',
      parameters: {},
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            current_time: {
              type: 'string',
              required: true,
              description: 'Current UTC time formatted as YYYY-MM-DD HH:MM:SS UTC.',
            },
          },
        },
        render: (_args, val) => [
          {
            type: 'text',
            text: `<current_time_reminder>It is ${val.current_time}.</current_time_reminder>`,
          },
        ],
      },
      isConcurrencySafe: () => true,
      execute() {
        const formatted = `${new Date().toISOString().slice(0, 19).replace('T', ' ')} UTC`
        return Promise.resolve({ current_time: formatted })
      },
    }),
    options.when,
  )
}

/**
 * Register Codex CLI's `DirectModelOnly` interactive tools (`request_user_input` and
 * `request_user_input_async`) matching `codex-rs/core/src/tools/handlers/request_user_input*.rs`.
 */
export async function registerRequestUserInputTools(ctx, options = {}) {
  const { defineTool } = await importDshPackage('@deepseek-ai/dsh-tools', ctx)
  const collaborationMode = options.collaborationMode === 'plan' ? 'plan' : 'default'
  const registerTool = (def, predicate) => {
    if (options.toolHost?.register) {
      options.toolHost.register(def, predicate)
    } else if (predicate) {
      ctx.tools.register(def, { when: predicate })
    } else {
      ctx.tools.register(def)
    }
  }

  // 1. `request_user_input` (Exposed in all modes; runtime-gated to Plan mode unless defaultModeAllowed)
  registerTool(
    defineTool({
      name: 'request_user_input',
      description:
        VERBATIM_REQ_INPUT_SPEC?.description ??
        'Request user input for one to three short questions and wait for the response. This tool is only available in Plan mode.',
      parameters: {
        questions: {
          type: 'array',
          required: true,
          description: 'Questions to show the user. Prefer 1 and do not exceed 3',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              header: {
                type: 'string',
                required: true,
                description: 'Short header label shown in the UI (12 or fewer chars).',
              },
              id: {
                type: 'string',
                required: true,
                description: 'Stable identifier for mapping answers (snake_case).',
              },
              options: {
                type: 'array',
                required: true,
                description:
                  'Provide 2-3 mutually exclusive choices. Put the recommended option first and suffix its label with "(Recommended)". Do not include an "Other" option in this list; the client will add a free-form "Other" option automatically.',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    description: {
                      type: 'string',
                      required: true,
                      description: 'One short sentence explaining impact/tradeoff if selected.',
                    },
                    label: {
                      type: 'string',
                      required: true,
                      description: 'User-facing label (1-5 words).',
                    },
                  },
                },
              },
              question: {
                type: 'string',
                required: true,
                description: 'Single-sentence prompt shown to the user.',
              },
            },
          },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            json: { type: 'string', required: true },
          },
        },
        render: (_args, val) => [{ type: 'text', text: val.json }],
      },
      async execute(args, exec) {
        const isSubagent =
          exec.agent?.session?.header?.origin === 'subagent' ||
          (exec.agent?.session?.header?.delegationDepth ?? 0) > 0
        if (isSubagent) {
          throw new Error('request_user_input can only be used by the root thread')
        }
        if (collaborationMode !== 'plan' && options.allowInDefaultMode !== true) {
          throw new Error('request_user_input is unavailable in Default mode')
        }
        if (!Array.isArray(args.questions) || args.questions.length === 0) {
          throw new Error('request_user_input requires at least one question')
        }
        const missingOptions = args.questions.some(
          (q) => !Array.isArray(q.options) || q.options.length === 0,
        )
        if (missingOptions) {
          throw new Error('request_user_input requires non-empty options for every question')
        }
        const userQuestionsSvc = ctx.get('userQuestions')
        if (userQuestionsSvc === undefined) {
          return { json: JSON.stringify({ answers: {} }) }
        }
        const res = await userQuestionsSvc.ask({
          ...(exec.agent ? { agent: exec.agent } : {}),
          signal: exec.signal,
          questions: args.questions.map((q) => ({
            id: q.id,
            header: q.header,
            question: q.question,
            options: q.options.map((o) => ({ label: o.label, description: o.description })),
          })),
        })
        const answersMap = {}
        for (const ans of res.answers ?? []) {
          const vals = [...(ans.selected ?? []), ...(ans.custom ? [ans.custom] : [])]
          answersMap[ans.id] = { answers: vals }
        }
        return { json: JSON.stringify({ answers: answersMap }) }
      },
    }),
    options.whenRequestUserInput,
  )

  // 2. `request_user_input_async` (`DirectModelOnly` on GPT-6 Root threads ONLY!)
  registerTool(
    defineTool({
      name: 'request_user_input_async',
      description:
        VERBATIM_REQ_INPUT_ASYNC_SPEC?.description ??
        'Ask the user one or more questions during ongoing work. The tool returns immediately without ending the turn or waiting for a reply.',
      parameters: {
        questions: {
          type: 'array',
          required: true,
          description:
            'One or more self-contained questions to present together, in display order.',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              options: {
                type: 'array',
                description:
                  'Suggested answers, in display order. Put the recommended answer first; the first option is preselected by default. The user can select one option or enter a free-text answer. Do not include an Other option or a free-text placeholder; the UI provides free-text input automatically. Omit options for a free-text-only question.',
                items: { type: 'string' },
              },
              title: {
                type: 'string',
                required: true,
                description:
                  'The complete question shown to the user, including any context needed to answer it.',
              },
            },
          },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            accepted: { type: 'boolean', required: true },
          },
        },
        render: () => [{ type: 'text', text: '{"accepted":true}' }],
      },
      async execute(args, exec) {
        if (!Array.isArray(args.questions) || args.questions.length === 0) {
          throw new Error('questions must not be empty')
        }
        for (const q of args.questions) {
          if (typeof q.title !== 'string' || q.title.trim().length === 0) {
            throw new Error('question titles must not be empty')
          }
          if (q.options !== undefined) {
            if (!Array.isArray(q.options) || q.options.length === 0 || q.options.some((o) => typeof o !== 'string' || o.trim().length === 0)) {
              throw new Error('options must contain at least one non-empty answer')
            }
          }
        }
        // Non-blocking fire-and-forget notification via userQuestions if available in interactive Web mode
        const userQuestionsSvc = ctx.get('userQuestions')
        if (userQuestionsSvc !== undefined && exec.agent !== undefined) {
          userQuestionsSvc
            .askTimed(
              {
                agent: exec.agent,
                questions: args.questions.map((q, idx) => ({
                  id: `async_q_${idx + 1}`,
                  question: q.title,
                  ...(q.options ? { options: q.options.map((label) => ({ label })) } : {}),
                })),
              },
              exec.callId,
              50,
            )
            .catch(() => {})
        }
        return { accepted: true }
      },
    }),
    options.whenRequestUserInputAsync,
  )
}

/**
 * Register Codex CLI `rust-v0.177.4` `send_message_to_user_async` tool
 * (`codex-rs/core/src/tools/handlers/send_message_to_user_async.rs`).
 */
export async function registerSendMessageToUserAsyncTool(ctx, options = {}) {
  const { defineTool } = await importDshPackage('@deepseek-ai/dsh-tools', ctx)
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
      name: 'send_message_to_user_async',
      description:
        "Send a concise message that needs the user's attention during ongoing work. The tool returns immediately without ending the turn or waiting for a reply; any reply arrives asynchronously as a new user message. Use this tool to report a critical blocker or a finding that may change the task's direction, or to answer a user question or status request received while work is still in progress. Use this tool when a message needs the user's immediate attention; use commentary for routine progress and intermediate context. Use clear formatting, such as bolding questions, to make requests easy to notice and answer.",
      parameters: {
        message: {
          type: 'string',
          required: true,
          description: 'The concise question or update to send to the user.',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            accepted: { type: 'boolean', required: true },
          },
        },
        render: () => [{ type: 'text', text: '{"accepted":true}' }],
      },
      isConcurrencySafe: () => true,
      async execute(args) {
        const message = typeof args.message === 'string' ? args.message.trim() : ''
        if (message.length === 0) {
          throw new Error('message must not be empty')
        }
        return { accepted: true }
      },
    }),
    options.when,
  )
}

/**
 * Register Codex CLI `rust-v0.177.4` `list_agent_models` tool
 * (`codex-rs/core/src/tools/handlers/list_agent_models.rs`).
 */
export async function registerListAgentModelsTool(ctx, options = {}) {
  const { defineTool } = await importDshPackage('@deepseek-ai/dsh-tools', ctx)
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
      name: 'list_agent_models',
      description:
        'List currently available spawn_agent models, descriptions, supported reasoning efforts, defaults, and any selectable service tiers. No arguments.',
      parameters: {},
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            text: { type: 'string', required: true },
          },
        },
        render: (_args, val) => [{ type: 'text', text: val.text }],
      },
      isConcurrencySafe: () => true,
      execute() {
        const models = options.availableModels ?? DEFAULT_SPAWN_AGENT_MODELS_0177
        const listing = formatSpawnAgentModelsDescription(models, {
          multiAgentVersion: options.multiAgentVersion ?? 'v2',
          exposeServiceTier: options.exposeServiceTier === true,
        })
        return Promise.resolve({ text: listing })
      },
    }),
    options.when,
  )
}

/**
 * Register Codex CLI `0.177.4` Multi-Agent V2 `collaboration` tools (`spawn_agent`,
 * `followup_task`, `send_message`, `wait_agent`, `interrupt_agent`, `list_agents`,
 * plus optional `list_agent_models` and V3 `stop_agent`)
 * bridged onto DSH's `ctx.subagents` (`fork` and `spawn` in-process providers).
 */
export async function registerCollaborationTools(ctx, options = {}) {
  if (ctx.get('subagents') === undefined) {
    return
  }

  const [{ defineTool }, { brandString }, { createUserMessage, ReasoningEffortId }] =
    await Promise.all([
      importDshPackage('@deepseek-ai/dsh-tools', ctx),
      importDshPackage('@deepseek-ai/dsh-brand', ctx),
      importDshPackage('@deepseek-ai/dsh-llm', ctx),
    ])

  ctx.inject(['subagents'], (subCtx) => {
    mountCollaborationTools(subCtx, options, {
      defineTool,
      brandString,
      createUserMessage,
      ReasoningEffortId,
    })
  })
}

function mountCollaborationTools(
  ctx,
  options,
  { defineTool, brandString, createUserMessage, ReasoningEffortId },
) {
  const maxConcurrencySlots = options.concurrencySlots ?? 4

  function pathOfAgent(agent) {
    if (agent === undefined) return '/root'
    const known = GLOBAL_PATH_BY_SESSION.get(agent.id) ?? GLOBAL_PATH_BY_SESSION.get(String(agent.id))
    if (known !== undefined) return known
    if (agent.session.header.origin !== 'subagent') {
      GLOBAL_PATH_BY_SESSION.set(agent.id, '/root')
      GLOBAL_PATH_BY_SESSION.set(String(agent.id), '/root')
      return '/root'
    }
    return `/root/agent_${String(agent.id).slice(-8)}`
  }

  async function resolveRootSessionId(agent, signal) {
    if (!agent) return null
    const selfId = String(agent.id)
    const knownPath = GLOBAL_PATH_BY_SESSION.get(agent.id) ?? GLOBAL_PATH_BY_SESSION.get(selfId)
    if (knownPath === '/root') return selfId
    if (knownPath !== undefined) {
      const knownRec = GLOBAL_RECORD_BY_PATH.get(knownPath)
      if (knownRec?.rootSessionId) return knownRec.rootSessionId
    }
    const header = agent.session?.header
    if (!header || header.origin !== 'subagent') {
      return selfId
    }
    let curParentId = header.parentSession ?? header.parentSessionId
    const visited = new Set([selfId])
    while (curParentId && !visited.has(String(curParentId))) {
      const pidStr = String(curParentId)
      visited.add(pidStr)
      const liveParent = ctx.get('agents')?.get(brandString(pidStr))
      if (liveParent !== undefined) {
        const pHeader = liveParent.session?.header
        if (!pHeader || pHeader.origin !== 'subagent') {
          return pidStr
        }
        curParentId = pHeader.parentSession ?? pHeader.parentSessionId
        continue
      }
      const sessionQuery = ctx.get('sessionQuery')
      if (typeof sessionQuery?.observeSession === 'function') {
        let obs
        try {
          obs = await sessionQuery.observeSession(brandString(pidStr), signal)
          const pHeader = obs?.header
          if (!pHeader || pHeader.origin !== 'subagent') {
            return pidStr
          }
          curParentId = pHeader.parentSession ?? pHeader.parentSessionId
          continue
        } catch {
          return pidStr
        } finally {
          obs?.[Symbol.dispose]?.()
        }
      }
      return pidStr
    }
    return selfId
  }

  /**
   * Reconstruct `GLOBAL_PATH_BY_SESSION` and `GLOBAL_RECORD_BY_PATH` from durable
   * `subagent/catalog` records after a DSH host restart or plugin HMR reload so
   * resumed sessions can seamlessly `list_agents`, `followup_task`, `send_message`,
   * `interrupt_agent`, and `spawn_agent` across their persisted `/root/...` hierarchy.
   */
  async function ensureCollaborationTreeHydrated(agent, signal) {
    if (!agent) return
    const header = agent.session?.header
    const isSubagent = header?.origin === 'subagent'
    if (!isSubagent) {
      const selfId = String(agent.id)
      if (HYDRATED_ROOT_SESSIONS.has(selfId)) return
      GLOBAL_PATH_BY_SESSION.set(agent.id, '/root')
      GLOBAL_PATH_BY_SESSION.set(selfId, '/root')
      const snapEvents = agent.session?.snapshotEvents?.()
      if (Array.isArray(snapEvents) && !snapEvents.some((ev) => ev?.type === 'subagent/catalog')) {
        HYDRATED_ROOT_SESSIONS.add(selfId)
        return
      }
    }
    const rootId = await resolveRootSessionId(agent, signal)
    if (!rootId || HYDRATED_ROOT_SESSIONS.has(rootId)) return

    let pending = HYDRATING_ROOT_PROMISES.get(rootId)
    if (pending === undefined) {
      pending = (async () => {
        try {
          GLOBAL_PATH_BY_SESSION.set(brandString(rootId), '/root')
          GLOBAL_PATH_BY_SESSION.set(rootId, '/root')
          if (typeof ctx.subagents?.listDescendants === 'function') {
            const entries = await ctx.subagents.listDescendants(brandString(rootId), signal)
            const sessionQuery = ctx.get('sessionQuery')
            for (const entry of entries) {
              if (entry.kind !== 'child') continue
              const rawLabel =
                typeof entry.label === 'string' && entry.label.trim().length > 0
                  ? entry.label.trim()
                  : `agent_${String(entry.id).slice(-8)}`
              const parentIdStr = String(entry.parentId)
              const parentPath = GLOBAL_PATH_BY_SESSION.get(parentIdStr) ?? '/root'
              const canonicalPath = `${parentPath === '/' ? '/root' : parentPath}/${rawLabel}`
              const childIdStr = String(entry.id)

              GLOBAL_PATH_BY_SESSION.set(entry.id, canonicalPath)
              GLOBAL_PATH_BY_SESSION.set(childIdStr, canonicalPath)

              if (!GLOBAL_RECORD_BY_PATH.has(canonicalPath)) {
                let status = entry.activity === 'running' ? 'running' : 'completed'
                let lastTurnSummary = null
                let lastSettledTurnNumber = null

                const liveChild = ctx.get('agents')?.get(entry.id)
                if (liveChild !== undefined) {
                  status = liveChild.status === 'running' ? 'running' : 'completed'
                  lastTurnSummary = extractLatestTurnAssistantText(liveChild.session) || null
                } else if (typeof sessionQuery?.observeSession === 'function') {
                  let obs
                  try {
                    obs = await sessionQuery.observeSession(entry.id, signal)
                    const evs = obs?.events
                    if (Array.isArray(evs) && evs.length > 0) {
                      let lastTurnStart = null
                      let lastTurnEnd = null
                      for (let i = evs.length - 1; i >= 0; i--) {
                        const ev = evs[i]
                        if (!ev) continue
                        if (lastTurnEnd === null && ev.type === 'turn/end') lastTurnEnd = ev
                        if (lastTurnStart === null && ev.type === 'turn/start') lastTurnStart = ev
                        if (lastTurnStart !== null && lastTurnEnd !== null) break
                      }
                      if (
                        lastTurnStart !== null &&
                        (lastTurnEnd === null || lastTurnEnd.seq < lastTurnStart.seq)
                      ) {
                        status = 'interrupted'
                      } else if (lastTurnEnd !== null) {
                        status = normalizeStopReasonStatus(lastTurnEnd.data?.reason)
                        lastSettledTurnNumber = lastTurnEnd.data?.turn ?? null
                      }
                      const targetTurn = lastTurnStart?.data?.turn
                      for (let i = evs.length - 1; i >= 0; i--) {
                        const ev = evs[i]
                        if (!ev) continue
                        if (
                          ev.type === 'turn/start' &&
                          targetTurn !== undefined &&
                          ev.data?.turn === targetTurn
                        ) {
                          break
                        }
                        if (ev.type === 'assistant/message') {
                          const parsedData =
                            typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data
                          const txt = extractTextFromBlocks(parsedData?.message?.content)
                          if (txt) {
                            lastTurnSummary = txt
                            break
                          }
                        }
                      }
                    }
                  } catch {
                    // Best-effort cold inspection; ignore unreadable child diagnostics
                  } finally {
                    obs?.[Symbol.dispose]?.()
                  }
                }

                GLOBAL_RECORD_BY_PATH.set(canonicalPath, {
                  taskName: canonicalPath,
                  sessionId: childIdStr,
                  rootSessionId: rootId,
                  parentSessionId: parentIdStr,
                  parentPath,
                  agentType: 'default',
                  status,
                  lastTurnSummary,
                  queuedMessages: [],
                  currentEpochId: 1,
                  activeTurnNumber: null,
                  lastSettledTurnNumber,
                  settledEpochIds: new Set([1]),
                  settledRunIds: new Set(),
                  settledTurnSeqs: new Set(),
                })
              }
            }
          }
          HYDRATED_ROOT_SESSIONS.add(rootId)
        } catch {
          // Non-fatal if subagent catalog query is unavailable in synthetic test harnesses
        } finally {
          HYDRATING_ROOT_PROMISES.delete(rootId)
        }
      })()
      HYDRATING_ROOT_PROMISES.set(rootId, pending)
    }
    await pending
  }

  function extractLatestTurnAssistantText(session, turnNumber) {
    const events = session?.snapshotEvents?.()
    if (!Array.isArray(events)) return ''
    let latestText = ''
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i]
      if (!ev) continue
      if (ev.type === 'turn/start' && ev.data?.turn === turnNumber) {
        break
      }
      if (ev.type === 'assistant/message') {
        if (turnNumber !== undefined && ev.data?.turn !== undefined && ev.data.turn !== turnNumber) {
          continue
        }
        const txt = extractTextFromBlocks(ev.data?.message?.content)
        if (txt) {
          latestText = txt
          break
        }
      }
    }
    return latestText
  }

  function deliverUnreadEnvelopesToIdleParent(parentSessionId) {
    const queue = getPendingEnvelopes(parentSessionId)
    if (queue.length === 0 || hasActiveWaitAgent(parentSessionId)) {
      return
    }
    const liveParent = ctx.get('agents')?.get(brandString(parentSessionId))
    if (liveParent === undefined || liveParent.status !== 'idle') {
      return
    }
    // Only auto-wake an idle parent via `followup(...)` if the parent has actually run at least
    // one LLM turn in the AgentLoop (`turnBoundaryOf(session).lastTurn > 0`). In unit-test
    // harnesses that invoke `ctx.tools.execute` directly on an idle Agent without starting
    // the LLM driver, `lastTurn === 0`, so keeping envelopes in `pendingEnvelopes` allows
    // a subsequent direct `wait_agent` call to consume them!
    const lastTurn = ctx.get('agents')?.turnBoundaryOf?.(liveParent.session)?.lastTurn ?? 0
    if (lastTurn === 0 || typeof liveParent.followup !== 'function') {
      return
    }
    const envelopes = queue.splice(0)
    for (const env of envelopes) {
      const formatted = formatEnvelope({
        messageType: env.messageType,
        recipient: env.recipientPath,
        author: env.senderPath,
        payload: env.payload,
      })
      liveParent.followup(
        createUserMessage({
          content: [{ type: 'text', text: formatted }],
          source: {
            kind:
              env.messageType === 'FINAL_ANSWER'
                ? 'codex-collab-final-answer'
                : 'codex-collab-message',
          },
        }),
      )
    }
  }

  function settleChildTurn(rec, { stopReason, finalText, runId, turnSeq }) {
    if (rec === undefined) return
    if (runId !== undefined && rec.settledRunIds.has(String(runId))) {
      return
    }
    if (turnSeq !== undefined && rec.settledTurnSeqs.has(Number(turnSeq))) {
      return
    }
    // Guard against duplicate settlement from both `session/event` (`turn/end`) and
    // `subagent/end` / `activation.result.then` for the same epoch!
    const currentEpochId = rec.currentEpochId
    if (rec.settledEpochIds.has(currentEpochId)) {
      const nextStatus = normalizeStopReasonStatus(stopReason)
      if (rec.status === 'running' || (rec.status !== 'completed' && nextStatus === 'completed')) {
        rec.status = nextStatus
      }
      if (finalText && !rec.lastTurnSummary) {
        rec.lastTurnSummary = finalText
      }
      return
    }

    rec.settledEpochIds.add(currentEpochId)
    if (runId !== undefined) rec.settledRunIds.add(String(runId))
    if (turnSeq !== undefined) rec.settledTurnSeqs.add(Number(turnSeq))

    rec.status = normalizeStopReasonStatus(stopReason)
    const summaryText =
      typeof finalText === 'string' && finalText.length > 0
        ? finalText
        : rec.status === 'interrupted'
          ? 'Agent turn interrupted.'
          : rec.status === 'errored'
            ? 'Agent turn ended with an error.'
            : ''
    if (typeof finalText === 'string' && finalText.length > 0) {
      rec.lastTurnSummary = finalText
    }

    const parentQueue = getPendingEnvelopes(rec.parentSessionId)
    parentQueue.push({
      messageType: 'FINAL_ANSWER',
      senderPath: rec.taskName,
      recipientPath: rec.parentPath,
      payload: summaryText,
    })

    notifyMailbox(rec.parentSessionId)

    // If the parent is already completely idle (not running a step and not blocked in `wait_agent`),
    // schedule a microtask check to wake the idle parent via `followup(...)` with the unconsumed
    // `FINAL_ANSWER` envelope so background completions after turn-end are never lost while
    // avoiding DSH V1 `"Background subagent <uuid> finished..."` duplicate notifications!
    queueMicrotask(() => {
      deliverUnreadEnvelopesToIdleParent(rec.parentSessionId)
    })
  }

  // If an agent attempts to end its turn without calling `wait_agent` while its mailbox still holds
  // unconsumed `MESSAGE` or `FINAL_ANSWER` envelopes (for example, while the agent was busy running
  // `exec` steps), steer those envelopes into `next-step` at `agent/turn-stopping` so they are never
  // dropped AND never compete with an explicit `wait_agent` call inside the turn!
  // Suppress DSH's legacy V1 `"Background subagent <uuid> finished..."` (`source.kind === 'subagent-settled'`)
  // settlement notices on all Codex Multi-Agent V2 parents! Note that `dsh-subagent/lib/index.js:2181`
  // `coldResume` omits `delivery: 'caller'` when re-materializing a resumed child, which would otherwise
  // inject a duplicate V1 `"Background subagent ..."` user message into the parent's inbox alongside our
  // canonical Codex V2 `FINAL_ANSWER` envelope! Removing `subagent-settled` messages synchronously upon
  // inbox insertion keeps every turn 100% pure Codex V2 (`MESSAGE` / `FINAL_ANSWER` only).
  ctx.on(
    'agent/inbox/inserted',
    ({ agent, message }) => {
      if (!agent || message?.source?.kind !== 'subagent-settled') return
      const senderId = message.source.senderSessionId
      const isCodexManagedChild =
        (senderId !== undefined &&
          (GLOBAL_PATH_BY_SESSION.has(senderId) || GLOBAL_PATH_BY_SESSION.has(String(senderId)))) ||
        GLOBAL_PATH_BY_SESSION.has(agent.id) ||
        GLOBAL_PATH_BY_SESSION.has(String(agent.id))
      if (!isCodexManagedChild) return
      try {
        agent.inbox?.remove?.(message.id)
      } catch {
        // Ignore if already claimed or removed
      }
    },
    { global: true },
  )
  // Non-blocking step-boundary mailbox drain (`codex-rs/core/src/session/turn.rs` parity):
  // Whenever an active agent finishes a tool step (e.g. `exec`) and prepares its next model step,
  // automatically drain and inject any arrived `MESSAGE` / `FINAL_ANSWER` envelopes right into that step!
  // This mirrors native Codex CLI where child updates surface automatically at the very next step boundary
  // while the parent is working, eliminating extra `list_agents` / `wait_agent` polling round-trips
  // AND keeping `pendingEnvelopes` single-source-of-truth (zero race with concurrent `wait_agent`!).
  ctx.on(
    'agent/pre-step',
    async ({ agent, signal }, next) => {
      if (agent && !signal?.aborted) {
        await ensureCollaborationTreeHydrated(agent, signal)
      }
      const decision = await next()
      if (!agent || decision.kind === 'reject' || signal?.aborted) return decision
      const sid = String(agent.id)
      if (hasActiveWaitAgent(sid)) return decision
      const queue = GLOBAL_PENDING_ENVELOPES_BY_SESSION.get(sid)
      if (!queue || queue.length === 0) return decision
      const drained = queue.splice(0)
      const envelopeMessages = drained.map((env) =>
        createUserMessage({
          content: [
            {
              type: 'text',
              text: formatEnvelope({
                messageType: env.messageType,
                recipient: env.recipientPath,
                author: env.senderPath,
                payload: env.payload,
              }),
            },
          ],
          source: {
            kind:
              env.messageType === 'FINAL_ANSWER'
                ? 'codex-collab-final-answer'
                : 'codex-collab-message',
          },
        }),
      )
      return {
        ...decision,
        messages: [...decision.messages, ...envelopeMessages],
      }
    },
    { global: true },
  )

  ctx.on(
    'agent/turn-stopping',
    ({ agent, signal }) => {
      if (!agent || signal?.aborted) return
      const sid = String(agent.id)
      const agentPath = GLOBAL_PATH_BY_SESSION.get(agent.id) ?? GLOBAL_PATH_BY_SESSION.get(sid)
      const isKnownCollabParticipant =
        agentPath !== undefined || agent.session?.header?.origin === 'subagent'
      if (!isKnownCollabParticipant && GLOBAL_PENDING_ENVELOPES_BY_SESSION.get(sid) === undefined) {
        return
      }
      if (hasActiveWaitAgent(sid)) return
      const queue = GLOBAL_PENDING_ENVELOPES_BY_SESSION.get(sid)
      if (!queue || queue.length === 0 || typeof agent.steer !== 'function') return
      const drained = queue.splice(0)
      for (const env of drained) {
        agent.steer(
          createUserMessage({
            content: [
              {
                type: 'text',
                text: formatEnvelope({
                  messageType: env.messageType,
                  recipient: env.recipientPath,
                  author: env.senderPath,
                  payload: env.payload,
                }),
              },
            ],
            source: {
              kind:
                env.messageType === 'FINAL_ANSWER'
                  ? 'codex-collab-final-answer'
                  : 'codex-collab-message',
            },
          }),
        )
      }
    },
    { global: true },
  )
  ctx.on(
    'session/event',
    (session, event) => {
      const sid = String(session?.id ?? '')
      const taskPath = GLOBAL_PATH_BY_SESSION.get(session?.id) ?? GLOBAL_PATH_BY_SESSION.get(sid)
      if (taskPath === undefined || taskPath === '/root') return
      const rec = GLOBAL_RECORD_BY_PATH.get(taskPath)
      if (rec === undefined) return

      if (event.type === 'turn/start') {
        const turnNumber = event.data?.turn
        if (turnNumber !== undefined && rec.activeTurnNumber !== turnNumber) {
          if (rec.settledEpochIds.has(rec.currentEpochId)) {
            rec.currentEpochId += 1
          }
          rec.activeTurnNumber = turnNumber
          rec.status = 'running'
        }
        return
      }

      if (event.type !== 'turn/end') return

      // Advance epoch counter when a new turn ends if the previous epoch was already settled
      // (e.g. a second turn queued on a still-resident child or via coldResume).
      const turnNumber = event.data?.turn
      if (turnNumber !== undefined && rec.lastSettledTurnNumber !== turnNumber) {
        if (rec.settledEpochIds.has(rec.currentEpochId)) {
          rec.currentEpochId += 1
        }
        rec.lastSettledTurnNumber = turnNumber
      }

      const finalText = extractLatestTurnAssistantText(session, turnNumber)
      settleChildTurn(rec, {
        stopReason: event.data?.reason,
        finalText,
        turnSeq: event.seq,
      })
    },
    { global: true },
  )

  ctx.on(
    'subagent/end',
    (info) => {
      const taskPath =
        GLOBAL_PATH_BY_SESSION.get(info.id) ?? GLOBAL_PATH_BY_SESSION.get(String(info.id))
      if (taskPath === undefined || taskPath === '/root') return
      const rec = GLOBAL_RECORD_BY_PATH.get(taskPath)
      if (rec === undefined) return

      const finalText = extractTextFromBlocks(info.lastAssistantMessage)
      settleChildTurn(rec, {
        stopReason: info.stopReason,
        finalText,
        runId: info.runId,
      })
    },
    { global: true },
  )

  const registerCollabTool = (def, extraPredicate) => {
    const combined =
      options.when && extraPredicate
        ? (stepCtx) => Boolean(options.when(stepCtx)) && Boolean(extraPredicate(stepCtx))
        : (extraPredicate ?? options.when)
    if (options.toolHost?.register) {
      options.toolHost.register(def, combined)
    } else if (combined) {
      ctx.tools.register(def, { when: combined })
    } else {
      ctx.tools.register(def)
    }
  }

  // 1.followup_task (registered in exact lexicographical `codex-rs` order: followup_task, interrupt_agent, list_agents, send_message, spawn_agent, wait_agent)
  const followupSpec = VERBATIM_COLLAB_SPECS.get('followup_task')
  registerCollabTool(
    defineTool({
      name: 'followup_task',
      description: followupSpec.description,
      parameters: {
        message: {
          type: 'string',
          required: true,
          description: 'Message text to send to the target agent.',
        },
        target: {
          type: 'string',
          required: true,
          description:
            'Agent id or canonical task name to send a follow-up task to (from spawn_agent).',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            submission_id: { type: 'string', required: true },
          },
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute(args, exec) {
        const sender = exec.agent
        if (!sender) throw new Error('followup_task requires a calling agent')
        await ensureCollaborationTreeHydrated(sender, exec.signal)
        const senderPath = pathOfAgent(sender)
        const targetPath = resolveCanonicalTaskPath(senderPath, args.target)
        if (targetPath === '/root') {
          throw new Error('followup_task: target cannot be `/root`')
        }
        const rec = GLOBAL_RECORD_BY_PATH.get(targetPath)
        if (!rec) {
          throw new Error(`followup_task: unknown target agent "${targetPath}"`)
        }
        const payload = typeof args.message === 'string' ? args.message : ''

        const formatted = formatEnvelope({
          messageType: 'NEW_TASK',
          recipient: targetPath,
          author: senderPath,
          payload,
        })
        const targetPendingEnvelopes = getPendingEnvelopes(rec.sessionId)
          .splice(0)
          .map((env) => ({
            type: 'text',
            text: formatEnvelope({
              messageType: env.messageType,
              recipient: env.recipientPath,
              author: env.senderPath,
              payload: env.payload,
            }),
          }))
        const pendingBlocks = [
          ...rec.queuedMessages.splice(0).map((text) => ({ type: 'text', text })),
          ...targetPendingEnvelopes,
        ]
        rec.currentEpochId += 1
        rec.status = 'running'
        const deliverySender =
          rec.parentSessionId && rec.parentSessionId !== String(sender.id)
            ? (ctx.get('agents')?.get(brandString(rec.parentSessionId)) ?? sender)
            : sender
        const deliverSym = Symbol.for('dsh.subagent.deliverPrompt')
        let msgId
        if (typeof ctx.subagents[deliverSym] === 'function') {
          msgId = await ctx.subagents[deliverSym](
            deliverySender,
            brandString(rec.sessionId),
            [...pendingBlocks, { type: 'text', text: formatted }],
            { kind: 'codex-collab-followup' },
            exec.signal,
            'queue',
          )
        } else {
          msgId = await ctx.subagents.sendMessage(
            deliverySender,
            brandString(rec.sessionId),
            [...pendingBlocks, { type: 'text', text: formatted }],
            { signal: exec.signal },
          )
        }
        return { submission_id: String(msgId) }
      },
    }),
  )

  // 2. interrupt_agent
  const closeSpec = VERBATIM_COLLAB_SPECS.get('interrupt_agent')
  registerCollabTool(
    defineTool({
      name: 'interrupt_agent',
      description: closeSpec.description,
      parameters: {
        target: {
          type: 'string',
          required: true,
          description: 'Agent id or canonical task name to interrupt (from spawn_agent).',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            previous_status: { type: 'string', required: true },
          },
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute(args, exec) {
        const caller = exec.agent
        if (!caller) throw new Error('interrupt_agent requires a calling agent')
        await ensureCollaborationTreeHydrated(caller, exec.signal)
        const callerPath = pathOfAgent(caller)
        const targetPath = resolveCanonicalTaskPath(callerPath, args.target)
        const rec = GLOBAL_RECORD_BY_PATH.get(targetPath)
        if (!rec) {
          throw new Error(`interrupt_agent: unknown target agent "${targetPath}"`)
        }
        const prev = rec.status
        ctx.subagents.interrupt(brandString(rec.sessionId), {
          kind: 'ancestor',
          agent: caller,
        })
        rec.status = 'interrupted'
        return { previous_status: prev }
      },
    }),
  )

  // 2b. list_agent_models (rust-v0.177.4 ModelCatalogLookup)
  if (options.enableListAgentModels === true || typeof options.whenListAgentModels === 'function') {
    registerCollabTool(
      defineTool({
        name: 'list_agent_models',
        description:
          'List currently available spawn_agent models, descriptions, supported reasoning efforts, defaults, and any selectable service tiers. No arguments.',
        parameters: {},
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              text: { type: 'string', required: true },
            },
          },
          render: (_args, val) => [{ type: 'text', text: val.text }],
        },
        isConcurrencySafe: () => true,
        execute() {
          const models = options.availableModels ?? DEFAULT_SPAWN_AGENT_MODELS_0177
          const listing = formatSpawnAgentModelsDescription(models, {
            multiAgentVersion: options.multiAgentVersion ?? 'v2',
            exposeServiceTier: options.exposeServiceTier === true,
          })
          return Promise.resolve({ text: listing })
        },
      }),
      options.enableListAgentModels === true ? undefined : options.whenListAgentModels,
    )
  }

  // 3. list_agents
  const listSpec = VERBATIM_COLLAB_SPECS.get('list_agents')
  registerCollabTool(
    defineTool({
      name: 'list_agents',
      description: listSpec.description,
      parameters: {
        path_prefix: {
          type: 'string',
          description:
            'Task-path prefix filter without a trailing slash. Omit to list all live agents.',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            agents: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  agent_name: { type: 'string', required: true },
                  agent_status: { type: 'string', required: true },
                  last_task_message: {
                    oneOf: [{ type: 'string' }, { type: 'null' }],
                    required: true,
                  },
                },
              },
            },
          },
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      isConcurrencySafe: () => true,
      async execute(args, exec) {
        const caller = exec.agent
        if (caller) {
          await ensureCollaborationTreeHydrated(caller, exec.signal)
        }
        const callerPath = pathOfAgent(caller)
        let rootId = caller ? String(caller.id) : null
        let walkRec = GLOBAL_RECORD_BY_PATH.get(callerPath)
        while (walkRec !== undefined) {
          rootId = walkRec.parentSessionId
          walkRec = GLOBAL_RECORD_BY_PATH.get(walkRec.parentPath)
        }

        const prefix =
          typeof args.path_prefix === 'string' && args.path_prefix.trim() !== ''
            ? resolveCanonicalTaskPath(callerPath, args.path_prefix.trim())
            : null

        const agents = []
        for (const rec of GLOBAL_RECORD_BY_PATH.values()) {
          if (rootId !== null && rec.rootSessionId !== rootId) {
            continue
          }
          if (
            prefix !== null &&
            rec.taskName !== prefix &&
            !rec.taskName.startsWith(`${prefix}/`)
          ) {
            continue
          }
          const live = ctx.get('agents')?.get(brandString(rec.sessionId))
          const effectiveStatus = live?.status === 'running' ? 'running' : rec.status
          agents.push({
            agent_name: rec.taskName,
            agent_status: effectiveStatus,
            last_task_message: rec.lastTurnSummary,
          })
        }
        return Promise.resolve({ agents })
      },
    }),
  )

  // 4. send_message (exact verbatim schema from `codex-rs` V2)
  const sendSpec = VERBATIM_COLLAB_SPECS.get('send_message')
  registerCollabTool(
    defineTool({
      name: 'send_message',
      description: sendSpec.description,
      parameters: {
        message: {
          type: 'string',
          required: true,
          description: 'Message text to queue on the target agent.',
        },
        target: {
          type: 'string',
          required: true,
          description: 'Relative or canonical task name to message (from spawn_agent).',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            submission_id: { type: 'string', required: true },
          },
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      isConcurrencySafe: () => true,
      async execute(args, exec) {
        const sender = exec.agent
        if (!sender) throw new Error('send_message requires a calling agent')
        await ensureCollaborationTreeHydrated(sender, exec.signal)
        const senderPath = pathOfAgent(sender)
        const targetPath = resolveCanonicalTaskPath(senderPath, args.target)
        const payload = typeof args.message === 'string' ? args.message : ''

        let targetSessionId
        const senderRec = GLOBAL_RECORD_BY_PATH.get(senderPath)
        if (targetPath === '/root') {
          let rootId = senderRec?.rootSessionId ?? senderRec?.parentSessionId
          if (!rootId) {
            rootId = sender.session.header.parentSession ?? sender.session.header.parentSessionId
          }
          targetSessionId = rootId
        } else {
          targetSessionId = GLOBAL_RECORD_BY_PATH.get(targetPath)?.sessionId
        }
        if (!targetSessionId) {
          throw new Error(`send_message: unknown target agent "${targetPath}"`)
        }

        const formatted = formatEnvelope({
          messageType: 'MESSAGE',
          recipient: targetPath,
          author: senderPath,
          payload,
        })
        const submissionId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`

        // Codex Multi-Agent V2 `send_message` contract (`codex-rs`):
        // "pass a message to a running agent without triggering a turn".
        // Unified single-source-of-truth mailbox (`pendingEnvelopes`):
        // - If target child has already settled on disk (`liveTarget === undefined`), buffer in
        //   `targetRec.queuedMessages` for the next `followup_task` without cold-resuming!
        // - For any live target (`/root`, parent, child, or sibling): push `{ messageType: 'MESSAGE' }`
        //   into `pendingEnvelopes` and `notifyMailbox(targetSessionId)`:
        //   * If target is blocked in `wait_agent`, `wait_agent` wakes immediately and injects it;
        //   * If target is busy running `exec` / other tools, our `agent/pre-step` hook drains and
        //     surfaces it automatically at the very next step boundary (exact `codex-rs` behavior!);
        //   * If target is about to end its turn, `agent/turn-stopping` steers it before turn exit;
        //   * If target is idle, it stays queued without triggering a turn until `followup_task` / `wait_agent`.
        const liveTarget = ctx.get('agents')?.get(brandString(targetSessionId))
        const targetRec = GLOBAL_RECORD_BY_PATH.get(targetPath)

        if (liveTarget === undefined && targetRec !== undefined) {
          // Target child already settled and is parked on disk: buffer for next `followup_task` without cold-resuming!
          targetRec.queuedMessages.push(formatted)
          return { submission_id: submissionId }
        }

        if (liveTarget !== undefined || targetPath === '/root') {
          getPendingEnvelopes(targetSessionId).push({
            messageType: 'MESSAGE',
            senderPath,
            recipientPath: targetPath,
            payload,
          })
          notifyMailbox(String(targetSessionId))
          return { submission_id: submissionId }
        }

        throw new Error(`send_message: target agent "${targetPath}" is not available`)
      },
    }),
  )

  // 5. spawn_agent (exact verbatim schema from `codex-rs` V2 `rust-v0.177.4`)
  const spawnSpec = VERBATIM_COLLAB_SPECS.get('spawn_agent')
  const spawnExtraParams = {
    ...(options.exposeEnvironmentIds === true
      ? {
          environment_ids: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Limit the child and its descendants to these ready, inheritable environment IDs. Omit to inherit as usual. An empty list grants no execution environments.',
          },
        }
      : {}),
    ...(options.exposeServiceTier === true
      ? {
          service_tier: {
            type: 'string',
            description:
              'Service tier override for this agent. Use `default` or a tier supported by its model. Omit unless explicitly requested.',
          },
        }
      : {}),
  }
  const spawnDescription =
    options.hideModelCatalogInContext === true
      ? spawnSpec.description.replace(
          /\s*Pick model overrides from the latest <model_catalog> listing\./u,
          '',
        )
      : spawnSpec.description
  registerCollabTool(
    defineTool({
      name: 'spawn_agent',
      description: spawnDescription,
      parameters: {
        ...spawnExtraParams,
        fork_turns: {
          type: 'string',
          description:
            'Parent history to inherit. Defaults to `all`; use `none` to start without parent history. Only `all` and `none` are supported.',
        },
        message: {
          type: 'string',
          required: true,
          description: 'Initial plain-text task for the new agent.',
        },
        model: {
          type: 'string',
          description:
            'Model override for the new agent. Omit unless an explicit override is needed.',
        },
        reasoning_effort: {
          type: 'string',
          description:
            'Reasoning effort override for the new agent. Omit to inherit the parent effort.',
        },
        task_name: {
          type: 'string',
          required: true,
          description:
            'Task name for the new agent. Use lowercase letters, digits, and underscores.',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            task_name: { type: 'string', required: true },
          },
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      isConcurrencySafe: () => true,
      async execute(args, exec) {
        const parent = exec.agent
        if (!parent) throw new Error('spawn_agent requires a calling agent')
        await ensureCollaborationTreeHydrated(parent, exec.signal)

        const callerPath = pathOfAgent(parent)
        const rawSegment = String(args.task_name ?? '').trim()
        if (!TASK_NAME_SEGMENT_RE.test(rawSegment) || rawSegment === 'root') {
          throw new Error(
            `spawn_agent: invalid task_name ${JSON.stringify(args.task_name)} (must match [a-z0-9_-]+ and not be "root")`,
          )
        }
        const canonicalPath = resolveCanonicalTaskPath(callerPath, rawSegment)
        if (GLOBAL_RECORD_BY_PATH.has(canonicalPath)) {
          throw new Error(`spawn_agent: task_name "${canonicalPath}" already exists`)
        }

        // Enforce max active agent concurrency slots across the root session's tree
        // (`1` for root + all currently running descendants in this session tree)
        let rootId = String(parent.id)
        let walkRec = GLOBAL_RECORD_BY_PATH.get(callerPath)
        while (walkRec !== undefined) {
          rootId = walkRec.parentSessionId
          walkRec = GLOBAL_RECORD_BY_PATH.get(walkRec.parentPath)
        }
        let activeRunningCount = 1
        for (const r of GLOBAL_RECORD_BY_PATH.values()) {
          if (r.rootSessionId === rootId && r.status === 'running') {
            activeRunningCount += 1
          }
        }
        if (activeRunningCount > maxConcurrencySlots) {
          throw new Error(
            `spawn_agent: maximum concurrent active agents (${maxConcurrencySlots}) reached; call wait_agent for an existing agent to finish before spawning more`,
          )
        }

        const promptText = typeof args.message === 'string' ? args.message : ''
        if (promptText.trim().length === 0) {
          throw new Error('spawn_agent: `message` must be a non-empty string')
        }

        const forkMode =
          args.fork_turns === undefined || String(args.fork_turns).trim() === ''
            ? 'all'
            : String(args.fork_turns).trim()
        if (forkMode !== 'all' && forkMode !== 'none') {
          throw new Error(
            `spawn_agent: invalid fork_turns ${JSON.stringify(args.fork_turns)} (only "all" and "none" are supported)`,
          )
        }
        const rawModel = typeof args.model === 'string' ? args.model.trim() : ''
        const hasModelOverride = rawModel.length > 0
        const rawEffort =
          typeof args.reasoning_effort === 'string' ? args.reasoning_effort.trim().toLowerCase() : ''

        if (forkMode === 'all' && (hasModelOverride || rawEffort.length > 0)) {
          throw new Error(
            'spawn_agent: full-history forks (`fork_turns: "all"`) inherit the parent model and reasoning effort and do not accept overrides; set `fork_turns: "none"` to override `model` or `reasoning_effort`.',
          )
        }

        const wantFork = forkMode !== 'none'
        const parentCfg = parent.session.requestHeader()?.config ?? parent.options ?? {}
        const rawServiceTier =
          typeof args.service_tier === 'string' ? args.service_tier.trim().toLowerCase() : ''
        if (args.environment_ids !== undefined) {
          if (
            !Array.isArray(args.environment_ids) ||
            args.environment_ids.some((id) => typeof id !== 'string' || id.trim().length === 0)
          ) {
            throw new Error('spawn_agent: `environment_ids` must be an array of non-empty strings')
          }
        }
        const effortMap = {
          none: 'off',
          minimal: 'low',
          low: 'low',
          medium: 'medium',
          high: 'high',
          xhigh: 'xhigh',
          max: 'max',
          ultra: 'ultra',
          persistent: 'persistent',
        }
        let mappedRequestedEffort = rawEffort ? (effortMap[rawEffort] ?? rawEffort) : ''
        // If `codex-ultra-effort` host adapter wrapper is mounted, `"ultra"` is directly advertised
        // and auto-clamped to the target model's highest native effort while keeping child `ultra` active;
        // otherwise fall back to the highest native effort supported by the child's model!
        if (!wantFork && mappedRequestedEffort === 'ultra') {
          const llmSvc = ctx.get('llm')
          const targetProvider = parentCfg.provider
          const targetModel = hasModelOverride ? rawModel : parentCfg.model
          if (llmSvc !== undefined && targetProvider && targetModel) {
            try {
              const info = await llmSvc.resolveModelInfo(targetProvider, targetModel, exec.signal)
              const supportedIds = (info.reasoning?.efforts ?? []).map((e) => e.id)
              if (!supportedIds.includes('ultra') && supportedIds.length > 0) {
                mappedRequestedEffort = supportedIds[supportedIds.length - 1]
              }
            } catch {
              mappedRequestedEffort = 'xhigh'
            }
          }
        }

        const subagentsSvc = ctx.subagents
        const providerName =
          wantFork && subagentsSvc.getProvider('fork') !== undefined
            ? 'fork'
            : subagentsSvc.getProvider('spawn') !== undefined
              ? 'spawn'
              : 'fork'

        const childOptions = {}
        if (!wantFork && hasModelOverride) {
          childOptions.provider = parentCfg.provider
          childOptions.model = rawModel
        }
        if (!wantFork && mappedRequestedEffort.length > 0) {
          childOptions.reasoningEffort = ReasoningEffortId(mappedRequestedEffort)
        }
        if (rawServiceTier.length > 0 && rawServiceTier !== 'default') {
          childOptions.serviceTier = rawServiceTier
        }
        if (Array.isArray(args.environment_ids)) {
          childOptions.environmentIds = args.environment_ids.map((id) => id.trim())
        }

        const taskEnvelope = formatEnvelope({
          messageType: 'NEW_TASK',
          recipient: canonicalPath,
          author: callerPath,
          payload: promptText,
        })

        // When forking parent history (`fork_turns == "all"`), prepend Codex's verbatim child fork
        // identity handoff message so the child cleanly separates inherited parent context from its own task!
        const childPromptBlocks = wantFork
          ? [
              { type: 'text', text: MULTI_AGENT_CHILD_FORK_HANDOFF_TEXT },
              { type: 'text', text: taskEnvelope },
            ]
          : [{ type: 'text', text: taskEnvelope }]

        // In Codex Multi-Agent V2 (`codex-rs/core/src/config/mod.rs:979`), child agents can also
        // spawn their own sub-agents (`agent_max_depth` is ignored by V2; total concurrency slots bound the tree).
        // Pass `"provider-managed"` (`undefined`) so DSH's V1 `maxDepth: 1` default never blocks V2 grandchild spawns!
        const maxDepth = subagentsSvc.resolveMaxDepth('provider-managed')
        const providerDef = subagentsSvc.getProvider(providerName)
        const supportsReservedId = typeof providerDef?.prepareContinuable === 'function'
        const reservedChildId = supportsReservedId
          ? brandString(`session-${crypto.randomUUID()}`)
          : undefined

        let rec
        if (reservedChildId !== undefined) {
          const preId = String(reservedChildId)
          GLOBAL_PATH_BY_SESSION.set(reservedChildId, canonicalPath)
          GLOBAL_PATH_BY_SESSION.set(preId, canonicalPath)
          rec = {
            taskName: canonicalPath,
            sessionId: preId,
            rootSessionId: rootId,
            parentSessionId: String(parent.id),
            parentPath: callerPath,
            agentType: args.agent_type ?? 'default',
            status: 'running',
            lastTurnSummary: null,
            queuedMessages: [],
            currentEpochId: 1,
            activeTurnNumber: null,
            lastSettledTurnNumber: null,
            settledEpochIds: new Set(),
            settledRunIds: new Set(),
            settledTurnSeqs: new Set(),
          }
          GLOBAL_RECORD_BY_PATH.set(canonicalPath, rec)
        }

        let activation
        try {
          activation = await subagentsSvc.startActivation({
            provider: providerName,
            ...(reservedChildId !== undefined ? { childId: reservedChildId } : {}),
            label: rawSegment,
            parent,
            prompt: childPromptBlocks,
            ...(Object.keys(childOptions).length > 0 ? { agentOptions: childOptions } : {}),
            ...(maxDepth !== undefined ? { maxDepth } : {}),
            signal: exec.signal,
            // Use `delivery: 'caller'` so `dsh-subagent` (`lib/index.js:1401,1471`) still persists
            // `subagent/descriptor` and `subagent/catalog` for local continuable `coldResume`, while
            // skipping DSH's non-Codex V1 `"Background subagent <uuid> finished..."` settlement notice
            // (`lib/index.js:2062`)! Unconsumed background results arriving after parent turn-end are
            // delivered cleanly via `deliverUnreadEnvelopesToIdleParent`.
            delivery: 'caller',
          })
        } catch (err) {
          if (reservedChildId !== undefined) {
            GLOBAL_PATH_BY_SESSION.delete(reservedChildId)
            GLOBAL_PATH_BY_SESSION.delete(String(reservedChildId))
            GLOBAL_RECORD_BY_PATH.delete(canonicalPath)
          }
          throw err
        }

        const childId = String(activation.childId)
        if (rec === undefined) {
          GLOBAL_PATH_BY_SESSION.set(activation.childId, canonicalPath)
          GLOBAL_PATH_BY_SESSION.set(childId, canonicalPath)
          rec = {
            taskName: canonicalPath,
            sessionId: childId,
            rootSessionId: rootId,
            parentSessionId: String(parent.id),
            parentPath: callerPath,
            agentType: args.agent_type ?? 'default',
            status: 'running',
            lastTurnSummary: null,
            queuedMessages: [],
            currentEpochId: 1,
            activeTurnNumber: null,
            lastSettledTurnNumber: null,
            settledEpochIds: new Set(),
            settledRunIds: new Set(),
            settledTurnSeqs: new Set(),
          }
          GLOBAL_RECORD_BY_PATH.set(canonicalPath, rec)
        }

        // Fallback settlement hook paired with `settleChildTurn` deduplication (`settledEpochIds` /
        // `settledRunIds` / `settledTurnSeqs`) so each turn settles into `pendingEnvelopes` AT MOST ONCE!
        activation.result.then(
          (res) => {
            const outText = extractTextFromBlocks(res?.output)
            settleChildTurn(rec, {
              stopReason: res?.stopReason,
              finalText: outText,
            })
          },
          () => {
            settleChildTurn(rec, {
              stopReason: 'error',
              finalText: '',
            })
          },
        )

        return {
          task_name: canonicalPath,
        }
      },
    }),
  )

  // 6. wait_agent
  const waitAgentSpec = VERBATIM_COLLAB_SPECS.get('wait_agent')
  registerCollabTool(
    defineTool({
      name: 'wait_agent',
      description: waitAgentSpec.description,
      parameters: {
        timeout_ms: {
          type: 'number',
          description: 'Timeout in milliseconds. Defaults to 30000, min 10000, max 3600000.',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            message: { type: 'string', required: true },
            timed_out: { type: 'boolean', required: true },
          },
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      isConcurrencySafe: () => true,
      async execute(args, exec) {
        const caller = exec.agent
        if (!caller) throw new Error('wait_agent requires a calling agent')
        await ensureCollaborationTreeHydrated(caller, exec.signal)
        const callerId = String(caller.id)
        const timeoutMs = clampWaitTimeout(args.timeout_ms)
        const mailbox = getPendingEnvelopes(callerId)

        let timedOut = false
        let interruptedBySteer = false

        if (mailbox.length === 0) {
          GLOBAL_ACTIVE_WAIT_AGENT_COUNT.set(
            callerId,
            (GLOBAL_ACTIVE_WAIT_AGENT_COUNT.get(callerId) ?? 0) + 1,
          )
          try {
            await new Promise((resolve) => {
              let done = false
              let timer
              const finish = (reason) => {
                if (done) return
                done = true
                if (reason === 'timeout') timedOut = true
                if (reason === 'steer') interruptedBySteer = true
                if (timer !== undefined) clearTimeout(timer)
                unsubMailbox()
                offInbox?.()
                exec.signal?.removeEventListener('abort', onAbort)
                resolve()
              }
              const unsubMailbox = subscribeParentActivity(callerId, () => {
                if (mailbox.length > 0) finish('mailbox')
              })
              const offInbox = caller.ctx?.on?.('agent/inbox/inserted', ({ message }) => {
                if (message?.source?.kind === 'subagent-settled') return
                if ((caller.inbox?.nextStep?.length ?? 0) > 0) {
                  finish('steer')
                }
              })
              const onAbort = () => finish('abort')
              if (mailbox.length > 0) {
                finish('mailbox')
                return
              }
              if ((caller.inbox?.nextStep?.length ?? 0) > 0) {
                finish('steer')
                return
              }
              if (exec.signal?.aborted) {
                finish('abort')
                return
              }
              exec.signal?.addEventListener('abort', onAbort, { once: true })
              timer = setTimeout(() => finish('timeout'), timeoutMs)
            })
          } finally {
            const nextCount = (GLOBAL_ACTIVE_WAIT_AGENT_COUNT.get(callerId) ?? 1) - 1
            if (nextCount <= 0) GLOBAL_ACTIVE_WAIT_AGENT_COUNT.delete(callerId)
            else GLOBAL_ACTIVE_WAIT_AGENT_COUNT.set(callerId, nextCount)
          }
        }

        if (mailbox.length === 0) {
          if (interruptedBySteer || (caller.inbox?.nextStep?.length ?? 0) > 0) {
            return {
              message: 'Wait interrupted by new input.',
              timed_out: false,
            }
          }
          return {
            message: 'Wait timed out.',
            timed_out: true,
          }
        }

        const drained = mailbox.splice(0)
        if (typeof exec.deferContext === 'function') {
          for (const env of drained) {
            exec.deferContext(
              createUserMessage({
                content: [
                  {
                    type: 'text',
                    text: formatEnvelope({
                      messageType: env.messageType,
                      recipient: env.recipientPath,
                      author: env.senderPath,
                      payload: env.payload,
                    }),
                  },
                ],
                source: {
                  kind:
                    env.messageType === 'FINAL_ANSWER'
                      ? 'codex-collab-final-answer'
                      : 'codex-collab-message',
                },
              }),
            )
          }
        }

        return {
          message: 'Wait completed.',
          timed_out: timedOut && drained.length === 0,
        }
      },
    }),
  )

  // 7. stop_agent (rust-v0.177.4 V3 / opt-in Handler::Stop with worker self-stop support)
  if (options.multiAgentVersion === 'v3' || options.enableStopAgent === true) {
    registerCollabTool(
      defineTool({
        name: 'stop_agent',
        description:
          "Stop a worker's current turn and release its slot. A message resumes the worker. If one is already queued, the worker can reclaim the slot immediately. Target your own path to finish after this batch unless new input is waiting or a send failed.",
        parameters: {
          target: {
            type: 'string',
            required: true,
            description: 'Relative or canonical task name of the worker to stop.',
          },
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              text: { type: 'string', required: true },
            },
          },
          render: (_args, value) => [{ type: 'text', text: value.text }],
        },
        async execute(args, exec) {
          const caller = exec.agent
          if (!caller) throw new Error('stop_agent requires a calling agent')
          await ensureCollaborationTreeHydrated(caller, exec.signal)
          const callerPath = pathOfAgent(caller)
          const targetPath = resolveCanonicalTaskPath(callerPath, args.target)
          if (targetPath === '/root') {
            throw new Error('stop_agent: cannot stop `/root`')
          }
          const rec = GLOBAL_RECORD_BY_PATH.get(targetPath)
          if (!rec) {
            throw new Error(`stop_agent: unknown target agent "${targetPath}"`)
          }
          if (targetPath === callerPath) {
            rec.status = 'completed'
            return { text: '' }
          }
          ctx.subagents.interrupt(brandString(rec.sessionId), {
            kind: 'ancestor',
            agent: caller,
          })
          rec.status = 'interrupted'
          return { text: '' }
        },
      }),
    )
  }
}

const CODEX_CLOSED_OBJECT_SCHEMA_TOOLS = new Set([
  'apply_patch',
  'exec_command',
  'followup_task',
  'interrupt_agent',
  'list_agent_models',
  'list_agents',
  'request_user_input',
  'request_user_input_async',
  'send_message',
  'send_message_to_user_async',
  'sleep',
  'spawn_agent',
  'view_image',
  'wait',
  'wait_agent',
  'write_stdin',
])

const CODEX_ENCRYPTED_MESSAGE_TOOLS = new Set([
  'followup_task',
  'send_message',
  'spawn_agent',
])

/**
 * Decorate assembled Codex tool JSON schemas with wire-level constraints that
 * `@deepseek-ai/dsh-tools` author-time `defineTool` DSL disallows (`minItems: 1`,
 * `encrypted: true`, and top-level `additionalProperties: false`) so `/v1/responses`
 * schemas match native `codex-cli 0.177.4` 1:1.
 *
 * @param {Array<any>} tools
 * @returns {Array<any>}
 */
export function decorateCodexWireToolSchemas(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return tools
  return tools.map((tool) => {
    if (!tool || typeof tool !== 'object' || !CODEX_CLOSED_OBJECT_SCHEMA_TOOLS.has(tool.name)) {
      return tool
    }
    const params = tool.parameters
    if (!params || typeof params !== 'object') return tool
    const nextProps = params.properties && typeof params.properties === 'object'
      ? { ...params.properties }
      : {}
    let changed = params.additionalProperties !== false

    if (tool.name === 'request_user_input_async' && nextProps.questions && typeof nextProps.questions === 'object') {
      const q = { ...nextProps.questions, minItems: 1 }
      if (q.items && typeof q.items === 'object' && q.items.properties?.options) {
        q.items = {
          ...q.items,
          properties: {
            ...q.items.properties,
            options: {
              ...q.items.properties.options,
              minItems: 1,
            },
          },
        }
      }
      nextProps.questions = q
      changed = true
    }

    if (CODEX_ENCRYPTED_MESSAGE_TOOLS.has(tool.name) && nextProps.message && typeof nextProps.message === 'object') {
      nextProps.message = {
        ...nextProps.message,
        encrypted: true,
      }
      changed = true
    }

    if (!changed) return tool
    return {
      ...tool,
      parameters: {
        ...params,
        properties: nextProps,
        additionalProperties: false,
      },
    }
  })
}
