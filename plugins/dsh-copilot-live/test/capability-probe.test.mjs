import test from 'node:test';
import assert from 'node:assert/strict';
import { capabilityKeys, parseCatalog } from '../catalog.js';
import { probeCapabilities } from '../capability-probe.js';

const baseUrl = 'https://api.enterprise.githubcopilot.com';
function fixture(path = '/responses') {
  const { models: [model], details: [detail] } = parseCatalog({
    data: [{ id: 'arbitrary-new-chat', supported_endpoints: [path] }],
  }, { baseURL: baseUrl });
  const requests = [];
  const options = {
    model, detail, apiVersion: 'test-version', missing: capabilityKeys(model.api),
    signal: AbortSignal.timeout(10_000),
    resolveAuth: async () => ({ apiKey: 'test-only', baseUrl }),
    async fetchImpl(url, init) {
      const body = JSON.parse(init.body);
      requests.push({ body, url: String(url), redirect: init.redirect });
      return fixtureResponse(body, model.api);
    },
  };
  return { options, requests };
}

function fixtureResponse(body, api, override = {}) {
  const wire = JSON.stringify(body);
  const name = override.name ?? wire.match(/report_[a-f0-9]+/)?.[0];
  const text = override.text ?? wire.match(/ticket_[a-f0-9]+/)?.[0] ?? 'OK';
  const label = override.label ?? wire.match(/valid_[a-f0-9]+/)?.[0];
  const args = JSON.stringify({ label });
  const cached = override.cached ?? (name ? 1024 : 0);
  const written = name ? 0 : 1024;
  let events;
  if (api === 'openai-responses') {
    const item = name ? { type: 'function_call', name, id: 'fc_1', arguments: args, call_id: 'c1' }
      : { type: 'message', role: 'assistant', id: 'msg1', content: [{ type: 'output_text', text }] };
    events = [
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { status: 'completed', output: [item],
        usage: { input_tokens: 1100, input_tokens_details: { cached_tokens: cached, cache_write_tokens: written }, output_tokens: 6 } } },
    ];
  } else if (api === 'openai-completions') {
    const delta = name ? { tool_calls: [{ index: 0, type: 'function', id: 'c1', function: { name, arguments: args } }] } : { content: text };
    events = [{ choices: [{ index: 0, delta, finish_reason: name ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: 1100, prompt_tokens_details: { cached_tokens: cached, cache_write_tokens: written }, completion_tokens: 6 } }];
  } else {
    events = [
      { type: 'message_start', message: { model: body.model, id: 'm1',
        usage: { input_tokens: 1100 - cached, cache_read_input_tokens: cached, cache_creation_input_tokens: written } } },
      { type: 'content_block_start', index: 0, content_block: name ? { type: 'tool_use', id: 't1', name }
        : { type: 'text', text } },
      ...name ? [{ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: args } }] : [],
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: name ? 'tool_use' : 'end_turn' } },
      { type: 'message_stop' },
    ];
  }
  return new Response(events.map(event =>
    (event.type ? 'event: ' + event.type + '\n' : '') + 'data: ' + JSON.stringify(event) + '\n\n').join(''),
  { headers: { 'content-type': 'text/event-stream' } });
}

for (const endpoint of ['/responses', '/chat/completions', '/v1/messages']) {
  test('pi serialization proves both history updates and constrained calls on ' + endpoint, async () => {
    const { options, requests } = fixture(endpoint);
    const original = structuredClone(options.model);
    let auth = 0;
    const result = await probeCapabilities({ ...options, resolveAuth: () => { auth++; return options.resolveAuth(); } });
    assert.deepEqual(requests.map(r => r.redirect), ['error', 'error']);
    assert.equal(auth, 2);
    assert.ok(requests.every(r => r.url.startsWith(baseUrl + '/')));
    assert.ok(requests.every(r => r.body.model === options.model.id));
    assert.deepEqual(result, { values: Object.fromEntries(options.missing.map(k => [k, true])) });
    assert.deepEqual(options.model, original);
    assert.doesNotMatch(JSON.stringify(requests[0].body), /report_/);
    assert.match(JSON.stringify(requests[1].body), /"strict":true/);
    assert.match(JSON.stringify(requests[1].body), /LEGACY/);
    assert.doesNotMatch(JSON.stringify(requests[1].body.tools ?? []), /report_/);
    assert.doesNotMatch(JSON.stringify(result), /ticket_|test-only|report_|valid_/);
  });
}

test('only the missing strict tool capability needs one request, no capability guessed from a contradictory label', async () => {
  const { options, requests } = fixture();
  options.missing = ['supportsStrictMode'];
  assert.deepEqual(await probeCapabilities(options), { values: { supportsStrictMode: true } });
  assert.equal(requests.length, 1);
  assert.doesNotMatch(JSON.stringify(requests), /sample sample|ticket_/);
  for (const override of [{ label: 'LEGACY' }, { name: 'random-other-tool' }, { label: '' }]) {
    const fetchImpl = async (_url, init) => fixtureResponse(JSON.parse(init.body), options.model.api, override);
    assert.deepEqual(await probeCapabilities({ ...options, fetchImpl }), { values: {} });
  }
});

test('a real dynamic call alone proves neither strict arguments nor a cold cache miss', async () => {
  const { options } = fixture();
  const fetchImpl = async (_url, init) => fixtureResponse(JSON.parse(init.body), options.model.api, { label: 'LEGACY', cached: 0 });
  assert.deepEqual(await probeCapabilities({ ...options, fetchImpl }), { values: {
    supportsMidConvoSystemMessages: true, supportsAdditionalTools: true,
  } });
});

