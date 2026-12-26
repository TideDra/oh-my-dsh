import assert from 'node:assert/strict'
import test from 'node:test'
import { importDshPackage, overrideMethod } from '../src/dsh-deps.js'
import { registerCodeModeTools } from '../src/code-mode.js'
import { apply as applyCodex, inject as codexInject } from '../src/index.js'
import { overrideMethod as otherOverride } from '../../dsh-agent-teams-enhance/src/dsh-deps.js'

const { Context } = await importDshPackage('@deepseek-ai/cordis')
const { bindScopeParent, createScope, scopeOf, scopeTarget } = await importDshPackage('@deepseek-ai/dsh-scope')

for (const include of [false, true]) {
  for (const disposeOldFirst of [false, true]) {
    test(`rebind uses the current preset revision (include=${include}, old first=${disposeOldFirst})`, async () => {
      const ctx = new Context()
      let hold, entered
      const service = { async assemble() {
        if (hold) { entered(); await hold }
        return { tools: [{ name: 'exec', description: 'SENTINEL' }] }
      } }
      const tools = {
        register() { return () => {} },
        get(name, agent) {
          if (name === 'spawn_agent' && agent) return { name, description: `MARKER_${agent.id}` }
        },
      }
      if (include) tools.include = () => () => {}
      ctx.provide('systemPrompt', service)
      ctx.provide('tools', tools)
      ctx.provide('fs', {})
      ctx.provide('workingDirectory', {})
      ctx.provide('sessionProjections', {})
      const oldKey = {}, newKey = {}, standardKey = {}
      const oldScope = createScope(ctx, oldKey)
      const newScope = createScope(ctx, newKey)
      const one = { id: 'one', session: { id: 'one' } }
      const two = { id: 'two', session: { id: 'two' } }
      one.ctx = createScope(ctx, one).ctx
      two.ctx = createScope(ctx, two).ctx
      const oneBinding = bindScopeParent(one, oldKey)
      bindScopeParent(two, oldKey)
      const config = {
        toolMode: 'code_mode_only', enableRequestUserInput: false, enableClockSleep: false,
        enableUnifiedExec: false, enableApplyPatch: false, enableUpdatePlan: false,
        enableViewImage: false, enableCollaboration: false, enableEnvironmentContext: false,
        enableUltraToggle: false, enableCodexCompactionPrompt: false,
        enableResponsesWireAdapter: false, hideWorkingDirectoryTool: false,
        installCompleteSystemPrompt: false,
      }
      try {
        const old = oldScope.ctx.plugin({ name: 'old-codex-revision', inject: codexInject, apply: applyCodex }, { ...config, multiAgentToolsInCodeMode: true })
        await old.await()
        const fresh = newScope.ctx.plugin({ name: 'new-codex-revision', inject: codexInject, apply: applyCodex }, { ...config, multiAgentToolsInCodeMode: false })
        await fresh.await()
        for (const agent of [one, two]) await ctx.serial(scopeTarget(agent, agent), 'agent/created', { agent })
        const assemble = agent => service.assemble({ agent, scope: agent }).then(result => result.tools[0].description)
        assert.match(await assemble(one), /MARKER_one/)
        assert.match(await assemble(two), /MARKER_two/)
        let resume
        hold = new Promise(resolve => { resume = resolve })
        const started = new Promise(resolve => { entered = resolve })
        const pending = assemble(one)
        await started
        oneBinding.rebind(standardKey)
        resume()
        hold = undefined
        assert.equal(await pending, 'SENTINEL')
        assert.equal(await assemble(one), 'SENTINEL')
        assert.match(await assemble(two), /MARKER_two/)
        hold = new Promise(resolve => { resume = resolve })
        const restarting = new Promise(resolve => { entered = resolve })
        const pendingNewRevision = assemble(one)
        await restarting
        oneBinding.rebind(newKey)
        resume()
        hold = undefined
        const rebindingDescription = await pendingNewRevision
        assert.notEqual(rebindingDescription, 'SENTINEL')
        assert.doesNotMatch(rebindingDescription, /MARKER_one/)
        const newDescription = await assemble(one)
        assert.equal(rebindingDescription, newDescription)
        assert.notEqual(newDescription, 'SENTINEL')
        assert.doesNotMatch(newDescription, /MARKER_one/)
        assert.match(await assemble(two), /MARKER_two/)
        await (disposeOldFirst ? old : fresh).dispose()
        if (disposeOldFirst) {
          assert.equal(await assemble(two), 'SENTINEL')
          assert.equal(await assemble(one), newDescription)
        } else {
          assert.equal(await assemble(one), 'SENTINEL')
          assert.match(await assemble(two), /MARKER_two/)
        }
        await (disposeOldFirst ? fresh : old).dispose()
        assert.equal(await assemble(one), 'SENTINEL')
        assert.equal(await assemble(two), 'SENTINEL')
      } finally { await ctx.fiber.dispose() }
    })
  }
}

