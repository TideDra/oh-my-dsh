// Run explicitly: node web-reentry.mjs (installed DSH and @nanmicoder/dsh-agent-teams required).
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync, writeSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { resolveDshPackageDir } from '../../dsh-agy-mode/test/resolve-dsh-root.mjs'
import { startScriptedOpenAIServer } from '../../dsh-agy-mode/test/scripted-chat.mjs'

const nativeOnly = process.env.NATIVE_ONLY === 'true'
const provider = 'local-lifecycle'
const model = 'gpt-6.3-astra'
const report = message => writeSync(3, message + '\n')

// A synchronous tools/change loop can starve every timer in the host process.
// Keep the deadline outside it, and never forward Web startup URLs or model logs.
async function supervise(native) {
  const install = resolveDshPackageDir()
  const packages = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'profiles/web/node_modules')
  const teams = realpathSync(join(packages, '@nanmicoder/dsh-agent-teams'))
  const home = mkdtempSync(join(tmpdir(), 'teams-web-'))
  try {
    const child = spawn(process.execPath, [import.meta.filename, '--fixture', teams], {
      cwd: home, detached: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe'],
      env: {
        NATIVE_ONLY: String(native), PATH: process.env.PATH, HOME: home, TMPDIR: home, DSH_HOME: join(home, '.dsh'),
        AGY_APP_DATA_DIR: join(home, 'agy'), DSH_RUNTIME_ROOT: install,
        DSH_TELEMETRY_DISABLED: '1', MOCK_KEY: 'loopback', LANG: 'C.UTF-8',
      },
    })
    let progress = ''
    child.stdio[3].on('data', chunk => { progress += chunk })
    const stop = () => {
      try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
    }
    const deadline = setTimeout(stop, 30_000)
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    try {
      const [code, signal] = await once(child, 'close')
      process.stdout.write(progress)
      assert.equal(code, 0, 'isolated host failed: ' + (signal || code))
      assert.ok(progress.endsWith('disposed\n'), 'host exited before cleanup')
    } finally {
      clearTimeout(deadline)
      process.off('SIGINT', stop)
      process.off('SIGTERM', stop)
    }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

function configure(profile, teams, baseURL) {
  const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']
  const dependencies = {}
  for (const [name, path] of [
    ['@local/dsh-codex-mode', resolve(import.meta.dirname, '../../dsh-codex-mode')],
    ['@local/dsh-codex-compat', resolve(import.meta.dirname, '../../dsh-codex-compat')],
    ['@nanmicoder/dsh-agent-teams', teams],
    ['@local/dsh-agent-teams-enhance', resolve(import.meta.dirname, '..')],
  ]) {
    const link = join(profile, 'node_modules', name)
    mkdirSync(dirname(link), { recursive: true })
    symlinkSync(path, link)
    dependencies[name] = 'link:' + path
    bundles.push(name)
  }
  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    name: 'dsh-profile-web', private: true, dependencies, dsh: { profile: { bundles } },
  }))
  writeFileSync(join(profile, 'cordis.patch.yml'), JSON.stringify([
    ...(nativeOnly ? [] : [{ id: 'codex-compat', config: { disableAgentTeams: false } }]),
    { id: 'session-title-llm', disabled: true },
    { id: 'llm-pi-ai', config: { providers: { [provider]: {
      displayName: 'Loopback', api: 'openai-completions', baseURL, apiKeyEnv: 'MOCK_KEY',
      models: [{ id: model, name: model, input: ['text'], contextWindow: 1048576,
        maxTokens: 65536, reasoningEfforts: { high: 'high' } }],
    } } } },
    { id: 'agent-default-model', config: { provider, model } },
  ]))
}

function observeRestrictions(ToolsService) {
  const restrict = ToolsService.prototype.restrict
  const stats = { depth: 0, maxDepth: 0, calls: 0 }
  ToolsService.prototype.restrict = function (filter) {
    if (!filter?.deny?.includes('agent_teams_create')) return restrict.call(this, filter)
    stats.maxDepth = Math.max(stats.maxDepth, ++stats.depth)
    stats.calls++
    if (stats.depth > 1) {
      report('recursive captain restriction: ' + JSON.stringify(stats))
      process.exit(42)
    }
    try { return restrict.call(this, filter) } finally { stats.depth-- }
  }
  return stats
}