test('an ignored system message or a never-seen tool cannot establish its capability', async () => {
  const { options } = fixture();
  for (const override of [{ text: 'WRONG' }, { name: 'never_present' }]) {
    const fetchImpl = async (_url, init) => fixtureResponse(JSON.parse(init.body), options.model.api, override);
    const { values } = await probeCapabilities({ ...options, fetchImpl });
    assert.equal(values.supportsMidConvoSystemMessages, undefined);
    assert.equal(values.supportsAdditionalTools, undefined);
    assert.equal(values.prefixCacheReuse, undefined);
  }
});

test('strict rejection is retried only for an independent dynamic capability, with no strict parameter', async () => {
  const { options } = fixture();
  const bodies = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (bodies.length === 2) return Response.json({ error: { message: 'Strict tool calls not supported' } }, { status: 400 });
    return fixtureResponse(body, options.model.api);
  };
  const { values } = await probeCapabilities({ ...options, fetchImpl });
  assert.equal(bodies.length, 3);
  assert.equal(values.supportsStrictMode, false);
  assert.equal(values.supportsAdditionalTools, true);
  assert.doesNotMatch(JSON.stringify(bodies.at(-1)), /"strict":true/);
});

test('initial additional_tools rejection does not turn off mid-system support or strict calling', async () => {
  const { options } = fixture();
  let attempts = 0;
  const fetchImpl = async (_url, init) => {
    if (++attempts === 1) return Response.json({ error: { message: 'unsupported value: additional_tools' } }, { status: 422 });
    return fixtureResponse(JSON.parse(init.body), options.model.api);
  };
  const { values } = await probeCapabilities({ ...options, fetchImpl });
  assert.equal(attempts, 3);
  assert.deepEqual(values, { supportsAdditionalTools: false, supportsMidConvoSystemMessages: true, supportsStrictMode: true });
});

test('failures and rate limits cannot leak diagnostics or disable unknown capabilities', async () => {
  const { options } = fixture();
  for (const status of [400, 403, 429, 503]) {
    let attempts = 0;
    const fetchImpl = async () => {
      attempts++;
      return Response.json({ error: { message: 'invalid unrelated field test-only' } }, { status, headers: { 'retry-after': '17' } });
    };
    const result = await probeCapabilities({ ...options, fetchImpl });
    assert.deepEqual(result, status === 429 ? { values: {}, retryAfterMs: 17000 }
      : status === 503 ? { values: {}, transient: true } : { values: {} });
    assert.equal(attempts, 1);
  }
  assert.deepEqual(await probeCapabilities({ ...options, fetchImpl: async () => { throw new Error('test-only'); } }),
    { values: {}, transient: true });
});

test('account changes, unconfigured policy and cancellation prevent inference', async () => {
  const { options, requests } = fixture();
  for (const endpoint of ['https://api.individual.githubcopilot.com', 'https://not-copilot.invalid']) {
    const resolveAuth = async () => ({ apiKey: 'test-only', baseUrl: endpoint });
    assert.deepEqual(await probeCapabilities({ ...options, resolveAuth }), { values: {}, transient: true });
  }
  assert.deepEqual(await probeCapabilities({ ...options, detail: { ...options.detail, policy: 'unconfigured' } }), { values: {} });
  const abort = new AbortController();
  const resolveAuth = () => { abort.abort(); return options.resolveAuth(); };
  await assert.rejects(() => probeCapabilities({ ...options, resolveAuth, signal: abort.signal }), { name: 'AbortError' });
  assert.equal(requests.length, 0);
});

test('mentioning strict or additional_tools in an error help list is not an explicit rejection', async () => {
  const { options } = fixture();
  const fetchImpl = async () => Response.json({ error: {
    code: 'unsupported_parameter', param: 'temperature',
    message: 'Unsupported parameter: temperature. Supported types include additional_tools and strict.',
  } }, { status: 400 });
  assert.deepEqual(await probeCapabilities({ ...options, fetchImpl }), { values: {} });
});

test('partial cache reads cannot establish full reuse of a previously written prefix', async () => {
  const { options } = fixture();
  options.model.compat = { supportsMidConvoSystemMessages: true, supportsAdditionalTools: true };
  options.missing = ['prefixCacheReuse'];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    return fixtureResponse(body, options.model.api, { cached: init.body.includes('report_') ? 128 : 0 });
  };
  assert.deepEqual(await probeCapabilities({ ...options, fetchImpl }), { values: {} });
  assert.deepEqual(await probeCapabilities(options), { values: { prefixCacheReuse: true } });
});

test('a rate limit after a successful warm-up keeps only the first verified capability', async () => {
  const { options } = fixture();
  let attempts = 0;
  const fetchImpl = async (_url, init) => ++attempts === 1
    ? fixtureResponse(JSON.parse(init.body), options.model.api)
    : new Response('rate limited', { status: 429, headers: { 'retry-after-ms': '6500' } });
  assert.deepEqual(await probeCapabilities({ ...options, fetchImpl }),
    { values: { supportsMidConvoSystemMessages: true }, retryAfterMs: 6500 });
  assert.equal(attempts, 2);
});

test('paired calls give the anchor the same wire declaration for a cold model', async () => {
  for (const api of ['/responses', '/chat/completions']) {
    const { options, requests } = fixture(api);
    await probeCapabilities(options);
    const [first, second] = requests.map(x => x.body);
    assert.deepEqual(first.tools, second.tools);
    const history = first.input ?? first.messages;
    assert.deepEqual((second.input ?? second.messages).slice(0, history.length), history);
  }
});
