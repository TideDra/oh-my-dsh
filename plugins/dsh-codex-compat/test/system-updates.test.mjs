import assert from 'node:assert/strict'
import test from 'node:test'
import { importDshPackage } from '../src/dsh-deps.js'
import { apply } from '../index.js'

const [{ Context, Service }, { SystemPrompt }, { ToolsService }, nativeToolRegistryPlugin, { createScope }] =
  await Promise.all([
    importDshPackage('@deepseek-ai/cordis'),
    importDshPackage('@deepseek-ai/dsh-system-prompt'),
    importDshPackage('@deepseek-ai/dsh-tools'),
    importDshPackage('@deepseek-ai/dsh-tool-registry-native'),
    importDshPackage('@deepseek-ai/dsh-scope'),
  ])

class MockSessionProjections extends Service {
  constructor(ctx) {
    super(ctx, 'sessionProjections')
  }

  async register(def) {
    const states = new WeakMap()
    const view = {
      stateOf(session) {
        if (!states.has(session)) states.set(session, def.init())
        return states.get(session)
      },
      applyEvent(session, event) {
        const next = def.apply(view.stateOf(session), event)
        states.set(session, next)
        return next
      },
    }
    this._views ??= []
    this._views.push(view)
    return view
  }

  emitEvent(session, event) {
    for (const view of this._views ?? []) view.applyEvent(session, event)
  }
}

function createFakeSession(projections, header) {
  const events = []
  const session = {
    header,
    surface: {
      nodes: events,
      systemNodes: [],
    },
    append(type, data) {
      const event = { seq: events.length + 1, type, data }
      events.push(event)
      if (type === 'system/message') {
        session.surface.systemNodes.push({ seq: event.seq, isEmpty: (data.message?.content?.length ?? 0) === 0 })
      }
      projections.emitEvent(session, event)
      return event
    },
  }
  return session
}

function makeTool(name) {
  return {
    name,
    description: `Mock tool ${name}`,
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'object', properties: {} }, render: () => [] },
    async execute() {
      return {}
    },
  }
}

test('dsh-codex-compat 0.2.3-alpha.4: schedule guidance enters real systemUpdates() for complete:true codex preset', async () => {
  const ctx = new Context()
  const projections = new MockSessionProjections(ctx)
  await ctx.plugin(SystemPrompt).await()
  await ctx.plugin(ToolsService).await()
  await ctx.plugin(nativeToolRegistryPlugin).await()

  const liveAgents = new Map()
  ctx.provide('agents', {
    roots: () => [...liveAgents.values()],
    list: () => [...liveAgents.values()],
    get: (id) => liveAgents.get(id),
  })
  ctx.provide('agentPresets', {
    presetForSession: (session) => session?.header?.agentPreset,
  })

  let scopedBaseCtx
  await ctx.plugin({
    name: 'test-scope-base',
    inject: ['tools', 'systemPrompt'],
    apply(innerCtx) {
      scopedBaseCtx = innerCtx
    },
  }).await()

  try {
    ctx.tools.register(makeTool('schedule_create'))
    ctx.tools.register(makeTool('schedule_edit'))

    await apply(ctx, {
      targetPreset: 'codex',
      enableDshSchedule: true,
    })

    // A) Root codex agent with complete:true prompt
    const codexSession = createFakeSession(projections, {
      cwd: process.cwd(),
      agentPreset: 'codex',
      delegationDepth: 0,
    })
    const codexAgent = { id: 'codex-agent-1', session: codexSession, ctx: null }
    codexAgent.ctx = createScope(scopedBaseCtx, codexAgent).ctx
    liveAgents.set(codexAgent.id, codexAgent)

    codexAgent.ctx.systemPrompt.section({
      name: 'codex:complete-system-prompt',
      order: 0,
      complete: true,
      interpolate: false,
      text: 'You are Codex, based on GPT-5.',
    })

    const assembly1 = await ctx.systemPrompt.assemble({
      scope: codexAgent,
      agent: codexAgent,
      session: codexSession,
    })
    const updates1 = assembly1.systemUpdates(false)
    assert.equal(updates1.length, 1, 'First turn must emit 1 system/message update')
    assert.equal(updates1[0].message.source.complete, true, 'System message source must preserve complete:true')
    const emittedText = updates1[0].message.content.map((c) => c.text).join('\n')
    assert.ok(
      emittedText.includes('You are Codex, based on GPT-5.'),
      'Base codex prompt must be preserved in systemUpdates()',
    )
    assert.ok(
      emittedText.includes("Only create or modify scheduled tasks at the user's explicit request"),
      'DSH schedule guidance must be present in real systemUpdates() message',
    )

    // Commit and verify turn 2 is idempotent
    codexSession.append('system/message', { turn: 1, step: 1, message: updates1[0].message })
    const assembly2 = await ctx.systemPrompt.assemble({
      scope: codexAgent,
      agent: codexAgent,
      session: codexSession,
    })
    assert.deepEqual(assembly2.systemUpdates(false), [], 'Unchanged turn 2 must emit no redundant systemUpdates')
    assert.deepEqual(assembly2.systemUpdates(true), [], 'Retry without rebuild must emit no systemUpdates')

    // B) Standard preset agent is untouched
    const stdSession = createFakeSession(projections, {
      cwd: process.cwd(),
      agentPreset: 'standard',
      delegationDepth: 0,
    })
    const stdAgent = { id: 'std-agent-1', session: stdSession, ctx: null }
    stdAgent.ctx = createScope(scopedBaseCtx, stdAgent).ctx
    liveAgents.set(stdAgent.id, stdAgent)

    const stdAssembly = await ctx.systemPrompt.assemble({
      scope: stdAgent,
      agent: stdAgent,
      session: stdSession,
    })
    const stdUpdates = stdAssembly.systemUpdates(false)
    const stdText = stdUpdates[0].message.content.map((c) => c.text).join('\n')
    assert.equal(
      stdText.includes("Only create or modify scheduled tasks at the user's explicit request"),
      false,
      'Non-codex agent must not be modified by codex-compat',
    )
  } finally {
    await ctx.fiber.dispose()
  }
})

