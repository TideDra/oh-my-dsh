import assert from 'node:assert/strict';
import test from 'node:test';
import { Context, Service } from '@deepseek-ai/cordis';
import { createScope } from '@deepseek-ai/dsh-scope';
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt';
import * as native from '@deepseek-ai/dsh-tool-registry-native';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import { registerWebSearch, WEB_SEARCH_NAME } from '../search-tool.js';

import LlmRuntime from '@deepseek-ai/dsh-llm';
import * as plugin from '../index.js';
import { LIVE_PROVIDER } from '../catalog.js';

async function harness(t) {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  // No persistent sessions are needed for standalone native calls.
  ctx.provide('sessionProjections', { async register() { return {}; } });
  await ctx.plugin(SystemPrompt).await();
  await ctx.plugin(ToolsService).await();
  await ctx.plugin(native).await();
  return ctx;
}

async function call(ctx, args, signal = new AbortController().signal) {
  const { results } = await ctx.tools.execute({
    calls: [{ type: 'tool-call', id: 'search', name: 'web_search', arguments: JSON.stringify(args) }],
    signal,
  });
  return results[0].result;
}

test('native dispatch renders search text and respects disposal', async (t) => {
  const ctx = await harness(t);
  const off = registerWebSearch(ctx, async (query, signal) => {
    assert.ok(signal instanceof AbortSignal);
    return 'Sources: ' + query;
  });
  assert.equal(WEB_SEARCH_NAME, 'web_search');
  const result = await call(ctx, { query: '  news  ' });
  assert.equal(result.isError, false);
  assert.equal(result.value, 'Sources: news');
  assert.deepEqual(result.content, [{ type: 'text', text: result.value }]);
  off();
  assert.equal(ctx.tools.get(WEB_SEARCH_NAME), undefined);
});

test('native dispatch rejects invalid arguments and propagates failures', async (t) => {
  const ctx = await harness(t);
  let calls = 0;
  registerWebSearch(ctx, async (query) => {
    calls++;
    if (query === 'empty') return '';
    throw new Error('Search unavailable');
  });
  for (const args of [{}, { query: 42 }, { query: ' ' }, { query: 'x', extra: true }]) {
    assert.equal((await call(ctx, args)).isError, true);
  }
  assert.equal(calls, 0);
  assert.equal((await call(ctx, { query: 'empty' })).isError, true);
  const result = await call(ctx, { query: 'news' });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /Search unavailable/);
  assert.equal(calls, 2);
});

test('scoped registration is local and follows the scope lifetime', async (t) => {
  const ctx = await harness(t);
  const agent = {};
  let scope;
  await ctx.plugin({
    inject: ['tools'],
    apply(inner) { scope = createScope(inner, agent); },
  }).await();
  registerWebSearch(scope.ctx, async () => 'local');
  assert.ok(ctx.tools.get(WEB_SEARCH_NAME, agent));
  assert.equal(ctx.tools.get(WEB_SEARCH_NAME), undefined);
  await scope.dispose();
  assert.equal(ctx.tools.get(WEB_SEARCH_NAME, agent), undefined);
});

test('the in-flight search observes caller cancellation', async (t) => {
  const ctx = await harness(t);
  const controller = new AbortController();
  let observed;
  registerWebSearch(ctx, async (_query, signal) => {
    observed = signal;
    controller.abort();
    signal.throwIfAborted();
    return 'unexpected';
  });
  const result = await call(ctx, { query: 'news' }, controller.signal);
  assert.equal(observed.aborted, true);
  assert.equal(result.isError, true);
});

async function mount(ctx) {
  class Credentials extends Service {
    constructor(root) { super(root, 'credentials'); }
    async readRecord() {}
    async resolve() {}
    async describeRecord() { return { configured: false }; }
  }
  await ctx.plugin(Credentials).await();
  await ctx.plugin(LlmRuntime).await();
  let providers = {};
  let bound;
  const config = { ...plugin.Config({}), providers: { get: () => providers } };
  const fiber = ctx.plugin({ inject: plugin.inject, apply(inner) { bound = inner; plugin.apply(inner, config); } });
  await fiber.await();
  return {
    configure(enabled) {
      providers = enabled ? { [LIVE_PROVIDER]: {} } : {};
      bound.emit('loader/volatile-update', [['providers']]);
    },
    dispose: () => fiber.dispose(),
  };
}

test('manual addition and removal own exactly one registration, including repeated cycles and denied scopes', async t => {
  const ctx = await harness(t);
  const plugin = await mount(ctx);
  for (let n = 0; n < 2; n++) {
    assert.equal(ctx.tools.get('web_search'), undefined);
    plugin.configure(true);
    plugin.configure(true);
    assert.equal(ctx.tools.getAll().filter(t => t.name === 'web_search').length, 1);
    const agent = {};
    let scoped;
    await ctx.plugin({ inject: ['tools'], apply(inner) {
      scoped = createScope(inner, agent);
      scoped.ctx.tools.restrict({ deny: ['web_search'] });
    } }).await();
    assert.equal(ctx.tools.get('web_search', agent), undefined);
    await scoped.dispose();
    plugin.configure(false);
  }
  assert.equal(ctx.tools.get('web_search'), undefined);
  await plugin.dispose();
});

test('a search tool owned by a different plugin survives registration, removal and disposal', async t => {
  const ctx = await harness(t);
  const existing = { ...registerWebSearch({ tools: { register: tool => tool } }, async () => 'other'),
    description: 'Existing search' };
  ctx.tools.register(existing);
  const plugin = await mount(ctx);
  plugin.configure(true);
  assert.equal(ctx.tools.get('web_search'), existing);
  plugin.configure(false);
  await plugin.dispose();
  assert.equal(ctx.tools.get('web_search'), existing);
});
