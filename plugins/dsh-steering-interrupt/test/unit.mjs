import test from 'node:test'
import assert from 'node:assert/strict'
import { install, projectCalls } from '../index.js'

function setup() {
  let execute, interrupt
  install({
    on(event, fn) {
      assert.equal(event, 'tools/execute')
      execute = fn
    },
    commands: { register(def) { interrupt = def.handler } },
  }, { stateOf: session => session })
  const agent = {
    session: [], inbox: { nextStep: [{ id: 'hello', source: { kind: 'user' } }] },
  }
  const upstream = new AbortController()
  function start(seq, name = 'arbitrary-tool') {
    const callId = 'call-' + seq
    agent.session = projectCalls(agent.session, { type: 'tool/call', seq, data: { callId, name } })
    const exec = { agent, name, definition: {}, callId, signal: upstream.signal }
    const task = Promise.withResolvers()
    const result = execute(exec, () => task.promise)
    return { exec, result, finish: task.resolve }
  }
  const click = (seq, id = 'hello', target = agent) => interrupt({ agent: target, rawInput: seq + ' ' + id }).kind
  return { agent, upstream, start, click, execute }
}

test('only the selected tool is cancelled and it must finish cleanup before returning', async () => {
  const { start, upstream, click, agent } = setup()
  const a = start(1)
  const b = start(2)
  assert.equal(click(1, 'wrong'), 'error')
  assert.equal(click(1, 'hello', { ...agent }), 'error')
  assert.equal(a.exec.signal.aborted, false)
  assert.equal(click(1), 'success')
  assert.equal(click(1), 'error')
  assert.equal(a.exec.signal.aborted, true)
  assert.equal(b.exec.signal.aborted, false)
  assert.equal(upstream.signal.aborted, false)
  assert.equal(agent.inbox.nextStep.length, 1)
  let settled = false
  a.result.then(() => { settled = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false)
  a.finish({ isError: true })
  b.finish({ isError: false })
  assert.equal((await a.result).error.info.code, 'USER_INTERRUPTED_TOOL')
  assert.equal((await b.result).isError, false)
  assert.equal(a.exec.signal, upstream.signal)
  assert.equal(click(2), 'error')
})

test('an admitted message or a stale click cannot interrupt a later call', async () => {
  const { start, click, agent } = setup()
  const a = start(11)
  a.finish({ isError: false })
  await a.result
  const b = start(12)
  assert.equal(click(11), 'error')
  agent.inbox.nextStep = []
  assert.equal(click(12), 'error')
  agent.inbox.nextStep = [{ id: 'hello', source: { kind: 'subagent-settled' } }]
  assert.equal(click(12), 'error')
  assert.equal(b.exec.signal.aborted, false)
  b.finish({})
  await b.result
})

test('turn cancellation still reaches the tool and preserves the host outcome', async () => {
  const { start, upstream } = setup()
  const a = start(10)
  upstream.abort()
  assert.equal(a.exec.signal.aborted, true)
  const result = { isError: true }
  a.finish(result)
  assert.equal(await a.result, result)
})

test('projection removes settled calls and clears remaining calls at turn end', () => {
  const { agent, start } = setup()
  start(1)
  start(2)
  const next = projectCalls(agent.session, { type: 'tool/result', data: { message: { toolCallId: 'call-2' } } })
  assert.deepEqual(next.map(call => call.seq), [1])
  assert.deepEqual(projectCalls(next, { type: 'turn/end' }), [])
})