test('dsh-codex-compat 0.2.3-alpha.4: hot-install mounts schedule tools on pre-existing root codex agent when AgentRegistry only exposes list() (no roots())', async () => {
  const ctx = new Context()
  const projections = new MockSessionProjections(ctx)
  await ctx.plugin(SystemPrompt).await()
  await ctx.plugin(ToolsService).await()
  await ctx.plugin(nativeToolRegistryPlugin).await()

  const liveAgents = new Map()
  // DSH 0.2.3-alpha.4 AgentRegistry exposes list() and get(), NOT roots()
  ctx.provide('agents', {
    list: () => [...liveAgents.values()],
    get: (id) => liveAgents.get(id),
  })
  ctx.provide('agentPresets', {
    presetForSession: (session) => session?.header?.agentPreset,
  })
  ctx.provide('schedule', {
    deliveryLimits: () => ({ newSessionIntervalSeconds: 60 }),
    list: async () => [],
    get: async () => undefined,
    create: async () => ({}),
    edit: async () => ({}),
  })

  let scopedBaseCtx
  await ctx.plugin({
    name: 'test-scope-base',
    inject: ['tools', 'systemPrompt', 'schedule'],
    apply(innerCtx) {
      scopedBaseCtx = innerCtx
    },
  }).await()

  try {
    assert.equal(ctx.agents.roots, undefined, '0.2.3-alpha.4 AgentRegistry must not expose roots()')

    // Create pre-existing root codex agent AND subagent codex agent BEFORE apply() (no agent/created event)
    const rootSession = createFakeSession(projections, {
      cwd: process.cwd(),
      agentPreset: 'codex',
      delegationDepth: 0,
    })
    const rootAgent = { id: 'codex-preexisting-root', session: rootSession, ctx: null }
    rootAgent.ctx = createScope(scopedBaseCtx, rootAgent).ctx
    rootAgent.ctx.systemPrompt.section({
      name: 'codex:complete-system-prompt',
      order: 0,
      complete: true,
      interpolate: false,
      text: 'You are Codex, based on GPT-5.',
    })
    liveAgents.set(rootAgent.id, rootAgent)

    const subSession = createFakeSession(projections, {
      cwd: process.cwd(),
      agentPreset: 'codex',
      origin: 'subagent',
      delegationDepth: 1,
    })
    const subAgent = { id: 'codex-preexisting-sub', session: subSession, ctx: null }
    subAgent.ctx = createScope(scopedBaseCtx, subAgent).ctx
    liveAgents.set(subAgent.id, subAgent)

    await apply(ctx, {
      targetPreset: 'codex',
      enableDshSchedule: true,
    })
    // Allow mounted dsh-tool-schedule plugin fiber to finish registering tools
    await new Promise((r) => setTimeout(r, 20))

    const rootToolNames = ctx.tools.getAll(rootAgent).map((t) => t.name)
    assert.equal(rootToolNames.includes('schedule_create'), true, 'Pre-existing root codex agent must mount schedule_create on hot-install')
    assert.equal(rootToolNames.includes('schedule_list'), true, 'Pre-existing root codex agent must mount schedule_list on hot-install')
    assert.equal(rootToolNames.includes('schedule_view'), true, 'Pre-existing root codex agent must mount schedule_view on hot-install')
    assert.equal(rootToolNames.includes('schedule_edit'), true, 'Pre-existing root codex agent must mount schedule_edit on hot-install')

    const subToolNames = ctx.tools.getAll(subAgent).map((t) => t.name)
    assert.equal(subToolNames.includes('schedule_create'), false, 'Pre-existing subagent codex agent must NOT mount schedule_create')

    const assembly = await ctx.systemPrompt.assemble({
      scope: rootAgent,
      agent: rootAgent,
      session: rootSession,
    })
    const updates = assembly.systemUpdates(false)
    assert.equal(updates.length, 1)
    const emittedText = updates[0].message.content.map((c) => c.text).join('\n')
    assert.ok(
      emittedText.includes("Only create or modify scheduled tasks at the user's explicit request"),
      'Pre-existing root codex agent must receive DSH schedule guidance in real systemUpdates()',
    )
  } finally {
    await ctx.fiber.dispose()
  }
})

