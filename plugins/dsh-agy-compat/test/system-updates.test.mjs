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
    this.defs = []
  }

  async register(def) {
    this.defs.push(def)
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

test('dsh-agy-compat 0.2.3-alpha.4: getAll tool detection, PromptLayer array unwrapping, and real systemUpdates() for complete:true preset', async () => {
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
    // Confirm we are running against real 0.2.3-alpha.4 ToolsService (no schemas() method)
    assert.equal(ctx.tools.schemas, undefined, '0.2.3-alpha.4 ToolsService must not have schemas()')
    assert.equal(typeof ctx.tools.getAll, 'function', '0.2.3-alpha.4 ToolsService must have getAll()')

    // Register global tools: search_web, swarm, schedule_create, host web_search, AgentTeams
    ctx.tools.register(makeTool('search_web'))
    ctx.tools.register(makeTool('swarm'))
    ctx.tools.register(makeTool('schedule_create'))
    ctx.tools.register(makeTool('web_search'))
    ctx.tools.register(makeTool('agent_teams_create'))

    // Register global host prompt sections (stored as SectionRegistration[] in 0.2.3-alpha.4)
    ctx.systemPrompt.section({
      name: 'mcp:docs',
      order: ctx.systemPrompt.getSectionOrder('MCP_SERVERS'),
      interpolate: false,
      text: () =>
        'Only use docs tools from tools/list. Placeholder check: {{ov_privacy:alice:viking://~/privacy/credential/docs#/values/key}}',
    })
    ctx.systemPrompt.section({
      name: 'agent-teams:usage',
      order: 117,
      interpolate: false,
      text: () => 'AgentTeams captain protocol:\n1. Coordinate via agent_teams_status.',
    })

    // Confirm PromptLayer.sections stores arrays in 0.2.3-alpha.4
    const rawMcpReg = ctx.systemPrompt.layers.global.sections.get('mcp:docs')
    assert.ok(Array.isArray(rawMcpReg), '0.2.3-alpha.4 PromptLayer.sections value must be an Array')

    // Apply dsh-agy-compat
    await apply(ctx, {
      targetPreset: 'agy',
      preferAgentTeams: true,
      enableDshSchedule: true,
      enableDshSkills: false,
    })

    // Create a scoped AGY agent with a complete:true system prompt section
    const session = createFakeSession(projections, {
      cwd: process.cwd(),
      agentPreset: 'agy',
      delegationDepth: 0,
    })
    const agent = { id: 'agy-agent-1', session, ctx: null }
    const agentCtx = createScope(scopedBaseCtx, agent).ctx
    agent.ctx = agentCtx
    liveAgents.set(agent.id, agent)

    agentCtx.systemPrompt.section({
      name: 'agy:complete-system-prompt',
      order: 0,
      complete: true,
      interpolate: false,
      text: [
        '<antigravity_system>',
        '<skills>',
        'Available skills:',
        '- swarm_pane (/builtin/swarm_pane/SKILL.md): Builtin swarm pane.',
        '- native_swarm (/builtin/native_swarm/SKILL.md): Builtin native swarm.',
        '- alpha (/skills/alpha/SKILL.md): Alpha skill.',
        '</skills>',
        '</antigravity_system>',
      ].join('\n'),
    })

    ctx.emit('agent/created', { agent })

    // 1. Tool deduplication via getAll(): search_web & swarm must be hidden for agy agent
    const visibleToolNames = ctx.tools.getAll(agent).map((t) => t.name)
    assert.equal(visibleToolNames.includes('search_web'), false, 'search_web must be denied when host web_search is mounted')
    assert.equal(visibleToolNames.includes('swarm'), false, 'swarm must be denied when AgentTeams is mounted')
    assert.equal(visibleToolNames.includes('web_search'), true)
    assert.equal(visibleToolNames.includes('agent_teams_create'), true)

    // 2. Assemble and verify REAL systemUpdates() output (not just res.sections)
    const assembly1 = await ctx.systemPrompt.assemble({
      scope: agent,
      agent,
      session,
    })
    const updates1 = assembly1.systemUpdates(false)
    assert.equal(updates1.length, 1, 'First turn must emit 1 system/message update')
    assert.equal(updates1[0].message.source.complete, true, 'System message source must preserve complete:true')
    const emittedText = updates1[0].message.content.map((c) => c.text).join('\n')

    assert.ok(
      emittedText.includes('### MCP server: docs\n\nOnly use docs tools from tools/list.'),
      'Real systemUpdates() message must contain forwarded mcp:docs section',
    )
    assert.ok(
      emittedText.includes('{{ov_privacy:alice:viking://~/privacy/credential/docs#/values/key}}'),
      'Literal {{...}} in forwarded MCP section must survive without interpolation error',
    )
    assert.ok(
      emittedText.includes('AgentTeams captain protocol:'),
      'Real systemUpdates() message must contain forwarded agent-teams:usage section',
    )
    assert.ok(
      emittedText.includes("Only create or modify scheduled tasks at the user's explicit request"),
      'Real systemUpdates() message must contain DSH schedule guidance',
    )
    assert.equal(emittedText.includes('swarm_pane/SKILL.md'), false, 'swarm_pane must be stripped in systemUpdates()')
    assert.equal(emittedText.includes('native_swarm/SKILL.md'), false, 'native_swarm must be stripped in systemUpdates()')
    assert.equal(emittedText.includes('alpha/SKILL.md'), true, 'unrelated skills must remain in systemUpdates()')

    // 3. Commit system message and verify turn 2 is idempotent (cache-preserving)
    session.append('system/message', { turn: 1, step: 1, message: updates1[0].message })
    const assembly2 = await ctx.systemPrompt.assemble({
      scope: agent,
      agent,
      session,
    })
    assert.deepEqual(assembly2.systemUpdates(false), [], 'Unchanged turn 2 must emit no redundant systemUpdates')
    assert.deepEqual(assembly2.systemUpdates(true), [], 'Retry without rebuild must emit no systemUpdates')
  } finally {
    await ctx.fiber.dispose()
  }
})

