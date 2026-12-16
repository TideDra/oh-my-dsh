import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { call, normalized, pair, capture } from './pair-harness.mjs'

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

// Wait on an actual provider request or a board state. A fixed sleep
// cannot tell whether a worker has finished its first turn.
for (const busy of [false, true]) {
  test(busy ? 'mid-turn worker refuses model changes' :
    'waiting worker switch really changes the next request and keeps its history', async () => {
    const states = new Map()
    const waitFor = async (gate, what) => {
      assert.equal(await Promise.race([gate.promise, delay(8000, false, { ref: false })]), true, what)
    }
    const { native, candidate } = await pair({
      async respond(body, i, { native }) {
        if (!i) {
          states.set(native, { started: Promise.withResolvers(), release: Promise.withResolvers(),
            switched: Promise.withResolvers() })
          return tool({ action: 'add', name: 'reader', brief: 'Review' }, 'add')
        }
        const state = states.get(native)
        if (isWorker(body)) {
          if (body.model === 'gemini-4-hydrogen') {
            state.started.resolve(true)
            if (busy) await waitFor(state.release, 'switch did not complete during the turn')
          } else state.switched.resolve(true)
          return { content: 'Worker done' }
        }
        if (!at(body, 'change')) {
          await waitFor(state.started, 'reader never started')
          if (!busy) {
            const last = body.messages.at(-1)
            const roster = last.tool_call_id?.startsWith('check-') && JSON.parse(last.content)
            if (!roster || roster.members.find(m => m.name === 'reader')?.state !== 'waiting') {
              assert.ok(i < 14, 'reader did not enter waiting')
              await delay(120)
              return tool({ action: 'status' }, 'check-' + i)
            }
          }
          return tool({ action: 'model', name: 'reader', model: 'gemini-3.8-flash-medium' }, 'change')
        }
        if (!at(body, 'kill')) {
          state.release.resolve(true)
          if (!busy) {
            assert.equal(JSON.parse(at(body, 'change')).status, 'switched')
            await waitFor(state.switched, 'no request from the switched reader')
          }
          return tool({ action: 'kill', name: 'reader' }, 'kill')
        }
        return { content: 'OK' }
      },
    })
    function project(trace) {
      const requests = normalized(trace)
      const workers = requests.filter(isWorker)
      const parent = requests.filter(b => !isWorker(b)).at(-1)
      const ack = at(parent, 'change')
      assert.equal(workers.length, busy ? 1 : 2)
      const [first, switched] = workers
      assert.equal(first.model, 'gemini-4-hydrogen')
      if (busy) {
        assert.match(JSON.parse(ack).error, /is mid-turn.*status shows it waiting/)
      } else {
        assert.equal(switched.model, 'gemini-3.8-flash')
        assert.equal(switched.reasoning_effort, 'medium')
        assert.equal(switched.messages.at(-2).content, 'Worker done')
        assert.deepEqual(first.messages.slice(1), switched.messages.slice(1, first.messages.length))
      }
      return { workers, ack, killed: at(parent, 'kill') }
    }
    const actual = project(candidate)
    if (native) assert.deepEqual(actual, project(native))
  })
}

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

test('only the coordinator can retitle the board, and helpers outlive the worker that added them', async () => {
  const { native, candidate } = await pair({
    timeoutMs: 25000,
    async respond(body, index) {
      const seen = id => Boolean(at(body, id))
      const who = /You are ([^,]+), one agent in a swarm/.exec(body.messages[0].content)?.[1]
      if (!index) return tool({ action: 'add', name: 'reader', brief: 'Review' }, 'reader')
      if (who === 'reader') {
        if (!seen('title')) return tool({ action: 'title', title: 'Changed' }, 'title')
        if (!seen('helper')) return tool({ action: 'add', name: 'helper', brief: 'Help reader' }, 'helper')
        return { content: 'Reader done' }
      }
      if (who === 'helper') {
        if (!seen('up')) return tool({ action: 'kill', name: 'reader' }, 'up')
        if (!seen('route')) return tool({ action: 'model', name: 'reader', model: 'gemini-3.8-flash-medium' }, 'route')
        return { content: 'Help done' }
      }
      if (!seen('stop1')) {
        await delay(1700)
        return tool({ action: 'kill', name: 'reader' }, 'stop1')
      }
      if (!seen('roster')) return tool({ action: 'status' }, 'roster')
      if (!seen('wake')) return tool({ action: 'model', name: 'helper', model: 'gemini-3.8-flash-medium' }, 'wake')
      if (!seen('stop2')) {
        await delay(1000)
        return tool({ action: 'kill', name: 'helper' }, 'stop2')
      }
      return { content: 'OK' }
    },
  })
  function inspect(trace) {
    const requests = normalized(trace)
    const result = id => requests.map(r => at(r, id)).find(Boolean)
    assert.match(result('title'), /only the coordinator may do this/)
    assert.match(result('up'), /you may kill only the workers you added/)
    assert.match(result('route'), /you may switch the model of only the workers you added/)
    const roster = JSON.parse(result('roster'))
    assert.equal(roster.title, '')
    const view = roster.members.map(({ name, state, killed }) => ({ name, state, killed }))
    assert.ok(view.some(m => m.name === 'helper' && !m.killed && m.state === 'waiting'))
    assert.ok(requests.some(b => b.model === 'gemini-3.8-flash' && b.messages[0].content.includes('You are helper,')))
    return { view, results: ['title', 'helper', 'up', 'route', 'stop1', 'stop2', 'wake'].map(result) }
  }
  const actual = inspect(candidate)
  if (native) assert.deepEqual(actual, inspect(native))
})

