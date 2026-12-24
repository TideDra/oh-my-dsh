import { createRequire } from 'node:module'

export const name = 'steering-interrupt'
export const inject = ['tools', 'sessionProjections', 'commands']

// Keep only invocation identities in the Web projection. The host independently
// verifies that the matching tool is still running and the message is pending.
export function projectCalls(state, event) {
  if (event.type === 'turn/end' || event.type === 'turn/start') return []
  if (event.type === 'tool/call') {
    const { callId, name } = event.data
    return [...state, { seq: event.seq, callId, name }]
  }
  if (event.type === 'tool/result') return state.filter(call => call.callId !== event.data.message.toolCallId)
  return state
}

export function install(ctx, projection) {
  const active = new WeakMap()
  ctx.on('tools/execute', async (exec, next) => {
    if (!exec.agent || exec.parent || !exec.definition) return next()
    const call = projection.stateOf(exec.agent.session).find(item => item.callId === exec.callId)
    if (!call) return next()
    let calls = active.get(exec.agent)
    if (!calls) {
      calls = new Map()
      active.set(exec.agent, calls)
    }
    const controller = new AbortController()
    const upstream = exec.signal
    exec.signal = AbortSignal.any([upstream, controller.signal])
    calls.set(call.seq, controller)
    try {
      // Await the tool's own cleanup. Never abandon a running process by racing
      // the promise, and never abort the agent's turn or sibling calls.
      const result = await next()
      if (!controller.signal.aborted || upstream.aborted) return result
      const message = 'User requested interruption of this tool call. Address the pending user input.'
      return {
        content: [{ type: 'text', text: message }], isError: true,
        error: { message, info: { name: 'AbortError', code: 'USER_INTERRUPTED_TOOL' } },
        ...(result.additionalContexts ? { additionalContexts: result.additionalContexts } : {}),
      }
    } finally {
      calls.delete(call.seq)
      exec.signal = upstream
    }
  }, { global: true })

  ctx.commands.register({
    name: 'interrupt-tool',
    description: 'Interrupt a running tool from a pending steering message',
    recordInput: false,
    handler({ agent, rawInput }) {
      const [seq, messageId] = rawInput.trim().split(/\s+/)
      const controller = active.get(agent)?.get(Number(seq))
      if (!controller || controller.signal.aborted ||
          !agent.inbox.nextStep.some(m => m.id === messageId && m.source.kind === 'user')) {
        return { kind: 'error', text: 'The message or tool call is no longer pending.' }
      }
      controller.abort()
      return { kind: 'success' }
    },
  })
}

export async function apply(ctx) {
  // Linked bundles may resolve peers only from the host installation.
  const { z } = await import('zod').catch(() => createRequire(ctx.get('profileContext').installAnchor)('zod'))
  const schema = z.array(z.object({ seq: z.number(), callId: z.string(), name: z.string() }))
  const projection = await ctx.sessionProjections.register({
    key: 'steeringCalls', stateVersion: 1, stateSchema: schema,
    init: () => [], apply: projectCalls,
    wire: { viewSchema: schema, summary: false, view: state => state },
  })
  install(ctx, projection)
}