test('Codex hides inherited and local Teams tools and prompt across preset changes and unload', async () => {
  const ctx = new Context()
  const projections = new MockSessionProjections(ctx)
  await ctx.plugin(SystemPrompt).await()
  await ctx.plugin(ToolsService).await()
  await ctx.plugin(nativeToolRegistryPlugin).await()
  const session = createFakeSession(projections, { agentPreset: 'codex' })
  const agent = { id: 'switching', session }
  ctx.provide('agents', { list: () => [agent] })
  try {
    await ctx.plugin({ name: 'test-scope', inject: ['tools'], apply(inner) {
      agent.ctx = createScope(inner, agent).ctx
    } }).await()
    ctx.tools.register(makeTool('agent_teams_status'))
    agent.ctx.tools.register(makeTool('agent_teams_create'))
    ctx.tools.register(makeTool('spawn_agent'))
    ctx.systemPrompt.section({ name: 'base', order: 1, text: 'Keep this.' })
    ctx.systemPrompt.section({ name: 'agent-teams:usage', order: 2, text: 'AgentTeams captain protocol:' })
    const fork = ctx.plugin({ name: 'test-compat', inject: ['agents', 'tools', 'systemPrompt'],
      apply: inner => apply(inner, { enableDshSchedule: false }) })
    await fork.await()
    async function check(enabled) {
      const assembly = await ctx.systemPrompt.assemble({ agent, scope: agent, session })
      for (const name of ['agent_teams_status', 'agent_teams_create']) {
        assert.equal(Boolean(ctx.tools.get(name, agent)), enabled)
        assert.equal(assembly.tools.some(tool => tool.name === name), enabled)
      }
      assert.ok(ctx.tools.get('spawn_agent', agent))
      assert.equal(JSON.stringify(assembly.systemUpdates(false)).includes('AgentTeams'), enabled)
      assert.equal(assembly.sections.some(section => section.name === 'agent-teams:usage'), enabled)
    }
    await check(false)
    session.header.agentPreset = 'agy'
    await check(true)
    session.header.agentPreset = 'codex'
    await check(false)
    await fork.dispose()
    await check(true)
  } finally {
    await ctx.fiber.dispose()
  }
})
