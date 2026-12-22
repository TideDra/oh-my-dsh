import test from 'node:test';
import assert from 'node:assert/strict';
import { CopilotLiveAdapter } from '../adapter.js';
import { LIVE_PROVIDER, parseCatalog } from '../catalog.js';
import { nativeSearchRequest } from '../search-native.js';
import { registerWebSearch } from '../search-tool.js';

const auth = { injection: {
  credentials: { read: async () => ({ type: 'api_key', key: 'test-fixture' }) },
  authContext: { env: async () => undefined, fileExists: async () => false },
} };
const search = registerWebSearch({ tools: { register: definition => definition } }, () => assert.fail());
const local = { name: 'local', description: 'Example', parameters: { type: 'object', properties: {} } };
const external = { ...search, description: 'A different web provider' };
const user = { role: 'user', content: [{ type: 'text', text: 'lookup' }] };
const update = type => ({ role: 'developer', content: [{ type, toolName: search.name }] });

function setup(t, { webSearch = true, compat, supports = {}, id = 'gpt-fixture' } = {}) {
  const snapshot = parseCatalog({ data: [{ id, supported_endpoints: ['/responses'],
    capabilities: { supports } }] }, { knownModels: compat && new Map([[id, { api: 'openai-responses', compat }]]) });
  snapshot.baseURL = snapshot.models[0].baseUrl;
  const observed = [];
  const adapter = new CopilotLiveAdapter({
    auth, controller: { refresh: async () => snapshot },
    config: { streamIdleTimeoutMs: 60000, webSearch },
    onWebSearch: event => observed.push(event),
  });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    requests.push(JSON.parse(init.body));
    const events = [
      { type: 'response.web_search_call.searching' },
      { type: 'response.output_item.done', output_index: 0, item: { type: 'web_search_call',
        action: { type: 'find_in_page', pattern: 'private' }, status: 'completed' } },
      { type: 'response.output_text.annotation.added', annotation: { type: 'url_citation', url: 'https://private.example' } },
      { type: 'response.output_item.done', output_index: 1, item: { type: 'message', id: 'msg_1',
        role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] } },
      { type: 'response.completed', response: { status: 'completed' } },
    ];
    return new Response(events.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join(''), {
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  return { observed, async send(tools, messages = [user]) {
    const chunks = await Array.fromAsync(adapter.stream({ provider: LIVE_PROVIDER, model: id, tools, messages }));
    assert.equal(chunks.at(-1).reason.kind, 'stop');
    assert.ok(!chunks.some(c => c.type === 'block-end' && c.block.type === 'tool-call'));
    assert.equal(requests.length, 1);
    const request = requests.pop();
    assert.ok(!request.include?.includes('web_search_call.results'));
    return request;
  } };
}

test('DSH + pi-ai: mix local functions and hosted tool, preserving ordinary calls and filtering notifications', async t => {
  const { send, observed } = setup(t);
  const request = await send([local, search]);
  assert.deepEqual(request.tools.map(x => [x.type, x.name]), [['function', 'local'], ['web_search', undefined]]);
  assert.deepEqual(observed.map(e => e.status), ['searching', 'completed', 'citation']);
  assert.equal(observed[1].action, 'find_in_page');
  assert.doesNotMatch(JSON.stringify(observed), /private/);
  assert.deepEqual((await send([external])).tools.map(t => t.type), ['function']);
  assert.equal((await send([local])).tools.length, 1);
  assert.equal(observed.length, 3);
});

for (const compat of [{ supportsAdditionalTools: true }, { supportsToolSearch: true }]) {
  test('deferred tools, removals and additions with ' + Object.keys(compat)[0], async t => {
    const { send } = setup(t, { compat: { ...compat, supportsMidConvoSystemMessages: true } });
    const tools = [local, { ...search, deferLoading: true }];
    assert.doesNotMatch(JSON.stringify(await send(tools)), /web_search/);
    const added = await send(tools, [user, update('tool-addition'), user]);
    assert.equal(added.tools.filter(t => t.type === 'web_search').length, 1);
    assert.doesNotMatch(JSON.stringify(added.input), /web_search/);
    const removed = await send(tools, [user, update('tool-addition'), user, update('tool-removal'), user]);
    assert.doesNotMatch(JSON.stringify(removed), /web_search/);
    assert.match(JSON.stringify(removed), /"name":"local"/);
  });
}

for (const opts of [
  { id: 'grok-4.7' }, { id: 'mai-code-2' }, { id: 'other-responses' },
  { id: 'other-responses', supports: { web_search: true } },
]) {
  test('serialize one hosted search tool for Responses with ' + JSON.stringify(opts), async t => {
    const { send } = setup(t, opts);
    const request = await send([search]);
    assert.deepEqual(request.tools, [{ type: 'web_search' }]);
  });
}

test('non-Responses protocols never enable native search, even with explicit support', () => {
  for (const endpoint of ['/chat/completions', '/messages']) {
    for (const supports of [{}, { web_search: true }]) {
      const { details } = parseCatalog({ data: [{ id: 'gpt-fixture', supported_endpoints: [endpoint],
        capabilities: { supports } }] });
      assert.equal(details[0].nativeWebSearch, false, endpoint);
    }
  }
});

for (const opts of [
  { webSearch: false }, { supports: { web_search: false } },
  { id: 'grok-4.7', supports: { web_search: false } },
]) {
  test('preserve function tool with ' + JSON.stringify(opts), async t => {
    const { send, observed } = setup(t, opts);
    const result = await send([search]);
    assert.deepEqual(result.tools.map(tool => [tool.type, tool.name]), [['function', search.name]]);
    assert.deepEqual(observed, []);
  });
}

test('existing hooks, tools, and immutable transcript survive a native conversion', async () => {
  let called = 0;
  const context = Object.freeze({ messages: [Object.freeze({ role: 'system', toolsAdded: [search] })] });
  const { options } = nativeSearchRequest(context, {
    onProviderStreamEvent() { called++; },
    onPayload(p) { return { ...p, tools: [{ type: 'web_search', external_web_access: false }] }; },
  }, () => { throw new Error('listener'); });
  const payload = await options.onPayload({ tool_choice: 'none' });
  assert.deepEqual(payload, { tool_choice: 'none', tools: [{ type: 'web_search', external_web_access: false }] });
  await options.onProviderStreamEvent({ type: 'response.web_search_call.searching' }, { id: 'fixture' });
  assert.equal(called, 1);
  assert.equal(context.messages[0].toolsAdded[0], search);
});
