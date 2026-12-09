import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

const PLUGIN_DIR = resolve(new URL('..', import.meta.url).pathname)
const AGY_MODE_DIR = [
  process.env.AGY_MODE_DIR,
  resolve(PLUGIN_DIR, '../../dsh-agy-mode'),
  resolve(PLUGIN_DIR, '../dsh-agy-mode'),
].find((p) => typeof p === 'string' && existsSync(join(p, 'package.json')))

function resolveDshNodeModules() {
  const dshBin = execFileSync("sh", ["-c", "command -v dsh"], { encoding: "utf8" }).trim();
  let cur = resolve(realpathSync(dshBin), "..");
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(cur, "@deepseek-ai/dsh/package.json"))) {
      const nestedNm = join(cur, "@deepseek-ai/dsh/node_modules");
      if (!existsSync(join(cur, "@deepseek-ai/dsh-app-boot/package.json")) && existsSync(join(nestedNm, "@deepseek-ai/dsh-app-boot/package.json"))) {
        process.env.DSH_RUNTIME_ROOT ??= join(cur, "@deepseek-ai/dsh");
        return nestedNm;
      }
      process.env.DSH_RUNTIME_ROOT ??= resolve(cur, "..");
      return cur;
    }
    const nm = join(cur, "node_modules");
    if (existsSync(join(nm, "@deepseek-ai/dsh/package.json"))) {
      const nestedNm = join(nm, "@deepseek-ai/dsh/node_modules");
      if (!existsSync(join(nm, "@deepseek-ai/dsh-app-boot/package.json")) && existsSync(join(nestedNm, "@deepseek-ai/dsh-app-boot/package.json"))) {
        process.env.DSH_RUNTIME_ROOT ??= join(nm, "@deepseek-ai/dsh");
        return nestedNm;
      }
      process.env.DSH_RUNTIME_ROOT ??= cur;
      return nm;
    }
    cur = resolve(cur, "..");
  }
  throw new Error("Unable to locate DSH runtime");
}
const DSH_ROOT = resolveDshNodeModules();
const DSH_PKG_DIR = existsSync(join(DSH_ROOT, "@deepseek-ai/dsh/package.json")) ? join(DSH_ROOT, "@deepseek-ai/dsh") : resolve(DSH_ROOT, "..");

test('1. Display metadata, manifest & SVG icon checklist', () => {
  const pkg = JSON.parse(readFileSync(join(PLUGIN_DIR, 'package.json'), 'utf8'))
  assert.equal(pkg.name, '@local/dsh-agy-compat')
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml')
  assert.equal(pkg.exports['.'], './index.js')
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json')
  assert.equal(pkg.exports['./icon'], './icon.svg')

  const en = JSON.parse(readFileSync(join(PLUGIN_DIR, 'locale/en.json'), 'utf8'))
  const zh = JSON.parse(readFileSync(join(PLUGIN_DIR, 'locale/zh.json'), 'utf8'))
  assert.ok(en.meta.title.length > 0 && en.meta.description.length > 0)
  assert.ok(zh.meta.title.length > 0 && zh.meta.description.length > 0)

  const iconBytes = statSync(join(PLUGIN_DIR, 'icon.svg')).size
  assert.ok(iconBytes > 100 && iconBytes <= 256 * 1024)
  const iconSvg = readFileSync(join(PLUGIN_DIR, 'icon.svg'), 'utf8')
  assert.ok(iconSvg.includes('<svg') && iconSvg.includes('</svg>'))
})

