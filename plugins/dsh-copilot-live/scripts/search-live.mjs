// Explicit, billable smoke test. Uses an isolated DSH Context and the current login.
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import LocalCredentials from '@deepseek-ai/dsh-credentials-local';
import LlmRuntime from '@deepseek-ai/dsh-llm';
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import * as native from '@deepseek-ai/dsh-tool-registry-native';
import * as plugin from '../index.js';
import { LIVE_PROVIDER as provider } from '../catalog.js';

const ctx = new Context();
const model = process.env.COPILOT_SMOKE_MODEL ?? 'gpt-6.3-astra';
const query = 'site:github.blog/changelog/ "Improved web search in Copilot on github.com" February 2026';
const signal = AbortSignal.timeout(90000);
try {
  await ctx.plugin(LocalCredentials, { watch: false }).await();
  await ctx.plugin(LlmRuntime).await();
  ctx.provide('sessionProjections', { async register() { return {}; } });
  await ctx.plugin(SystemPrompt).await();
  await ctx.plugin(ToolsService).await();
  await ctx.plugin(native).await();
  await ctx.plugin(plugin, { autoProbeCapabilities: false, providers: { [provider]: {} } }).await();
  if (process.env.COPILOT_TEST_CODEX) {
    const { installCodexResponsesWireAdapter } = await import(process.env.COPILOT_TEST_CODEX);
    await installCodexResponsesWireAdapter(ctx);
  }
  const tool = ctx.tools.get('web_search');
  assert.ok(tool?.parameters?.properties?.query);
  const events = [];
  ctx.on('copilot-live/web-search', event => events.push(event));
  const call = await ctx.llm.prepareCall({ provider, model }, signal);
  const messages = [{ role: 'user', content: [{ type: 'text',
    text: query + ' Use the native web search tool. Cite the original URL with date in one sentence.' }] }];
  const tools = [tool, { name: 'report_value', description: 'Unused local tool.', parameters: {
    type: 'object', properties: {}, additionalProperties: false,
  } }];
  const chunks = await Array.fromAsync(ctx.llm.stream({ ...call.config, messages, tools, signal }));
  const finish = chunks.findLast(c => c.type === 'finish');
  const blocks = chunks.filter(c => c.type === 'block-end').map(c => c.block);
  console.log('native', model, events.map(e => e.action ?? e.status), finish?.reason.kind);
  assert.equal(finish?.reason.kind, 'stop');
  assert.ok(!blocks.some(b => b.type === 'tool-call'));
  assert.ok(events.some(e => e.status === 'completed' && e.action === 'search'));
  assert.match(blocks.map(b => b.text).join(''), /2026-02-25-improved-web-search-in-copilot-on-github-com/);
  const { results } = await ctx.tools.execute({ signal, calls: [
    { type: 'tool-call', id: 'local-search', name: tool.name, arguments: JSON.stringify({ query }) },
  ] });
  const result = results[0].result;
  assert.equal(result.isError, false, 'Standalone search failed');
  assert.ok(result.value.includes('2026-02-25-improved-web-search-in-copilot-on-github-com'),
    'Standalone search did not retrieve the original announcement');
  console.log('Native search and independent DSH tool dispatch both returned the original URL.');
} finally {
  await ctx.fiber.dispose();
}
