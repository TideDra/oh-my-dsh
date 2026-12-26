import assert from 'node:assert/strict'
import test from 'node:test'
import { apply, inject } from '../index.js'
import { importDshPackage } from '../src/dsh-deps.js'
import { overrideMethod as otherBundleOverride } from '../../dsh-codex-compat/src/dsh-deps.js'

const { Context } = await importDshPackage('@deepseek-ai/cordis')
const agent = { id: 'captain', session: { header: { origin: 'user' } } }
const baseText = 'AgentTeams captain protocol: create a team.'

function makeHarness(assemble) {
  const ctx = new Context()
  ctx.provide('agents', { list: () => [], get: () => undefined })
  ctx.provide('tools', { get: () => undefined })
  ctx.provide('subagents', {})
  const service = { assemble }
  ctx.provide('systemPrompt', service)
  return { ctx, service }
}

function startTeams(ctx) {
  return ctx.plugin({ name: 'teams-lifecycle-test', inject, apply })
}

function startOther(ctx) {
  return ctx.plugin({
    name: 'other-bundle-lifecycle-test',
    inject: ['systemPrompt'],
    apply(inner) {
      const service = inner.systemPrompt
      const original = service.assemble
      inner.effect(() => otherBundleOverride(service, 'assemble', async function (...args) {
        const result = await original.call(this, ...args)
        return { ...result, other: (result.other ?? 0) + 1 }
      }))
    },
  })
}

for (const teamsFirst of [true, false]) {
  for (const teamsDisposedFirst of [true, false]) {
    test(`prompt wrappers restore across bundles: teams ${teamsFirst ? 'inner' : 'outer'}, ${teamsDisposedFirst ? 'teams' : 'other'} disposed first`, async () => {
      const original = async () => ({ sections: [{ name: 'base', text: baseText }] })
      const { ctx, service } = makeHarness(original)
      let teams, other
      try {
        if (teamsFirst) {
          teams = startTeams(ctx); await teams.await()
          other = startOther(ctx); await other.await()
        } else {
          other = startOther(ctx); await other.await()
          teams = startTeams(ctx); await teams.await()
        }
        const initial = await service.assemble({ agent })
        assert.match(initial.sections[0].text, /Member preset override:/)
        assert.equal(initial.other, 1)

        const first = teamsDisposedFirst ? teams : other
        const second = teamsDisposedFirst ? other : teams
        await first.dispose()
        assert.throws(() => first.ctx.systemPrompt, /inactive context/)
        const remaining = await service.assemble({ agent })
        assert.equal(remaining.sections[0].text.includes('Member preset override:'), !teamsDisposedFirst)
        assert.equal(remaining.other, teamsDisposedFirst ? 1 : undefined)

        await second.dispose()
        assert.throws(() => second.ctx.systemPrompt, /inactive context/)
        assert.equal(service.assemble, original)
        assert.deepEqual(await service.assemble({ agent }), { sections: [{ name: 'base', text: baseText }] })
      } finally {
        await ctx.fiber.dispose()
      }
    })
  }
}

test('in-flight assembly returns the original result after the teams fiber unloads', async () => {
  let release, started
  const entered = new Promise((resolve) => { started = resolve })
  const gate = new Promise((resolve) => { release = resolve })
  const base = { sections: [{ name: 'base', text: baseText }] }
  const { ctx, service } = makeHarness(async () => {
    started()
    await gate
    return base
  })
  try {
    const teams = startTeams(ctx)
    await teams.await()
    const pending = service.assemble({ agent })
    await entered
    await teams.dispose()
    assert.throws(() => teams.ctx.systemPrompt, /inactive context/)
    release()
    assert.strictEqual(await pending, base)
  } finally {
    release()
    await ctx.fiber.dispose()
  }
})

test('retired references forward and inherited methods restore without an own slot', async () => {
  const original = async () => ({ sections: [{ name: 'base', text: baseText }] })
  const ctx = new Context()
  ctx.provide('agents', { list: () => [], get: () => undefined })
  ctx.provide('tools', { get: () => undefined })
  ctx.provide('subagents', {})
  const service = Object.create({ assemble: original })
  ctx.provide('systemPrompt', service)
  try {
    const teams = startTeams(ctx)
    await teams.await()
    const retained = service.assemble
    assert.match((await retained.call(service, { agent })).sections[0].text, /Member preset override:/)
    await teams.dispose()
    assert.throws(() => teams.ctx.systemPrompt, /inactive context/)
    assert.equal(Object.hasOwn(service, 'assemble'), false)
    assert.equal(service.assemble, original)
    assert.equal((await retained.call(service, { agent })).sections[0].text, baseText)
  } finally {
    await ctx.fiber.dispose()
  }
})
