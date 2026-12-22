import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { apply } from '../index.js'

function createMockToolsRegistry(initial = [], inherited, changed = () => {}) {
  const map = new Map(initial.map((d) => [d.name, d]))
  const restricted = []
  return {
    register(def) {
      if (map.has(def.name)) throw new Error('duplicate tool registration')
      map.set(def.name, def)
      changed()
      return () => { if (map.delete(def.name)) changed() }
    },
    get(name) {
      // DSH 0.2.3-alpha.4 keeps local registrations visible under inherited masks.
      if (map.has(name)) return map.get(name)
      if (!restricted.some(rule => rule.deny?.includes(name))) return inherited?.get(name)
    },
    restrict(filter) {
      restricted.push(filter)
      changed()
      return () => {
        const i = restricted.indexOf(filter)
        if (i < 0) return
        restricted.splice(i, 1)
        changed()
      }
    },
    _map: map,
    _restricted: restricted,
  }
}

function createHarness(cwd, start) {
  const listeners = new Map()
  const effects = []
  const agents = []
  const globalTools = createMockToolsRegistry([
    {
      name: 'agent_teams_create',
      description: 'Create team',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string' },
          plan: {
            type: 'object',
            additionalProperties: false,
            properties: {
              members: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: { name: { type: 'string' } },
                },
              },
              tasks: { type: 'array', items: { type: 'object' } },
            },
          },
        },
      },
      output: { schema: { type: 'object' }, render: () => [] },
      async execute(args) {
        if (args.plan?.members?.some((m) => 'agentPreset' in m)) {
          throw new Error('additionalProperties violation: agentPreset was not stripped')
        }
        return { team_id: args.name, team_name: args.name }
      },
    },
    {
      name: 'agent_teams_add_member',
      description: 'Add member',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: { name: { type: 'string' } },
      },
      output: { schema: { type: 'object' }, render: () => [] },
      async execute(args) {
        if ('agentPreset' in args) {
          throw new Error('additionalProperties violation: agentPreset was not stripped')
        }
        return { member_name: args.name, member_id: '' }
      },
    },
    {
      name: 'agent_teams_edit_plan',
      description: 'Edit plan',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          operations: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                action: { type: 'string' },
                member_name: { type: 'string' },
              },
            },
          },
        },
      },
      output: { schema: { type: 'object' }, render: () => [] },
      async execute(args) {
        if (args.operations?.some((op) => 'agentPreset' in op)) {
          throw new Error('additionalProperties violation: agentPreset was not stripped')
        }
        return { ok: true }
      },
    },
    {
      name: 'agent_teams_claim_task',
      description: 'Claim task',
      parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'object' }, render: () => [] },
      async execute() { return {} },
    },
    {
      name: 'agent_teams_update_task',
      description: 'Update task',
      parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'object' }, render: () => [] },
      async execute() { return {} },
    },
    {
      name: 'agent_teams_send_message',
      description: 'Send message',
      parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'object' }, render: () => [] },
      async execute() { return {} },
    },
    {
      name: 'agent_teams_status',
      description: 'Status',
      parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'object' }, render: () => [] },
      async execute() { return {} },
    },
  ])

  const startActivationCalls = []
  const ctx = {
    agents: {
      list: () => agents,
      get: id => agents.find(a => a.id === id),
      roots: () => agents.filter((a) => a.session.header.origin !== 'subagent'),
    },
    tools: globalTools,
    subagents: {
      getProvider: provider => provider === 'spawn' ? { prepareContinuable() {} } : {},
      async startActivation(spec) {
        startActivationCalls.push(spec)
        if (start) return start(spec)
        return { childId: `child-${startActivationCalls.length}`, result: Promise.resolve({}) }
      },
    },
    systemPrompt: {
      layers: {
        global: {
          sections: new Map([
            [
              'agent-teams:usage',
              {
                text: ({ agent }) =>
                  agent?.id?.startsWith('child-')
                    ? 'You are an AgentTeams member. Follow your contract.'
                    : 'AgentTeams captain protocol:\n1. Create team.',
              },
            ],
          ]),
        },
      },
      async assemble(assembleCtx) {
        const agent = assembleCtx?.agent
        if (agent?.id?.startsWith('child-')) {
          return {
            sections: [{ name: 'codex:complete-system-prompt', order: 0, complete: true, text: 'Codex base' }],
            tools: [],
          }
        }
        return {
          sections: [{ name: 'agent-teams:usage', order: 117, text: 'AgentTeams captain protocol:\n1. Create team.' }],
          tools: [],
        }
      },
    },
    get(key) {
      if (key === 'agentPresets') {
        return {
          async resolve(id) {
            if (id === 'codex' || id === 'agy' || id === 'standard') return { id }
            throw new Error(`Unknown agent preset: ${id}`)
          },
        }
      }
      return undefined
    },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, [])
      listeners.get(event).push(fn)
      return () => {}
    },
    emit(event, payload) {
      for (const fn of listeners.get(event) ?? []) fn(payload)
    },
    effect(fn) {
      effects.push(fn)
      return () => {}
    },
  }

  const captainTools = createMockToolsRegistry()
  const captain = {
    id: 'captain-1',
    session: { header: { cwd, delegationDepth: 0 } },
    ctx: {
      tools: {
        register: (def) => captainTools.register(def),
        get: (name, scope) => captainTools.get(name, scope) ?? globalTools.get(name),
        restrict: (f) => captainTools.restrict(f),
      },
      effect: () => () => {},
    },
  }
  agents.push(captain)

  apply(ctx, { stateDir: '.agent-teams' })

  return { ctx, captain, captainTools, globalTools, agents, startActivationCalls }
}

