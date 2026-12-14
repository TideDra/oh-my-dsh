import assert from 'node:assert/strict'
import { startMockResponsesServer } from './mock-responses.mjs'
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
const { FALLBACK_BASE_INSTRUCTIONS, GPT_6_3_ASTRA_BASE_INSTRUCTIONS, GPT_6_1_TERRA_BASE_INSTRUCTIONS, withoutUpdatePlanInstructions } =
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
let responseServer
try {
  // The child is deliberately held past the first parent turn. Web must
  // keep its mailbox, then allow a follow-up on the same path.
  let webScenario = false
  let pendingQuestion = false
  const childStarted = Promise.withResolvers()
  const releaseChild = Promise.withResolvers()
  const childTurns = []
  responseServer = await startMockResponsesServer(async body => {
    const answer = text => ({kind: 'final_text', text})
    if (pendingQuestion && body.input?.some(item => item.content?.[0]?.text === 'cold question')) {
      pendingQuestion = false
      return { kind: 'tool_calls', calls: [{
        name: 'request_user_input_async', namespace: 'functions',
        args: { questions: [{ title: 'Resume after teardown?', options: ['Yes', 'No'] }] },
      }] }
    }
    if (!webScenario) return answer('Done.')
    if (body.client_metadata?.parent_turn_id) {
      childTurns.push(body.client_metadata.thread_id)
      if (childTurns.length === 1) {
        childStarted.resolve()
        await releaseChild.promise
      }
      return answer('WEB_CHILD_' + childTurns.length)
    }
    const calls = body.input.filter(i => i.type === 'function_call')
    const tool = (name, args) => ({kind: 'tool_calls', calls: [
      {name, args, namespace: 'collaboration', encrypted: false},
    ]})
    if (!calls.some(i => i.name === 'spawn_agent')) {
      return tool('spawn_agent', {task_name: 'background', fork_turns: 'none', message: 'first'})
    }
    if (!body.input.some(i => i.content?.[0]?.text === 'resume background')) return answer('Parent done.')
    if (!calls.some(i => i.name === 'followup_task')) {
      return tool('followup_task', {target: '/root/background', message: 'second'})
    }
    return answer('Parent done.')
  })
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
      `        baseURL: ${JSON.stringify(responseServer.baseUrl)}`,
      '        models:',
      '          - id: gpt-6.3-astra',
      '            name: GPT-6.3 Astra',
      '            contextWindow: 272000',
      '            maxTokens: 128000',
      '            input: [text, image]',
      '            reasoningEfforts: { low: low, high: high, xhigh: xhigh }',
      '          - id: gpt-6.1-terra',
      '            name: GPT-6.1 Terra',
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

  // Verify step-time admission on a real `codex` preset Agent for BOTH `gpt-6.1-terra` (CodeModeOnly)
  // and `deepseek-chat` (Direct Mode)!
  const agentHandle = await ctx.agentLoop.createAgent(ctx, {
    sessionId: SessionId('session-web-codex-preset-check'),
    cwd: process.cwd(),
    provider: 'codex-local-proxy',
    model: 'gpt-6.1-terra',
    setup: async (agentCtx) => {
      await agentPresets.mount(agentCtx, 'codex')
    },
  })
  const signal = new AbortController().signal

  try {
    // (A) GPT-6 route -> CodeModeOnly (`exec`, `wait`, + 6 collaboration tools) + verbatim GPT_6_1_TERRA_BASE_INSTRUCTIONS
    const gpt6Assembly = await ctx.systemPrompt.assemble({
      scope: agentHandle.agent,
      agent: agentHandle.agent,
      modelSelection: { provider: 'codex-local-proxy', model: 'gpt-6.1-terra' },
      signal,
    })
    const gpt6Tools = gpt6Assembly.tools.map((t) => t.name)
    console.log('Web preset-codex admitted tools on gpt-6.1-terra:', gpt6Tools)
    assert.deepEqual(
      gpt6Tools,
      [
        'exec',
        'followup_task',
        'interrupt_agent',
        'list_agent_models',
        'list_agents',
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
      GPT_6_1_TERRA_BASE_INSTRUCTIONS,
      'GPT-6 route must assemble exact verbatim 0.177.4 GPT_6_1_TERRA_BASE_INSTRUCTIONS',
    )

    // (A2) GPT-6.3-Astra route -> CodeModeOnly + send_message_to_user_async + GPT_6_3_ASTRA_BASE_INSTRUCTIONS
    const gpt63Assembly = await ctx.systemPrompt.assemble({
      scope: agentHandle.agent,
      agent: agentHandle.agent,
      modelSelection: { provider: 'codex-local-proxy', model: 'gpt-6.3-astra' },
      signal,
    })
    const gpt63Tools = gpt63Assembly.tools.map((t) => t.name)
    console.log('Web preset-codex admitted tools on gpt-6.3-astra:', gpt63Tools)
    assert.deepEqual(gpt63Tools, [
      'exec',
      'followup_task',
      'interrupt_agent',
      'list_agent_models',
      'list_agents',
      'request_user_input_async',
      'send_message',
      'send_message_to_user_async',
      'sleep',
      'spawn_agent',
      'wait',
      'wait_agent',
    ])
    assert.equal(gpt63Assembly.sections[0].text, GPT_6_3_ASTRA_BASE_INSTRUCTIONS)
    const gpt63Exec = gpt63Assembly.tools.find((t) => t.name === 'exec')
    assert.ok(!gpt63Exec?.description.includes('### `spawn_agent`'), 'gpt-6.3-astra exec must exclude collab tools by default (matching native 0.177.4)')
    assert.ok(!gpt63Exec?.description.includes('### `list_agent_models`'), 'gpt-6.3-astra exec must omit list_agent_models')
    assert.ok(gpt63Exec?.description.includes('apply_patch(input: string): Promise<unknown>;'), 'exec must align apply_patch signature')
    assert.ok(gpt63Exec?.description.includes('sandbox_permissions?: "use_default" | "require_escalated";'), 'exec must include exec_command sandbox_permissions')
    assert.ok(gpt63Exec?.description.endsWith('current_time: string;\n}>; };\n```'), 'exec must place ## clock at the end')
    const reqAsyncTool = gpt63Assembly.tools.find((t) => t.name === 'request_user_input_async')
    assert.equal(reqAsyncTool?.parameters?.properties?.questions?.minItems, 1, 'request_user_input_async.questions must have minItems: 1')
    assert.equal(reqAsyncTool?.parameters?.properties?.questions?.items?.properties?.options?.minItems, 1, 'request_user_input_async.options must have minItems: 1')
    const spawnTool = gpt63Assembly.tools.find((t) => t.name === 'spawn_agent')
    assert.equal(spawnTool?.parameters?.properties?.message?.encrypted, true, 'spawn_agent.message must have encrypted: true')
    assert.equal(spawnTool?.description?.length, 1130, 'spawn_agent description must match native 0.177.4 1130-char text')
    // Verify <system-reminder> working-directory:current is shadowed to empty in preset-codex
    const wdCtx = gpt63Assembly.contexts?.find((c) => c.name === 'working-directory:current')
    assert.ok(!wdCtx || wdCtx.text === '', 'preset-codex must suppress working-directory:current <system-reminder>')
    const probe63 = await ctx.tools.execute({
      agent: agentHandle.agent,
      signal,
      calls: [{
        type: 'tool-call',
        id: 'web_r1_probe',
        name: 'exec',
        arguments: JSON.stringify({
          code: 'const r = ALL_TOOLS.map((t) => ({ name: t.name, type: typeof tools[t.name] })); text(JSON.stringify(r)); const ct = await tools.clock__curr_time({}); text("OK:" + typeof ct.current_time);',
        }),
      }],
    })
    const probe63Text = probe63.results[0].result.content.map(b => b.text).join('')
    assert.ok(probe63Text.includes('Script completed'), 'gpt-6.3-astra CodeMode discovery probe must succeed')
    assert.ok(!probe63Text.includes('"type":"undefined"'), 'every ALL_TOOLS entry must be callable on tools.*')
    assert.ok(!probe63Text.includes('spawn_agent'), 'collab tools must be absent from ALL_TOOLS by default')
    assert.ok(probe63Text.includes('OK:string'))

    // (B) Non-GPT-6 route -> Direct Mode (`exec_command`, `write_stdin`, `apply_patch`, `update_plan`, `view_image`, + 6 collab tools) + verbatim `prompt.md`
    const directAssembly = await ctx.systemPrompt.assemble({
      scope: agentHandle.agent,
      agent: agentHandle.agent,
      modelSelection: { provider: 'deepseek-official', model: 'deepseek-chat' },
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
      assert.ok(!stdCmds.includes('persistent'))
      assert.ok(!stdCmds.includes('ultra'), `Standard preset must NOT expose /ultra, got: ${stdCmds}`)
    } finally {
      await stdHandle.dispose()
    }

    const handle = await ctx.agents.create({
      sessionId: SessionId('session-web-persistent'),
      meta: { cwd: process.cwd(), agentPreset: 'codex' },
      agentOptions: { provider: 'codex-local-proxy', model: 'gpt-6.3-astra', reasoningEffort: ReasoningEffortId('high') },
      setup: async agentCtx => { await agentPresets.mount(agentCtx, 'codex') },
    })
    try {
      const agent = handle.agent
      const command = async name => (await commandsSvc.execute(agent, '/' + name, [], signal)).result
      const state = () => ctx.sessionProjections.snapshot(agent.session).values.codexUltra
      async function turn(text, effort) {
        agent.followup(createUserMessage({ content: [{type:'text', text}], source: {kind:'user'} }))
        await agent.whenIdle()
        const req = responseServer.capturedRequests.findLast(r =>
          r.body?.input?.some(i => i.role === 'user' && i.content?.[0]?.text === text) && r.body.model === 'gpt-6.3-astra')
        assert.equal(req?.body?.reasoning?.effort, effort)
        return req.body.input.flatMap(i => i.role === 'developer' ? (i.content ?? []).map(c => c.text) : [])
      }
      assert.equal((await command('persistent status')).kind, 'success')
      assert.equal(state().persistent, false)
      await command('ultra on')
      assert.equal((await command('persistent on')).kind, 'success')
      assert.deepEqual(state(), { active: false, persistent: true, pending: false })
      const on = await turn('persistent enabled', 'disabled')
      assert.ok(on.some(t => t.startsWith('<persistent_mode>')))
      assert.ok(on.some(t => t.includes('The task deadline is ')))
      assert.ok(on.at(-1).startsWith('<current_time_reminder>'))
      await command('ultra on')
      assert.deepEqual(state(), { active: true, persistent: false, pending: false })
      const off = await turn('persistent disabled', 'xhigh')
      assert.ok(off.some(t => t.includes('previously provided persistent-mode instructions no longer apply')))
      assert.ok(off.some(t => t.includes('previous reasoning budget and deadline no longer apply')))
      await command('persistent on')
      await command('persistent off')
      await turn('normal effort', 'high')
      await command('persistent on')
      agent.model.select({ provider: 'codex-local-proxy', model: 'gpt-6.1-sol' })
      assert.equal(state().persistent, false)
      assert.equal((await command('persistent on')).kind, 'error')
      assert.equal(state().persistent, false)
      console.log('Web Persistent mode, budget, model gate and mutual exclusion verified')
      agent.model.select({provider: 'codex-local-proxy', model: 'gpt-6.3-astra', reasoningEffort: ReasoningEffortId('high')})
      webScenario = true
      let timer
      try {
        await turn('start background', 'high')
        await Promise.race([childStarted.promise, new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Web child never started')), 7000)
        })])
        assert.equal(agent.status, 'idle')
        assert.equal(ctx.subagents.capacityOf(agent).running, 1)
        releaseChild.resolve()
        await ctx.subagents.waitForTreeWork(agent)
        await turn('resume background', 'high')
        await ctx.subagents.waitForTreeWork(agent)
        assert.equal(childTurns.length, 2)
        assert.equal(childTurns[0], childTurns[1])
        await turn('collect background', 'high')
        const history = JSON.stringify(responseServer.capturedRequests.at(-1).body.input)
        assert.ok(history.includes('WEB_CHILD_1') && history.includes('WEB_CHILD_2'))
        console.log('Web child survived root idle and accepted a follow-up on its original thread')
      } finally {
        clearTimeout(timer)
        releaseChild.resolve()
        webScenario = false
      }
    } finally {
      await handle.dispose()
    }

    // No browser is connected. The request belongs only to this root and
    // must be reissued exactly once when its persisted session is resumed.
    const questionId = SessionId('session-web-questions-restore')
    const questionOptions = {
      agentOptions: { provider: 'codex-local-proxy', model: 'gpt-6.1-terra' },
      setup: async agentCtx => { await agentPresets.mount(agentCtx, 'codex') },
    }
    const pendingRequests = () => ctx.typertGateway.getPendingRemoteEvents()
      .filter(event => event.event === 'user-questions/request').map(event => event.agentId)
    const asking = await ctx.agents.create({
      sessionId: questionId, meta: { cwd: process.cwd(), agentPreset: 'codex' }, ...questionOptions,
    })
    try {
      pendingQuestion = true
      asking.agent.followup(createUserMessage({
        source: { kind: 'user' }, content: [{ type: 'text', text: 'cold question' }],
      }))
      await asking.agent.whenIdle()
      assert.deepEqual(pendingRequests(), [questionId])
    } finally {
      pendingQuestion = false
      await asking.dispose()
    }
    assert.deepEqual(pendingRequests(), [])
    const resumed = await ctx.agents.resume({ resumeSessionId: questionId, ...questionOptions })
    try {
      assert.deepEqual(pendingRequests(), [questionId])
      assert.equal(resumed.agent.status, 'idle')
    } finally {
      await resumed.dispose()
    }
    assert.deepEqual(pendingRequests(), [])
    console.log('Native async question survives a cold Web session resume without blocking the agent')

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

      // Initial `codexUltra` wire projection view must be `{ active: false, persistent: false, pending: false }` (Default OFF!)
      const projSnap1 = ctx.sessionProjections.snapshot(ultraTestSession.agent.session)
      assert.deepEqual(projSnap1.values.codexUltra, { active: false, persistent: false, pending: false })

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
      assert.deepEqual(projSnap2.values.codexUltra, { active: true, persistent: false, pending: false })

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
      assert.deepEqual(projSnap3.values.codexUltra, { active: false, persistent: false, pending: false })

      console.log('Codex-only Ultra switch (default OFF, toggle ON/OFF, zero global dropdown mutation) ALL VERIFIED!')
      // T6-R1 regression: Non-Codex preset tool schemas (e.g. unrelated send_message) must NEVER be mutated
      const nonCodexHandle = await ctx.agentLoop.createAgent(ctx, {
        sessionId: SessionId('session-web-non-codex-isolation-check'),
        cwd: process.cwd(),
        provider: 'codex-local-proxy',
        model: 'gpt-6.3-astra',
        setup: async (otherCtx) => {
          otherCtx.tools.register({
            name: 'send_message',
            description: 'Non-Codex unrelated provider tool',
            parameters: {
              type: 'object',
              properties: { message: { type: 'string' } },
              required: ['message'],
            },
            output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] },
            execute: async () => 'ok',
          })
        },
      })
      try {
        const nonCodexAssembly = await ctx.systemPrompt.assemble({
          scope: nonCodexHandle.agent,
          agent: nonCodexHandle.agent,
          modelSelection: { provider: 'codex-local-proxy', model: 'gpt-6.3-astra' },
          signal,
        })
        const otherSendMsg = nonCodexAssembly.tools.find((t) => t.name === 'send_message')
        assert.ok(otherSendMsg, 'Non-Codex agent must see its own send_message tool')
        assert.equal(
          otherSendMsg.parameters?.properties?.message?.encrypted,
          undefined,
          'T6-R1: Non-Codex send_message.message.encrypted must NOT be mutated by preset-codex',
        )
        assert.equal(
          otherSendMsg.parameters?.additionalProperties,
          undefined,
          'T6-R1: Non-Codex send_message.additionalProperties must NOT be mutated by preset-codex',
        )
        // Meanwhile preset-codex send_message MUST still be decorated
        const codexSendMsg = gpt63Assembly.tools.find((t) => t.name === 'send_message')
        assert.equal(codexSendMsg?.parameters?.properties?.message?.encrypted, true)
        assert.equal(codexSendMsg?.parameters?.additionalProperties, false)
        console.log('T6-R1 non-Codex preset schema isolation VERIFIED!')
      } finally {
        await nonCodexHandle.dispose()
      }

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
  await responseServer?.close()
  if (mockServer !== undefined) {
    await new Promise((r) => mockServer.close(r))
  }
  rmSync(tempHome, { recursive: true, force: true })
  rmSync(tempRuntime, { recursive: true, force: true })
}
process.exit(0)
