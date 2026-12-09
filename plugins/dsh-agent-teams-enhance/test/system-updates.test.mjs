import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

test('dsh-agent-teams-enhance 0.2.3-alpha.4: PromptLayer array reading & real systemUpdates() for complete:true member and captain presets', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'at-enhance-023-'))
  const ctx = new Context()
  const projections = new MockSessionProjections(ctx)
  await ctx.plugin(SystemPrompt).await()
  await ctx.plugin(ToolsService).await()
  await ctx.plugin(nativeToolRegistryPlugin).await()

  const liveAgents = new Map()
  ctx.provide('agents', {
    roots: () => [...liveAgents.values()].filter((a) => a.session.header.origin !== 'subagent'),
    list: () => [...liveAgents.values()],
    get: (id) => liveAgents.get(id),
  })
  const startActivationCalls = []
  ctx.provide('subagents', {
    async startActivation(spec) {
      startActivationCalls.push(spec)
      return { childId: `child-${startActivationCalls.length}`, result: Promise.resolve({}) }
    },
  })
  ctx.provide('agentPresets', {
    async resolve(id) {
      if (id === 'codex' || id === 'agy' || id === 'standard') return { id }
      throw new Error(`Unknown agent preset: ${id}`)
    },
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
    // Register AgentTeams member & captain tools globally (matching @nanmicoder/dsh-agent-teams@0.1.32)
    for (const name of [
      'agent_teams_create',
      'agent_teams_approve',
      'agent_teams_edit_plan',
      'agent_teams_add_member',
      'agent_teams_claim_task',
      'agent_teams_update_task',
      'agent_teams_send_message',
      'agent_teams_status',
    ]) {
      ctx.tools.register(makeTool(name))
    }

    // Register global agent-teams:usage section (stored as SectionRegistration[] in 0.2.3-alpha.4)
    const CUSTOM_MEMBER_PROMPT =
      'You are an AgentTeams member. Custom 0.1.32 member protocol from global PromptLayer array.'
    ctx.systemPrompt.section({
      name: 'agent-teams:usage',
      order: 117,
      text: ({ agent }) =>
        agent?.id === 'member-codex-1'
          ? CUSTOM_MEMBER_PROMPT
          : 'AgentTeams captain protocol:\n1. Create team with agent_teams_create.',
    })

    const rawUsageReg = ctx.systemPrompt.layers.global.sections.get('agent-teams:usage')
    assert.ok(Array.isArray(rawUsageReg), '0.2.3-alpha.4 PromptLayer.sections value must be an Array')

    apply(ctx, { stateDir: '.agent-teams' })

    // Persist team.json with two members
    mkdirSync(join(cwd, '.agent-teams', 'team-alpha'), { recursive: true })
    writeFileSync(
      join(cwd, '.agent-teams', 'team-alpha', 'team.json'),
      JSON.stringify({
        id: 'team-alpha',
        captainSessionId: 'captain-1',
        members: [
          { id: 'member-codex-1', name: 'coder' },
          { id: 'member-unhydrated-2', name: 'reviewer' },
        ],
      }),
    )

    // 1. Member in complete:true codex preset (hydrated in agent-teams:usage)
    const memberSession = createFakeSession(projections, {
      cwd,
      origin: 'subagent',
      parentSession: 'captain-1',
      agentPreset: 'codex',
      delegationDepth: 1,
    })
    const memberAgent = { id: 'member-codex-1', session: memberSession, ctx: null }
    memberAgent.ctx = createScope(scopedBaseCtx, memberAgent).ctx
    liveAgents.set(memberAgent.id, memberAgent)

    // Simulate codex preset restricting inherited agent_teams_* tools and setting complete:true prompt
    memberAgent.ctx.tools.restrict({
      deny: [
        'agent_teams_create',
        'agent_teams_approve',
        'agent_teams_edit_plan',
        'agent_teams_add_member',
        'agent_teams_claim_task',
        'agent_teams_update_task',
        'agent_teams_send_message',
        'agent_teams_status',
      ],
    })
    memberAgent.ctx.systemPrompt.section({
      name: 'codex:complete-system-prompt',
      order: 0,
      complete: true,
      interpolate: false,
      text: 'Codex base system prompt.',
    })

    ctx.emit('agent/created', { agent: memberAgent })

    // Verify member tools were auto-mounted and captain tools stay denied
    const memberTools = ctx.tools.getAll(memberAgent).map((t) => t.name)
    assert.equal(memberTools.includes('agent_teams_claim_task'), true)
    assert.equal(memberTools.includes('agent_teams_update_task'), true)
    assert.equal(memberTools.includes('agent_teams_send_message'), true)
    assert.equal(memberTools.includes('agent_teams_status'), true)
    assert.equal(memberTools.includes('agent_teams_create'), false)

    // Verify REAL systemUpdates() contains the custom PromptLayer member prompt (NOT fallback)
    const memberAssembly1 = await ctx.systemPrompt.assemble({
      scope: memberAgent,
      agent: memberAgent,
      session: memberSession,
    })
    const memberUpdates1 = memberAssembly1.systemUpdates(false)
    assert.equal(memberUpdates1.length, 1)
    assert.equal(memberUpdates1[0].message.source.complete, true)
    const memberEmittedText = memberUpdates1[0].message.content.map((c) => c.text).join('\n')
    assert.ok(
      memberEmittedText.includes(CUSTOM_MEMBER_PROMPT),
      'Real systemUpdates() must include member prompt unwrapped from 0.2.3 PromptLayer array (not fallback)',
    )

    // Commit and verify turn 2 is idempotent
    memberSession.append('system/message', { turn: 1, step: 1, message: memberUpdates1[0].message })
    const memberAssembly2 = await ctx.systemPrompt.assemble({
      scope: memberAgent,
      agent: memberAgent,
      session: memberSession,
    })
    assert.deepEqual(memberAssembly2.systemUpdates(false), [], 'Unchanged member turn 2 must emit no systemUpdates')

    // 2. Unhydrated member where global agent-teams:usage returns captain prompt -> must safely use fallback member prompt
    const unhydratedSession = createFakeSession(projections, {
      cwd,
      origin: 'subagent',
      parentSession: 'captain-1',
      agentPreset: 'codex',
      delegationDepth: 1,
    })
    const unhydratedAgent = { id: 'member-unhydrated-2', session: unhydratedSession, ctx: null }
    unhydratedAgent.ctx = createScope(scopedBaseCtx, unhydratedAgent).ctx
    liveAgents.set(unhydratedAgent.id, unhydratedAgent)
    unhydratedAgent.ctx.systemPrompt.section({
      name: 'codex:complete-system-prompt',
      order: 0,
      complete: true,
      interpolate: false,
      text: 'Codex base system prompt.',
    })
    const unhydratedAssembly = await ctx.systemPrompt.assemble({
      scope: unhydratedAgent,
      agent: unhydratedAgent,
      session: unhydratedSession,
    })
    const unhydratedText = unhydratedAssembly.systemUpdates(false)[0].message.content.map((c) => c.text).join('\n')
    assert.ok(
      unhydratedText.includes('You are an AgentTeams member.'),
      'Unhydrated member must fall back to member protocol',
    )
    assert.equal(
      unhydratedText.includes('AgentTeams captain protocol:'),
      false,
      'Unhydrated member must never receive captain protocol',
    )

    // 3. Captain in standard (non-complete) preset: captain preset tip enters real systemUpdates()
    const captainSession = createFakeSession(projections, {
      cwd,
      agentPreset: 'standard',
      delegationDepth: 0,
    })
    const captainAgent = { id: 'captain-1', session: captainSession, ctx: null }
    captainAgent.ctx = createScope(scopedBaseCtx, captainAgent).ctx
    liveAgents.set(captainAgent.id, captainAgent)

    const captainAssembly1 = await ctx.systemPrompt.assemble({
      scope: captainAgent,
      agent: captainAgent,
      session: captainSession,
    })
    const captainUpdates1 = captainAssembly1.systemUpdates(false)
    assert.equal(captainUpdates1.length, 1)
    const captainText = captainUpdates1[0].message.content.map((c) => c.text).join('\n')
    assert.ok(
      captainText.includes('Member preset override:'),
      'Captain preset tip must enter real systemUpdates() message',
    )

    // Commit and verify turn 2 is idempotent
    captainSession.append('system/message', { turn: 1, step: 1, message: captainUpdates1[0].message })
    const captainAssembly2 = await ctx.systemPrompt.assemble({
      scope: captainAgent,
      agent: captainAgent,
      session: captainSession,
    })
    assert.deepEqual(captainAssembly2.systemUpdates(false), [], 'Unchanged captain turn 2 must emit no systemUpdates')

    // 4. Captain in complete:true preset (e.g. agy with forwarded captain protocol): tip enters real systemUpdates()
    const agyCaptainSession = createFakeSession(projections, {
      cwd,
      agentPreset: 'agy',
      delegationDepth: 0,
    })
    const agyCaptain = { id: 'captain-agy-1', session: agyCaptainSession, ctx: null }
    agyCaptain.ctx = createScope(scopedBaseCtx, agyCaptain).ctx
    liveAgents.set(agyCaptain.id, agyCaptain)
    agyCaptain.ctx.systemPrompt.section({
      name: 'agy:complete-system-prompt',
      order: 0,
      complete: true,
      interpolate: false,
      text: '<antigravity_system>\n\nAgentTeams captain protocol:\n1. Create team.',
    })
    const agyCaptainAssembly = await ctx.systemPrompt.assemble({
      scope: agyCaptain,
      agent: agyCaptain,
      session: agyCaptainSession,
    })
    const agyCaptainUpdates = agyCaptainAssembly.systemUpdates(false)
    assert.equal(agyCaptainUpdates.length, 1)
    assert.equal(agyCaptainUpdates[0].message.source.complete, true)
    const agyCaptainText = agyCaptainUpdates[0].message.content.map((c) => c.text).join('\n')
    assert.ok(
      agyCaptainText.includes('Member preset override:'),
      'Complete-preset captain must receive agentPreset tip in real systemUpdates()',
    )
  } finally {
    await ctx.fiber.dispose()
    rmSync(cwd, { recursive: true, force: true })
  }
})
