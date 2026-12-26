import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Context, Service } from '@deepseek-ai/cordis';
import LlmRuntime from '@deepseek-ai/dsh-llm';
import { LIVE_PROVIDER } from '../catalog.js';
import * as plugin from '../index.js';

// Real DSH + pi-ai, with a synthetic account and deterministic Responses frames.
test('the active plugin discovers a new model, upgrades pi, reuses persisted evidence and accepts explicit rechecks', async t => {
  const home = mkdtempSync(join(tmpdir(), 'copilot-capability-host-'));
  const old = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  const ctx = new Context();
  t.after(async () => {
    await ctx.fiber.dispose();
    if (old === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = old;
    rmSync(home, { recursive: true, force: true });
  });
  const routes = new Map();
  class Connection extends Service {
    constructor(scope) {
      super(scope, 'connection');
      this.fetch = { register(route) { routes.set(route.path, route); return () => routes.delete(route.path); } };
    }
  }
  const id = 'unknown-model#canary';
  const calls = [];
  const data = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).endsWith('/models')) return Response.json({ data });
    const payload = JSON.parse(init.body);
    calls.push(payload);
    const name = init.body.match(/report_[a-f0-9]+/)?.[0];
    const label = init.body.match(/valid_[a-f0-9]+/)?.[0];
    const text = init.body.match(/ticket_[a-f0-9]+/)?.[0] ?? 'OK';
    const item = name ? { type: 'function_call', id: 'fc_1', call_id: 'c1', name, arguments: JSON.stringify({ label }) }
      : { type: 'message', id: 'msg_1', role: 'assistant', content: [{ type: 'output_text', text }] };
    const events = [
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { status: 'completed', output: [item], usage: {
        input_tokens: 1150, output_tokens: 7, input_tokens_details: { cached_tokens: name ? 1024 : 0, cache_write_tokens: name ? 0 : 1024 },
      } } },
    ];
    return new Response(events.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join(''), {
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  ctx.provide('credentials', { readRecord: async () => ({ kind: 'api-key', key: 'fake-key-test-only' }) });
  await ctx.plugin(LlmRuntime);
  await ctx.plugin(Connection);
  const config = { providers: { [LIVE_PROVIDER]: {} } };
  const request = async (path, method = 'GET', headers) => {
    const url = new URL('/api/copilot-live/' + path, 'http://local.test');
    const res = await routes.get(url.pathname).fetch(new Request(url, { method, headers }));
    const body = await res.json();
    assert.doesNotMatch(JSON.stringify(body), /fake-key-test-only|ticket_[a-f0-9]+|report_[a-f0-9]+/);
    return { status: res.status, ...body };
  };
  const drain = async () => {
    const controller = ctx.llm.adapters.get(LIVE_PROVIDER).adapter.controller;
    while (controller.probes?.running) await controller.probes.running;
  };
  const dormant = await ctx.plugin(plugin);
  assert.equal((await request('recheck?model=x', 'POST')).status, 409);
  await dormant.dispose();
  const first = await ctx.plugin(plugin, config);
  assert.deepEqual(await ctx.llm.listModels(LIVE_PROVIDER), []);
  data.push({ id, version: 'v1', supported_endpoints: ['/responses'], policy: { state: 'enabled' } });
  assert.equal((await request('refresh', 'POST')).status, 200);
  await drain();
  assert.equal(calls.length, 2);
  const status = await request('status?model=' + encodeURIComponent(id));
  assert.equal(status.value.resolvedModel.toolUpdate, 'addition-only');
  assert.equal(status.value.models[0].capabilities.supportsStrictMode.value, true);
  assert.equal(status.value.models[0].capabilities.prefixCacheReuse.value, true);
  assert.deepEqual(status.value.capabilityProbes.recheckable, [id]);
  await first.dispose();
  const second = await ctx.plugin(plugin, config);
  const model = await ctx.llm.resolveModelInfo(LIVE_PROVIDER, id);
  assert.equal(model.toolUpdate, 'addition-only');
  await drain();
  assert.equal(calls.length, 2);
  const path = 'recheck?model=' + encodeURIComponent(id);
  const headers = { 'X-Copilot-Live-Recheck': '1' };
  assert.equal((await request(path, 'POST')).status, 400);
  assert.equal((await request('recheck?model=gone', 'POST', headers)).status, 409);
  assert.equal((await request(path, 'POST', headers)).status, 202);
  await drain();
  assert.equal(calls.length, 4);
  await second.dispose();
  const third = await ctx.plugin(plugin, { ...config, autoProbeCapabilities: false });
  assert.equal((await request('refresh', 'POST')).value.capabilityProbes.enabled, false);
  assert.equal((await request(path, 'POST', headers)).status, 409);
  await third.dispose();
  const preview = await ctx.plugin(plugin);
  assert.equal((await request('prices')).status, 200);
  assert.equal(calls.length, 4);
  await preview.dispose();
});
