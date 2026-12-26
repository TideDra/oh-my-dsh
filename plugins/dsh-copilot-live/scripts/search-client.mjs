// Optional full model -> DSH -> Copilot web_search -> model round trip.
// Set COPILOT_CLIENT_MODEL to a catalog model without hosted search.
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import LocalCredentials from '@deepseek-ai/dsh-credentials-local';
import LlmRuntime from '@deepseek-ai/dsh-llm';
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import * as native from '@deepseek-ai/dsh-tool-registry-native';
import * as plugin from '../index.js';
import { LIVE_PROVIDER as provider } from '../catalog.js';

const model = process.env.COPILOT_CLIENT_MODEL;
assert.ok(model, 'Specify COPILOT_CLIENT_MODEL');
const ctx = new Context();
try {
  await ctx.plugin(LocalCredentials, { watch: false }).await();
  await ctx.plugin(LlmRuntime).await();
  ctx.provide('sessionProjections', { async register() { return {}; } });
  await ctx.plugin(SystemPrompt).await();
  await ctx.plugin(ToolsService).await();
  await ctx.plugin(native).await();
  await ctx.plugin(plugin, { autoProbeCapabilities: false, providers: { [provider]: {} } }).await();
  const signal = AbortSignal.timeout(90000);
  const tools = [ctx.tools.get('web_search')];
  const call = await ctx.llm.prepareCall({ provider, model }, signal);
  const messages = [{ role: 'user', content: [{ type: 'text', text:
    'Use web_search exactly once to look up the official HTTP Semantics RFC at rfc-editor.org. Return the RFC number and cite the official link.' }] }];
  async function invoke() {
    const chunks = await Array.fromAsync(ctx.llm.stream({ ...call.config, messages, tools, signal }));
    const finish = chunks.findLast(c => c.type === 'finish');
    const blocks = chunks.filter(c => c.type === 'block-end').map(c => c.block);
    return { blocks, finish };
  }
  const { blocks, finish } = await invoke();
  assert.equal(finish.reason.kind, 'tool-calls');
  const calls = blocks.filter(b => b.type === 'tool-call');
  assert.deepEqual(calls.map(b => b.name), ['web_search']);
  const { results } = await ctx.tools.execute({ calls, signal });
  const result = results[0].result;
  assert.ok(!result.isError && result.value.includes('rfc9110'), 'No expected source');
  messages.push({ role: 'assistant', id: 'search-client', content: blocks,
    source: { kind: 'model', provider, model, replayState: finish.replayState } },
    { role: 'tool', id: 'search-result', toolCallId: calls[0].id, source: { kind: 'tool', callId: calls[0].id },
      content: result.content });
  const answer = await invoke();
  assert.equal(answer.finish.reason.kind, 'stop');
  assert.ok(answer.blocks.some(b => b.type === 'text' && /rfc-editor\.org.*9110/i.test(b.text)));
  console.log(model, 'called the registered tool, received sources and cited RFC 9110.');
} finally {
  await ctx.fiber.dispose();
}