test('2. Exa MCP & AgentTeams compatibility in isolated Web profile with pure dsh-agy-mode', async () => {
  assert.ok(AGY_MODE_DIR, 'dsh-agy-mode directory must exist for integration test')

  const tempRoot = mkdtempSync(join(tmpdir(), 'dsh-agy-compat-test-'))
  const tempHome = join(tempRoot, 'dsh-home')
  const tempRuntime = join(tempRoot, 'xdg-runtime')
  const tempAppData = join(tempRoot, 'agy-appdata')
  mkdirSync(tempHome, { recursive: true })
  mkdirSync(tempRuntime, { recursive: true })
  mkdirSync(tempAppData, { recursive: true })

  // Seed a DSH global skill under tempHome/skills to verify Scheme A dual-track discovery
  const dshTestSkillDir = join(tempHome, 'skills', 'test-dsh-skill')
  mkdirSync(dshTestSkillDir, { recursive: true })
  writeFileSync(
    join(dshTestSkillDir, 'SKILL.md'),
    [
      '---',
      'name: test-dsh-skill',
      'description: Synthetic DSH global skill for agy-compat Scheme A verification.',
      '---',
      '',
      '# Test DSH Skill',
      '',
    ].join('\n'),
    'utf8',
  )

  process.env.DSH_HOME = tempHome
  process.env.XDG_RUNTIME_DIR = tempRuntime
  process.env.XDG_CACHE_HOME = join(tempHome, 'cache')
  process.env.XDG_STATE_HOME = join(tempHome, 'state')
  process.env.AGY_APP_DATA_DIR = tempAppData
  process.env.DSH_TELEMETRY_DISABLED = '1'
  process.env.OPENAI_API_KEY = 'sk-1234'

  const { runProfile } = await import(`${DSH_PKG_DIR}/lib/profile-boot.js`)
  const { loadLayeredEnv } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-app-boot/lib/index.js`)
  const { SessionId } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-session/lib/index.js`)

  const patchPath = join(tempRoot, 'compat-test.patch.yml')
  writeFileSync(
    patchPath,
    [
      '- id: typert-gateway',
      '  config:',
      '    port: 0',
      '- id: llm-pi-ai',
      '  config:',
      '    providers:',
      '      agy-local-proxy:',
      '        api: openai-completions',
      '        baseUrl: http://127.0.0.1:9/v1',
      '        apiKey: sk-1234',
      '        models:',
      '          - id: gemini-4-hydrogen',
      '            name: Gemini 4 Hydrogen',
      '            contextWindow: 1000000',
      '            maxTokens: 65536',
      '            input: [text, image]',
      '',
    ].join('\n'),
    'utf8',
  )

  const port = 21000 + Math.floor(Math.random() * 4000)
  const booted = await runProfile({
    environment: loadLayeredEnv('dsh'),
    profile: 'web',
    patchFiles: [patchPath],
    args: ['--port', String(port), '--no-open'],
  })

  try {
    const { ctx } = booted
    const pluginManager = ctx.get('pluginManager')
    const resAgy = await pluginManager.installBundle(AGY_MODE_DIR)
    assert.equal(resAgy.application, 'applied')
    const resCompat = await pluginManager.installBundle(PLUGIN_DIR)
    assert.equal(resCompat.application, 'applied')
    const agentPresets = ctx.get('agentPresets')
    const signal = new AbortController().signal

    // A) Baseline pure agy-mode (no Exa MCP, no AgentTeams): search_web & swarm & builtin skills are present
    const agyBaseHandle = await ctx.agents.create({
      sessionId: SessionId('session-11111111-1111-4111-8111-111111111111'),
      meta: { cwd: AGY_MODE_DIR, agentPreset: 'agy' },
      agentOptions: { provider: 'agy-local-proxy', model: 'gemini-4-hydrogen' },
      setup: async (agentCtx) => {
        await agentPresets.mount(agentCtx, 'agy')
      },
    })
    try {
      const baseSet = await ctx.tools.resolve({
        agent: agyBaseHandle.agent,
        modelSelection: { provider: 'agy-local-proxy', model: 'gemini-4-hydrogen' },
        signal,
      })
      const baseAssembly = await ctx.systemPrompt.assemble({
        scope: agyBaseHandle.agent,
        agent: agyBaseHandle.agent,
        modelSelection: { provider: 'agy-local-proxy', model: 'gemini-4-hydrogen' },
        toolSet: baseSet,
        signal,
      })
      const baseNames = baseAssembly.tools.map((t) => t.name)
      assert.equal(baseNames.includes('search_web'), true, 'search_web must be visible when Exa MCP is absent')
      assert.equal(baseNames.includes('swarm'), true, 'swarm must be visible when AgentTeams is absent')
      assert.equal(baseNames.includes('schedule'), true, 'agy native schedule tool must remain visible')
      assert.equal(baseNames.includes('schedule_create'), true, 'DSH schedule_create must be mounted')
      assert.equal(baseNames.includes('schedule_list'), true, 'DSH schedule_list must be mounted')
      assert.equal(baseNames.includes('schedule_view'), true, 'DSH schedule_view must be mounted')
      assert.equal(baseNames.includes('schedule_edit'), true, 'DSH schedule_edit must be mounted')
      assert.equal(baseNames.includes('skill'), false, 'DSH dsh-tool-skill must NOT be mounted in Scheme A')
      assert.ok(baseAssembly.sections[0].text.includes("Only create or modify scheduled tasks at the user's explicit request"), 'DSH tool:schedule guidance must be forwarded')
      assert.equal(baseAssembly.sections[0].text.includes('swarm_pane/SKILL.md'), true, 'agy 1.5.16 builtin swarm_pane skill must be visible when AgentTeams is absent')
      assert.equal(baseAssembly.sections[0].text.includes('native_swarm/SKILL.md'), false, 'agy 1.5.16 native_swarm has disable-model-invocation: true')
      assert.equal(baseAssembly.sections[0].text.includes('test-dsh-skill'), true, 'DSH global skill must be merged into agy <skills>')
      assert.equal(baseAssembly.sections[0].text.includes(join(dshTestSkillDir, 'SKILL.md')), true, 'DSH global skill SKILL.md path must appear in agy <skills>')
      baseSet.dispose()
    } finally {
      await agyBaseHandle.dispose()
    }

    // B) Mount Host Exa MCP + AgentTeams -> agy-compat hides search_web, swarm, native_swarm/swarm_monitor skills,
    //    and forwards mcp:exa + agent-teams:usage, while leaving standard preset 100% untouched!
    const offExaSearch = ctx.tools.register({
      name: 'mcp__exa__web_search_exa',
      description: 'Search the web via Exa.',
      parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      output: { schema: { type: 'object', properties: { text: { type: 'string' } } }, render: (_a, v) => [{ type: 'text', text: v.text }] },
      async execute() { return { text: 'ok' } },
    })
    const offExaFetch = ctx.tools.register({
      name: 'mcp__exa__web_fetch_exa',
      description: 'Fetch URL content via Exa.',
      parameters: { type: 'object', properties: { urls: { type: 'array', items: { type: 'string' } } }, required: ['urls'] },
      output: { schema: { type: 'object', properties: { text: { type: 'string' } } }, render: (_a, v) => [{ type: 'text', text: v.text }] },
      async execute() { return { text: 'ok' } },
    })
    const offExaSection = ctx.systemPrompt.section({
      name: 'mcp:exa',
      order: ctx.systemPrompt.getSectionOrder('MCP_SERVERS'),
      interpolate: false,
      text: () => 'Only use tools returned by tools/list. Use web_search_exa to find pages.',
    })
    const offAtCreate = ctx.tools.register({
      name: 'agent_teams_create',
      description: 'Create an AgentTeams team.',
      parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
      output: { schema: { type: 'object', properties: { text: { type: 'string' } } }, render: (_a, v) => [{ type: 'text', text: v.text }] },
      async execute() { return { text: 'ok' } },
    })
    const offAtStatus = ctx.tools.register({
      name: 'agent_teams_status',
      description: 'Check AgentTeams status.',
      parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'object', properties: { text: { type: 'string' } } }, render: (_a, v) => [{ type: 'text', text: v.text }] },
      async execute() { return { text: 'ok' } },
    })
    const offAtSection = ctx.systemPrompt.section({
      name: 'agent-teams:usage',
      order: 117,
      interpolate: false,
      text: () => 'AgentTeams captain protocol:\n1. Inspect current team state when needed, using agent_teams_status.',
    })

    const agyCompatHandle = await ctx.agents.create({
      sessionId: SessionId('session-22222222-2222-4222-8222-222222222222'),
      meta: { cwd: AGY_MODE_DIR, agentPreset: 'agy' },
      agentOptions: { provider: 'agy-local-proxy', model: 'gemini-4-hydrogen' },
      setup: async (agentCtx) => {
        await agentPresets.mount(agentCtx, 'agy')
      },
    })
    const stdHandle = await ctx.agents.create({
      sessionId: SessionId('session-33333333-3333-4333-8333-333333333333'),
      meta: { cwd: AGY_MODE_DIR, agentPreset: 'standard' },
      agentOptions: { provider: 'agy-local-proxy', model: 'gemini-4-hydrogen' },
      setup: async (agentCtx) => {
        await agentPresets.mount(agentCtx, 'standard')
      },
    })

    try {
      const agySet = await ctx.tools.resolve({
        agent: agyCompatHandle.agent,
        modelSelection: { provider: 'agy-local-proxy', model: 'gemini-4-hydrogen' },
        signal,
      })
      const agyAssembly = await ctx.systemPrompt.assemble({
        scope: agyCompatHandle.agent,
        agent: agyCompatHandle.agent,
        modelSelection: { provider: 'agy-local-proxy', model: 'gemini-4-hydrogen' },
        toolSet: agySet,
        signal,
      })
      const agyNames = agyAssembly.tools.map((t) => t.name)
      assert.equal(agyNames.includes('search_web'), false, 'search_web must be hidden when Exa MCP is mounted')
      assert.equal(agyNames.includes('swarm'), false, 'swarm must be hidden when AgentTeams is mounted')
      assert.equal(agyNames.includes('mcp__exa__web_search_exa'), true)
      assert.equal(agyNames.includes('mcp__exa__web_fetch_exa'), true)
      assert.equal(agyNames.includes('agent_teams_create'), true)
      assert.equal(agyNames.includes('agent_teams_status'), true)

      const agyPrompt = agyAssembly.sections[0].text
      assert.ok(
        agyPrompt.includes('### MCP server: exa\n\nOnly use tools returned by tools/list.'),
        'Host mcp:exa section must be forwarded into agy prompt',
      )
      assert.ok(
        agyPrompt.includes('AgentTeams captain protocol:'),
        'Host agent-teams:usage section must be forwarded into agy prompt',
      )
      assert.equal(
        agyPrompt.includes('native_swarm/SKILL.md'),
        false,
        'Builtin native_swarm skill must be omitted when AgentTeams is mounted',
      )
      assert.equal(
        agyPrompt.includes('swarm_monitor/SKILL.md'),
        false,
        'Builtin swarm_monitor skill must be omitted when AgentTeams is mounted',
      )
      assert.equal(
        agyPrompt.includes('swarm_pane/SKILL.md'),
        false,
        'Builtin swarm_pane skill must be omitted when AgentTeams is mounted',
      )
      assert.equal(
        agyPrompt.includes('test-dsh-skill'),
        true,
        'DSH global skill must remain visible when AgentTeams is mounted',
      )
      agySet.dispose()

      // Verify standard preset is 100% unaffected
      const stdSet = await ctx.tools.resolve({
        agent: stdHandle.agent,
        modelSelection: { provider: 'agy-local-proxy', model: 'gemini-4-hydrogen' },
        signal,
      })
      const stdAssembly = await ctx.systemPrompt.assemble({
        scope: stdHandle.agent,
        agent: stdHandle.agent,
        modelSelection: { provider: 'agy-local-proxy', model: 'gemini-4-hydrogen' },
        toolSet: stdSet,
        signal,
      })
      const stdPrompt = stdAssembly.sections.map((s) => s.text).join('\n')
      assert.equal(stdPrompt.includes('<antigravity_system>'), false)
      assert.ok(stdPrompt.includes('AgentTeams captain protocol:'))
      stdSet.dispose()
    } finally {
      await stdHandle.dispose()
      await agyCompatHandle.dispose()
      offAtSection()
      offAtStatus()
      offAtCreate()
      offExaSection()
      offExaFetch()
      offExaSearch()
    }
  } finally {
    await booted.ctx.fiber.dispose()
    rmSync(tempRoot, { recursive: true, force: true })
  }
})