async function checkWeb(ctx, sessionId, memberId) {
  const origin = ctx.webServer.getOrigin()
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const state = new URL('/plugins/dsh-agent-teams/state', origin)
  state.searchParams.set('session', sessionId)
  const get = (url, headers) => fetch(url, { redirect: 'manual', headers, signal: AbortSignal.timeout(3000) })
  const denied = await get(state)
  assert.ok([401, 403].includes(denied.status))
  await denied.body.cancel()

  // Request the isolated host's own launch URL, then perform its normal browser exchange.
  const entries = []
  ctx.emit(ctx.webServer, 'webserver/entry-url', origin, entries)
  const login = new URL(entries.find(entry => entry.open).url)
  assert.equal(login.origin, origin)
  const redirect = await get(login)
  assert.equal(redirect.status, 303)
  const cookie = redirect.headers.getSetCookie()[0].split(';')[0]
  const response = await get(state, { cookie })
  assert.equal(response.status, 200)
  const { teams } = await response.json()
  assert.equal(teams.length, 1)
  const [team] = teams
  assert.equal(team.name, 'preflight')
  assert.equal(team.captainSessionId, sessionId)
  assert.equal(team.members[0].name, 'auditor')
  assert.equal(team.members[0].id, memberId)
  assert.equal(team.tasks[0].subject, 'Return OK')
  assert.equal(team.tasks[0].assignee, 'auditor')
  report('Web state: anonymous ' + denied.status + ', authenticated 200 with auditor/audit')
}