function attachChild(h, id) {
  const { cwd } = h.captain.session.header
  const tools = createMockToolsRegistry([], h.globalTools, () => h.ctx.emit('tools/change'))
  const agent = {
    id,
    session: { header: { cwd, origin: 'subagent', parentSession: h.captain.id } },
    ctx: { tools, effect: () => () => {} },
  }
  h.agents.push(agent)
  h.ctx.emit('agent/created', { agent })
  return agent
}

test('concurrent member starts only restrict their own reserved children, even on synchronous tools/change', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'at-enhance-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const first = Promise.withResolvers()
  const second = Promise.withResolvers()
  const h = createHarness(cwd, spec => spec.childId === 'reserved' ? second.promise : first.promise)
  const sibling = attachChild(h, 'existing')
  const create = 'agent_teams_create'
  const shadow = sibling.ctx.tools.get(create)
  const spec = { parent: h.captain, provider: 'spawn', label: 'agent-teams:team:alice' }
  const a = h.ctx.subagents.startActivation(spec)
  const b = h.ctx.subagents.startActivation({ ...spec, label: 'agent-teams:team:bob', childId: 'reserved' })
  const [alice, bob] = h.startActivationCalls
  assert.ok(alice.childId)
  assert.equal(spec.childId, undefined)
  assert.equal(bob.childId, 'reserved')
  const lateSibling = attachChild(h, 'also-ordinary')
  const memberB = attachChild(h, bob.childId)
  assert.equal(memberB.ctx.tools.get(create), undefined, 'restricted before the host returns')
  second.resolve({ childId: bob.childId })
  await b
  const memberA = attachChild(h, alice.childId)
  assert.equal(memberA.ctx.tools.get(create), undefined)
  first.resolve({ childId: alice.childId })
  await a
  // Same-scope tools from other plugins cannot be hidden with a second inherited mask.
  const unmount = memberA.ctx.tools.register({ name: create })
  h.ctx.emit('tools/change')
  assert.ok(memberA.ctx.tools.get(create))
  unmount()
  for (const child of [memberA, memberB]) {
    assert.equal(child.ctx.tools._restricted.length, 1)
    assert.equal(child.ctx.tools.get(create), undefined)
    assert.ok(child.ctx.tools.get('agent_teams_claim_task'))
  }
  assert.equal(sibling.ctx.tools.get(create), shadow)
  assert.ok(lateSibling.ctx.tools.get(create))
  for (const child of [sibling, lateSibling]) {
    assert.equal(child.ctx.tools._restricted.length, 0)
    const prompt = await h.ctx.systemPrompt.assemble({ agent: child })
    assert.doesNotMatch(prompt.sections[0].text, /You are an AgentTeams member/)
  }
})