test('dsh-agy-compat 0.2.3-alpha.4: hot-install syncs pre-existing agents when AgentRegistry only exposes list() (no roots())', async () => {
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

  let scopedBaseCtx
  await ctx.plugin({
    name: 'test-scope-base',
    inject: ['tools', 'systemPrompt'],
    apply(innerCtx) {
      scopedBaseCtx = innerCtx
    },
  }).await()

  try {
    assert.equal(ctx.agents.roots, undefined, '0.2.3-alpha.4 AgentRegistry must not expose roots()')

    ctx.tools.register(makeTool('search_web'))
    ctx.tools.register(makeTool('swarm'))
    const removeSearch = ctx.tools.register(makeTool('web_search'))
    ctx.tools.register(makeTool('agent_teams_create'))

    // Create AGY agent BEFORE applying dsh-agy-compat (hot-install scenario, no agent/created event)
    const session = createFakeSession(projections, {
      cwd: process.cwd(),
      agentPreset: 'agy',
      delegationDepth: 0,
    })
    const agent = { id: 'agy-preexisting-1', session, ctx: null }
    agent.ctx = createScope(scopedBaseCtx, agent).ctx
    liveAgents.set(agent.id, agent)

    await apply(ctx, {
      targetPreset: 'agy',
      preferAgentTeams: true,
      enableDshSchedule: false,
      enableDshSkills: false,
    })

    const visibleToolNames = ctx.tools.getAll(agent).map((t) => t.name)
    assert.equal(visibleToolNames.includes('search_web'), false, 'Pre-existing AGY agent must have search_web denied on hot-install')
    assert.equal(visibleToolNames.includes('swarm'), false, 'Pre-existing AGY agent must have swarm denied on hot-install')
    assert.equal(visibleToolNames.includes('web_search'), true)
    assert.equal(visibleToolNames.includes('agent_teams_create'), true)

    const child = {
      id: 'agy-search-child',
      session: createFakeSession(projections, { agentPreset: 'agy', origin: 'subagent', delegationDepth: 1 }),
    }
    child.ctx = createScope(scopedBaseCtx, child).ctx
    const hideHostSearch = child.ctx.tools.restrict({ deny: ['web_search'] })
    ctx.emit('agent/created', { agent: child })
    assert.equal(ctx.tools.get('web_search', child), undefined)
    assert.equal(ctx.tools.get('search_web', agent), undefined)
    assert.ok(ctx.tools.get('search_web', child), 'keep AGY search in a restricted scope')
    hideHostSearch()
    assert.ok(ctx.tools.get('web_search', child))
    assert.equal(ctx.tools.get('search_web', child), undefined)
    removeSearch()
    assert.equal(ctx.tools.get('web_search', agent), undefined)
    assert.ok(ctx.tools.get('search_web', agent), 'restore AGY search when host search unloads')
    assert.equal(ctx.tools.get('swarm', agent), undefined)
    ctx.tools.register(makeTool('web_search'))
    assert.equal(ctx.tools.get('search_web', agent), undefined)
    assert.ok(ctx.tools.get('web_search', agent))
  } finally {
    await ctx.fiber.dispose()
  }
})
