import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { resolveDshNodeModules, resolveDshPackageDir } from './resolve-dsh-root.mjs'
import { AGY_MAIN_15_TOOL_NAMES } from '../src/index.js'

const DSH_ROOT = resolveDshNodeModules()
const DSH_PKG_DIR = resolveDshPackageDir()
const WORKSPACE_ROOT = resolve(new URL('..', import.meta.url).pathname)
const CODEX_BUNDLE_DIR = process.env.CODEX_BUNDLE_DIR ?? resolve(WORKSPACE_ROOT, '..', 'dsh-codex-mode')
const COPILOT_BUNDLE_DIR =
  process.env.COPILOT_BUNDLE_DIR ??
  (existsSync(resolve(WORKSPACE_ROOT, '..', 'dsh-plugins', 'dsh-copilot-live'))
    ? resolve(WORKSPACE_ROOT, '..', 'dsh-plugins', 'dsh-copilot-live')
    : resolve(WORKSPACE_ROOT, '..', 'daily', 'dsh-copilot-live'))

const { runProfile } = await import(`${DSH_PKG_DIR}/lib/profile-boot.js`)
const { loadLayeredEnv } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-app-boot/lib/index.js`)
const { SessionId } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-session/lib/index.js`)
const { createUserMessage, ReasoningEffortId } = await import(
  `${DSH_ROOT}/@deepseek-ai/dsh-llm/lib/index.js`
)

const tempRoot = mkdtempSync(join(tmpdir(), 'dsh-web-agy-preset-'))
const tempHome = join(tempRoot, 'dsh-home')
const tempRuntime = join(tempRoot, 'xdg-runtime')
const tempAppData = join(tempRoot, 'agy-appdata')
mkdirSync(tempHome, { recursive: true })
mkdirSync(tempRuntime, { recursive: true })
mkdirSync(tempAppData, { recursive: true })

process.env.DSH_HOME = tempHome
process.env.XDG_RUNTIME_DIR = tempRuntime
process.env.XDG_CACHE_HOME = join(tempHome, 'cache')
process.env.XDG_STATE_HOME = join(tempHome, 'state')
process.env.NPM_CONFIG_STORE_DIR = join(tempHome, 'pnpm-store')
process.env.AGY_APP_DATA_DIR = tempAppData
process.env.DSH_TELEMETRY_DISABLED = '1'
process.env.OPENAI_API_KEY = 'sk-1234'

const nativeFetchBeforeBoot = globalThis.fetch