test('3. mergeDshSkillsIntoAgySkillsSection deduplicates by name/realpath and filters non-invocable/swarm skills', async () => {
  const { mergeDshSkillsIntoAgySkillsSection } = await import('../index.js')
  const basePrompt = [
    '<skills>',
    'Available skills:',
    '- alpha (/tmp/skills/alpha/SKILL.md): Existing alpha skill.',
    '- run-workflow (/tmp/builtin/run-workflow/SKILL.md): Run workflow.',
    '',
    '',
    '</skills>',
  ].join('\n')

  const merged = mergeDshSkillsIntoAgySkillsSection(
    basePrompt,
    [
      { name: 'alpha', path: '/other/alpha/SKILL.md', description: 'Duplicate by name' },
      { name: 'alpha-alias', path: '/tmp/skills/alpha/SKILL.md', description: 'Duplicate by realpath' },
      { name: 'hidden', path: '/tmp/skills/hidden/SKILL.md', description: 'Hidden skill', invocation: { modelInvocable: false } },
      { name: 'swarm_pane', path: '/tmp/builtin/swarm_pane/SKILL.md', description: 'Builtin swarm pane' },
      { name: 'gnet-gpu', path: '/home/user/.dsh/skills/gnet-gpu/SKILL.md', description: 'Remote gnet GPU workflow.' },
    ],
    { omitBuiltinSwarm: true },
  )

  assert.equal(merged.includes('- alpha (/tmp/skills/alpha/SKILL.md): Existing alpha skill.'), true)
  assert.equal(merged.includes('Duplicate by name'), false)
  assert.equal(merged.includes('Duplicate by realpath'), false)
  assert.equal(merged.includes('Hidden skill'), false)
  assert.equal(merged.includes('swarm_pane'), false)
  assert.equal(merged.includes('- gnet-gpu (/home/user/.dsh/skills/gnet-gpu/SKILL.md): Remote gnet GPU workflow.'), true)
  assert.ok(merged.indexOf('- alpha ') < merged.indexOf('- gnet-gpu '))
  assert.ok(merged.indexOf('- gnet-gpu ') < merged.indexOf('- run-workflow '))
})
