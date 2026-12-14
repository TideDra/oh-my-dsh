import { appendFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import swarmWire from './agy-swarm.json' with { type: 'json' }
import { formatSystemMessageEnvelope } from './prompts.js'
import { ensureAgySessionState, notifySessionWakeup } from './session-state.js'
import { formatAgyTimestamp, formatAgyToolErrorWire } from './truncation.js'

export function swarmModel(state) {
  const current = state.agent.model?.current?.() ?? state.agent.session.requestHeader()?.config ?? state.agent.options
  return [current?.model, current?.reasoningEffort].filter(Boolean).join('-')
}

function members(board) {
  return [board.owner, ...[...board.members.values()].map(member => member.childRec.childState)]
}

export function swarmStatus(board) {
  const roster = members(board).map(state => {
    const entry = board.members.get(state.swarmName)
    const last = board.messages.findLast(item => item.agent === state.swarmName)
    return {
      name: state.swarmName,
      role: entry ? 'worker' : 'coordinator',
      model: entry?.model ?? swarmModel(state),
      state: entry?.killed ? 'killed' : state.agent.status === 'running' ? 'working' : 'waiting',
      killed: entry?.killed ?? false,
      last_read_seq: state.lastReadSeq,
      ...(last ? { last_post_seq: last.seq, last_post_time: last.time } : {}),
    }
  }).sort((a, b) => a.name.localeCompare(b.name))
  return { title: board.title, board: 'local', head: board.seq, tail_from_seq: 1, members: roster }
}

function concerns(state, message) {
  if (message.agent === state.swarmName || state.disposed) return false
  const wait = state.boardWait
  if (wait && message.seq <= wait.since) return false
  const mentions = (message.text.match(/@[\w.-]+/g) ?? []).map(name => name.replace(/\.+$/, ''))
  return wait?.mentions_only === false || mentions.includes('@all') || mentions.includes('@' + state.swarmName)
}

function wake(state, message, createUserMessage) {
  if (!concerns(state, message) || state.lastNotifiedSeq >= message.seq) return
  state.boardWait = null
  state.lastNotifiedSeq = message.seq
  const text = formatSystemMessageEnvelope({
    timestampIso: formatAgyTimestamp(), sender: 'system', priority: 'MESSAGE_PRIORITY_HIGH',
    content: '[swarm] new board message #' + message.seq,
  })
  state.agent.followup(createUserMessage({
    content: [{ type: 'text', text }], source: { kind: 'agy-board', seq: message.seq },
  }))
  notifySessionWakeup(state)
}

export function postBoard(state, text, createUserMessage, brief = false) {
  const board = state.swarm
  const item = {
    seq: board.seq + 1, agent: state.swarmName, text,
    time: formatAgyTimestamp().slice(0, 19).replace('T', ' '),
    ...(brief ? { kind: 'brief' } : {}), request_id: randomUUID(),
  }
  appendFileSync(board.boardPath, JSON.stringify(item) + '\n', 'utf8')
  board.messages.push(item)
  board.seq = item.seq
  state.lastReadSeq = item.seq
  for (const member of members(board)) wake(member, item, createUserMessage)
  return item.seq
}

export function addedWorker(member, seq) {
  return {
    status: 'added', name: member.name, model: member.model,
    conversation_id: member.childRec.conversationId,
    note: swarmWire.addedNote.replace('{seq}', String(seq)),
  }
}

export function boardReminder(state) {
  if (!state.swarm || state.lastReadSeq >= state.swarm.seq) return null
  return 'The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n' +
    '<SYSTEM_MESSAGE>\n[board] the latest message is #' + state.swarm.seq + ' (you have read up to #' +
    state.lastReadSeq + '). Read anything you have missed, and wait for messages when you have nothing left to do.\n</SYSTEM_MESSAGE>'
}

export function registerBoardTools(ctx, config, register, createUserMessage) {
  for (const spec of swarmWire.tools) {
    register({
      name: spec.name,
      description: spec.description,
      parameters: spec.parametersJsonSchema,
      output: {
        schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
        render: (_, val) => [{ type: 'text', text: val.text }],
      },
      async execute(args, exec) {
        const state = ensureAgySessionState(ctx, exec.agent, config)
        const board = state.swarm
        if (!board || !state.boardTools) return { text: formatAgyToolErrorWire('no active swarm') }
        if (spec.name === 'post_message') {
          if (!args.text?.trim()) return { text: formatAgyToolErrorWire('text is required') }
          return { text: JSON.stringify({ status: 'posted', seq: postBoard(state, args.text, createUserMessage) }) }
        }
        if (spec.name === 'read_board') {
          if (args.status) return { text: JSON.stringify(swarmStatus(board)) }
          const limit = args.limit > 0 ? args.limit : 20
          const messages = Array.isArray(args.seqs)
            ? board.messages.filter(m => args.seqs.includes(m.seq))
            : Number.isInteger(args.since)
              ? board.messages.filter(m => m.seq > args.since).slice(0, limit)
              : board.messages.slice(-limit)
          if (messages.length) state.lastReadSeq = Math.max(state.lastReadSeq, messages.at(-1).seq)
          return { text: JSON.stringify({ messages, head: board.seq }) }
        }
        state.boardWait = { since: args.since, mentions_only: args.mentions_only !== false }
        const unread = board.messages.findLast(message => concerns(state, message))
        if (unread) wake(state, unread, createUserMessage)
        exec.concludeTurn()
        const which = args.mentions_only === false ? 'any message' : 'a message that calls on you by name, or on @all'
        return { text: 'Waiting for ' + which + ' posted after #' + args.since + '.' }
      },
    }, (_agent, state) => Boolean(state?.boardTools && state?.swarm))
  }
}