function worker(body) {
  return /You are ([^,]+), one agent in a swarm/.exec(body.messages[0].content)?.[1]
}

function assertCleanup({ app }) {
  const checkout = join(app, 'workspaces')
  if (existsSync(checkout)) assert.deepEqual(readdirSync(checkout), [])
}

function repository({ cwd }) {
  const git = (...argv) => execFileSync('git', argv, { cwd, stdio: 'pipe' })
  git('init', '-q')
  writeFileSync(join(cwd, 'hello.txt'), 'checkout is live\n')
  git('add', 'hello.txt')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture')
}

test('DSH retains a shared worker checkout for its last helper, then reaps it', async () => {
  const helperReady = Promise.withResolvers()
  const checked = Promise.withResolvers()
  let probe
  const trace = await capture(false, {
    timeoutMs: 22000, prepare: repository, inspect: assertCleanup,
    async respond(body, i, { cwd }) {
      if (!i) return tool({ action: 'add', name: 'reader', brief: 'Review', workspace: 'share' }, 'reader')
      if (worker(body) === 'reader') {
        if (!at(body, 'child')) return tool({ action: 'add', name: 'assistant', brief: 'Check a file' }, 'child')
        return { content: 'Reader done' }
      }
      if (worker(body) === 'assistant') {
        const dir = body.messages[0].content.match(/Command Working Directory: (.*)/)[1]
        assert.notEqual(dir, cwd)
        probe = join(dir, 'hello.txt')
        if (body.model === 'gemini-4-hydrogen') {
          helperReady.resolve()
          return { content: 'Waiting' }
        }
        if (!at(body, 'read')) return call('read_file', { Path: probe }, 'read')
        checked.resolve(at(body, 'read'))
        return { content: 'Done' }
      }
      if (!at(body, 'terminate')) {
        await Promise.race([helperReady.promise, delay(4500, undefined, { ref: false })])
        await delay(250)
        return tool({ action: 'kill', name: 'reader' }, 'terminate')
      }
      if (!at(body, 'resume')) {
        assert.ok(existsSync(probe), 'inherited workspace deleted with its creator')
        return tool({ action: 'model', name: 'assistant', model: 'gemini-3.8-flash-medium' }, 'resume')
      }
      if (!at(body, 'close')) {
        assert.match(await Promise.race([checked.promise, delay(4500, 'timeout', { ref: false })]), /checkout is live/)
        await delay(150)
        return tool({ action: 'kill', name: 'assistant' }, 'close')
      }
      assert.equal(existsSync(probe), false)
      return { content: 'OK' }
    },
  })
  assert.match(at(trace.bodies.at(-1), 'close'), /"status":"killed"/)
})

test('DSH concurrent managers claim a helper name only once and publish one brief', async () => {
  const both = Promise.withResolvers()
  const settled = Promise.withResolvers()
  const created = new Set()
  const results = []
  let arrived = 0
  const trace = await capture(false, {
    timeoutMs: 22000, prepare: repository, inspect: assertCleanup,
    async respond(body, i) {
      if (!i) return tool({ action: 'add', name: 'review', n: 2, brief: 'Review together' }, 'start')
      const who = worker(body)
      if (who?.startsWith('review-')) {
        if (at(body, 'add')) {
          results.push(at(body, 'add'))
          if (results.length === 2) settled.resolve()
          return { content: 'done' }
        }
        if (++arrived === 2) both.resolve()
        await Promise.race([both.promise, delay(4500, undefined, { ref: false })])
        return tool({ action: 'add', name: 'unique', workspace: 'branch', brief: 'One helper' }, 'add')
      }
      if (who === 'unique') {
        created.add(body.messages[0].content.match(/Conversation ID: ([^\n]+)/)[1])
        return { content: 'done' }
      }
      if (!at(body, 'status')) {
        await Promise.race([settled.promise, delay(5000, undefined, { ref: false })])
        await delay(300)
        return tool({ action: 'status' }, 'status')
      }
      if (!at(body, 'stop')) return tool({ action: 'kill', name: 'unique' }, 'stop')
      return { content: 'done' }
    },
  })
  assert.equal(created.size, 1)
  assert.equal(results.filter(m => m.includes('already has a member')).length, 1)
  assert.equal(results.filter(m => m.includes('"status":"added"')).length, 1)
  const roster = JSON.parse(at(trace.bodies.at(-1), 'status'))
  assert.equal(roster.head, 2)
  assert.deepEqual(roster.members.map(m => m.name), ['coordinator', 'review-1', 'review-2', 'unique'])
})
