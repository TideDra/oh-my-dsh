import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import LlmRuntime from '@deepseek-ai/dsh-llm';
import { CopilotLiveAdapter } from '../adapter.js';
import { CapabilityCache } from '../capability-cache.js';
import { LIVE_PROVIDER, capabilityKeys } from '../catalog.js';
import { CatalogController } from '../controller.js';
import { Config } from '../index.js';

const route = 'openai-responses';
const keys = capabilityKeys(route);
const confirm = missing => ({ values: Object.fromEntries(missing.map(key => [key, true])) });
const entry = (id, extra) => ({ id, version: '1', supported_endpoints: ['/responses'], ...extra });

function store(t) {
  const directory = mkdtempSync(join(tmpdir(), 'probe-db-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, 'capabilities.sqlite');
}

function setup(t, options = {}) {
  const state = { time: 1800000000000, account: 'one', directory: [entry('new')], baseUrl: 'https://api.individual.githubcopilot.com',
    async answer({ missing }) { return confirm(missing); }, ...options };
  const calls = [];
  const updates = [];
  const config = { ...Config({}), ...options.config };
  const now = () => state.time;
  const auth = {
    fingerprint: async () => state.account,
    resolve: async () => ({ apiKey: 'never-log-me', baseUrl: state.baseUrl }),
  };
  const controller = new CatalogController({
    config, auth, now, knownModels: options.knownModels,
    changed: () => updates.push(controller.snapshot),
    capabilityCache: options.cache ?? new CapabilityCache({ path: options.path ?? ':memory:', now }),
    fetchImpl: async url => {
      assert.equal(url, state.baseUrl + '/models');
      return Response.json({ data: state.directory });
    },
    probe: async params => {
      calls.push({ model: params.model.id, missing: params.missing, signal: params.signal });
      await params.resolveAuth(params.signal);
      return state.answer(params);
    },
  });
  t.after(() => controller.dispose());
  const drain = async () => { while (controller.probes?.running) await controller.probes.running; };
  const refresh = async () => { await controller.refresh(true); await drain(); };
  return { state, controller, config, calls, updates, drain, refresh };
}

test('publishes immediately, coalesces refreshes, and updates DSH without mutating prepared calls', async t => {
  const held = Promise.withResolvers();
  const begun = Promise.withResolvers();
  const h = setup(t, { answer: () => { begun.resolve(); return held.promise; } });
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(LlmRuntime);
  ctx.llm.registerAdapter([LIVE_PROVIDER], new CopilotLiveAdapter({
    controller: h.controller, config: h.config, auth: { injection: {} },
  }));
  const first = await h.controller.refresh();
  await begun.promise;
  const before = await ctx.llm.prepareCall({ provider: LIVE_PROVIDER, model: 'new' });
  assert.equal(before.toolUpdate, undefined);
  assert.equal(h.controller.status().capabilityProbes.running, 'new');
  await Promise.all([h.controller.refresh(true), h.controller.refresh(true)]);
  assert.equal(h.calls.length, 1);
  const prior = h.updates.length;
  held.resolve(confirm(keys));
  await h.drain();
  assert.equal(h.updates.length, prior + 1);
  assert.equal(first.models[0].compat.supportsAdditionalTools, undefined);
  assert.equal(before.toolUpdate, undefined);
  const after = await ctx.llm.prepareCall({ provider: LIVE_PROVIDER, model: 'new' });
  assert.equal(after.toolUpdate, 'addition-only');
  assert.equal(after.systemPromptUpdate, 'in-history');
  const latest = h.controller.snapshot;
  assert.equal(latest.models[0].compat.supportsStrictMode, true);
  assert.ok(!Object.hasOwn(latest.models[0].compat, 'prefixCacheReuse'));
  assert.deepEqual(latest.details[0].capabilities.prefixCacheReuse, {
    value: true, source: 'probe', verifiedAt: h.state.time,
  });
  await h.refresh();
  assert.equal(h.calls.length, 1);
  assert.equal(h.updates.length, prior + 1);
  assert.doesNotMatch(JSON.stringify(h.controller.status()), /never-log-me/);
});

test('probes only eligible unknown capabilities, never overriding explicit negatives or pi declarations', async t => {
  const h = setup(t, {
    knownModels: new Map([['new', { api: route, compat: { supportsAdditionalTools: true } }]]),
    directory: [
      entry('new', { capabilities: { supports: { strict_tools: false } } }),
      entry('none', { capabilities: { supports: { mid_convo_system_messages: false, strict_tools: true } } }),
      entry('blocked', { policy: { state: 'disabled' } }), entry('hidden', { model_picker_enabled: false }),
      entry('unconfigured', { policy: { state: 'unconfigured' } }),
    ],
    answer: async () => confirm(keys),
  });
  await h.refresh();
  assert.deepEqual(h.calls.map(c => c.model), ['new']);
  assert.deepEqual(h.calls[0].missing.sort(), ['prefixCacheReuse', 'supportsMidConvoSystemMessages']);
  const detail = h.controller.snapshot.details[0];
  assert.deepEqual(detail.capabilities.supportsStrictMode, { value: false, source: 'upstream' });
  assert.equal(detail.capabilities.supportsAdditionalTools.source, 'pi');
  assert.equal(h.controller.snapshot.models[0].compat.supportsStrictMode, false);
  h.state.directory.push(entry('next'));
  await h.refresh();
  assert.deepEqual(h.calls.map(c => c.model), ['new', 'next']);
  h.state.directory = [entry('next', { capabilities: { supports: { additional_tools: false } } })];
  await h.refresh();
  assert.equal(h.controller.snapshot.models[0].compat.supportsAdditionalTools, false);
  assert.equal(h.calls.length, 2);
});

test('reuses fresh values on restart, isolates route and version, and refreshes expired entries', async t => {
  const path = store(t);
  const a = setup(t, { path });
  await a.refresh();
  await a.controller.dispose();
  const b = setup(t, { path });
  await b.refresh();
  assert.equal(b.calls.length, 0);
  assert.equal(b.controller.snapshot.models[0].compat.supportsStrictMode, true);
  b.state.time += b.config.capabilityTtlSeconds * 1000;
  await b.refresh();
  assert.equal(b.calls.length, 1);
  b.state.directory[0].version = '2';
  await b.refresh();
  b.state.baseUrl = 'https://api.enterprise.githubcopilot.com';
  await b.refresh();
  b.state.account = 'another-account';
  await b.refresh();
  assert.equal(b.calls.length, 4);
});

test('one lease across controllers, including simultaneous manual rechecks', async t => {
  const path = store(t);
  const wait = Promise.withResolvers();
  const a = setup(t, { path, answer: async () => wait.promise });
  const b = setup(t, { path });
  await a.controller.refresh();
  assert.equal(a.calls.length, 1);
  await b.refresh();
  assert.equal(b.calls.length, 0);
  wait.resolve(confirm(keys));
  await a.drain();
  await b.refresh();
  assert.equal(b.controller.snapshot.models[0].compat.supportsAdditionalTools, true);
  assert.equal(b.controller.probes.recheck('unknown'), false);
  assert.equal(b.controller.probes.recheck('new'), true);
  assert.equal(b.controller.probes.recheck('new'), true);
  await b.drain();
  assert.equal(b.calls.length, 1);
});

test('account change and model removal invalidate a late result even if transport ignores cancellation', async t => {
  for (const mode of ['identity', 'removed', 'version', 'policy']) {
    const late = Promise.withResolvers();
    const begun = Promise.withResolvers();
    const h = setup(t, { answer: async () => { begun.resolve(); return late.promise; } });
    await h.controller.refresh();
    await begun.promise;
    if (mode === 'identity') h.state.account = 'different';
    if (mode === 'removed') h.state.directory = [];
    if (mode === 'version') h.state.directory[0].version = 'next';
    if (mode === 'policy') h.state.directory[0].policy = { state: 'unconfigured' };
    h.state.answer = async () => ({ values: {} });
    if (mode !== 'identity') await h.controller.refresh(true);
    late.resolve(confirm(keys));
    await h.drain();
    assert.ok(h.calls[0].signal.aborted);
    assert.ok(!h.controller.snapshot?.models[0]?.compat.supportsStrictMode);
    h.state.account = 'one';
    h.state.directory = [entry('new')];
    await h.refresh();
    assert.equal(h.calls.length, mode === 'version' ? 3 : 2);
    assert.equal(h.controller.snapshot.models[0].compat.supportsStrictMode, undefined);
  }
});

test('partial evidence survives backoff, subsequent probes request only the remaining keys', async t => {
  const path = store(t);
  const a = setup(t, { path, answer: async () => ({ values: { supportsStrictMode: false } }) });
  await a.refresh();
  await a.controller.dispose();
  const b = setup(t, { path });
  await b.refresh();
  assert.equal(b.calls.length, 0);
  assert.equal(b.controller.snapshot.models[0].compat.supportsStrictMode, false);
  b.state.time += b.config.capabilityRetrySeconds * 1000;
  await b.refresh();
  assert.equal(b.calls.length, 1);
  assert.ok(!b.calls[0].missing.includes('supportsStrictMode'));
  assert.equal(b.controller.snapshot.models[0].compat.supportsStrictMode, false);
  assert.equal(b.controller.snapshot.models[0].compat.supportsAdditionalTools, true);
});

test('rate limiting pauses the batch and network errors stay unknown', async t => {
  const h = setup(t, { directory: [entry('a'), entry('b')], answer: async () => ({ values: {}, retryAfterMs: 600000 }) });
  await h.refresh();
  assert.equal(h.calls.length, 1);
  assert.equal(h.controller.status().capabilityProbes.pausedUntil, h.state.time + 600000);
  h.state.time += 300000;
  await h.refresh();
  assert.equal(h.calls.length, 1);
  h.state.time += 300000;
  h.state.answer = async () => { throw new Error('never-log-me'); };
  await h.refresh();
  assert.equal(h.calls.length, 3);
  assert.doesNotMatch(JSON.stringify(h.controller.status()), /never-log-me/);
  assert.equal(h.controller.snapshot.details[0].capabilities.supportsAdditionalTools.value, null);
  h.state.answer = async () => confirm(keys);
  h.state.time += h.config.refreshIntervalSeconds * 1000;
  await h.refresh();
  assert.equal(h.calls.length, 5);
});

test('no automatic requests when disabled or local persistence is unavailable', async t => {
  const disabled = setup(t, { config: { autoProbeCapabilities: false } });
  await disabled.refresh();
  assert.equal(disabled.calls.length, 0);
  assert.equal(disabled.controller.status().capabilityProbes.enabled, false);
  const unavailable = setup(t, { cache: { read() { throw new Error('private path'); }, close() {} } });
  await unavailable.refresh();
  assert.equal(unavailable.calls.length, 0);
  assert.equal(unavailable.controller.status().capabilityProbes.cacheAvailable, false);
  assert.equal(unavailable.controller.status().modelCount, 1);
  assert.doesNotMatch(JSON.stringify(unavailable.controller.status()), /private path/);
});

test('a restart or manual check cannot bypass the account retry deadline', async t => {
  const path = store(t);
  const a = setup(t, { path, answer: async () => ({ values: {}, retryAfterMs: 600000 }) });
  await a.refresh();
  await a.controller.dispose();
  const b = setup(t, { path, directory: [entry('other')] });
  await b.refresh();
  assert.equal(b.controller.probes.recheck('other'), true);
  await b.drain();
  assert.equal(b.calls.length, 0);
  assert.equal(b.controller.probes.status().pausedUntil, b.state.time + 600000);
  b.state.account = 'other-account';
  await b.refresh();
  assert.equal(b.calls.length, 1);
});

test('a same-version declaration change cancels the old check, even if its late answer contradicts the catalog', async t => {
  const late = Promise.withResolvers();
  const begun = Promise.withResolvers();
  const h = setup(t, { answer: async () => { begun.resolve(); return late.promise; } });
  await h.controller.refresh();
  await begun.promise;
  h.state.directory = [entry('new', { capabilities: { supports: { strict_tools: false, mid_convo_system_messages: false } } })];
  await h.refresh();
  assert.ok(h.calls[0].signal.aborted);
  late.resolve(confirm(keys));
  h.state.answer = async () => ({ values: {} });
  h.state.directory = [entry('new')];
  await h.refresh();
  assert.equal(h.calls.length, 2);
  assert.equal(h.controller.snapshot.models[0].compat.supportsAdditionalTools, undefined);
});

test('timeout retains completed checks and discards late evidence', async t => {
  const late = Promise.withResolvers();
  const h = setup(t, { config: { capabilityProbeTimeoutMs: 30 }, answer: async ({ onEvidence }) => {
    onEvidence('supportsMidConvoSystemMessages', true);
    await late.promise;
    onEvidence('supportsAdditionalTools', true);
    return confirm(keys);
  } });
  const keepAlive = setTimeout(() => assert.fail('probe ignored its deadline'), 2000);
  t.after(() => clearTimeout(keepAlive));
  await h.refresh();
  assert.equal(h.controller.snapshot.models[0].compat.supportsMidConvoSystemMessages, true);
  assert.equal(h.controller.snapshot.models[0].compat.supportsAdditionalTools, undefined);
  await h.controller.dispose();
  late.resolve();
  assert.equal(h.controller.snapshot.models[0].compat.supportsAdditionalTools, undefined);
});

test('disposal cancels a hung model or final identity read without waiting for the deadline', async t => {
  for (const phase of ['model', 'identity']) {
    const started = Promise.withResolvers();
    const hung = new Promise(() => {});
    const h = setup(t, { answer: async () => {
      if (phase === 'model') { started.resolve(); return hung; }
      h.controller.auth.fingerprint = async () => { started.resolve(); return hung; };
      return confirm(keys);
    } });
    await h.controller.refresh();
    await started.promise;
    await h.controller.dispose();
    assert.equal(h.calls[0].signal.aborted, true);
    assert.equal(h.controller.snapshot.models[0].compat.supportsStrictMode, undefined);
  }
});

test('an env-only credential record follows the identity actually used by pi', async () => {
  const { createCopilotAuth } = await import('../auth.js');
  let value = 'synthetic-A';
  const auth = createCopilotAuth({
    readRecord: async () => ({ kind: 'api-key', env: {} }),
    resolve: async () => ({ value }),
  });
  const first = await auth.fingerprint();
  assert.equal((await auth.resolve()).apiKey, value);
  value = 'synthetic-B';
  assert.notEqual(await auth.fingerprint(), first);
  assert.equal((await auth.resolve()).apiKey, value);
  value = undefined;
  assert.equal(await auth.fingerprint(), undefined);
});