test('scoped Codex refreshes each agent description without a registry include', async () => {
  const ctx = new Context()
  const service = { async assemble() { return { tools: [{ name: 'exec', description: 'SENTINEL' }] } } }
  const registered = new Map()
  const tools = {
    register(def) { registered.set(def.name, def); return () => registered.delete(def.name) },
    get(name, agent) {
      if (name === 'spawn_agent' && agent?.id === 'codex-one') return { name, description: 'AGENT_ONE_COLLAB_MARKER' }
      if (name === 'spawn_agent' && agent?.id === 'codex-two') return { name, description: 'AGENT_TWO_COLLAB_MARKER' }
      if (name === 'spawn_agent' && agent?.id === 'legacy') return { name, description: 'AGENT_LEGACY_COLLAB_MARKER' }
    },
  }
  ctx.provide('systemPrompt', service)
  ctx.provide('tools', tools)
  ctx.provide('fs', {})
  ctx.provide('workingDirectory', {})
  ctx.provide('sessionProjections', {})
  const preset = {}
  const scoped = createScope(ctx, preset)
  const one = { id: 'codex-one', session: { id: 'codex-one' } }
  const two = { id: 'codex-two', session: { id: 'codex-two' } }
  const standard = { id: 'standard', session: { id: 'standard' } }
  const legacy = { id: 'legacy', session: { id: 'legacy' } }
  one.ctx = createScope(ctx, one, { parent: preset }).ctx
  two.ctx = createScope(ctx, two, { parent: preset }).ctx
  standard.ctx = createScope(ctx, standard).ctx
  bindScopeParent(legacy, preset)
  try {
    const fiber = scoped.ctx.plugin({ name: 'actual-codex-fallback', inject: codexInject, apply: applyCodex }, {
      toolMode: 'code_mode_only', multiAgentToolsInCodeMode: true,
      enableRequestUserInput: false, enableClockSleep: false, enableUnifiedExec: false,
      enableApplyPatch: false, enableUpdatePlan: false, enableViewImage: false,
      enableCollaboration: false, enableEnvironmentContext: false, enableUltraToggle: false,
      enableCodexCompactionPrompt: false, enableResponsesWireAdapter: false,
      hideWorkingDirectoryTool: false, installCompleteSystemPrompt: false,
    })
    await fiber.await()
    assert.ok(registered.has('exec'))
    assert.equal(scopeOf(one), undefined)
    assert.equal(scopeOf(one.ctx), one)
    for (const agent of [one, two, standard, legacy]) await ctx.serial(scopeTarget(agent, agent), 'agent/created', { agent })
    const assemble = agent => service.assemble({ agent, scope: agent }).then(result => result.tools[0].description)
    const [first, second, nonCodex] = await Promise.all([one, two, standard].map(assemble))
    assert.match(first, /AGENT_ONE_COLLAB_MARKER/)
    assert.doesNotMatch(first, /AGENT_TWO_COLLAB_MARKER/)
    assert.match(second, /AGENT_TWO_COLLAB_MARKER/)
    assert.equal(nonCodex, 'SENTINEL')
    assert.match(await assemble(legacy), /AGENT_LEGACY_COLLAB_MARKER/)
    await ctx.serial(scopeTarget(legacy, legacy), 'agent/disposed', { agent: legacy })
    assert.equal(await assemble(legacy), 'SENTINEL')
    await ctx.serial(scopeTarget(one, one), 'agent/disposed', { agent: one })
    assert.equal(await assemble(one), 'SENTINEL')
    assert.match(await assemble(two), /AGENT_TWO_COLLAB_MARKER/)
  } finally { await ctx.fiber.dispose() }
})

