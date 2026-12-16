import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { resolveDshNodeModules, resolveDshPackageDir } from './resolve-dsh-root.mjs'
import { overrideMethod } from '../src/dsh-deps.js'
import { startScriptedOpenAIServer } from './scripted-chat.mjs'

const siblings = fileURLToPath(new URL('../../', import.meta.url))
const bundles = ['dsh-agy-mode', 'dsh-codex-mode', 'dsh-codex-compat', 'dsh-agy-compat', 'dsh-auto-mode']
const missing = bundles.filter(name => !existsSync(join(siblings, name, 'package.json')))
const schedule = ['schedule_create', 'schedule_edit', 'schedule_list', 'schedule_view']
const guidance = "Only create or modify scheduled tasks at the user's explicit request"
const gemini = 'gemini-4-neon'
const gpt = 'gpt-6.1-sol'
const provider = 'local-lifecycle'
const selection = model => ({ provider, model, reasoningEffort: 'high' })

test('detaching nested hooks restores the descriptor and keeps captured references callable', () => {
  const orders = [[1, 0, 2], [0, 2, 1], [2, 1, 0], [1, 2, 0], [2, 0, 1], [0, 1, 2]]
  for (const inherited of [true, false]) {
    const base = { method(x) { return this.offset + x } }
    const service = Object.create(inherited ? base : null)
    if (!inherited) Object.defineProperty(service, 'method', {
      value: base.method, writable: true, enumerable: false, configurable: true,
    })
    const descriptor = () => Object.getOwnPropertyDescriptor(service, 'method')
    const original = descriptor()
    for (let i = 0; i < 100; i++) {
      const removals = [1, 10, 100].map(amount => {
        const previous = service.method
        return overrideMethod(service, 'method', function (x) { return previous.call(this, x) + amount })
      })
      const captured = service.method.bind({ offset: 5 })
      assert.equal(captured(2), 118)
      let total = 118
      for (const index of orders[i % orders.length]) {
        removals[index]()
        total -= 10 ** index
        assert.equal(captured(2), total)
      }
      assert.deepEqual(descriptor(), original)
    }
  }
})

