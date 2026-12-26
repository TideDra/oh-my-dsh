// Run in a fresh process with DSH_RUNTIME_ROOT and DSH_TEAMS_PACKAGE pointing
// to installed packages. No model request is made.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

if (!process.env.CODEX_LIFECYCLE_ORDER) {
  for (const order of ['codex-first', 'teams-first']) {
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
      env: { ...process.env, CODEX_LIFECYCLE_ORDER: order }, encoding: 'utf8',
    })
    if (child.status !== 0) {
      process.stderr.write((child.stderr || child.stdout).replace(/http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/g, '[isolated web URL]'))
      process.exit(child.status || 1)
    }
    console.log(`real Web lifecycle ${order}: pass`)
  }
  process.exit(0)
}

const runtime = process.env.DSH_RUNTIME_ROOT
const teamsPackage = process.env.DSH_TEAMS_PACKAGE
assert.ok(runtime && teamsPackage, 'Set DSH_RUNTIME_ROOT and DSH_TEAMS_PACKAGE')
const plugins = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const home = mkdtempSync(join(tmpdir(), 'codex-lifecycle-web-'))
process.env.HOME = home
process.env.DSH_HOME = join(home, '.dsh')
process.env.CODEX_HOME = join(home, '.codex')
process.env.XDG_RUNTIME_DIR = join(home, 'run')
process.env.XDG_CACHE_HOME = join(home, 'cache')
process.env.XDG_STATE_HOME = join(home, 'state')
process.env.XDG_CONFIG_HOME = join(home, 'config')
process.env.DSH_TELEMETRY_DISABLED = '1'
process.env.MOCK_KEY = 'loopback'
for (const name of ['DSH_SESSION_ID', 'DSH_PROFILE_DIR', 'DSH_WEB_URL', 'DSH_PROFILE']) delete process.env[name]
mkdirSync(process.env.XDG_RUNTIME_DIR, { recursive: true })
const profile = join(process.env.DSH_HOME, 'profiles/web')
const packages = [
  ['@local/dsh-codex-mode', join(plugins, 'dsh-codex-mode')],
  ['@local/dsh-codex-compat', join(plugins, 'dsh-codex-compat')],
  ['@nanmicoder/dsh-agent-teams', resolve(teamsPackage)],
  ['@local/dsh-agent-teams-enhance', join(plugins, 'dsh-agent-teams-enhance')],
]
const dependencies = {}
for (const [name, path] of packages) {
  const target = join(profile, 'node_modules', name)
  mkdirSync(dirname(target), { recursive: true })
  symlinkSync(path, target)
  dependencies[name] = `link:${path}`
}
writeFileSync(join(profile, 'package.json'), JSON.stringify({
  name: 'dsh-profile-web', private: true, dependencies,
  dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', ...Object.keys(dependencies)] } },
}))
writeFileSync(join(profile, 'cordis.patch.yml'), JSON.stringify([
  { id: 'codex-compat', config: { disableAgentTeams: false } },
  { id: 'session-title-llm', disabled: true },
  { id: 'llm-pi-ai', config: { providers: { mock: { displayName: 'Mock', api: 'openai-completions', baseURL: 'http://127.0.0.1:9/v1', apiKeyEnv: 'MOCK_KEY', models: [{ id: 'gpt-6.3-astra', name: 'Mock', input: ['text'], contextWindow: 1048576, maxTokens: 65536, reasoningEfforts: { high: 'high' } }] } } } },
  { id: 'agent-default-model', config: { provider: 'mock', model: 'gpt-6.3-astra' } },
]))
const dsh = join(runtime, 'node_modules/@deepseek-ai/dsh')
const { runProfile } = await import(join(dsh, 'lib/profile-boot.js'))
const { loadLayeredEnv } = await import(join(dsh, 'node_modules/@deepseek-ai/dsh-app-boot/lib/index.js'))
const { scopeOf, scopeParentOf } = await import(join(dsh, 'node_modules/@deepseek-ai/dsh-scope/lib/index.js'))
let ctx
try {
  ;({ ctx } = await runProfile({ environment: loadLayeredEnv('dsh'), profile: 'web', patchFiles: [], args: ['--port', '0', '--no-open'] }))
  const cwd = join(home, 'work')
  mkdirSync(cwd)
  await ctx.workspaceRegistry.create(cwd)
  const { sessionId } = await ctx.sessionController.create({ cwd, agentPreset: 'codex' })
  await ctx.sessionController.selectModel({ sessionId, provider: 'mock', model: 'gpt-6.3-astra', reasoningEffort: 'high' })
  const agent = ctx.agents.get(sessionId)
  assert.ok(agent)
  const secondSession = await ctx.sessionController.create({ cwd, agentPreset: 'codex' })
  await ctx.sessionController.selectModel({ sessionId: secondSession.sessionId, provider: 'mock', model: 'gpt-6.3-astra', reasoningEffort: 'high' })
  const secondAgent = ctx.agents.get(secondSession.sessionId)
  const standardSession = await ctx.sessionController.create({ cwd, agentPreset: 'standard' })
  const standard = ctx.agents.get(standardSession.sessionId)
  assert.ok(secondAgent && standard)
  const original = Symbol.for('cordis.original')
  assert.equal(agent.ctx.systemPrompt[original], ctx.systemPrompt[original])
  const fibers = () => [...ctx.registry.values()].flatMap(r => [...r.fibers])
  let teams = fibers().find(f => f.name === 'agent-teams-enhance')
  const codex = fibers().filter(f => f.name === 'codex-mode')
  assert.ok(teams && codex.length)
  await Promise.all([agent, secondAgent].map(async current => {
    const result = await ctx.systemPrompt.assemble({ agent: current, scope: current, session: current.session })
    const exec = result.tools.find(t => t.name === 'exec')
    assert.ok(exec && exec.description.length > 1000, 'Codex exec description must be assembled')
  }))
  const cancelStandardProbe = ctx.systemPrompt.tools(() => ({ schemas: [{ name: 'exec', description: 'STANDARD_SENTINEL', parameters: { type: 'object', properties: {} } }] }))
  try {
    const result = await ctx.systemPrompt.assemble({ agent: standard, scope: standard, session: standard.session })
    assert.equal(result.tools.find(t => t.name === 'exec')?.description, 'STANDARD_SENTINEL')
  } finally { cancelStandardProbe() }

  // A blank agent can switch presets while another agent retains the old
  // Codex revision. The old wrapper must stop decorating the switched agent.
  const revisionOf = current => scopeParentOf(scopeOf(current.ctx))
  const oldRevision = revisionOf(agent)
  assert.ok(oldRevision)
  assert.equal(revisionOf(secondAgent), oldRevision)
  assert.equal(ctx.agentPresets.composedPreset(agent.ctx), 'codex')
  assert.equal(ctx.agentPresets.composedPreset(secondAgent.ctx), 'codex')
  assert.equal(ctx.agents.turnBoundaryOf(agent.session).lastTurn, 0)
  assert.equal(ctx.agents.turnBoundaryOf(agent.session).openTurnStartSeq, null)
  assert.equal(await ctx.agentPresets.select(agent, 'standard'), 'standard')
  assert.equal(ctx.agents.get(sessionId), agent)
  assert.equal(ctx.agentPresets.composedPreset(agent.ctx), 'standard')
  assert.equal(ctx.agentPresets.presetForSession(agent.session), 'standard')
  assert.notEqual(revisionOf(agent), oldRevision)
  assert.equal(ctx.agentPresets.composedPreset(secondAgent.ctx), 'codex')
  assert.equal(ctx.agentPresets.presetForSession(secondAgent.session), 'codex')
  assert.equal(revisionOf(secondAgent), oldRevision)
  const cancelSwitchProbe = ctx.systemPrompt.tools(() => ({ schemas: [{ name: 'exec', description: 'SWITCH_SENTINEL', parameters: { type: 'object', properties: {} } }] }))
  try {
    const switched = await ctx.systemPrompt.assemble({ agent, scope: agent, session: agent.session })
    assert.equal(switched.tools.find(t => t.name === 'exec')?.description, 'SWITCH_SENTINEL')
    const retained = await ctx.systemPrompt.assemble({ agent: secondAgent, scope: secondAgent, session: secondAgent.session })
    const retainedDescription = retained.tools.find(t => t.name === 'exec')?.description
    assert.ok(retainedDescription?.length > 1000, 'retained Codex revision must still decorate exec')
    assert.notEqual(retainedDescription, 'SWITCH_SENTINEL')
  } finally { cancelSwitchProbe() }
  assert.equal(await ctx.agentPresets.select(agent, 'codex'), 'codex')
  assert.equal(revisionOf(agent), oldRevision)
  assert.equal(revisionOf(secondAgent), oldRevision)

  await teams.dispose()
  teams = ctx.plugin(await import(join(plugins, 'dsh-agent-teams-enhance/index.js')))
  await teams.await()
  if (process.env.CODEX_LIFECYCLE_ORDER === 'codex-first') {
    await Promise.all(codex.map(f => f.dispose()))
    const cancel = ctx.systemPrompt.tools(() => ({ schemas: [{ name: 'exec', description: 'REMAINING_SENTINEL', parameters: { type: 'object', properties: {} } }] }))
    try {
      assert.equal((await ctx.systemPrompt.assemble()).tools.find(t => t.name === 'exec')?.description, 'REMAINING_SENTINEL')
    } finally { cancel() }
    await teams.dispose()
  } else {
    await teams.dispose()
    const result = await ctx.systemPrompt.assemble({ agent, scope: agent, session: agent.session })
    assert.ok(result.tools.find(t => t.name === 'exec')?.description.length > 1000)
    await Promise.all(codex.map(f => f.dispose()))
  }
  const cancel = ctx.systemPrompt.tools(() => ({ schemas: [{ name: 'exec', description: 'ISOLATED_SENTINEL', parameters: { type: 'object', properties: {} } }] }))
  try {
    const result = await ctx.systemPrompt.assemble()
    assert.equal(result.tools.find(t => t.name === 'exec')?.description, 'ISOLATED_SENTINEL')
  } finally { cancel() }
} finally {
  await ctx?.fiber.dispose()
  rmSync(home, { recursive: true, force: true })
}
