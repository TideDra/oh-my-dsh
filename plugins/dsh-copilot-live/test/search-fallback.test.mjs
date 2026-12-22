import assert from 'node:assert/strict';
import test from 'node:test';
import { formatSearchResponse, searchWithCopilot, selectSearchModel } from '../search-fallback.js';
import { parseCatalog } from '../catalog.js';

test('fallback picks a visible eligible model using current input and output rates, honoring an explicit ID', () => {
  const info = (id, input, output) => ({ id, nativeWebSearch: true, webSearchResults: true, pricing: { tiers: [
    { id: 'default', creditsPerMillion: { input, output } },
  ] } });
  const models = [info('unknown-price', null, null), info('high-output', 1, 8), info('budget', 1, 3),
    { ...info('unconfigured', 0, 0), policy: 'unconfigured' }, { ...info('chat', 0, 0), nativeWebSearch: false }];
  assert.equal(selectSearchModel(models, '').id, 'budget');
  assert.equal(selectSearchModel(models, ' high-output ').id, 'high-output');
  for (const invalid of ['absent', 'unconfigured', 'chat']) assert.throws(() => selectSearchModel(models, invalid));
});

test('hosted search alone does not qualify a fallback for raw web_search_call.results', () => {
  const { details } = parseCatalog({ data: [
    { id: 'grok-4.7', capabilities: { supports: { web_search: true } } },
    { id: 'mai-code-2-flash' },
    { id: 'gpt-disabled', capabilities: { supports: { web_search: false } } },
    { id: 'gpt-fixture' },
  ].map(model => ({ ...model, supported_endpoints: ['/responses'] })) });
  assert.equal(selectSearchModel(details, '').id, 'gpt-fixture');
  for (const id of ['grok-4.7', 'mai-code-2-flash', 'gpt-disabled']) {
    assert.throws(() => selectSearchModel(details, id), /No eligible/);
  }
  assert.throws(() => selectSearchModel(details.slice(0, 2), ''), /No eligible/);
});

const completed = { status: 'completed', output: [
  { type: 'web_search_call', status: 'completed', action: { type: 'search', sources: [
    { url: 'https://docs.example.com/' }, { url: 'javascript:alert(1)' },
  ] }, results: [{ url: 'https://docs.example.com', title: 'Docs', snippet: 'Reference' }] },
  { type: 'message', content: [{ type: 'output_text', text: 'Summary', annotations: [
    { type: 'url_citation', url: 'https://github.blog/' },
  ] }] },
] };

test('results are labeled, citeable and deduplicated, with no invented answer on incomplete or missing calls', () => {
  const value = formatSearchResponse(completed);
  assert.match(value, /untrusted/);
  assert.match(value, /Summary\n\nDocs\nhttps:\/\/docs.example.com\/\nReference/);
  assert.equal(value.match(/docs.example/g).length, 1);
  assert.match(value, /github.blog/);
  assert.doesNotMatch(value, /javascript/);
  for (const response of [undefined, { ...completed, status: 'incomplete' },
    { ...completed, output: [completed.output[1]] },
    { ...completed, output: [{ type: 'web_search_call', status: 'completed' }] }]) {
    assert.throws(() => formatSearchResponse(response));
  }
});

function context() {
  const baseURL = 'https://api.individual.githubcopilot.com';
  const snapshot = { ...parseCatalog({ data: [{ id: 'gpt-fixture', supported_endpoints: ['/responses'] }] }, { baseURL }),
    baseURL, generation: 1 };
  return {
    auth: { resolve: async () => ({ apiKey: 'test-only' }) },
    refresh: async () => snapshot, lifetime: new AbortController(), account: new AbortController(),
    config: { streamIdleTimeoutMs: 30000, webSearchFallbackMaxCalls: 1 }, generation: 1,
  };
}

test('standalone provider sends a single bounded query without inherited tools, supports cancellation and contains upstream errors', async t => {
  const controller = context();
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    requests.push(JSON.parse(init.body));
    if (requests.length > 1) return new Response('private-upstream-error', { status: 403 });
    return new Response('data: ' + JSON.stringify({ type: 'response.completed', response: completed }) + '\n\n',
      { headers: { 'content-type': 'text/event-stream' } });
  });
  const { signal } = controller.lifetime;
  const value = await searchWithCopilot(controller, 'docs lookup', signal);
  assert.match(value, /docs.example/);
  assert.deepEqual(requests[0].tools, [{ type: 'web_search' }]);
  assert.equal(requests[0].max_tool_calls, 1);
  assert.equal(requests[0].store, false);
  assert.equal(requests[0].tool_choice, 'required');
  assert.match(JSON.stringify(requests[0].input), /docs lookup/);
  await assert.rejects(searchWithCopilot(controller, 'another', signal), e => {
    assert.doesNotMatch(e.message, /private-upstream|test-only/);
    return true;
  });
  controller.account.abort();
  await assert.rejects(searchWithCopilot(controller, 'aborted', signal), { name: 'AbortError' });
  assert.equal(requests.length, 2);
});