// Run under test/isolated.mjs. A standalone checkout need not contain the other bundles.
test('DSH Web preset and plugin lifetimes', {
  skip: missing.length ? 'requires sibling plugins: ' + missing.join(', ') : false,
  timeout: 120_000,
}, async t => {
  const nm = resolveDshNodeModules()
  const home = mkdtempSync(join(tmpdir(), 'agy-lifecycle-'))
  for (const key of ['DSH_SESSION_ID', 'DSH_PROFILE', 'DSH_PROFILE_DIR', 'DSH_WEB_URL']) delete process.env[key]
  const cwd = join(home, 'work')
  mkdirSync(cwd)
  process.env.DSH_HOME = join(home, '.dsh')
  process.env.AGY_APP_DATA_DIR = join(home, 'app')
  process.env.AGY_LOCAL_TEST_KEY = 'loopback-only'
  process.env.DSH_TELEMETRY_DISABLED = '1'
  const { runProfile } = await import(join(resolveDshPackageDir(), 'lib/profile-boot.js'))
  const { loadLayeredEnv } = await import(join(nm, '@deepseek-ai/dsh-app-boot/lib/index.js'))
  const requests = []
  const calls = []
  const server = await startScriptedOpenAIServer(body => {
    if (body.tools?.length) {
      requests.push(body)
      if (calls.length) return { toolCalls: [calls.shift()] }
    }
    return { content: 'OK' }
  })
  let ctx
  t.after(async () => {
    try { await ctx?.fiber.dispose() } finally {
      await server.close()
      rmSync(home, { recursive: true, force: true })
    }
  })
  const patch = join(home, 'fixture.yml')
  writeFileSync(patch, JSON.stringify([
    { id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai', config: { providers: {
      [provider]: { displayName: 'Loopback', api: 'openai-completions', baseURL: server.baseUrl,
        apiKeyEnv: 'AGY_LOCAL_TEST_KEY', models: [gemini, gpt].map(id => ({
          id, name: id, input: ['text'], contextWindow: 1048576, maxTokens: 65536,
          reasoningEfforts: { high: 'high' },
        })) },
    } } },
    { id: 'agent-default-model', name: '@deepseek-ai/dsh-agent-default-model', config: { provider, model: gemini } },
  ]))
  const boot = await runProfile({ environment: loadLayeredEnv('dsh'), profile: 'web',
    patchFiles: [patch], args: ['--port', '0', '--no-open'] })
  ctx = boot.ctx
  const pm = ctx.get('pluginManager')
  const { agentPresets, sessionController } = ctx
  // Install in order so Codex captures the inner AGY prompt wrapper.
  for (const name of bundles) {
    assert.equal((await pm.installBundle(resolve(siblings, name))).application, 'applied', name)
  }
  const signal = new AbortController().signal
  const toggle = async (enabled, name = 'dsh-agy-mode') => {
    assert.equal((await pm.setBundleEnabled('@local/' + name, enabled)).application, 'applied')
    const rows = await agentPresets.list()
    assert.ok(!rows.some(row => row.broken), JSON.stringify(rows.filter(row => row.broken)))
    if (name === 'dsh-agy-mode') assert.equal(rows.some(row => row.id === 'agy'), enabled)
  }
  const create = async agentPreset => {
    const { sessionId } = await sessionController.create({ cwd, agentPreset })
    await sessionController.selectModel({ sessionId, ...selection(agentPreset === 'codex' ? gpt : gemini) })
    return ctx.agents.get(sessionId)
  }
  const turn = async agent => {
    const token = randomUUID()
    const start = requests.length
    await sessionController.prompt({ sessionId: agent.id, requestId: randomUUID(), mode: 'queue',
      content: [{ type: 'text', text: token }] }, signal)
    await agent.whenIdle()
    const end = agent.session.snapshotEvents().findLast(e => e.type === 'turn/end')
    assert.equal(end?.data.reason.kind, 'completed', end?.data.reason.error?.message)
    return { token, batch: requests.slice(start) }
  }
  const catalogs = new Map()
  const prompt = async (agent, preset, { enabled = true, query = false } = {}) => {
    assert.equal(agentPresets.presetForSession(agent.session), preset)
    if (query) calls.push({ id: 'list', name: 'schedule_list', args: {} })
    const { token, batch } = await turn(agent)
    assert.equal(batch.length, query ? 2 : 1)
    if (query) {
      const result = batch[1].messages.find(m => m.role === 'tool' && m.tool_call_id === 'list')
      assert.deepEqual(JSON.parse(result.content).items, [])
    }
    const { tools, messages } = batch[0]
    const names = tools.map(tool => tool.function.name)
    const system = messages.filter(m => ['system', 'developer'].includes(m.role)).map(m => m.content).join('\n')
    const user = JSON.stringify(messages.findLast(m => m.role === 'user' && JSON.stringify(m.content).includes(token)))
    assert.ok(user, 'the local endpoint must receive the current prompt')
    assert.equal(user.split('<USER_REQUEST>').length - 1, preset === 'agy' ? 1 : 0)
    assert.equal(system.includes('You are Antigravity'), preset === 'agy')
    assert.equal(names.includes('run_workflow'), preset === 'agy')
    assert.deepEqual(names.filter(n => n.startsWith('schedule_')).sort(), enabled ? schedule : [])
    if (preset !== 'standard') assert.equal(system.split(guidance).length - 1, Number(enabled))
    if (enabled) {
      const catalog = { names, schedule: tools.filter(t => schedule.includes(t.function.name)) }
      if (!catalogs.has(preset)) catalogs.set(preset, catalog)
      assert.deepEqual(catalog, catalogs.get(preset), 'preset switches must preserve tool order and Schedule schemas')
    }
  }

  await t.test('unloading an inner prompt wrapper never breaks Standard or Codex', async () => {
    const std = await create('standard')
    const codex = await create('codex')
    let unloaded
    for (let round = 0; round < 2; round++) {
      await toggle(false)
      const methods = [
        Object.getOwnPropertyDescriptor(ctx.systemPrompt, 'assemble')?.value,
        Object.getOwnPropertyDescriptor(ctx.systemPrompt, 'refreshContext')?.value,
        Object.getOwnPropertyDescriptor(ctx.llm, 'forAdapter')?.value,
      ]
      unloaded ??= methods
      assert.deepEqual(methods, unloaded)
      try {
        await prompt(std, 'standard')
        await prompt(codex, 'codex')
      } finally {
        await toggle(true)
      }
      await prompt(std, 'standard')
      await prompt(codex, 'codex')
    }
  })
  await t.test('new and retained AGY revisions handle each message once', async () => {
    const old = await ctx.agents.create({
      sessionId: 'session-' + randomUUID(), meta: { cwd, agentPreset: 'agy' },
      agentOptions: selection(gemini),
      setup: async scope => { await agentPresets.mount(scope, 'agy') },
    })
    let fresh, child
    try {
      await toggle(false)
      try {
        // The parent keeps its revision even when the roster no longer has
        // an AGY entry. Its child must join that revision without a new lookup.
        calls.push({ id: 'child', name: 'invoke_subagent', args: {
          TypeName: 'research', Role: 'fixture', Prompt: 'Return a local fixture',
        } })
        const { batch } = await turn(old.agent)
        const research = batch.find(b => b.messages[0].content.includes('You are a research subagent.'))
        assert.ok(research, 'the child must reach the local endpoint')
        assert.deepEqual(research.tools.filter(t => t.function.name.startsWith('schedule_')), [])
        child = ctx.agents.list().find(a => a.session.header.parentSession === old.agent.id)
        assert.ok(child)
      } finally {
        await toggle(true)
      }
      fresh = await create('agy')
      await ctx.commands.execute(fresh, '/agy-mode plan', [], signal)
      await prompt(fresh, 'agy')
      await prompt(old.agent, 'agy')
    } finally {
      await old.dispose()
    }
    assert.equal(ctx.agents.get(child.id), undefined)
    assert.equal(agentPresets.inspectCompositions().filter(c => c.id === 'agy').length, 1)
    await prompt(fresh, 'agy')
    assert.equal(ctx.sessionProjections.snapshot(fresh.session).values.agyAgentMode.mode, 'plan')
  })
  await t.test('manual and Auto handoff preserves Schedule in the first model request', async () => {
    for (const [start, target] of [
      ['agy', 'codex'], ['codex', 'agy'], ['auto', 'codex'], ['agy', 'standard'],
    ]) {
      const a = await create(start)
      assert.equal(agentPresets.presetForSession(a.session), start === 'auto' ? 'agy' : start)
      if (start !== 'auto') await agentPresets.select(a, target)
      await sessionController.selectModel({ sessionId: a.id, ...selection(target === 'codex' ? gpt : gemini) })
      await prompt(a, target, { query: true })
    }
  })
  await t.test('hot removal of either Compat releases only its own tools and prompt guidance', async () => {
    for (const preset of ['agy', 'codex']) {
      const name = 'dsh-' + preset + '-compat'
      const other = preset === 'agy' ? 'codex' : 'agy'
      await toggle(false, name)
      let blank
      try {
        await prompt(await create(preset), preset, { enabled: false })
        await prompt(await create(other), other)
        blank = await create(preset)
      } finally {
        await toggle(true, name)
      }
      await prompt(blank, preset)
    }
  })
})
