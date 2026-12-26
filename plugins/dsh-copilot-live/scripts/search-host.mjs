// Opt-in: DSH_RUNTIME_ROOT=... node --import ./scripts/runtime-loader.mjs --test scripts/search-host.mjs
// Uses the signed-in account's live catalog. No model or search requests.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import WebServer from '@deepseek-ai/dsh-host-webserver';
import * as connection from '@deepseek-ai/dsh-client-connection';
import LocalCredentials from '@deepseek-ai/dsh-credentials-local';
import LlmRuntime from '@deepseek-ai/dsh-llm';
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import * as native from '@deepseek-ai/dsh-tool-registry-native';
import * as plugin from '../index.js';
import { LIVE_PROVIDER } from '../catalog.js';

test('isolated gateway: owner-only live catalog and web_search lifetime', async t => {
  const ctx = new Context();
  const peers = new Map();
  t.after(async () => {
    try { await Promise.all([...peers.values()].map(peer => peer.dispose())); }
    finally { await ctx.fiber.dispose(); }
  });
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 }).await();
  await ctx.plugin(connection).await();
  await ctx.plugin(LocalCredentials, { watch: false }).await();
  await ctx.plugin(LlmRuntime).await();

  function peer(principal) {
    const auth = 'Bearer ' + randomUUID();
    peers.set(auth, new connection.Peer(ctx, { principal }));
    return { authorization: auth };
  }
  const owner = peer({ kind: 'owner' });
  const guest = peer({ kind: 'guest', id: 'test-guest' });
  ctx['connection.authentication'].register({
    authenticate({ headers }) {
      return peers.get(headers instanceof Headers ? headers.get('authorization') : headers.authorization);
    },
  });

  // Add only in this context. Mount tools later to exercise optional injection.
  const live = ctx.plugin(plugin, { autoProbeCapabilities: false, providers: { [LIVE_PROVIDER]: {} } });
  await live.await();
  assert.ok(ctx.webServer.port);
  const status = headers => fetch(new URL('/api/copilot-live/status', ctx.webServer.getOrigin()), {
    headers, redirect: 'error', signal: AbortSignal.timeout(45000),
  });
  await t.test('status requires owner and reflects the live provider', async t => {
    assert.equal((await status()).status, 401);
    assert.equal((await status(guest)).status, 403);
    const response = await status(owner);
    assert.equal(response.status, 200);
    const { ok, value } = await response.json();
    assert.equal(ok, true);
    assert.equal(value.configured, true);
    assert.equal(value.provider?.id, LIVE_PROVIDER);
    assert.equal(value.state, 'ready');
    assert.ok(value.modelCount > 0);
    assert.equal(value.models.length, value.modelCount);
    assert.equal(value.registeredModels.length, value.modelCount);
    t.diagnostic('status: anonymous 401, guest 403, owner 200; live models: ' + value.modelCount);
  });

  // Standalone tool registration does not need a persisted session.
  ctx.provide('sessionProjections', { async register() { return {}; } });
  await ctx.plugin(SystemPrompt).await();
  await ctx.plugin(ToolsService).await();
  await ctx.plugin(native).await();
  await t.test('late tools injection registers web_search; disposal unregisters it', async () => {
    try {
      assert.equal(ctx.tools.get('web_search')?.name, 'web_search');
    } finally {
      await live.dispose();
    }
    assert.equal(ctx.tools.get('web_search'), undefined);
  });

  await t.test('webSearch: false keeps the provider but disables the tool', async () => {
    const disabled = ctx.plugin(plugin, { autoProbeCapabilities: false, providers: { [LIVE_PROVIDER]: {} }, webSearch: false });
    await disabled.await();
    assert.ok(ctx.llm.listProviders().some(provider => provider.id === LIVE_PROVIDER));
    assert.equal(ctx.tools.get('web_search'), undefined);
    await disabled.dispose();
  });
});
