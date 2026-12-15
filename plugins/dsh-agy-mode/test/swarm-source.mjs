import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { call, normalized, pair } from './pair-harness.mjs'

const isWorker = b => b.messages[0].content.includes('<swarm_worker>')
const at = (b, id) => b.messages.find(m => m.tool_call_id === id)?.content
const tool = (args, id) => call('swarm', args, id)

test('manage_swarm.go validates the entire plan without launching partial workers', async () => {
  const add = options => ({ action: 'add', name: 'worker', brief: 'sample', ...options })
  const plans = [
    { action: 'status' }, { action: 'kill', name: 'absent' }, { action: 'model', model: 'invalid' },
    { action: 'title' }, add({ name: 'coordinator' }), add({ name: 'coordinator-test' }),
    add({ name: 'all' }), add({ name: 'abc def' }), add({ name: 'A' }), add({ name: '' }),
    add({ name: 'x'.repeat(25) }), add({ tasks: ['one', 'two'], n: 1 }), add({ tasks: ['', 'two'] }),
    add({ brief: '' }), add({ fork: 'absent' }), add({ model: 'invalid' }),
    { action: 'title', title: 'A sample' }, { action: 'status' }, { action: 'model' },
    { action: 'kill', name: 'coordinator' },
  ]
  const { native, candidate } = await pair({
    respond: (_, i) => i ? { content: 'Done' } : {
      reasoningOpaque: 'group', toolCalls: plans.map((args, j) => ({ name: 'swarm', args, id: 'item' + j })),
    },
  })
  const result = normalized(candidate)
  assert.equal(result.length, 2)
  if (native) assert.deepEqual(result, normalized(native))
  assert.match(at(result[1], 'item8'), /lowercase/)
  assert.match(at(result[1], 'item11'), /must match/)
  assert.equal(JSON.parse(at(result[1], 'item17')).head, 0)
})

for (const options of [{ n: 2 }, { tasks: ['Piece A', 'Piece B'] }, { tasks: ['Only'] }]) {
  test('one shared brief, individual assignments and group cleanup ' + JSON.stringify(options), async () => {
    const { native, candidate } = await pair({
      async respond(body, i) {
        if (!i) return tool({ action: 'add', name: 'red', brief: 'Review', ...options }, 'add')
        if (isWorker(body)) {
          if (!at(body, 'read')) return call('read_board', {}, 'read')
          return { content: 'OK' }
        }
        if (!at(body, 'kill')) {
          await delay(1450)
          return tool({ action: 'kill', name: 'red' }, 'kill')
        }
        if (!at(body, 'again')) return tool({ action: 'add', name: 'red', brief: 'Reuse', ...options }, 'again')
        return { content: 'Done' }
      },
    })
    function group(trace) {
      const requests = normalized(trace)
      const parent = requests.filter(b => !isWorker(b)).at(-1)
      const root = JSON.parse(at(parent, 'add'))
      const roster = root.names ?? [root.name]
      const ids = root.conversation_ids ?? [root.conversation_id]
      const result = roster.map((name, i) => {
        const children = requests.filter(b => isWorker(b) && b.messages[0].content.includes('You are ' + name + ','))
        assert.equal(children.length, 2)
        assert.ok(children[0].messages[0].content.includes('Conversation ID: ' + ids[i] + '\n'))
        const board = JSON.parse(at(children[1], 'read'))
        assert.equal(board.head, 1)
        assert.equal(board.messages.length, 1)
        assert.equal(board.messages[0].kind, 'brief')
        return [name, children[0].messages.slice(1), board.messages[0].text]
      })
      return { note: root.note, model: root.model, result, kill: JSON.parse(at(parent, 'kill')), again: at(parent, 'again') }
    }
    const actual = group(candidate)
    assert.equal(actual.kill.status, 'killed')
    assert.match(actual.again, /already has a member/)
    if (native) assert.deepEqual(actual, group(native))
  })
}

test('waiting worker switch really changes the next request and keeps its history', async () => {
  const { native, candidate } = await pair({
    async respond(body, i) {
      if (!i) return tool({ action: 'add', name: 'reader', brief: 'Review' }, 'add')
      if (isWorker(body)) return { content: 'Worker done' }
      if (!at(body, 'change')) {
        await delay(1050)
        return tool({ action: 'model', name: 'reader', model: 'gemini-3.8-flash-medium' }, 'change')
      }
      if (!at(body, 'kill')) {
        await delay(1050)
        return tool({ action: 'kill', name: 'reader' }, 'kill')
      }
      return { content: 'OK' }
    },
  })
  function project(trace) {
    const requests = normalized(trace)
    const workers = requests.filter(isWorker)
    assert.equal(workers.length, 2)
    const [first, switched] = workers
    assert.equal(first.model, 'gemini-4-hydrogen')
    assert.equal(switched.model, 'gemini-3.8-flash')
    assert.equal(switched.reasoning_effort, 'medium')
    assert.equal(switched.messages.at(-2).content, 'Worker done')
    assert.deepEqual(first.messages.slice(1), switched.messages.slice(1, first.messages.length))
    const parent = requests.filter(b => !isWorker(b)).at(-1)
    return { workers, ack: at(parent, 'change'), killed: at(parent, 'kill') }
  }
  const actual = project(candidate)
  if (native) assert.deepEqual(actual, project(native))
})

test('coordinator changes its own DSH model once the board exists', async () => {
  const { native, candidate } = await pair({
    respond(_, i) {
      if (!i) return tool({ action: 'title', title: 'Review' }, 'title')
      if (i === 1) return tool({ action: 'model', model: 'gemini-3.8-flash-medium' }, 'change')
      if (i === 2) return tool({ action: 'status' }, 'status')
      return { content: 'OK' }
    },
  })
  const routes = trace => normalized(trace).map(r => ({
    model: r.model, effort: r.reasoning_effort, tools: r.tools.map(t => t.function.name),
    lastTool: r.messages.findLast(m => m.role === 'tool')?.content,
  }))
  const actual = routes(candidate)
  assert.equal(actual[2].model, 'gemini-3.8-flash')
  assert.equal(actual[2].effort, 'medium')
  assert.equal(actual[2].tools.length, 18)
  if (native) assert.deepEqual(actual, routes(native))
})
