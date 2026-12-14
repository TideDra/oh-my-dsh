import { importDshPackage } from './dsh-deps.js'

const dismissRecord = 'plugin:codex-mode/question-dismissed'

// DSH preselects the first single-choice option only when it carries a
// recommendation suffix. Keep this presentation hint out of the Codex call.
const recommended = /\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/iu

function nativeQuestions(questions) {
  return questions.map(({ title, options }, index) => ({
    id: 'q' + (index + 1),
    question: title,
    ...(options && { options: options.map((label, i) => ({
      label: i === 0 && !recommended.test(label) ? label + ' (Recommended)' : label,
    })) }),
  }))
}

function replyTo(callId, items, answers) {
  const questions = items.map(({ id, question }) => ({ id, question }))
  const byId = new Map(answers.map(answer => [answer.id, answer]))
  if (answers.length !== questions.length || !questions.every(q => byId.has(q.id))) {
    throw new Error('Incomplete native question reply')
  }
  const rows = []
  for (const { id, question } of questions) {
    const answer = byId.get(id)
    const value = answer.custom?.trim() || answer.selected[0]
    if (value) rows.push(question + '\n' + value)
  }
  if (!rows.length) return
  // Keep a normal human message on the wire and through compaction. Only
  // the DSH transcript needs the structured pairs for QuestionReplyView.
  return {
    source: { kind: 'user', codexQuestionReply: { callId, questions, answers } },
    content: [{ type: 'text', text: rows.join('\n\n') }],
  }
}

export async function registerAsyncQuestions(ctx) {
  const [{ z }, { createUserMessage }, { appendPluginRecord }] = await Promise.all([
    importDshPackage('zod', ctx),
    importDshPackage('@deepseek-ai/dsh-llm', ctx),
    importDshPackage('@deepseek-ai/dsh-session-store', ctx),
  ])
  const batch = z.array(z.object({ title: z.string(), options: z.array(z.string()).optional() })).min(1)
  // The built-in continued-question fold only accepts timed ask_user_question
  // calls. Track the real Codex results here without adding tools to history.
  const pending = await ctx.sessionProjections.register({
    key: 'codexPendingQuestions',
    stateVersion: 1,
    stateSchema: z.object({
      inherited: z.number(),
      queue: z.array(z.object({ callId: z.string(), questions: batch })),
    }),
    init: (_header, inherited) => ({ inherited, queue: [] }),
    apply(state, event) {
      if (event.seq < state.inherited) return state
      const { type, data } = event
      if (type === 'tool/result' && !data.message.isError && data.meta?.codexAsyncQuestions) {
        const result = batch.safeParse(data.meta.codexAsyncQuestions)
        const callId = data.message.toolCallId
        if (!result.success || state.queue.some(item => item.callId === callId)) return state
        return { ...state, queue: [...state.queue, { callId, questions: result.data }] }
      }
      if (!state.queue.length) return state
      // The durable inbox owns delivery from insertion onwards, including a
      // restart between steering and admission at the next step.
      const ids = type === 'agent/inbox/spliced'
        ? data.inserted.map(message => message.source?.codexQuestionReply?.callId)
        : type === dismissRecord && event.ignorable ? [data.callId] : []
      if (!ids.some(Boolean)) return state
      return { ...state, queue: state.queue.filter(item => !ids.includes(item.callId)) }
    },
  })

  // A question outlives its tool and turn, but never the owning agent or
  // preset. The gateway fans out to owner tabs, replays on reconnect and
  // settles the request only once.
  const lifetime = new AbortController()
  const signals = new WeakMap()
  const active = new WeakSet()
  async function showQuestions(agent) {
    if (active.has(agent)) return
    const { session } = agent
    if (session.header.origin === 'subagent' || session.header.delegationDepth > 0) return
    const signal = signals.get(agent) ?? lifetime.signal
    const live = () => !signal.aborted && ctx.get('agents')?.get(agent.id) === agent

    active.add(agent)
    try {
      while (live()) {
        const item = pending.stateOf(session).queue[0]
        if (!item) return
        const questions = nativeQuestions(item.questions)
        let reply
        try {
          const answer = await ctx.get('userQuestions').ask({ agent, questions, signal })
          reply = replyTo(item.callId, questions, answer.answers)
        } catch (error) {
          if (error.code !== 'ASK_CANCELLED') throw error
        }
        if (!live()) return
        if (reply) agent.steer(createUserMessage(reply))
        else appendPluginRecord(session, dismissRecord, { callId: item.callId })
      }
    } catch (error) {
      if (live() && error.code !== 'NO_PROVIDER') console.warn('Codex question delivery failed', error)
    } finally {
      active.delete(agent)
    }
  }

  ctx.on('agent/created', ({ agent, signal }) => {
    if (signal) signals.set(agent, AbortSignal.any([signal, lifetime.signal]))
    void showQuestions(agent)
  })
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'tool/result' || !event.data.meta?.codexAsyncQuestions) return
    const agent = ctx.get('agents')?.get(session.id)
    if (agent?.session === session) queueMicrotask(() => { void showQuestions(agent) })
  })
  ctx.effect(() => () => lifetime.abort(), 'codex-mode: native question requests')
}
