import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { test } from 'node:test'
import { buildCodexAdditionalToolsItem } from '../src/responses-wire-adapter.js'
import { upgradeHostedSearchTransport } from '../src/hosted-search-compat.js'
import { apply } from '../src/ui-entry.js'

const KEY = Symbol.for('dsh.codexMode.responsesWireFetchHook')
const search = { type: 'web_search' }
const exec = { type: 'function', name: 'exec', parameters: { type: 'object', properties: { code: { type: 'string' } } } }
// Recorded pre-search grouping behavior, which accepts only function/custom in
// additional_tools. The full historical adapter is also exercised by live smoke.
function oldGrouping(body, options) {
  if ((options.useAdditionalTools ?? true) && !body.input.some(i => i.type === 'additional_tools') && body.tools?.length) {
    return { ...body, tools: undefined, input: [buildCodexAdditionalToolsItem(body.tools, options), ...body.input] }
  }
  return body
}

function setup(t) {
  const fetch = globalThis.fetch
  const hook = globalThis[KEY]
  t.after(() => { globalThis.fetch = fetch; if (hook) globalThis[KEY] = hook; else delete globalThis[KEY] })
  const state = { als: new AsyncLocalStorage(), refCount: 1 }
  const requests = []
  const original = async (_url, init) => { requests.push({ ...init, body: JSON.parse(init.body) }); return new Response('OK') }
  const legacy = async (url, init) => {
    const store = state.als.getStore()
    return original(url, { ...init, body: JSON.stringify(store ? oldGrouping(JSON.parse(init.body), store.options) : JSON.parse(init.body)) })
  }
  state.originalFetch = original
  state.wrappedFetch = legacy
  globalThis.fetch = legacy
  globalThis[KEY] = state
  const store = { options: { sessionKey: 'same-session' }, calls: new Map(), activeEntries: new Set() }
  const send = async (body, current = store) => {
    await state.als.run(current, () => globalThis.fetch('https://api.individual.githubcopilot.com/responses', {
      method: 'POST', headers: { 'content-length': '999', 'x-existing': 'preserved' }, body: JSON.stringify(body),
    }))
    return requests.pop()
  }
  return { state, store, send, legacy, original }
}

test('upgrade an already retained preset, preserving local namespaces and the same session state', async t => {
  const { state, store, send, legacy } = setup(t)
  const body = { model: 'gpt-6.3-astra', tools: [exec, search], input: [] }
  const before = await send(body)
  assert.ok(before.body.input[0].tools[0].tools.some(t => t.type === 'web_search'))
  assert.equal(upgradeHostedSearchTransport(), true)
  assert.notEqual(globalThis.fetch, legacy)
  assert.equal(state.wrappedFetch, globalThis.fetch)
  const after = await send(body)
  assert.deepEqual(after.body.tools, [search])
  assert.deepEqual(after.body.input, [buildCodexAdditionalToolsItem([exec], store.options)])
  assert.equal(after.headers.has('content-length'), false)
  assert.equal(after.headers.get('x-existing'), 'preserved')
  assert.deepEqual(store.options, { sessionKey: 'same-session' })
  assert.equal(upgradeHostedSearchTransport(), false)
})

test('hosted-only, continuation, and already-grouped requests retain a root hosted declaration', async t => {
  const { send } = setup(t)
  upgradeHostedSearchTransport()
  for (const body of [
    { tools: [search], input: [] },
    { tools: [search], input: [], previous_response_id: 'resp_test' },
    { tools: [search], input: [buildCodexAdditionalToolsItem([exec], { sessionKey: 'previous' })] },
  ]) {
    const result = await send(body)
    assert.deepEqual(result.body, body)
  }
})

test('ordinary tools and ambient requests retain their original transport path', async t => {
  const { send } = setup(t)
  upgradeHostedSearchTransport()
  const body = { tools: [exec], input: [] }
  assert.deepEqual((await send(body)).body, JSON.parse(JSON.stringify(oldGrouping(body, { sessionKey: 'same-session' }))))
  const ambient = { tools: [search], input: [] }
  assert.deepEqual((await send(ambient, null)).body, ambient)
})

test('disabled namespace grouping and interleaved requests keep independent options', async t => {
  const { send, store } = setup(t)
  upgradeHostedSearchTransport()
  const body = { tools: [exec, search], input: [] }
  const direct = { ...store, options: { ...store.options, useAdditionalTools: false } }
  const [a, b] = await Promise.all([send(body), send(body, direct)])
  assert.ok([a, b].some(r => r.body.input.length === 1))
  assert.ok([a, b].some(r => r.body.tools.length === 2))
  assert.equal(store.options.useAdditionalTools, undefined)
  assert.equal(direct.options.useAdditionalTools, false)
})

test('the existing owner can release upgraded fetch without leaking wrappers', t => {
  const { state, original } = setup(t)
  const events = new Map()
  apply({ on(name, fn) { events.set(name, fn) } })
  assert.equal(typeof events.get('llm/stream'), 'function')
  assert.equal(globalThis.fetch, state.wrappedFetch)
  // The actual pre-search owner's cleanup uses these exact shared references.
  state.refCount--
  if (state.refCount === 0 && globalThis.fetch === state.wrappedFetch) globalThis.fetch = state.originalFetch
  assert.equal(globalThis.fetch, original)
})

test('a later preset install is upgraded on the next request, without replacing an unknown fetch wrapper', t => {
  const { state, legacy } = setup(t)
  const listeners = new Map()
  state.refCount = 0
  apply({ on(name, fn) { listeners.set(name, fn) } })
  assert.equal(globalThis.fetch, legacy)
  state.refCount = 1
  assert.equal(listeners.get('llm/stream')({}, () => 'next'), 'next')
  assert.equal(state.wrappedFetch, globalThis.fetch)
  const foreign = async () => new Response()
  globalThis.fetch = foreign
  assert.equal(upgradeHostedSearchTransport(), false)
  assert.equal(globalThis.fetch, foreign)
})
