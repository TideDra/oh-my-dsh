// Exercise the actual sibling adapter and the Web driver with a loopback
// provider. No catalog request or real credentials are needed.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { copyFileSync, mkdirSync, symlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { startScriptedOpenAIServer } from './scripted-chat.mjs'

export async function verifyCopilotRecovery({ ctx, root, home, packages, cwd }) {
  const dir = join(home, 'scripted-copilot')
  mkdirSync(dir)
  symlinkSync(resolve(packages, '..'), join(dir, 'node_modules'), 'dir')
  for (const file of ['adapter.js', 'catalog.js', 'pricing.js', 'auth.js', 'gemini-signatures.js', 'package.json']) {
    copyFileSync(resolve(root, '../dsh-copilot-live', file), join(dir, file))
  }
  const { CopilotLiveAdapter } = await import(join(dir, 'adapter.js'))
  const { parseCatalog, LIVE_PROVIDER } = await import(join(dir, 'catalog.js'))
  const model = 'gemini-4-hydrogen'
  const partial = 'partial-which-must-not-enter-history'
  const replies = [
    { content: partial, finishReason: 'length' },
    { toolCalls: [{ id: 'c1', name: 'manage_task', args: { Action: 'list' } }], reasoningOpaque: 'test-token' },
    { content: 'Recovered' },
    { content: 'New turn' },
  ]
  const service = await startScriptedOpenAIServer((_, i) => replies[i] ?? { content: 'unexpected' })
  let unregister, agent, handle
  try {
    const baseURL = service.baseUrl
    const snapshot = { ...parseCatalog({ data: [{
      id: model, model_picker_enabled: true, supported_endpoints: ['/chat/completions'],
      supported_reasoning_efforts: ['low', 'xhigh'],
      capabilities: { type: 'chat', supports: { streaming: true, tool_calls: true },
        limits: { max_context_window_tokens: 524288, max_output_tokens: 65536 } },
    }] }, { baseURL }), baseURL }
    const auth = { injection: {
      credentials: { read: async () => ({ type: 'api_key', key: 'local' }), list: async () => [] },
      authContext: { env: async () => undefined, fileExists: async () => false },
    } }
    const adapter = new CopilotLiveAdapter({
      config: { streamIdleTimeoutMs: 20000, apiVersion: '2026-06-01' }, auth,
      controller: { snapshot, refresh: async () => snapshot },
    })
    unregister = ctx.llm.registerAdapter([LIVE_PROVIDER], adapter)
    const { createUserMessage } = await import(join(packages, 'dsh-llm/lib/index.js'))
    const { SessionId } = await import(join(packages, 'dsh-session/lib/index.js'))
    const sessionId = SessionId('session-' + randomUUID())
    const setup = async scope => { await ctx.agentPresets.mount(scope, 'agy') }
    handle = await ctx.agents.create({
      sessionId, setup, meta: { cwd, agentPreset: 'agy' },
      agentOptions: { provider: LIVE_PROVIDER, model, reasoningEffort: 'xhigh' },
    })
    agent = handle.agent
    const ask = async (prompt, required) => {
      agent.followup(createUserMessage({ content: [{ type: 'text', text: prompt }], source: { kind: 'user' } }))
      const end = Date.now() + 20000
      while (agent.status !== 'idle' || service.captured.length < required) {
        assert.ok(Date.now() < end, 'Copilot stream or recovery stalled after ' + service.captured.length)
        await delay(30)
      }
    }
    await ask('First task', 3)
    await ctx.sessions.flush(agent.session)
    await handle.dispose()
    handle = await ctx.agents.resume({ resumeSessionId: sessionId, setup })
    assert.notEqual(handle.agent, agent)
    agent = handle.agent
    await ask('Next task', 4)
    const requests = service.captured.map(e => e.body)
    assert.equal(requests.length, 4)
    const feedback = requests[1].messages.at(-1)
    assert.equal(feedback.role, 'user')
    assert.match(typeof feedback.content === 'string' ? feedback.content : feedback.content[0].text, /Retries remaining: 3$/)
    assert.equal(requests[2].messages.at(-1).role, 'tool')
    assert.equal(requests[2].messages.at(-1).tool_call_id, 'c1')
    assert.ok(agent.session.deriveMessages().some(m => m.role === 'assistant' &&
      m.content.some(b => b.type === 'text' && b.text === partial)), 'host lost the committed partial message')
    for (const request of requests.slice(1)) {
      assert.ok(!JSON.stringify(request.messages).includes(partial), 'rejected assistant leaked to model')
    }
    assert.ok(JSON.stringify(requests[3].messages).includes('Recovered'))
    console.log('Copilot adapter retained the partial host event and excluded it from provider history')
  } finally {
    if (agent?.status === 'running') agent.cancel({ kind: 'user' })
    await handle?.dispose()
    unregister?.()
    await service.close()
  }
}