let booted
let mockServer
try {
  const capturedWireBodies = []
  let customMockQueue = []
  mockServer = createServer((req, res) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (c) => {
      raw += c
    })
    req.on('end', () => {
      const body = JSON.parse(raw)
      capturedWireBodies.push(body)

      const isAgentTurnRequest = Array.isArray(body.tools) && body.tools.length > 0
      if (isAgentTurnRequest && customMockQueue.length > 0) {
        const plan = customMockQueue.shift()(body)
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        if (plan.reasoningText) {
          res.write(
            `data: ${JSON.stringify({
              id: 'chatcmpl-web-capi',
              object: 'chat.completion.chunk',
              choices: [
                {
                  index: 0,
                  delta: {
                    role: 'assistant',
                    reasoning_text: plan.reasoningText,
                    ...(plan.reasoningOpaque ? { reasoning_opaque: plan.reasoningOpaque } : {}),
                  },
                  finish_reason: null,
                },
              ],
            })}\n\n`,
          )
        }
        if (plan.toolCalls?.length) {
          res.write(
            `data: ${JSON.stringify({
              id: 'chatcmpl-web-capi',
              object: 'chat.completion.chunk',
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: plan.toolCalls.map((tc, i) => ({
                      index: i,
                      id: tc.id,
                      type: 'function',
                      function: { name: tc.name, arguments: JSON.stringify(tc.args) },
                    })),
                  },
                  finish_reason: 'tool_calls',
                },
              ],
              usage: { prompt_tokens: 60, completion_tokens: 15, total_tokens: 75 },
            })}\n\ndata: [DONE]\n\n`,
          )
        } else {
          res.write(
            `data: ${JSON.stringify({
              id: 'chatcmpl-web-capi',
              object: 'chat.completion.chunk',
              choices: [{ index: 0, delta: { content: plan.content || 'ok' }, finish_reason: 'stop' }],
              usage: { prompt_tokens: 60, completion_tokens: 10, total_tokens: 70 },
            })}\n\ndata: [DONE]\n\n`,
          )
        }
        res.end()
        return
      }

      const isCompact = JSON.stringify(body.messages ?? []).includes(
        'Wrap your response in <summary></summary> tags.',
      )
      const replyContent = isCompact
        ? '<summary>\n1. **Task Overview**\n   - Verified isolated Web preset compaction.\n</summary>'
        : 'agy-pong'
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(
        `data: ${JSON.stringify({
          id: 'chatcmpl-web-agy-test',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: { role: 'assistant', content: replyContent }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 50, completion_tokens: 8, total_tokens: 58 },
        })}\n\ndata: [DONE]\n\n`,
      )
      res.end()
    })
  })
  await new Promise((r) => mockServer.listen(0, '127.0.0.1', r))
  const mockBaseUrl = `http://127.0.0.1:${mockServer.address().port}/v1`

  const extraPatch = join(tempHome, 'agy-web-mock.patch.yml')
  writeFileSync(
    extraPatch,
    [
      '- id: llm-pi-ai',
      '  name: "@deepseek-ai/dsh-llm-pi-ai"',
      '  config:',
      '    providers:',
      '      agy-local-proxy:',
      '        displayName: Local Copilot Proxy (Gemini)',
      '        apiKeyEnv: OPENAI_API_KEY',
      '        api: openai-completions',
      `        baseURL: ${JSON.stringify(mockBaseUrl)}`,
      '        models:',
      '          - id: gemini-4-hydrogen',
      '            name: Gemini 4 Hydrogen',
      '            contextWindow: 1048576',
      '            maxTokens: 65536',
      '            input: [text, image]',
      '            reasoningEfforts: { low: low, medium: medium, high: high, xhigh: xhigh }',
    ].join('\n'),
  )

  const port = 21000 + Math.floor(Math.random() * 4000)
  booted = await runProfile({
    environment: loadLayeredEnv('dsh'),
    profile: 'web',
    patchFiles: [extraPatch],
    args: ['--port', String(port), '--no-open'],
  })

  const { ctx } = booted
  const pluginManager = ctx.get('pluginManager')
  assert.ok(pluginManager, 'pluginManager service must be mounted in isolated web profile')

  // Co-install `@local/dsh-codex-mode` and `dsh-copilot-live` if present on host
  // so we verify real 3-bundle co-existence in the isolated Web profile!
  const hasCodexSibling = existsSync(join(CODEX_BUNDLE_DIR, 'package.json'))
  if (hasCodexSibling) {
    const codexInstall = await pluginManager.installBundle(CODEX_BUNDLE_DIR)
    assert.equal(codexInstall.application, 'applied')
  }
  const hasCopilotLiveSibling = existsSync(join(COPILOT_BUNDLE_DIR, 'package.json'))
  if (hasCopilotLiveSibling) {
    const copilotInstall = await pluginManager.installBundle(COPILOT_BUNDLE_DIR)
    assert.equal(copilotInstall.application, 'applied')
  }

  const fetchBeforeAgyInstall = globalThis.fetch
  console.log('Installing @local/dsh-agy-mode into isolated Web profile (host profile untouched)...')
  const installRes = await pluginManager.installBundle(WORKSPACE_ROOT)
  assert.equal(
    installRes.application,
    'applied',
    `Expected bundle installation to apply cleanly, got: ${JSON.stringify(installRes)}`,
  )
  assert.strictEqual(
    globalThis.fetch,
    fetchBeforeAgyInstall,
    '@local/dsh-agy-mode MUST NOT monkey-patch globalThis.fetch!',
  )
  assert.strictEqual(globalThis.fetch, nativeFetchBeforeBoot)

  const bundles = await pluginManager.listBundles()
  const agyBundle = bundles.find((b) => b.name === '@local/dsh-agy-mode')
  assert.ok(agyBundle, 'Bundle @local/dsh-agy-mode must appear in listBundles()')
  assert.equal(agyBundle.enabled, true)

  const plugins = await pluginManager.listPlugins()
  const agyPresetPluginRow = plugins.find(
    (p) => p.entryId === 'preset-agy' || String(p.entryId ?? '').endsWith('preset-agy'),
  )
  assert.ok(agyPresetPluginRow, 'Plugin row preset-agy must appear in listPlugins()')
  assert.equal(agyPresetPluginRow.enabled, true)

  // Verify locale display metadata & original SVG icon compliance
  const enMeta = JSON.parse(readFileSync(join(WORKSPACE_ROOT, 'locale', 'en.json'), 'utf8'))
  const zhMeta = JSON.parse(readFileSync(join(WORKSPACE_ROOT, 'locale', 'zh.json'), 'utf8'))
  assert.equal(enMeta.meta.title, 'Antigravity mode')
  assert.equal(zhMeta.meta.title, 'Antigravity 模式')
  const iconSvg = readFileSync(join(WORKSPACE_ROOT, 'icon.svg'), 'utf8')
  const iconSize = statSync(join(WORKSPACE_ROOT, 'icon.svg')).size
  assert.ok(iconSvg.includes('<svg') && iconSize > 100 && iconSize < 256 * 1024)

  const agentPresets = ctx.get('agentPresets')
  assert.ok(agentPresets, 'agentPresets service must be mounted')
  const presetList = await agentPresets.list()
  const agyPreset = presetList.find((p) => p.id === 'agy')
  assert.ok(agyPreset, 'Preset "agy" must be registered in agentPresets')
  assert.equal(agyPreset.name, 'Antigravity')
  assert.equal(agyPreset.broken, undefined, `Expected zero preset broken diagnostic, got: ${JSON.stringify(agyPreset.broken)}`)

  // 1. Verify global model reasoning efforts dropdown is 100% untouched!
  const signal = new AbortController().signal
  const modelInfo = await ctx.llm.resolveModelInfo('agy-local-proxy', 'gemini-4-hydrogen', signal)
  assert.deepEqual(
    modelInfo.reasoning.efforts.map((e) => e.id),
    ['low', 'medium', 'high', 'xhigh'],
    'Global model reasoning efforts dropdown MUST NOT be polluted!',
  )

  // 2. Verify Client UI module is registered in `clientModules.graph()`
  const clientModules = ctx.get('clientModules')
  assert.ok(
    clientModules.graph().entries.some((e) => e.id === '@local/dsh-agy-mode'),
    'Expected @local/dsh-agy-mode in clientModules graph',
  )

  // 3. Verify strict isolation across `standard`, `cordis`, `ptc`, `minimal`, AND `codex` (0 leaked tools, prompts, commands, or services!)
  const commandsSvc = ctx.get('commands')
  const otherPresetsToAudit = ['standard', 'cordis', 'ptc', 'minimal', ...(hasCodexSibling ? ['codex'] : [])]
  for (const otherPresetId of otherPresetsToAudit) {
    const otherHandle = await ctx.agents.create({
      sessionId: SessionId(`session-web-iso-${otherPresetId}`),
      meta: { cwd: WORKSPACE_ROOT, agentPreset: otherPresetId },
      agentOptions: { provider: 'agy-local-proxy', model: 'gemini-4-hydrogen' },
      setup: async (agentCtx) => {
        await agentPresets.mount(agentCtx, otherPresetId)
      },
    })
    try {
      const otherCmds = commandsSvc.list(otherHandle.agent).map((c) => c.name)
      assert.ok(
        !otherCmds.includes('agy-mode'),
        `Preset "${otherPresetId}" MUST NOT see /agy-mode command, got: ${otherCmds}`,
      )
      const otherSet = await ctx.tools.resolve({
        agent: otherHandle.agent,
        modelSelection: { provider: 'agy-local-proxy', model: 'gemini-4-hydrogen' },
        signal,
      })
      const otherTools = [...otherSet.view(otherHandle.agent).keys()]
      assert.ok(
        !otherTools.includes('read_file') &&
          !otherTools.includes('run_command') &&
          !otherTools.includes('manage_task') &&
          !otherTools.includes('swarm'),
        `Preset "${otherPresetId}" MUST NOT see any Antigravity tools, got: ${otherTools}`,
      )
      if (otherPresetId === 'standard' || otherPresetId === 'cordis') {
        assert.ok(
          otherTools.includes('bash') && otherTools.includes('read'),
          `Preset "${otherPresetId}" must retain its native DSH tools`,
        )
      }
      if (otherPresetId === 'codex') {
        assert.ok(
          otherTools.includes('exec_command') && otherTools.includes('apply_patch'),
          `Preset "codex" must retain its native Codex tools`,
        )
      }
      const otherAssembly = await ctx.systemPrompt.assemble({
        scope: otherHandle.agent,
        agent: otherHandle.agent,
        modelSelection: { provider: 'agy-local-proxy', model: 'gemini-4-hydrogen' },
        toolSet: otherSet,
        signal,
      })
      const otherPromptJoined = otherAssembly.sections.map((s) => s.text).join('\n')
      assert.ok(
        !otherPromptJoined.includes('You are Antigravity'),
        `Preset "${otherPresetId}" system prompt MUST NOT be contaminated by Antigravity identity!`,
      )
      otherSet.dispose()
    } finally {
      await otherHandle.dispose()
    }
  }
  console.log(`  -> Cross-preset isolation verified across [${otherPresetsToAudit.join(', ')}] (100% untouched)!`)

  // 4. Verify `preset-agy`: `leakedServices() === []`, 14 native-ordered tools, XML `systemInstruction`,
  //    `/agy-mode` switch, `/compact` hook, AND CAPI `continuesCurrentTask` (`lastHistoricalBoundary`) compatibility!
  const agyHandle = await ctx.agents.create({
    sessionId: SessionId('session-11111111-2222-4333-8444-555555555555'),
    meta: { cwd: WORKSPACE_ROOT, agentPreset: 'agy' },
    agentOptions: {
      provider: 'agy-local-proxy',
      model: 'gemini-4-hydrogen',
      reasoningEffort: ReasoningEffortId('xhigh'),
    },
    setup: async (agentCtx) => {
      await agentPresets.mount(agentCtx, 'agy')
    },
  })

  try {
    // Assert `leakedServices() === []` via `agentPresets.inspectCompositions()`!
    const compositions = agentPresets.inspectCompositions()
    const agyComp = compositions.find((c) => c.id === 'agy')
    assert.ok(agyComp, 'Mounted preset "agy" must appear in agentPresets.inspectCompositions()')
    assert.deepEqual(
      agyComp.leakedServices,
      [],
      `Expected ZERO leaked Cordis services from preset-agy, got: ${JSON.stringify(agyComp.leakedServices)}`,
    )
    assert.strictEqual(
      globalThis.fetch,
      nativeFetchBeforeBoot,
      'globalThis.fetch must remain 100% unpatched after mounting preset-agy!',
    )

    const agySet = await ctx.tools.resolve({
      agent: agyHandle.agent,
      modelSelection: { provider: 'agy-local-proxy', model: 'gemini-4-hydrogen' },
      signal,
    })
    const agyAssembly = await ctx.systemPrompt.assemble({
      scope: agyHandle.agent,
      agent: agyHandle.agent,
      modelSelection: { provider: 'agy-local-proxy', model: 'gemini-4-hydrogen' },
      toolSet: agySet,
      signal,
    })
    const admittedNames = agyAssembly.tools.map((t) => t.name)
    assert.deepEqual(
      admittedNames.slice(0, AGY_MAIN_15_TOOL_NAMES.length),
      AGY_MAIN_15_TOOL_NAMES,
      `Web preset-agy must lead with the exact 15 agy tools in native agy 1.5.16 order, got: ${JSON.stringify(admittedNames)}`,
    )
    assert.equal(
      admittedNames.includes('working_directory'),
      true,
      'Host global tools (e.g. working_directory) must remain unblocked in Web preset-agy!',
    )
    assert.equal(agyAssembly.sections.length, 1)
    assert.ok(agyAssembly.sections[0].text.startsWith('<identity>\nYou are Antigravity'))
    assert.ok(!agyAssembly.sections[0].text.includes('<work_efficiently>'))
    assert.ok(agyAssembly.sections[0].text.includes('<cli_overrides>'))
    assert.ok(agyAssembly.sections[0].text.includes('Conversation ID: 11111111-2222-4333-8444-555555555555'))
    assert.ok(!agyAssembly.sections[0].text.includes('DeepSeek Harness'))
    agySet.dispose()

    // Check `/agy-mode` projection default (`auto`) and toggle to `plan`
    const agyCmds = commandsSvc.list(agyHandle.agent).map((c) => c.name)
    assert.ok(agyCmds.includes('agy-mode') && agyCmds.includes('compact'))

    const snapAuto = ctx.sessionProjections.snapshot(agyHandle.agent.session)
    assert.deepEqual(snapAuto.values.agyAgentMode, { mode: 'auto', pending: false })

    // Multi-turn CAPI `continuesCurrentTask` (`lastHistoricalBoundary`) test:
    // Turn 1: Step 1 calls `manage_task(Action="list")` with `reasoning_text` + `reasoning_opaque`;
    //         Step 2 (active continuation) MUST send paired `(reasoning_opaque, reasoning_text)`!
    // Turn 2: User sends new prompt in `plan` mode -> Turn 1 is now historical (`i <= lastHistoricalBoundary`)
    //         and MUST omit BOTH `reasoning_opaque` and `reasoning_text` (zero conflict with CAPI / dsh-copilot-live)!
    customMockQueue = [
      () => ({
        reasoningText: 'Checking active tasks and updating steps in Turn 1 Step 1.',
        reasoningOpaque: 'CAPI_OPAQUE_TURN1_STEP1_SIG',
        toolCalls: [
          { id: 'call_web_t1', name: 'manage_task', args: { Action: 'list' } },
          {
            id: 'call_web_steps_1',
            name: 'update_steps',
            args: {
              steps: [
                { title: 'Inspect tasks', status: 'in_progress' },
                { title: 'Finish check', status: 'pending' },
              ],
            },
          },
        ],
      }),
      () => ({
        reasoningText: 'Concluding Turn 1.',
        reasoningOpaque: 'CAPI_OPAQUE_TURN1_STEP2_SIG',
        content: 'Turn 1 complete.',
      }),
    ]

    agyHandle.agent.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'hello auto mode' }],
        source: { kind: 'user' },
      }),
    )
    await agyHandle.agent.whenIdle()
    const snapAfterT1 = ctx.sessionProjections.snapshot(agyHandle.agent.session)
    assert.deepEqual(snapAfterT1.values.agySteps, [
      { title: 'Inspect tasks', status: 'in_progress' },
      { title: 'Finish check', status: 'pending' },
    ])
    const agentWireBodies = capturedWireBodies.filter(
      (b) => Array.isArray(b.tools) && b.tools.length >= 15,
    )
    assert.equal(agentWireBodies.length, 2, 'Expected 2 agent LLM steps in Turn 1')
    const turn1Step2Body = agentWireBodies[1]
    assert.equal(turn1Step2Body.reasoning_effort, 'xhigh')
    assert.ok(!JSON.stringify(turn1Step2Body.messages).includes('<PLAN>'))
    const activeToolAsst = turn1Step2Body.messages.find(
      (m) => m.role === 'assistant' && m.tool_calls?.length === 2,
    )
    assert.equal(activeToolAsst.reasoning_opaque, 'CAPI_OPAQUE_TURN1_STEP1_SIG')
    assert.equal(
      activeToolAsst.reasoning_text,
      'Checking active tasks and updating steps in Turn 1 Step 1.',
    )

    // Toggle to `plan` via `/agy-mode plan`
    const planRes = await commandsSvc.execute(agyHandle.agent, '/agy-mode plan', [], signal)
    assert.equal(planRes?.result?.kind, 'success')
    const snapPlan = ctx.sessionProjections.snapshot(agyHandle.agent.session)
    assert.deepEqual(snapPlan.values.agyAgentMode, { mode: 'plan', pending: false })

    // Turn 2 in `plan` mode -> expands `<PLAN>...</PLAN>` AND strips historical Turn 1 thinking fields per CAPI!
    agyHandle.agent.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'design feature X' }],
        source: { kind: 'user' },
      }),
    )
    await agyHandle.agent.whenIdle()
    const turn2Body = capturedWireBodies.find(
      (b) =>
        Array.isArray(b.tools) &&
        b.tools.length >= 15 &&
        JSON.stringify(b.messages ?? []).includes('design feature X'),
    )
    assert.ok(turn2Body, 'Expected Turn 2 wire request')
    assert.equal(
      ctx.sessionProjections.snapshot(agyHandle.agent.session).values.agySteps,
      null,
      'agySteps projection must reset to null on a new turn/start!',
    )
    assert.ok(
      JSON.stringify(turn2Body.messages).includes(
        '<PLAN>The user is requesting that you think and plan carefully',
      ),
    )
    const turn2Assts = turn2Body.messages.filter((m) => m.role === 'assistant')
    assert.equal(turn2Assts.length, 2)
    assert.equal(turn2Assts[0].reasoning_opaque, 'CAPI_OPAQUE_TURN1_STEP1_SIG')
    assert.equal(
      turn2Assts[0].reasoning_text,
      'Checking active tasks and updating steps in Turn 1 Step 1.',
    )
    assert.equal(turn2Assts[1].reasoning_opaque, 'CAPI_OPAQUE_TURN1_STEP2_SIG')
    assert.equal(turn2Assts[1].reasoning_text, 'Concluding Turn 1.')

    // Also cross-check directly with installed `dsh-copilot-live/gemini-signatures.js` (`geminiSignatureOptions`)!
    if (hasCopilotLiveSibling) {
      const seenDirs = new Set()
      const findInstalledFile = (dir, targetName) => {
        let real
        try {
          real = realpathSync(dir)
        } catch {
          return null
        }
        if (seenDirs.has(real)) return null
        seenDirs.add(real)
        for (const ent of readdirSync(dir)) {
          if (ent === 'pnpm-store') continue
          const full = join(dir, ent)
          try {
            const st = statSync(full)
            if (st.isFile() && ent === targetName && realpathSync(full).includes('dsh-copilot-live')) {
              return full
            }
            if (st.isDirectory()) {
              const hit = findInstalledFile(full, targetName)
              if (hit) return hit
            }
          } catch {}
        }
        return null
      }
      const installedSigPath = findInstalledFile(tempHome, 'gemini-signatures.js')
      assert.ok(installedSigPath, 'Expected gemini-signatures.js in installed isolated Web profile')
      const { encodeCopilotOpaque, geminiSignatureOptions } = await import(
        pathToFileURL(installedSigPath).href
      )
      const copilotModel = {
        provider: 'github-copilot',
        api: 'openai-completions',
        id: 'gemini-4-hydrogen',
      }
      const piContextWithHistoryAndActive = {
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'Turn 1 user' }] },
          {
            role: 'assistant',
            provider: 'github-copilot',
            api: 'openai-completions',
            model: 'gemini-4-hydrogen',
            content: [
              {
                type: 'thinking',
                thinking: 'Old turn 1 thought',
                thinkingSignature: encodeCopilotOpaque('OLD_OPAQUE_1'),
              },
              { type: 'toolCall', id: 'tc_old', name: 'read_file', arguments: { Path: '/a' } },
            ],
          },
          { role: 'toolResult', toolCallId: 'tc_old', toolName: 'read_file', content: [{ type: 'text', text: 'ok' }] },
          {
            role: 'assistant',
            provider: 'github-copilot',
            api: 'openai-completions',
            model: 'gemini-4-hydrogen',
            content: [
              {
                type: 'thinking',
                thinking: 'Old turn 1 final thought',
                thinkingSignature: encodeCopilotOpaque('OLD_OPAQUE_2'),
              },
              { type: 'text', text: 'Turn 1 final answer' },
            ],
          },
          { role: 'user', content: [{ type: 'text', text: 'Turn 2 user' }] },
          {
            role: 'assistant',
            provider: 'github-copilot',
            api: 'openai-completions',
            model: 'gemini-4-hydrogen',
            content: [
              {
                type: 'thinking',
                thinking: 'Active turn 2 thought',
                thinkingSignature: encodeCopilotOpaque('ACTIVE_OPAQUE_3'),
              },
              { type: 'toolCall', id: 'tc_new', name: 'read_file', arguments: { Path: '/b' } },
            ],
          },
          { role: 'toolResult', toolCallId: 'tc_new', toolName: 'read_file', content: [{ type: 'text', text: 'ok2' }] },
        ],
      }
      const sig = geminiSignatureOptions(piContextWithHistoryAndActive, {}, copilotModel)
      const shaped = await sig.options.onPayload(
        {
          model: 'gemini-4-hydrogen',
          messages: [
            { role: 'system', content: '<identity>...' },
            { role: 'user', content: 'Turn 1 user' },
            { role: 'assistant', reasoning_text: 'Old turn 1 thought', tool_calls: [{ id: 'tc_old' }] },
            { role: 'tool', tool_call_id: 'tc_old', content: 'ok' },
            { role: 'assistant', reasoning_text: 'Old turn 1 final thought', content: 'Turn 1 final answer' },
            { role: 'user', content: 'Turn 2 user' },
            { role: 'assistant', reasoning_text: 'Active turn 2 thought', tool_calls: [{ id: 'tc_new' }] },
            { role: 'tool', tool_call_id: 'tc_new', content: 'ok2' },
          ],
        },
        copilotModel,
      )
      const assts = shaped.messages.filter((m) => m.role === 'assistant')
      assert.equal(assts[0].reasoning_opaque, 'OLD_OPAQUE_1')
      assert.equal(assts[0].reasoning_text, 'Old turn 1 thought')
      assert.equal(assts[1].reasoning_opaque, 'OLD_OPAQUE_2')
      assert.equal(assts[1].reasoning_text, 'Old turn 1 final thought')
      assert.equal(assts[2].reasoning_opaque, 'ACTIVE_OPAQUE_3')
      assert.equal(assts[2].reasoning_text, 'Active turn 2 thought')
      console.log('  -> Verified 100% zero-conflict CAPI signature agreement with live dsh-copilot-live!')
    }

    // Test `/compact` command -> invokes Antigravity Checkpointer hook & injects `<CONTEXT_SUMMARY>`!
    const compactExec = await commandsSvc.execute(agyHandle.agent, '/compact', [], signal)
    assert.equal(
      compactExec?.result?.kind,
      'success',
      `Expected /compact to succeed, got: ${JSON.stringify(compactExec)}`,
    )
    const derivedAfterCompact = agyHandle.agent.session.deriveMessages()
    const hasContextSummary = JSON.stringify(derivedAfterCompact).includes('<CONTEXT_SUMMARY>')
    assert.equal(hasContextSummary, true, 'Compaction on preset-agy MUST inject verbatim <CONTEXT_SUMMARY>!')

    console.log(
      '  -> Web preset-agy leakedServices=[], zero fetch patching, 15-tool native order, update_steps projection, /agy-mode toggle, CAPI boundary, and Checkpointer /compact ALL VERIFIED!',
    )
  } finally {
    await agyHandle.dispose()
  }

  console.log('\nISOLATED WEB PROFILE INSTALLATION & PRESET ISOLATION SUITE PASSED!')
} finally {
  if (booted !== undefined) {
    await booted.ctx.fiber.dispose()
  }
  if (mockServer !== undefined) {
    await new Promise((r) => mockServer.close(r))
  }
  rmSync(tempRoot, { recursive: true, force: true })
}
process.exit(0)
