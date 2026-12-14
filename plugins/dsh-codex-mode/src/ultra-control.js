import { importDshPackage } from './dsh-deps.js'

export const ULTRA_PROJECTION_KEY = 'codexUltra'
export const ULTRA_COMMAND_NAME = 'ultra'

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
 * Register the durable `codexUltra` session projection (with Client `wire.view` so the composer
 * Ultra toggle pill updates reactively across page refreshes and tabs) and the scoped `/ultra`
 * slash command (visible ONLY on `preset-codex` agents, never in Standard/Creator!).
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Record<string, any>} pluginConfig
 */
export async function registerCodexUltraControl(ctx, pluginConfig = {}) {
  const [{ z }, { brandString }] = await Promise.all([
    importDshPackage('zod', ctx),
    importDshPackage('@deepseek-ai/dsh-brand', ctx),
  ])

  const defaultActive = resolveDefaultUltraActive(pluginConfig)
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

  const stateSchema = z.object({
    active: z.boolean(),
    pendingCommand: z
      .object({
        commandId: z.string(),
        nextActive: z.boolean(),
      })
      .nullable(),
  })

  const viewSchema = z.object({
    active: z.boolean(),
    pending: z.boolean(),
  })

  const projectionHandle = await ctx.sessionProjections.register({
    key: ULTRA_PROJECTION_KEY,
    stateVersion: 1,
    stateSchema,
    init: () => ({
      active: defaultActive,
      pendingCommand: null,
    }),
    apply(state, event) {
      if (event.type === 'command/run' && event.data?.name === ULTRA_COMMAND_NAME) {
        const action = parseUltraCommandAction(event.data.args)
        if (action === 'status' || action === 'invalid') return state
        const nextActive =
          action === 'on' ? true : action === 'off' ? false : !state.active
        return {
          ...state,
          pendingCommand: {
            commandId: String(event.data.commandId),
            nextActive,
          },
        }
      }
      if (
        event.type === 'command/done' &&
        state.pendingCommand !== null &&
        String(event.data?.commandId) === state.pendingCommand.commandId
      ) {
        if (event.data?.kind === 'success') {
          return {
            active: state.pendingCommand.nextActive,
            pendingCommand: null,
          }
        }
        return {
          ...state,
          pendingCommand: null,
        }
      }
      return state
    },
    wire: {
      viewSchema,
      summary: false,
      view(state) {
        const effective = state.pendingCommand?.nextActive ?? state.active
        return {
          active: effective,
          pending: state.pendingCommand !== null,
        }
      },
    },
  })

  ctx.inject(['commands'], (cmdCtx) => {
    cmdCtx.commands.register({
      definitionId: brandString('@local/dsh-codex-mode:ultra'),
      name: ULTRA_COMMAND_NAME,
      description: 'Toggle Codex Ultra proactive multi-agent mode (on | off | status)',
      input: {
        hint: '[on|off|status]',
      },
      handler: ({ agent, rawInput }) => {
        const current = projectionHandle.stateOf(agent.session).active
        const action = parseUltraCommandAction(rawInput)
        if (action === 'invalid') {
          return {
            kind: 'error',
            text: 'Usage: /ultra [on|off|status]',
          }
        }
        if (action === 'status') {
          return {
            kind: 'success',
            text: `Codex Ultra proactive multi-agent mode is currently ${current ? 'ON' : 'OFF'}.`,
          }
        }
        const next = action === 'on' ? true : action === 'off' ? false : !current
        return {
          kind: 'success',
          text: next
            ? 'Codex Ultra mode ON — proactive multi-agent delegation is active.'
            : 'Codex Ultra mode OFF — sub-agents spawn only when explicitly requested.',
        }
      },
    })
  })

  return projectionHandle
}