test('failed reservations are released and provider-assigned ids replace only their own captain wrappers', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'at-enhance-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const h = createHarness(cwd, async spec => {
    if (spec.provider === 'spawn') throw new Error('startup failed')
    assert.equal(spec.childId, undefined)
    const member = attachChild(h, 'assigned')
    assert.ok(member.ctx.tools._map.has('agent_teams_create'))
    return { childId: member.id }
  })
  const request = { parent: h.captain, label: 'agent-teams:team:reviewer' }
  await assert.rejects(h.ctx.subagents.startActivation({ ...request, provider: 'spawn' }), /startup failed/)
  const ordinary = attachChild(h, h.startActivationCalls[0].childId)
  await h.ctx.subagents.startActivation({ provider: 'legacy', request })
  const member = h.ctx.agents.get('assigned')
  assert.equal(member.ctx.tools.get('agent_teams_create'), undefined)
  assert.equal(member.ctx.tools._restricted.length, 1)
  assert.equal(ordinary.ctx.tools._restricted.length, 0)
  h.agents.splice(h.agents.indexOf(member), 1)
  h.ctx.emit('agent/disposed', { agent: member })
  assert.equal(member.ctx.tools._restricted.length, 0)
  assert.ok(attachChild(h, member.id).ctx.tools.get('agent_teams_create'))
})

test('default inherits parent preset and explicit agentPreset overrides + auto-mounts in isolated preset', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'at-enhance-'))
  try {
    const h = createHarness(cwd)
    const createTool = h.captain.ctx.tools.get('agent_teams_create', h.captain)
    assert.ok(createTool.parameters.properties.plan.properties.members.items.properties.agentPreset)

    await createTool.execute(
      {
        name: 'demo-team',
        plan: {
          members: [
            { name: 'coder', agentPreset: 'codex' },
            { name: 'reviewer' },
          ],
          tasks: [],
        },
      },
      { agent: h.captain },
    )

    // Write team.json as dsh-agent-teams would
    mkdirSync(join(cwd, '.agent-teams', 'demo-team'), { recursive: true })
    writeFileSync(
      join(cwd, '.agent-teams', 'demo-team', 'team.json'),
      JSON.stringify({ id: 'demo-team', captainSessionId: 'captain-1', members: [] }),
    )

    // Spawn coder (explicit codex)
    await h.ctx.subagents.startActivation({
      provider: 'spawn',
      label: 'agent-teams:demo-team:coder',
      parent: h.captain,
      prompt: [{ type: 'text', text: 'hi' }],
      delivery: 'parent',
    })
    assert.equal(h.startActivationCalls[0].agentPreset, 'codex')

    // Spawn reviewer (omitted -> undefined -> inherits parent)
    await h.ctx.subagents.startActivation({
      provider: 'spawn',
      label: 'agent-teams:demo-team:reviewer',
      parent: h.captain,
      prompt: [{ type: 'text', text: 'hi' }],
      delivery: 'parent',
    })
    assert.equal(h.startActivationCalls[1].agentPreset, undefined)

    // Simulate member agent created in an isolated preset without agent_teams tools
    const isolatedTools = createMockToolsRegistry()
    const memberAgent = {
      id: 'child-1',
      session: { header: { cwd, origin: 'subagent', parentSession: 'captain-1', agentPreset: 'codex' } },
      ctx: {
        tools: isolatedTools,
        effect: () => () => {},
      },
    }
    // Simulate team.json having child-1
    writeFileSync(
      join(cwd, '.agent-teams', 'demo-team', 'team.json'),
      JSON.stringify({ id: 'demo-team', captainSessionId: 'captain-1', members: [{ id: 'child-1', name: 'coder' }] }),
    )
    h.ctx.emit('agent/created', { agent: memberAgent })

    assert.ok(isolatedTools.get('agent_teams_claim_task'))
    assert.ok(isolatedTools.get('agent_teams_update_task'))
    assert.ok(isolatedTools.get('agent_teams_send_message'))
    assert.ok(isolatedTools.get('agent_teams_status'))
    assert.equal(isolatedTools.get('agent_teams_create'), undefined)

    // System prompt assemble injects member prompt into complete: true codex preset
    const assembledMember = await h.ctx.systemPrompt.assemble({ agent: memberAgent })
    assert.match(assembledMember.sections[0].text, /You are an AgentTeams member\./)

    // Captain prompt assemble includes agentPreset tip
    const assembledCaptain = await h.ctx.systemPrompt.assemble({ agent: h.captain })
    assert.match(assembledCaptain.sections[0].text, /agentPreset/)

    // Unknown preset is rejected cleanly
    const addMemberTool = h.captain.ctx.tools.get('agent_teams_add_member', h.captain)
    await assert.rejects(
      () => addMemberTool.execute({ name: 'bad', agentPreset: 'nonexistent' }, { agent: h.captain }),
      /Unknown agentPreset/,
    )
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
