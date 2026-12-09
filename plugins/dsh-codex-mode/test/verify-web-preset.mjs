import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { resolveDshNodeModules } from './resolve-dsh-root.mjs'

const DSH_ROOT = resolveDshNodeModules()
const WORKSPACE_ROOT = resolve(new URL('..', import.meta.url).pathname)
const { runProfile } = await import(`${DSH_ROOT}/@deepseek-ai/dsh/lib/profile-boot.js`)
const { loadLayeredEnv } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-app-boot/lib/index.js`)
const { SessionId } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-session/lib/index.js`)
const { createUserMessage, ReasoningEffortId } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-llm/lib/index.js`)
const { FALLBACK_BASE_INSTRUCTIONS, GPT_6_BASE_INSTRUCTIONS, withoutUpdatePlanInstructions } =
  await import('../src/prompts.js')

const tempHome = mkdtempSync(join(tmpdir(), 'dsh-web-preset-test-'))
const tempRuntime = mkdtempSync(join(tmpdir(), 'dsh-xdg-runtime-'))
process.env.DSH_HOME = tempHome
process.env.XDG_RUNTIME_DIR = tempRuntime
process.env.XDG_CACHE_HOME = join(tempHome, 'cache')
process.env.XDG_STATE_HOME = join(tempHome, 'state')
process.env.NPM_CONFIG_STORE_DIR = join(tempHome, 'pnpm-store')
process.env.DSH_TELEMETRY_DISABLED = '1'
process.env.OPENAI_API_KEY = 'sk-1234'

let booted
let mockServer
try {
  const capturedWireBodies = []
  mockServer = createServer((req, res) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (c) => {
      raw += c
    })
    req.on('end', () => {
      capturedWireBodies.push(JSON.parse(raw))
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(
        `data: ${JSON.stringify({
          id: 'chatcmpl-ultra-test',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 },
        })}\n\ndata: [DONE]\n\n`,
      )
      res.end()
    })
  })
  await new Promise((r) => mockServer.listen(0, '127.0.0.1', r))
  const mockBaseUrl = `http://127.0.0.1:${mockServer.address().port}/v1`

  const extraPatch = join(tempHome, 'ultra-selector-mock.patch.yml')
  writeFileSync(
    extraPatch,
    [
      '- id: llm-pi-ai',
      '  name: "@deepseek-ai/dsh-llm-pi-ai"',
      '  config:',
      '    providers:',
      '      codex-local-proxy:',
      '        displayName: Local Copilot Proxy (Responses)',
      '        apiKeyEnv: OPENAI_API_KEY',
      '        api: openai-responses',
      `        baseURL: ${JSON.stringify(mockBaseUrl)}`,
      '        models:',
      '          - id: gpt-6-luna',
      '            name: GPT-6 Luna',
      '            contextWindow: 1000000',
      '            maxTokens: 128000',
      '            input: [text, image]',
      '            reasoningEfforts: { off: none, low: low, medium: medium, high: high, xhigh: xhigh, max: max }',
      '          - id: gpt-6.1-sol',
      '            name: GPT-6.1 Sol',
      '            contextWindow: 1050000',
      '            maxTokens: 128000',
      '            input: [text, image]',
      '            reasoningEfforts: { low: low, medium: medium, high: high, xhigh: xhigh, max: max }',
      '      mock-capped-route:',
      '        displayName: Mock High-Capped Route',
      '        apiKeyEnv: OPENAI_API_KEY',
      '        api: openai-completions',
      `        baseURL: ${JSON.stringify(mockBaseUrl)}`,
      '        models:',
      '          - id: gpt-5-mini-capped',
      '            name: GPT-5 Mini Capped',
      '            contextWindow: 272000',
      '            maxTokens: 65536',
      '            input: [text, image]',
      '            reasoningEfforts: { low: low, medium: medium, high: high }',
    ].join('\n'),
  )

  const port = 19000 + Math.floor(Math.random() * 5000)
  booted = await runProfile({
    environment: loadLayeredEnv('dsh'),
    profile: 'web',
    patchFiles: [extraPatch],
    args: ['--port', String(port), '--no-open'],
  })

  const { ctx } = booted

  const pluginManager = ctx.get('pluginManager')
  assert.ok(pluginManager, 'pluginManager service should be mounted in web profile')

  console.log('Installing @local/dsh-codex-mode bundle into isolated web profile...')
  const installRes = await pluginManager.installBundle(WORKSPACE_ROOT)
  assert.equal(
    installRes.application,
    'applied',
    `Expected bundle installation to apply cleanly, got: ${JSON.stringify(installRes)}`,
  )

  const bundles = await pluginManager.listBundles()
  const codexBundle = bundles.find((b) => b.name === '@local/dsh-codex-mode')
  assert.ok(codexBundle, 'Bundle @local/dsh-codex-mode must appear in listBundles()')
  assert.equal(codexBundle.enabled, true)

  const agentPresets = ctx.get('agentPresets')
  assert.ok(agentPresets, 'agentPresets service must be mounted')
  const presetList = await agentPresets.list()
  const codexPreset = presetList.find((p) => p.id === 'codex')
  assert.ok(codexPreset, 'Preset "codex" must be registered in agentPresets')
  assert.equal(codexPreset.diagnostic, undefined)

  // Verify step-time admission on a real `codex` preset Agent for BOTH `gpt-6-luna` (CodeModeOnly)
  // and `deepseek-chat` (Direct Mode)!
  const agentHandle = await ctx.agentLoop.createAgent(ctx, {
    sessionId: SessionId('session-web-codex-preset-check'),
    cwd: process.cwd(),
    provider: 'codex-local-proxy',
    model: 'gpt-6-luna',
    setup: async (agentCtx) => {
      await agentPresets.mount(agentCtx, 'codex')
    },
  })
  const signal = new AbortController().signal

  try {
    // (A) GPT-6 route -> CodeModeOnly (`exec`, `wait`, + 6 collaboration tools) + verbatim GPT_6_BASE_INSTRUCTIONS
    const gpt6Set = await ctx.tools.resolve({
      agent: agentHandle.agent,
      modelSelection: { provider: 'codex-local-proxy', model: 'gpt-6-luna' },
      signal,
    })
    const gpt6Assembly = await ctx.systemPrompt.assemble({
      scope: agentHandle.agent,
      agent: agentHandle.agent,
      modelSelection: { provider: 'codex-local-proxy', model: 'gpt-6-luna' },
      toolSet: gpt6Set,
      signal,
    })
    const gpt6Tools = gpt6Assembly.tools.map((t) => t.name)
    console.log('Web preset-codex admitted tools on gpt-6-luna:', gpt6Tools)
    assert.deepEqual(
      gpt6Tools,
      [
        'exec',
        'followup_task',
        'interrupt_agent',
        'list_agents',
        'request_user_input',
        'request_user_input_async',
        'send_message',
        'sleep',
        'spawn_agent',
        'wait',
        'wait_agent',
      ],
    )
    assert.equal(gpt6Assembly.sections.length, 1)
    assert.equal(
      gpt6Assembly.sections[0].text,
      GPT_6_BASE_INSTRUCTIONS,
      'GPT-6 route must assemble exact 18,043-byte verbatim GPT_6_BASE_INSTRUCTIONS',
    )
    gpt6Set.dispose()

    // (B) Non-GPT-6 route -> Direct Mode (`exec_command`, `write_stdin`, `apply_patch`, `update_plan`, `view_image`, + 6 collab tools) + verbatim `prompt.md`
    const directSet = await ctx.tools.resolve({
      agent: agentHandle.agent,
      modelSelection: { provider: 'deepseek-official', model: 'deepseek-chat' },
      signal,
    })
    const directAssembly = await ctx.systemPrompt.assemble({
      scope: agentHandle.agent,
      agent: agentHandle.agent,
      modelSelection: { provider: 'deepseek-official', model: 'deepseek-chat' },
      toolSet: directSet,
      signal,
    })
    const directTools = directAssembly.tools.map((t) => t.name)
    console.log('Web preset-codex admitted tools on deepseek-chat (Direct Mode):', directTools)
    assert.deepEqual(
      directTools,
      [
        'apply_patch',
        'exec_command',
        'followup_task',
        'interrupt_agent',
        'list_agents',
        'request_user_input',
        'send_message',
        'spawn_agent',
        'view_image',
        'wait_agent',
        'write_stdin',
      ],
    )
    assert.equal(directAssembly.sections.length, 1)
    assert.equal(
      directAssembly.sections[0].text,
      withoutUpdatePlanInstructions(FALLBACK_BASE_INSTRUCTIONS),
      'Non-GPT-6 route must assemble exact verbatim Codex prompt.md (with update_plan stripped when disabled)',
    )
    directSet.dispose()

    // (C) Verify strict preset isolation + Codex-only Ultra switch (default OFF!):
    //     1. Global model reasoning efforts dropdown MUST remain 100% untouched (no `"ultra"` injected globally!);
    //     2. Client UI module `@local/dsh-codex-mode` is registered in `ctx.clientModules.graph()` for the Composer switch;
    //     3. `/ultra` command exists ONLY on `preset-codex` agents (absent on `standard` / `cordis` agents!);
    //     4. `codexUltra` projection defaults to `active: false` (OFF by default!), injects ExplicitRequestOnly `<multi_agent_mode>`
    //        on Turn 1, and toggles ON/OFF via `/ultra on` & `/ultra off`!
    const solInfo = await ctx.llm.resolveModelInfo('codex-local-proxy', 'gpt-6.1-sol', signal)
    assert.deepEqual(
      solInfo.reasoning.efforts.map((e) => e.id),
      ['low', 'medium', 'high', 'xhigh', 'max'],
      'Global model reasoning efforts dropdown must NOT be modified!',
    )

    const clientModules = ctx.get('clientModules')
    assert.ok(clientModules, 'clientModules service must be mounted in web profile')
    const graphEntries = clientModules.graph().entries.map((e) => e.id)
    assert.ok(
      graphEntries.includes('@local/dsh-codex-mode'),
      `Expected @local/dsh-codex-mode in clientModules graph, got: ${JSON.stringify(graphEntries)}`,
    )

    const commandsSvc = ctx.get('commands')
    assert.ok(commandsSvc, 'commands service must be mounted in web profile')

    // Verify `standard` preset agent does NOT see `/ultra` command!
    const stdHandle = await ctx.agents.create({
      sessionId: SessionId('session-web-standard-isolation-check'),
      meta: { cwd: process.cwd(), agentPreset: 'standard' },
      agentOptions: { provider: 'mock-capped-route', model: 'gpt-5-mini-capped' },
      setup: async (agentCtx) => {
        await agentPresets.mount(agentCtx, 'standard')
      },
    })
    try {
      const stdCmds = commandsSvc.list(stdHandle.agent).map((c) => c.name)
      assert.ok(!stdCmds.includes('ultra'), `Standard preset must NOT expose /ultra, got: ${stdCmds}`)
    } finally {
      await stdHandle.dispose()
    }

    // Verify `codex` preset agent starts with Ultra OFF by default, exposes `/ultra`, and toggles cleanly!
    const ultraTestSession = await ctx.agents.create({
      sessionId: SessionId('session-web-ultra-switch-check'),
      meta: { cwd: process.cwd(), agentPreset: 'codex' },
      agentOptions: {
        provider: 'mock-capped-route',
        model: 'gpt-5-mini-capped',
        reasoningEffort: ReasoningEffortId('high'),
      },
      setup: async (agentCtx) => {
        await agentPresets.mount(agentCtx, 'codex')
      },
    })
    try {
      const codexCmds = commandsSvc.list(ultraTestSession.agent).map((c) => c.name)
      assert.ok(codexCmds.includes('ultra'), 'Codex preset must expose scoped /ultra command!')

      // Initial `codexUltra` wire projection view must be `{ active: false, pending: false }` (Default OFF!)
      const projSnap1 = ctx.sessionProjections.snapshot(ultraTestSession.agent.session)
      assert.deepEqual(projSnap1.values.codexUltra, { active: false, pending: false })

      // Turn 1 (default OFF) -> injects ExplicitRequestOnly `<multi_agent_mode>` while keeping model's `high` effort!
      ultraTestSession.agent.followup(
        createUserMessage({
          content: [{ type: 'text', text: 'ping 1' }],
          source: { kind: 'user' },
        }),
      )
      await ultraTestSession.agent.whenIdle()
      const turn1Bodies = capturedWireBodies.filter(
        (b) => Array.isArray(b.tools) && b.tools.length > 0 && JSON.stringify(b.messages ?? []).includes('ping 1'),
      )
      assert.equal(turn1Bodies.length, 1, 'Expected 1 turn-1 agent LLM call (excluding background session-title-llm)')
      assert.equal(turn1Bodies[0].reasoning_effort, 'high')
      assert.ok(
        !JSON.stringify(turn1Bodies[0].messages).includes('Proactive multi-agent delegation is active.'),
        'Codex preset must have Ultra OFF by default on Turn 1!',
      )
      assert.ok(
        JSON.stringify(turn1Bodies[0].messages).includes('Any earlier instruction enabling proactive multi-agent delegation no longer applies.'),
        'Codex preset must inject ExplicitRequestOnly <multi_agent_mode> by default on Turn 1!',
      )

      // Toggle ON via `/ultra on` (same RPC path the Composer Ultra switch calls!)
      const onExec = await commandsSvc.execute(ultraTestSession.agent, '/ultra on', [], signal)
      assert.equal(onExec?.result?.kind, 'success')
      const projSnap2 = ctx.sessionProjections.snapshot(ultraTestSession.agent.session)
      assert.deepEqual(projSnap2.values.codexUltra, { active: true, pending: false })

      // Turn 2 (after toggling ON) -> injects Proactive `<multi_agent_mode>` delta!
      ultraTestSession.agent.followup(
        createUserMessage({
          content: [{ type: 'text', text: 'ping 2' }],
          source: { kind: 'user' },
        }),
      )
      await ultraTestSession.agent.whenIdle()
      const turn2Bodies = capturedWireBodies.filter(
        (b) => Array.isArray(b.tools) && b.tools.length > 0 && JSON.stringify(b.messages ?? []).includes('ping 2'),
      )
      assert.equal(turn2Bodies.length, 1, 'Expected 1 turn-2 LLM call (excluding background session-title-llm)')
      const latestTurn2Msg = JSON.stringify(turn2Bodies[0].messages.slice(-3))
      assert.ok(
        latestTurn2Msg.includes('Proactive multi-agent delegation is active.'),
        'Toggling /ultra on must switch <multi_agent_mode> to Proactive on next turn!',
      )

      // Toggle back OFF via `/ultra off`
      const offExec = await commandsSvc.execute(ultraTestSession.agent, '/ultra off', [], signal)
      assert.equal(offExec?.result?.kind, 'success')
      const projSnap3 = ctx.sessionProjections.snapshot(ultraTestSession.agent.session)
      assert.deepEqual(projSnap3.values.codexUltra, { active: false, pending: false })

      console.log('Codex-only Ultra switch (default OFF, toggle ON/OFF, zero global dropdown mutation) ALL VERIFIED!')
    } finally {
      await ultraTestSession.dispose()
    }
  } finally {
    await agentHandle.dispose()
  }

  console.log('Web preset-codex verbatim GPT-6 CodeModeOnly & Direct Mode routing ALL VERIFIED!')
} finally {
  if (booted !== undefined) {
    await booted.ctx.fiber.dispose()
  }
  if (mockServer !== undefined) {
    await new Promise((r) => mockServer.close(r))
  }
  rmSync(tempHome, { recursive: true, force: true })
  rmSync(tempRuntime, { recursive: true, force: true })
}
process.exit(0)
