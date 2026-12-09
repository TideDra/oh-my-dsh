import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { apply } from '../index.js'

function createMockToolsRegistry(initial = []) {
  const map = new Map(initial.map((d) => [d.name, d]))
  const restricted = []
  return {
    register(def) {
      map.set(def.name, def)
      return () => map.delete(def.name)
    },
    get(name) {
      return map.get(name)
    },
    restrict(filter) {
      restricted.push(filter)
      for (const d of filter.deny ?? []) map.delete(d)
      return () => {}
    },
    _map: map,
    _restricted: restricted,
  }
}

function createHarness(cwd) {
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
      roots: () => agents.filter((a) => a.session.header.origin !== 'subagent'),
    },
    tools: globalTools,
    subagents: {
      async startActivation(spec) {
        startActivationCalls.push(spec)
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
