import { importDshPackage } from './dsh-deps.js'
import { getModelCatalogEntry } from './prompts.js'

export const ULTRA_PROJECTION_KEY = 'codexUltra'
export const ULTRA_COMMAND_NAME = 'ultra'
export const PERSISTENT_COMMAND_NAME = 'persistent'

export function supportsPersistent(model) {
  return getModelCatalogEntry(model)?.supportedReasoningEfforts.includes('persistent') === true
}

function nextMode(current, name, action) {
  if (action === 'off') return current === name ? 'off' : current
  return action === 'toggle' && current === name ? 'off' : name
}

/**
 * Parse `/ultra` command arguments into a desired boolean or `"toggle"` / `"status"`.
 * @param {string | undefined} rawArgs
 * @returns {'on' | 'off' | 'toggle' | 'status' | 'invalid'}
 */
export function parseUltraCommandAction(rawArgs) {
  const token = String(rawArgs ?? '').trim().toLowerCase()
  if (token === '' || token === 'toggle') return 'toggle'
  if (token === 'on' || token === 'enable' || token === 'true' || token === '1') return 'on'
  if (token === 'off' || token === 'disable' || token === 'false' || token === '0') return 'off'
  if (token === 'status') return 'status'
  return 'invalid'
}

/**
 * Resolve the initial default Ultra state when a session has no `/ultra` command history yet.
 * - If `pluginConfig.proactiveMultiAgent` is explicitly boolean, use it;
 * - Otherwise if `DSH_REASONING_EFFORT` / `DSH_EVAL_REASONING_EFFORT` is explicitly set in CLI/eval:
 *   `"ultra"` -> `true`, any other explicit value (e.g. `"high"`, `"xhigh"`) -> `false`;
 * - Otherwise use `pluginConfig.defaultUltra ?? false` (OFF by default).
 *
 * @param {Record<string, any>} pluginConfig
 * @returns {boolean}
 */
export function resolveDefaultUltraActive(pluginConfig = {}) {
  if (typeof pluginConfig.proactiveMultiAgent === 'boolean') {
    return pluginConfig.proactiveMultiAgent
  }
  const envEffort = (
    process.env.DSH_REASONING_EFFORT ??
    process.env.DSH_EVAL_REASONING_EFFORT ??
    ''
  )
    .trim()
    .toLowerCase()
  if (envEffort.length > 0) {
    return envEffort === 'ultra'
  }
  return pluginConfig.defaultUltra ?? false
}

/**
 * Register the shared, session-local Ultra/Persistent projection and Codex commands.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Record<string, any>} pluginConfig
 */