async function fixture(teams) {
  const home = process.cwd()
  assert.match(home, /\/teams-web-[a-zA-Z0-9]{6}$/)
  assert.equal(process.env.HOME, home)
  assert.equal(process.env.DSH_HOME, join(home, '.dsh'))
  const cwd = join(home, 'work')
  mkdirSync(cwd)
  const root = process.env.DSH_RUNTIME_ROOT
  const pkg = name => join(root, 'node_modules/@deepseek-ai', name, 'lib')
  const { runProfile } = await import(join(root, 'lib/profile-boot.js'))
  const { loadLayeredEnv } = await import(join(pkg('dsh-app-boot'), 'index.js'))
  const { ToolsService } = await import(join(pkg('dsh-tools'), 'index.js'))
  const { ToolStep } = await import(join(pkg('dsh-tools'), 'pipeline.js'))
  const stats = observeRestrictions(ToolsService)
  // Keep all children in-flight until the state checks finish, without timing assumptions.
  const gate = Promise.withResolvers()
  const siblingsReady = Promise.withResolvers()
  const memberReady = Promise.withResolvers()
  const requests = []
  let ordinaryRequests = 0
  const server = await startScriptedOpenAIServer(async body => {
    requests.push(body)
    const messages = JSON.stringify(body.messages)
    if (messages.includes('hold-this-sibling') && ++ordinaryRequests === 3) siblingsReady.resolve()
    if (messages.includes('You are an AgentTeams member.')) memberReady.resolve()
    if (!messages.includes('verify-native-ultra') || messages.includes('hold-this-sibling')) await gate.promise
    return { content: 'OK' }
  })
  let ctx
  try {
    configure(join(home, '.dsh/profiles/web'), teams, server.baseUrl)
    report('booting')
    const host = await runProfile({
      environment: loadLayeredEnv('dsh'), profile: 'web', patchFiles: [],
      args: ['--port', '0', '--no-open'],
    })
    ctx = host.ctx
    await ctx.workspaceRegistry.create(cwd)
    const { sessionId } = await ctx.sessionController.create({ cwd, agentPreset: 'codex' })
    await ctx.sessionController.selectModel({ sessionId, provider, model, reasoningEffort: 'high' })
    const agent = ctx.agents.get(sessionId)
    const signal = new AbortController().signal
    const execute = (name, args) => ctx.tools.get(name, agent).execute(args, { agent, signal, callId: randomUUID() })
    async function surface(child) {
      assert.equal(ctx.agentPresets.presetForSession(child.session), 'codex')
      const { sections } = await ctx.systemPrompt.assemble({
        agent: child, session: child.session, scope: child, signal,
        modelSelection: child.model.current(), toolStep: ToolStep.capture(ctx.tools, child),
      })
      return {
        tools: ctx.tools.getAll(child).map(tool => tool.name).sort(),
        prompt: sections.map(section => section.text),
        memberPrompt: sections.some(section => section.text.includes('You are an AgentTeams member.')),
      }
    }
    function checkNative(child, snapshot) {
      assert.equal(ctx.tools.get('agent_teams_create', child), undefined)
      assert.doesNotMatch(JSON.stringify(snapshot), /agent_teams_|AgentTeams|agent-teams:usage/)
    }
    if (nativeOnly) {
      checkNative(agent, await surface(agent))
      assert.ok(ctx.tools.get('schedule_create', agent))
      assert.ok(ctx.tools.get('agent_teams_create'))
      const { createUserMessage } = await import(join(pkg('dsh-llm'), 'index.js'))
      const toggle = await ctx.commands.execute(agent, '/ultra on', [], signal)
      assert.equal(toggle.result.kind, 'success')
      agent.followup(createUserMessage({
        content: [{ type: 'text', text: 'verify-native-ultra' }], source: { kind: 'user' },
      }))
      await agent.whenIdle()
      assert.match(JSON.stringify(requests), /Proactive multi-agent delegation is active/)
      assert.match(JSON.stringify(requests), /spawn_agent/)
    }
    for (let i = 0; i < 3; i++) {
      await execute('spawn_agent', { task_name: 'sib' + i, message: 'hold-this-sibling' })
    }
    const siblings = ctx.agents.list().filter(a => a.session.header.parentSession === sessionId)
    assert.equal(siblings.length, 3)
    const baseline = await Promise.all(siblings.map(surface))
    if (nativeOnly) {
      baseline.forEach((snapshot, i) => checkNative(siblings[i], snapshot))
      await siblingsReady.promise
      for (const body of requests) assert.doesNotMatch(JSON.stringify(body), /agent_teams_|AgentTeams/)
      report('native Codex root and three sibling requests clean')
      return
    }
    for (const ordinary of baseline) {
      assert.ok(ordinary.tools.includes('agent_teams_create'))
      assert.equal(ordinary.memberPrompt, false)
    }
    await siblingsReady.promise
    report('three ordinary Codex siblings; creating team')
    const result = await execute('agent_teams_create', {
      name: 'preflight', approval: 'automatic', plan: {
        members: [{ name: 'auditor', role: 'tester', provider, model, agentPreset: 'codex' }],
        tasks: [{ id: 'audit', subject: 'Return OK', assignee: 'auditor' }],
      },
    })
    const memberId = result.members[0].member_id
    assert.ok(memberId)
    await memberReady.promise
    await sleep(0)
    report('timer advanced; restrictions: ' + JSON.stringify(stats))
    // Upstream also restricts captain tools. Replay notifications to check idempotence.
    const { calls } = stats
    for (let i = 0; i < 10; i++) ctx.emit('tools/change')
    assert.equal(stats.calls, calls)
    assert.ok(calls > 0)
    assert.equal(stats.maxDepth, 1)
    assert.deepEqual(await Promise.all(siblings.map(surface)), baseline)
    const member = await surface(ctx.agents.get(memberId))
    assert.equal(member.memberPrompt, true)
    for (const name of ['claim_task', 'update_task', 'send_message', 'status']) {
      assert.ok(member.tools.includes('agent_teams_' + name))
    }
    for (const name of ['create', 'approve', 'edit_plan', 'add_member', 'remove_member',
      'create_task', 'reassign_task', 'amend_task', 'resume', 'delete']) {
      assert.ok(!member.tools.includes('agent_teams_' + name))
    }
    await checkWeb(ctx, sessionId, memberId)
  } finally {
    gate.resolve()
    try { await ctx?.fiber.dispose() } finally { await server.close() }
    report('disposed')
  }
}

if (process.argv[2] === '--fixture') {
  try { await fixture(process.argv[3]) } catch (error) {
    report(error.name + ' ' + error.stack.split('\n').filter(line => line.includes('web-reentry.mjs:')).join('\n'))
    process.exitCode = 1
  }
} else {
  await supervise(true)
  await supervise(false)
}