test('real Cordis preserves descriptors, receiver and retired cross-bundle references', async () => {
  for (const inherited of [false, true]) {
    for (const codexFirst of [false, true]) {
      const original = function () { return this.value }
      const service = inherited ? Object.assign(Object.create({ assemble: original }), { value: 42 }) : { value: 42 }
      if (!inherited) Object.defineProperty(service, 'assemble', { value: original, writable: true, enumerable: false, configurable: true })
      const descriptor = Object.getOwnPropertyDescriptor(service, 'assemble')
      const ctx = new Context()
      ctx.provide('systemPrompt', service)
      try {
        const codex = ctx.plugin({ name: 'codex-layer', inject: ['systemPrompt'], apply(inner) {
          const service = inner.systemPrompt
          inner.effect(() => overrideMethod(service, 'assemble', previous => function () { return previous.call(this) + 1 }))
        } })
        await codex.await()
        const other = ctx.plugin({ name: 'other-layer', inject: ['systemPrompt'], apply(inner) {
          const service = inner.systemPrompt
          const previous = Object.getOwnPropertyDescriptor(service, 'assemble').value
          inner.effect(() => otherOverride(service, 'assemble', function () { return previous.call(this) + 10 }))
        } })
        await other.await()
        const retained = service.assemble
        assert.equal(service.assemble(), 53)
        await (codexFirst ? codex : other).dispose()
        assert.equal(service.assemble(), codexFirst ? 52 : 43)
        await (codexFirst ? other : codex).dispose()
        assert.equal(service.assemble(), 42)
        assert.equal(retained.call(service), 42)
        assert.deepEqual(Object.getOwnPropertyDescriptor(service, 'assemble'), descriptor)
      } finally { await ctx.fiber.dispose() }
    }
  }
})

test('code-mode in-flight assembly stops transforming after disposal', async () => {
  let release, enter
  const gate = new Promise(resolve => { release = resolve })
  const started = new Promise(resolve => { enter = resolve })
  const base = { tools: [{ name: 'exec', description: 'sentinel' }] }
  let shouldWait = false
  const ctx = new Context()
  const service = { async assemble() { if (shouldWait) { enter(); await gate } return base } }
  ctx.provide('systemPrompt', service)
  ctx.provide('tools', { get() {} })
  try {
    const fiber = ctx.plugin({ name: 'actual-code-mode', inject: ['systemPrompt', 'tools'], async apply(inner) {
      await registerCodeModeTools(inner, { toolHost: { register() {} }, isOwnedAssemble: input => input.agent?.owned === true })
    } })
    await fiber.await()
    assert.equal((await service.assemble({ agent: { owned: false } })).tools[0].description, 'sentinel')
    assert.notEqual((await service.assemble({ agent: { owned: true } })).tools[0].description, 'sentinel')
    shouldWait = true
    const pending = service.assemble({ agent: { id: 'one', owned: true } })
    await started
    await fiber.dispose()
    assert.throws(() => fiber.ctx.systemPrompt, /inactive context/)
    release()
    assert.strictEqual(await pending, base)
    assert.equal((await service.assemble()).tools[0].description, 'sentinel')
  } finally { release(); await ctx.fiber.dispose() }
})