export async function registerCodexUltraControl(ctx, pluginConfig = {}) {
  const [{ z }, { brandString }, { appendPluginRecord }] = await Promise.all([
    importDshPackage('zod', ctx),
    importDshPackage('@deepseek-ai/dsh-brand', ctx),
    importDshPackage('@deepseek-ai/dsh-session-store', ctx),
  ])

  const env = (process.env.DSH_REASONING_EFFORT ?? process.env.DSH_EVAL_REASONING_EFFORT ?? '').toLowerCase()
  const defaultMode = (pluginConfig.persistentMode ?? (env === 'persistent'))
    ? 'persistent' : resolveDefaultUltraActive(pluginConfig) ? 'ultra' : 'off'
  const noticeSchema = z.object({
    id: z.string(),
    text: z.string(),
    questions: z.array(z.object({ title: z.string(), options: z.array(z.string()).optional() })).optional(),
  }).nullable()
  await ctx.sessionProjections.register({
    key: 'codexAsyncNotice',
    stateVersion: 2,
    stateSchema: noticeSchema,
    init: () => null,
    apply(state, event) {
      if (event.type === 'user/message' && event.data?.source?.kind === 'user') return null
      if (event.type !== 'tool/result' || event.data.message.isError) return state
      const text = event.data.meta?.codexAsyncMessage
      if (typeof text !== 'string') return state
      const result = noticeSchema.safeParse({
        id: String(event.data.message.toolCallId) + ':' + event.seq, text,
        ...(event.data.meta.questions ? { questions: event.data.meta.questions } : {}),
      })
      return result.success ? result.data : state
    },
    wire: { viewSchema: noticeSchema, summary: false, view: state => state },
  })

  // Keep a single choice so switching modes commits as one command. A null
  // choice still follows the profile/CLI defaults. Replay existing /ultra logs.
  const inheritedMode = 'plugin:codex-mode/fork-choice'
  const mode = z.enum(['off', 'ultra', 'persistent'])
  const projectionHandle = await ctx.sessionProjections.register({
    key: ULTRA_PROJECTION_KEY,
    stateVersion: 2,
    stateSchema: z.object({
      choice: mode.nullable(),
      pendingCommand: z.object({ commandId: z.string(), choice: mode }).nullable(),
    }),
    init: () => ({ choice: null, pendingCommand: null }),
    apply(state, event) {
      if (event.type === inheritedMode && event.ignorable && mode.safeParse(event.data?.choice).success) {
        return { choice: event.data.choice, pendingCommand: null }
      }
      if (event.type === 'model/selection' && !supportsPersistent(event.data.model) &&
          (state.choice === 'persistent' || state.pendingCommand?.choice === 'persistent')) {
        return { choice: 'off', pendingCommand: null }
      }
      if (event.type === 'command/run') {
        const { name, args, commandId } = event.data
        if (name !== ULTRA_COMMAND_NAME && name !== PERSISTENT_COMMAND_NAME) return state
        const action = parseUltraCommandAction(args)
        if (action === 'status' || action === 'invalid') return state
        const choice = nextMode(state.choice ?? defaultMode, name, action)
        return { ...state, pendingCommand: { commandId: String(commandId), choice } }
      }
      if (event.type === 'command/done' && state.pendingCommand?.commandId === String(event.data.commandId)) {
        return {
          choice: event.data.kind === 'success' ? state.pendingCommand.choice : state.choice,
          pendingCommand: null,
        }
      }
      return state
    },
    wire: {
      viewSchema: z.object({ active: z.boolean(), persistent: z.boolean(), pending: z.boolean() }),
      summary: false,
      view(state) {
        const current = state.choice ?? defaultMode
        return { active: current === 'ultra', persistent: current === 'persistent', pending: !!state.pendingCommand }
      },
    },
  })

  // DSH forks the last completed turn. A later toggle can be absent from
  // that prefix. Capture the parent's actual mode once, before the first
  // child request, and replay that snapshot on a cold resume.
  const initialized = new WeakSet()
  function initializeFork(session) {
    const header = session.header
    if (header.origin !== 'subagent' || !header.isSeeded || initialized.has(session)) return
    const inherited = session.snapshotEvents().some(event =>
      event.type === inheritedMode && event.data?.sessionId === session.id)
    if (!inherited) {
      const parent = ctx.get('agents')?.get(header.parentSession)
      if (!parent) return
      const choice = projectionHandle.stateOf(parent.session).choice ?? defaultMode
      appendPluginRecord(session, inheritedMode, { sessionId: session.id, choice })
    }
    initialized.add(session)
  }

  ctx.inject(['commands'], (cmdCtx) => {
    for (const name of [ULTRA_COMMAND_NAME, PERSISTENT_COMMAND_NAME]) {
      const persistent = name === PERSISTENT_COMMAND_NAME
      const label = persistent ? 'Persistent' : 'Ultra'
      cmdCtx.commands.register({
        definitionId: brandString('@local/dsh-codex-mode:' + name),
        name,
        description: persistent
          ? 'Toggle Codex Persistent mode for long-running tasks on GPT-6.3'
          : 'Toggle Codex Ultra proactive multi-agent mode',
        input: { hint: '[on|off|status]' },
        handler: ({ agent, rawInput }) => {
          const action = parseUltraCommandAction(rawInput)
          if (action === 'invalid') return { kind: 'error', text: 'Usage: /' + name + ' [on|off|status]' }
          const current = projectionHandle.stateOf(agent.session).choice ?? defaultMode
          const model = agent.model?.current?.()?.model ?? agent.options?.model
          const header = agent.session.header
          const available = !persistent || (supportsPersistent(model) &&
            header.origin !== 'subagent' && !(header.delegationDepth > 0))
          const active = (action === 'status' ? current : nextMode(current, name, action)) === name
          if (active && !available && action !== 'status') {
            return { kind: 'error', text: 'Persistent mode requires a GPT-6.3 root session.' }
          }
          return { kind: 'success', text: 'Codex ' + label + ' mode ' + (active && available ? 'ON' : 'OFF') + '.' }
        },
      })
    }
  })
  return { ...projectionHandle, initializeFork }
}
