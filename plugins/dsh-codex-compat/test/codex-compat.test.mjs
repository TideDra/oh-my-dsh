import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

const PLUGIN_DIR = resolve(new URL('..', import.meta.url).pathname)
const CODEX_MODE_DIR = [
  process.env.CODEX_MODE_DIR,
  resolve(PLUGIN_DIR, '../../dsh-codex-mode'),
  resolve(PLUGIN_DIR, '../dsh-codex-mode'),
].find((p) => typeof p === 'string' && existsSync(join(p, 'package.json')))

function resolveDshNodeModules() {
  const dshBin = execFileSync('sh', ['-c', 'command -v dsh'], { encoding: 'utf8' }).trim()
  let cur = resolve(realpathSync(dshBin), '..')
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(cur, '@deepseek-ai/dsh/package.json'))) {
      const nestedNm = join(cur, '@deepseek-ai/dsh/node_modules')
      if (
        !existsSync(join(cur, '@deepseek-ai/dsh-app-boot/package.json')) &&
        existsSync(join(nestedNm, '@deepseek-ai/dsh-app-boot/package.json'))
      ) {
        process.env.DSH_RUNTIME_ROOT ??= join(cur, '@deepseek-ai/dsh')
        return nestedNm
      }
      process.env.DSH_RUNTIME_ROOT ??= resolve(cur, '..')
      return cur
    }
    const nm = join(cur, 'node_modules')
    if (existsSync(join(nm, '@deepseek-ai/dsh/package.json'))) {
      const nestedNm = join(nm, '@deepseek-ai/dsh/node_modules')
      if (
        !existsSync(join(nm, '@deepseek-ai/dsh-app-boot/package.json')) &&
        existsSync(join(nestedNm, '@deepseek-ai/dsh-app-boot/package.json'))
      ) {
        process.env.DSH_RUNTIME_ROOT ??= join(nm, '@deepseek-ai/dsh')
        return nestedNm
      }
      process.env.DSH_RUNTIME_ROOT ??= cur
      return nm
    }
    cur = resolve(cur, '..')
  }
  throw new Error('Unable to locate DSH runtime')
}

const DSH_ROOT = resolveDshNodeModules()
const DSH_PKG_DIR = existsSync(join(DSH_ROOT, '@deepseek-ai/dsh/package.json'))
  ? join(DSH_ROOT, '@deepseek-ai/dsh')
  : resolve(DSH_ROOT, '..')

test('1. Display metadata, manifest & SVG icon checklist', () => {
  const pkg = JSON.parse(readFileSync(join(PLUGIN_DIR, 'package.json'), 'utf8'))
  assert.equal(pkg.name, '@local/dsh-codex-compat')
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

test('2. DSH Schedule tools & guidance compatibility in isolated Web profile with pure dsh-codex-mode', async () => {
  assert.ok(CODEX_MODE_DIR, 'dsh-codex-mode directory must exist for integration test')

  const tempRoot = mkdtempSync(join(tmpdir(), 'dsh-codex-compat-test-'))
  const tempHome = join(tempRoot, 'dsh-home')
  const tempRuntime = join(tempRoot, 'xdg-runtime')
  mkdirSync(tempHome, { recursive: true })
  mkdirSync(tempRuntime, { recursive: true })

  process.env.DSH_HOME = tempHome
  process.env.XDG_RUNTIME_DIR = tempRuntime
  process.env.XDG_CACHE_HOME = join(tempHome, 'cache')
  process.env.XDG_STATE_HOME = join(tempHome, 'state')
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
      '      codex-local-proxy:',
      '        api: openai-completions',
      '        baseUrl: http://127.0.0.1:9/v1',
      '        apiKey: sk-1234',
      '        models:',
      '          - id: gpt-6-luna',
      '            name: GPT-6 Luna',
      '            contextWindow: 1000000',
      '            maxTokens: 65536',
      '            input: [text, image]',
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
    const resCodex = await pluginManager.installBundle(CODEX_MODE_DIR)
    assert.equal(resCodex.application, 'applied')
    const resCompat = await pluginManager.installBundle(PLUGIN_DIR)
    assert.equal(resCompat.application, 'applied')
    const agentPresets = ctx.get('agentPresets')
    const signal = new AbortController().signal

    // A) Root codex session in CodeModeOnly (gpt-6-luna)
    const codexCodeModeHandle = await ctx.agents.create({
      sessionId: SessionId('session-11111111-1111-4111-8111-111111111111'),
      meta: { cwd: CODEX_MODE_DIR, agentPreset: 'codex' },
      agentOptions: { provider: 'codex-local-proxy', model: 'gpt-6-luna' },
      setup: async (agentCtx) => {
        await agentPresets.mount(agentCtx, 'codex')
      },
    })
    try {
      const codeModeSet = await ctx.tools.resolve({
        agent: codexCodeModeHandle.agent,
        modelSelection: { provider: 'codex-local-proxy', model: 'gpt-6-luna' },
        signal,
      })
      const codeModeAssembly = await ctx.systemPrompt.assemble({
        scope: codexCodeModeHandle.agent,
        agent: codexCodeModeHandle.agent,
        modelSelection: { provider: 'codex-local-proxy', model: 'gpt-6-luna' },
        toolSet: codeModeSet,
        signal,
      })
      const names = codeModeAssembly.tools.map((t) => t.name)
      assert.equal(names.includes('exec'), true, 'CodeModeOnly exec must remain present')
      assert.equal(names.includes('wait'), true, 'CodeModeOnly wait must remain present')
      assert.equal(names.includes('schedule_create'), true, 'DSH schedule_create must be mounted in CodeModeOnly')
      assert.equal(names.includes('schedule_list'), true, 'DSH schedule_list must be mounted in CodeModeOnly')
      assert.equal(names.includes('schedule_view'), true, 'DSH schedule_view must be mounted in CodeModeOnly')
      assert.equal(names.includes('schedule_edit'), true, 'DSH schedule_edit must be mounted in CodeModeOnly')
      assert.ok(
        codeModeAssembly.sections[0].text.includes("Only create or modify scheduled tasks at the user's explicit request"),
        'DSH tool:schedule guidance must be forwarded in CodeModeOnly',
      )
      codeModeSet.dispose()
    } finally {
      await codexCodeModeHandle.dispose()
    }

    // B) Root codex session in Direct mode (gemini-4-hydrogen)
    const codexDirectHandle = await ctx.agents.create({
      sessionId: SessionId('session-22222222-2222-4222-8222-222222222222'),
      meta: { cwd: CODEX_MODE_DIR, agentPreset: 'codex' },
      agentOptions: { provider: 'codex-local-proxy', model: 'gemini-4-hydrogen' },
      setup: async (agentCtx) => {
        await agentPresets.mount(agentCtx, 'codex')
      },
    })
    try {
      const directSet = await ctx.tools.resolve({
        agent: codexDirectHandle.agent,
        modelSelection: { provider: 'codex-local-proxy', model: 'gemini-4-hydrogen' },
        signal,
      })
      const directAssembly = await ctx.systemPrompt.assemble({
        scope: codexDirectHandle.agent,
        agent: codexDirectHandle.agent,
        modelSelection: { provider: 'codex-local-proxy', model: 'gemini-4-hydrogen' },
        toolSet: directSet,
        signal,
      })
      const names = directAssembly.tools.map((t) => t.name)
      assert.equal(names.includes('exec_command'), true, 'Direct exec_command must remain present')
      assert.equal(names.includes('apply_patch'), true, 'Direct apply_patch must remain present')
      assert.equal(names.includes('schedule_create'), true, 'DSH schedule_create must be mounted in Direct mode')
      assert.equal(names.includes('schedule_list'), true, 'DSH schedule_list must be mounted in Direct mode')
      assert.equal(names.includes('schedule_view'), true, 'DSH schedule_view must be mounted in Direct mode')
      assert.equal(names.includes('schedule_edit'), true, 'DSH schedule_edit must be mounted in Direct mode')
      assert.ok(
        directAssembly.sections[0].text.includes("Only create or modify scheduled tasks at the user's explicit request"),
        'DSH tool:schedule guidance must be forwarded in Direct mode',
      )
      directSet.dispose()
    } finally {
      await codexDirectHandle.dispose()
    }

    // C) Subagent codex session must NOT receive schedule_* tools
    const codexSubHandle = await ctx.agents.create({
      sessionId: SessionId('session-33333333-3333-4333-8333-333333333333'),
      meta: {
        cwd: CODEX_MODE_DIR,
        agentPreset: 'codex',
        origin: 'subagent',
        delegationDepth: 1,
      },
      agentOptions: { provider: 'codex-local-proxy', model: 'gemini-4-hydrogen' },
      setup: async (agentCtx) => {
        await agentPresets.mount(agentCtx, 'codex')
      },
    })
    try {
      const subSet = await ctx.tools.resolve({
        agent: codexSubHandle.agent,
        modelSelection: { provider: 'codex-local-proxy', model: 'gemini-4-hydrogen' },
        signal,
      })
      const subAssembly = await ctx.systemPrompt.assemble({
        scope: codexSubHandle.agent,
        agent: codexSubHandle.agent,
        modelSelection: { provider: "codex-local-proxy", model: "gemini-4-hydrogen" },
        toolSet: subSet,
        signal,
      })
      const subNames = subAssembly.tools.map((t) => t.name)
      assert.equal(subNames.includes('schedule_create'), false, 'Subagent must not receive schedule_create')
      assert.equal(subNames.includes('schedule_list'), false, 'Subagent must not receive schedule_list')
      assert.equal(subNames.includes('schedule_view'), false, 'Subagent must not receive schedule_view')
      assert.equal(subNames.includes('schedule_edit'), false, 'Subagent must not receive schedule_edit')
      subSet.dispose()
    } finally {
      await codexSubHandle.dispose()
    }

    // D) Standard preset must remain 100% untouched
    const stdHandle = await ctx.agents.create({
      sessionId: SessionId('session-44444444-4444-4444-8444-444444444444'),
      meta: { cwd: CODEX_MODE_DIR, agentPreset: 'standard' },
      agentOptions: { provider: 'codex-local-proxy', model: 'gemini-4-hydrogen' },
      setup: async (agentCtx) => {
        await agentPresets.mount(agentCtx, 'standard')
      },
    })
    try {
      const stdSet = await ctx.tools.resolve({
        agent: stdHandle.agent,
        modelSelection: { provider: 'codex-local-proxy', model: 'gemini-4-hydrogen' },
        signal,
      })
      const stdAssembly = await ctx.systemPrompt.assemble({
        scope: stdHandle.agent,
        agent: stdHandle.agent,
        modelSelection: { provider: 'codex-local-proxy', model: 'gemini-4-hydrogen' },
        toolSet: stdSet,
        signal,
      })
      const stdPrompt = stdAssembly.sections.map((s) => s.text).join('\n')
      assert.equal(stdPrompt.includes('You are Codex'), false)
      stdSet.dispose()
    } finally {
      await stdHandle.dispose()
    }
  } finally {
    await booted.ctx.fiber.dispose()
    rmSync(tempRoot, { recursive: true, force: true })
  }
})
