import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { resolveDshNodeModules } from './resolve-dsh-root.mjs'
import { HeadTailBuffer, truncateMiddleByTokens } from '../src/truncation.js'
import { resetCollaborationRegistryForTests } from '../src/collab-tools.js'
import {
  FALLBACK_BASE_INSTRUCTIONS,
  GPT_6_1_SOL_BASE_INSTRUCTIONS,
  withoutUpdatePlanInstructions,
} from '../src/prompts.js'

const DSH_ROOT = resolveDshNodeModules()
const { load: parseYaml } = await import(`${DSH_ROOT}/js-yaml/index.js`)
const WORKSPACE_ROOT = resolve(new URL('..', import.meta.url).pathname)

console.log('=== Suite 1: Truncation & UTF-8 Boundary Edge Cases ===')
{
  const buf = new HeadTailBuffer(2048)
  buf.push('HEAD_START_' + 'A'.repeat(1013))
  buf.push('M'.repeat(5000))
  buf.push('B'.repeat(1015) + '_TAIL_END')
  const drained = buf.drain()
  assert.equal(drained.omittedBytes, 5000)
  assert.ok(drained.text.startsWith('HEAD_START_') && drained.text.endsWith('_TAIL_END'))

  const emojiStream = new HeadTailBuffer(1024)
  emojiStream.push('X'.repeat(511))
  emojiStream.push('🚀'.repeat(600))
  emojiStream.push('END_MARKER')
  const emojiDrained = emojiStream.drain()
  assert.ok(!emojiDrained.text.includes('\uFFFD'))

  const cjk = '中文测试开头' + '字'.repeat(1000) + '🔥'.repeat(500) + '中文测试结尾'
  const cjkRes = truncateMiddleByTokens(cjk, 30)
  assert.equal(cjkRes.truncated, true)
  assert.ok(!cjkRes.text.includes('\uFFFD'))
}

console.log('=== Suite 2: Display Metadata, Manifest & Verbatim YAML Compliance ===')
{
  const pkg = JSON.parse(readFileSync(join(WORKSPACE_ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.name, '@local/dsh-codex-mode')
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml')

  const en = JSON.parse(readFileSync(join(WORKSPACE_ROOT, 'locale/en.json'), 'utf8'))
  const zh = JSON.parse(readFileSync(join(WORKSPACE_ROOT, 'locale/zh.json'), 'utf8'))
  assert.equal(en.meta.title, 'Codex mode')
  assert.equal(zh.meta.title, 'Codex 模式')

  const iconStat = statSync(join(WORKSPACE_ROOT, 'icon.svg'))
  assert.ok(iconStat.size > 0 && iconStat.size <= 256 * 1024)

  const rawCordisPatch = readFileSync(join(WORKSPACE_ROOT, 'cordis.patch.yml'), 'utf8').replaceAll('!!js ', '')
  const patchDoc = parseYaml(rawCordisPatch)
  const presetCodexRow = patchDoc[0].insert.find((r) => r.id === 'preset-codex')
  assert.ok(presetCodexRow, 'cordis.patch.yml must insert preset-codex')
  const uiRow = patchDoc[0].insert.find((r) => r.id === 'codex-mode-ui')
  assert.ok(uiRow, 'cordis.patch.yml must insert codex-mode-ui for the scoped composer Ultra switch')
  const codexGroup = presetCodexRow.config.plugins.find((p) => p.id === 'codex')
  const codexPlugin = codexGroup.config.find((p) => p.id === 'codex-mode')
  assert.equal(codexPlugin.config.toolMode, 'auto')
  assert.equal(codexPlugin.config.defaultUltra, false)
  assert.equal(codexPlugin.config.installCompleteSystemPrompt, true)
}

console.log('=== Suite 3: Verbatim Codex Runtime Simulation (CodeModeOnly `exec`/`wait`, Direct Tools, WorldState & Ultra Multi-Agent) ===')
{
  const { runProfile } = await import(`${DSH_ROOT}/@deepseek-ai/dsh/lib/profile-boot.js`)
  const { loadLayeredEnv } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-app-boot/lib/index.js`)
  const { SessionId } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-session/lib/index.js`)
  const { setSandboxMode } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-sandbox-policy/lib/index.js`)
  const { createUserMessage } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-llm/lib/index.js`)

  const tempHome = mkdtempSync(join(tmpdir(), 'dsh-qa-headless-home-'))
  const tempWork = mkdtempSync(join(WORKSPACE_ROOT, '.qa-tmp-workspace-'))
  const tempOutside = mkdtempSync(join(WORKSPACE_ROOT, '.qa-tmp-outside-'))
  const prevCwd = process.cwd()

  process.env.DSH_HOME = tempHome
  process.env.DSH_TELEMETRY_DISABLED = '1'
  process.env.DSH_PERMISSION_MODE = 'workspace-write'
  process.env.OPENAI_API_KEY = 'sk-1234'
  delete process.env.DSH_REASONING_EFFORT
  process.chdir(tempWork)

  writeFileSync(join(tempWork, '.git'), '')
  writeFileSync(join(tempWork, 'AGENTS.md'), 'BASE_AGENTS_RULE')
  writeFileSync(join(tempWork, 'AGENTS.override.md'), 'OVERRIDE_AGENTS_RULE')
  writeFileSync(
    join(tempWork, 'sample.py'),
    ['class Calculator:', '    def add(self, a, b):', '        # “smart quotes” — unicode dash', '        return a - b', ''].join('\n'),
  )
  writeFileSync(
    join(tempWork, 'pixel.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    ),
  )

  let booted
  try {
    const disableRunnerPatch = join(tempHome, 'disable-runner.patch.yml')
    writeFileSync(
      disableRunnerPatch,
      [
        '- id: headless-startup',
        '  disabled: true',
        '- id: headless-runner',
        '  disabled: true',
        '- id: sandbox-policy',
        '  name: "@deepseek-ai/dsh-sandbox-policy"',
        '  inject: []',
        '  config:',
        `    mode: workspace-write`,
        `    workspaceRoot: ${JSON.stringify(tempWork)}`,
      ].join('\n'),
    )

    booted = await runProfile({
      environment: loadLayeredEnv('dsh'),
      profile: 'headless',
      patchFiles: [
        join(WORKSPACE_ROOT, 'headless.patch.yml'),
        join(WORKSPACE_ROOT, 'eval/local-proxy.patch.yml'),
        disableRunnerPatch,
      ],
      args: [],
    })

    const { ctx } = booted
    const handle = await ctx.agentLoop.createAgent(ctx, {
      sessionId: SessionId('session-qa-verification-0001'),
      cwd: tempWork,
      provider: 'codex-local-proxy',
      model: 'gpt-6.1-sol',
    })
    const agent = handle.agent
    const signal = new AbortController().signal

    // 3.1 Verify GPT-6 CodeModeOnly step admission & exact toolOrder
    const codeModeAssembly = await ctx.systemPrompt.assemble({
      scope: agent,
      agent,
      modelSelection: { provider: 'codex-local-proxy', model: 'gpt-6.1-sol' },
      signal,
    })
    const codeModeTools = codeModeAssembly.tools.map((t) => t.name)
    console.log('  Headless GPT-6 CodeModeOnly ordered tools:', codeModeTools)
    assert.deepEqual(codeModeTools, [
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
    ])
    assert.equal(codeModeAssembly.sections.length, 1)
    assert.equal(codeModeAssembly.sections[0].text, GPT_6_1_SOL_BASE_INSTRUCTIONS)

    // Verify Direct Mode step admission on non-GPT-6 model
    const directAssembly = await ctx.systemPrompt.assemble({
      scope: agent,
      agent,
      modelSelection: { provider: 'deepseek-official', model: 'deepseek-chat' },
      signal,
    })
    assert.deepEqual(directAssembly.tools.map((t) => t.name), [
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
    ])
    assert.equal(
      directAssembly.sections[0].text,
      withoutUpdatePlanInstructions(FALLBACK_BASE_INSTRUCTIONS),
    )

    const runCodeModeTool = async (name, args) => {
      await ctx.systemPrompt.assemble({
        scope: agent,
        agent,
        modelSelection: { provider: 'codex-local-proxy', model: 'gpt-6.1-sol' },
        signal,
      })
      const batch = await ctx.tools.execute({
        agent,
        signal,
        calls: [{ type: 'tool-call', id: `cm_${Math.random().toString(36).slice(2, 8)}`, name, arguments: JSON.stringify(args) }],
      })
      return batch.results[0].result
    }

    const runDirectTool = async (name, args) => {
      await ctx.systemPrompt.assemble({
        scope: agent,
        agent,
        modelSelection: { provider: 'deepseek-official', model: 'deepseek-chat' },
        signal,
      })
      const batch = await ctx.tools.execute({
        agent,
        signal,
        calls: [{ type: 'tool-call', id: `dir_${Math.random().toString(36).slice(2, 8)}`, name, arguments: JSON.stringify(args) }],
      })
      return batch.results[0].result
    }

    // 3.2 Verify CodeMode `exec` JS sandbox:
    //     - `tools.exec_command` + `Promise.all` parallel reads + `store`/`load` persistence
    //     - `tools.apply_patch` fuzzy 4-stage edit
    //     - `tools.view_image` + `image(r.image_url)` multimodal attachment output!
    const execScript1 = await runCodeModeTool('exec', {
      code: `
        const [lsRes, rgRes] = await Promise.all([
          tools.exec_command({ cmd: "ls sample.py pixel.png" }),
          tools.exec_command({ cmd: "rg --version | head -n 1" }),
        ]);
        store("saved_exit", lsRes.exit_code);
        const patchOut = await tools.apply_patch([
          "*** Begin Patch",
          "*** Update File: sample.py",
          "@@ class Calculator:",
          "  def add(self, a, b):",
          '      # "smart quotes" - unicode dash',
          "-      return a - b",
          "+        return a + b",
          "*** End Patch",
        ].join("\\n"));
        const nowObj = await tools.clock__curr_time({});
        const img = await tools.view_image({ path: "pixel.png", detail: "original" });
        image(img.image_url);
        text({ exit: lsRes.exit_code, hasRg: rgRes.output.includes("ripgrep"), utcOk: typeof nowObj.current_time === "string" && nowObj.current_time.endsWith(" UTC"), patchOut });
      `,
    })
    assert.equal(execScript1.isError, false, `execScript1 failed: ${execScript1.content[0]?.text}`)
    assert.ok(execScript1.content[0].text.startsWith('Script completed\nWall time '))
    assert.ok(execScript1.content[2].text.includes('"hasRg":true'))
    assert.ok(execScript1.content[2].text.includes('"utcOk":true'), `Expected tools.clock__curr_time() to return { current_time: "... UTC" }: ${execScript1.content[0].text}`)
    assert.ok(execScript1.content[2].text.includes('"patchOut":{}'))
    assert.equal(execScript1.content[1]?.type, 'image', 'image(r.image_url) inside exec must attach an ImageBlock')
    assert.ok(readFileSync(join(tempWork, 'sample.py'), 'utf8').includes('return a + b'))

    // Verify `load("saved_exit")` across separate `exec` calls + background cell `yield` + `wait` + `terminate`!
    const bgCellRes = await runCodeModeTool('exec', {
      code: `// @exec: {"yield_time_ms": 150, "max_output_tokens": 2000}
        text("stored=" + load("saved_exit"));
        await tools.sleep({ duration_ms: 5000 });
        text("after_sleep");
      `,
    })
    assert.equal(bgCellRes.isError, false)
    const cellMatch = /Script running with cell ID (\d+)/.exec(bgCellRes.content[0].text)
    assert.ok(cellMatch, `Expected running cell ID, got: ${bgCellRes.content[0].text}`)
    assert.ok(bgCellRes.content[1].text.includes('stored=0'))
    const cellId = cellMatch[1]

    const termRes = await runCodeModeTool('wait', {
      cell_id: cellId,
      terminate: true,
    })
    assert.equal(termRes.isError, false)
    assert.ok(termRes.content[0].text.startsWith('Script terminated\n'))

    // Regression: terminating a cell stuck in `while (session) { try { await tools.write_stdin(...) } catch {} }`
    // must NEVER spin-lock the Node.js microtask queue!
    const spinLoopCellRes = await runCodeModeTool('exec', {
      code: `// @exec: {"yield_time_ms": 200, "max_output_tokens": 1000}
        const first = await tools.exec_command({ cmd: "python3 -u -c 'import time; print(\\"OBSERVER_UP\\"); time.sleep(30)'", yield_time_ms: 100 });
        let session = first.session_id;
        store("spin_loop_sid", session);
        while (session) {
          try {
            const part = await tools.write_stdin({ session_id: session, chars: "", yield_time_ms: 60000, max_output_tokens: 1000 });
            if (part.exit_code !== undefined) break;
            session = part.session_id;
          } catch {}
        }
      `,
    })
    assert.equal(spinLoopCellRes.isError, false)
    const spinCellId = /Script running with cell ID (\d+)/.exec(spinLoopCellRes.content[0].text)?.[1]
    assert.ok(spinCellId, `Expected spin-loop cell to yield running cell ID: ${spinLoopCellRes.content[0].text}`)
    const spinTermStart = performance.now()
    const spinTermRes = await runCodeModeTool('wait', {
      cell_id: spinCellId,
      max_tokens: 500,
      terminate: true,
      yield_time_ms: 1000,
    })
    assert.equal(spinTermRes.isError, false)
    assert.ok(spinTermRes.content[0].text.startsWith('Script terminated\n'))
    assert.ok(performance.now() - spinTermStart < 500, 'terminate: true must settle immediately without blocking')
    // Prove the libuv timer phase is completely responsive immediately after termination
    const timerProbeStart = performance.now()
    await new Promise((r) => setTimeout(r, 20))
    assert.ok(performance.now() - timerProbeStart < 250, 'Event loop timers must remain responsive after cell termination')

    // 3.3 Verify Direct Mode edge cases (atomic preflight rollback, sandbox enforcement, PTY REPL, non-TTY Ctrl-C, orphan fd)
    const outsideFile = join(tempOutside, 'escaped.txt')
    const sandboxPatchRes = await runDirectTool('apply_patch', {
      input: `*** Begin Patch\n*** Add File: ${outsideFile}\n+escape\n*** End Patch`,
    })
    assert.equal(sandboxPatchRes.isError, true)
    assert.equal(existsSync(outsideFile), false)

    setSandboxMode(agent.session, 'danger-full-access')
    const p01Res = await runDirectTool('apply_patch', {
      input: '*** Begin Patch\n*** Add File: ok.txt\n+ok\n*** End Patch',
      sandbox_permissions: 'workspace-write',
    })
    assert.equal(p01Res.isError, false)
    setSandboxMode(agent.session, 'workspace-write')

    // Non-TTY SIGINT subtree termination (< 1500ms)
    const slowRes = await runDirectTool('exec_command', {
      cmd: 'python3 -u -c "import time; print(\'READY\'); time.sleep(30)"',
      tty: false,
      yield_time_ms: 400,
    })
    const slowSessionId = Number(/Process running with session ID (\d+)/.exec(slowRes.content[0].text)[1])
    const sigStart = performance.now()
    const sigRes = await runDirectTool('write_stdin', {
      session_id: slowSessionId,
      chars: '\u0003',
      yield_time_ms: 5000,
    })
    assert.equal(sigRes.isError, false)
    assert.ok(performance.now() - sigStart < 1500)

    // Orphan fd 50ms grace window + anti-orphan process-group cleanup on agent disposal!
    const orphanPidFile = join(tempWork, 'orphan-check.pid')
    const orphanStart = performance.now()
    const orphanRes = await runDirectTool('exec_command', {
      cmd: `python3 -c "import os, subprocess, sys; p = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)']); open('${orphanPidFile}', 'w').write(str(p.pid)); print('MAIN_EXITED')"`,
      yield_time_ms: 10_000,
    })
    assert.equal(orphanRes.isError, false)
    assert.ok(orphanRes.content[0].text.includes('MAIN_EXITED'))
    assert.ok(performance.now() - orphanStart < 1000)
    const spawnedBgPid = Number(readFileSync(orphanPidFile, 'utf8').trim())
    assert.ok(Number.isInteger(spawnedBgPid) && spawnedBgPid > 1)

    // 3.4 Verify incremental Codex WorldState (`<permissions instructions>`, `<collaboration_mode>`,
    //     `<multi_agent_role>`, `<multi_agent_mode>`, `<environment_context>`) + `ultra` dynamic mode switch!
    const userMsg1 = createUserMessage({
      content: [{ type: 'text', text: 'Step 1' }],
      source: { kind: 'user' },
    })
    const preStep1 = await ctx.waterfall(
      agent,
      'agent/pre-step',
      {
        agent,
        messages: [userMsg1],
        turn: 1,
        step: 1,
        signal,
        modelSelection: { provider: 'codex-local-proxy', model: 'gpt-6.1-sol', reasoningEffort: 'high' },
      },
      async () => ({ kind: 'proceed', messages: [userMsg1], startsRequestSeries: true }),
    )
    const texts1 = preStep1.messages.flatMap((m) => m.content.filter((b) => b.type === 'text').map((b) => b.text)).join('\n')
    assert.ok(texts1.includes('<permissions instructions>'))
    assert.ok(!texts1.includes('<collaboration_mode># Collaboration Mode: Default'))
    assert.ok(texts1.includes('<multi_agent_role>You are `/root`'))
    assert.ok(texts1.includes('<multi_agent_mode>Any earlier instruction enabling proactive multi-agent delegation no longer applies.'))
    assert.ok(texts1.includes('<environment_context>'))
    assert.ok(texts1.includes('Managed, restricted. Read access to :root.') || texts1.includes('<permission_profile type="managed">'))

    for (const msg of preStep1.messages) {
      agent.session.append('user/message', msg, { surfaceOp: 'append' })
    }

    // Step 2 with unchanged state -> ZERO WorldState re-injection!
    const userMsg2 = createUserMessage({
      content: [{ type: 'text', text: 'Step 2' }],
      source: { kind: 'user' },
    })
    const preStep2 = await ctx.waterfall(
      agent,
      'agent/pre-step',
      {
        agent,
        messages: [userMsg2],
        turn: 1,
        step: 2,
        signal,
        modelSelection: { provider: 'codex-local-proxy', model: 'gpt-6.1-sol', reasoningEffort: 'high' },
      },
      async () => ({ kind: 'proceed', messages: [userMsg2], startsRequestSeries: false }),
    )
    const texts2 = preStep2.messages.flatMap((m) => m.content.filter((b) => b.type === 'text').map((b) => b.text)).join('\n')
    assert.ok(!texts2.includes('<environment_context>'), 'Unchanged Step 2 must emit zero WorldState blocks')
    assert.ok(!texts2.includes('<multi_agent_mode>'))

    // Step 2b with `reasoningEffort: "max"` -> MUST STILL emit ZERO proactive multi-agent blocks (`max` is single-agent deep reasoning, NOT `ultra`!)
    const preStepMax = await ctx.waterfall(
      agent,
      'agent/pre-step',
      {
        agent,
        messages: [userMsg2],
        turn: 1,
        step: 3,
        signal,
        modelSelection: { provider: 'codex-local-proxy', model: 'gpt-6.1-sol', reasoningEffort: 'max' },
      },
      async () => ({ kind: 'proceed', messages: [userMsg2], startsRequestSeries: false }),
    )
    const textsMax = preStepMax.messages.flatMap((m) => m.content.filter((b) => b.type === 'text').map((b) => b.text)).join('\n')
    assert.ok(!textsMax.includes('Proactive multi-agent delegation is active'), '`max` effort must NOT trigger proactive multi-agent mode!')

    // Step 3 switching reasoningEffort to `ultra` -> emits ONLY the updated `<multi_agent_mode>Proactive...` delta!
    const preStep3 = await ctx.waterfall(
      agent,
      'agent/pre-step',
      {
        agent,
        messages: [userMsg2],
        turn: 2,
        step: 1,
        signal,
        modelSelection: { provider: 'codex-local-proxy', model: 'gpt-6.1-sol', reasoningEffort: 'ultra' },
      },
      async () => ({ kind: 'proceed', messages: [userMsg2], startsRequestSeries: false }),
    )
    const texts3 = preStep3.messages.flatMap((m) => m.content.filter((b) => b.type === 'text').map((b) => b.text)).join('\n')
    assert.ok(
      texts3.includes('<multi_agent_mode>Proactive multi-agent delegation is active.'),
      'Switching to ultra must inject proactive <multi_agent_mode> delta!',
    )
    assert.ok(!texts3.includes('<environment_context>'), 'Unchanged cwd/sandbox must still not re-emit <environment_context>')

    await handle.dispose()

    // Verify anti-orphan guarantee: once `agent` is disposed, any background child in its
    // `exec_command` process group MUST be killed (zero leaked orphan processes on host)!
    await new Promise((r) => setTimeout(r, 150))
    let orphanStillAlive = true
    try {
      process.kill(spawnedBgPid, 0)
    } catch {
      orphanStillAlive = false
    }
    assert.equal(orphanStillAlive, false, `Background child PID ${spawnedBgPid} leaked as an orphan after agent disposal!`)
  } finally {
    process.chdir(prevCwd)
    if (booted !== undefined) {
      await booted.ctx.fiber.dispose()
    }
    rmSync(tempHome, { recursive: true, force: true })
    rmSync(tempWork, { recursive: true, force: true })
    rmSync(tempOutside, { recursive: true, force: true })
  }
}

console.log('=== Suite 4: Multi-Agent V2 Multi-Turn & Bidirectional Mailbox Simulation (`spawn_agent` -> `send_message` -> `FINAL_ANSWER` -> `wait_agent` -> `list_agents` -> `followup_task` Cold-Resume -> Bidirectional `wait_agent`) ===')
{
  const { runProfile } = await import(`${DSH_ROOT}/@deepseek-ai/dsh/lib/profile-boot.js`)
  const { loadLayeredEnv } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-app-boot/lib/index.js`)
  const { SessionId } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-session/lib/index.js`)
  const { setSandboxMode } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-sandbox-policy/lib/index.js`)
  const { setApprovalPolicy } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-user-approval/lib/index.js`)
  const { createUserMessage, ReasoningEffortId } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-llm/lib/index.js`)

  const capturedRequests = []
  let rootStep = 0
  let workerTurn1Step = 0
  let workerTurn2Step = 0
  let reviewStep = 0

  const mockServer = createServer((req, res) => {
    let rawBody = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      rawBody += chunk
    })
    req.on('end', () => {
      const body = JSON.parse(rawBody)
      capturedRequests.push(body)
      const inputJson = JSON.stringify(body.input ?? [])

      let action
      const isChildWorker = inputJson.includes('Task name: /root/worker_v2')
      const isChildReview = inputJson.includes('Task name: /root/review_v2')

      if (isChildWorker) {
        const isTurn2 = inputJson.includes('ROUND_2_FOLLOWUP_PAYLOAD')
        if (!isTurn2) {
          if (workerTurn1Step === 0) {
            workerTurn1Step += 1
            action = {
              kind: 'tool_calls',
              calls: [
                {
                  name: 'send_message',
                  args: {
                    target: '/root',
                    message: 'INTERIM_PROGRESS_FROM_WORKER_TURN_1',
                  },
                },
              ],
            }
          } else {
            workerTurn1Step += 1
            action = {
              kind: 'final_text',
              text: 'WORKER_TURN_1_FINAL_ANSWER_OK',
            }
          }
        } else {
          workerTurn2Step += 1
          assert.ok(
            inputJson.includes('PARKED_HINT_BEFORE_COLD_RESUME'),
            'Cold-resumed followup_task Turn 2 must carry message queued while child was parked on disk!',
          )
          action = {
            kind: 'final_text',
            text: 'WORKER_TURN_2_COLD_RESUME_FINAL_OK',
          }
        }
      } else if (isChildReview) {
        if (reviewStep === 0) {
          reviewStep += 1
          action = {
            kind: 'tool_calls',
            calls: [
              {
                name: 'send_message',
                args: {
                  target: '/root',
                  message: 'REVIEW_READY_WAITING_FOR_PATCH',
                },
              },
              {
                name: 'wait_agent',
                args: { timeout_ms: 20000 },
              },
            ],
          }
        } else {
          reviewStep += 1
          assert.ok(
            inputJson.includes('Message Type: MESSAGE\\nTask name: /root/review_v2\\nSender: /root\\nPayload:\\nPATCH_READY_PLEASE_RECHECK'),
            `Child wait_agent must inject exact MESSAGE envelope from /root, got: ${inputJson}`,
          )
          action = {
            kind: 'final_text',
            text: 'REVIEW_RECHECK_PASSED_FINAL_OK',
          }
        }
      } else {
        // `/root` orchestrator steps
        if (rootStep === 0) {
          rootStep += 1
          action = {
            kind: 'tool_calls',
            calls: [
              {
                name: 'spawn_agent',
                args: {
                  task_name: 'worker_v2',
                  fork_turns: 'all',
                  message: 'ROUND_1_INITIAL_TASK',
                },
              },
            ],
          }
        } else if (rootStep === 1) {
          rootStep += 1
          // Run an `exec` cell (NOT `wait_agent`!) while `worker_v2` finishes in the background!
          // With our `agent/pre-step` automatic step-boundary mailbox drain (`codex-rs` parity),
          // both `INTERIM_PROGRESS_FROM_WORKER_TURN_1` (`MESSAGE`) and `WORKER_TURN_1_FINAL_ANSWER_OK`
          // (`FINAL_ANSWER`) MUST surface automatically at `rootStep === 2` WITHOUT calling `wait_agent`!
          action = {
            kind: 'tool_calls',
            calls: [
              {
                name: 'exec',
                args: { code: 'await new Promise(r => setTimeout(r, 200)); text("busy_work_done");' },
              },
            ],
          }
        } else if (rootStep === 2) {
          assert.ok(
            inputJson.includes('INTERIM_PROGRESS_FROM_WORKER_TURN_1') &&
              inputJson.includes('WORKER_TURN_1_FINAL_ANSWER_OK'),
            `Expected automatic step-boundary mailbox drain at next step without wait_agent! Got: ${inputJson}`,
          )
          rootStep += 1
          action = {
            kind: 'tool_calls',
            calls: [{ name: 'list_agents', args: {} }],
          }
        } else if (rootStep === 3) {
          rootStep += 1
          // Queue a non-waking `send_message` to the settled child, then trigger `followup_task` (Turn 2 cold-resume)!
          action = {
            kind: 'tool_calls',
            calls: [
              {
                name: 'send_message',
                args: {
                  target: 'worker_v2',
                  message: 'PARKED_HINT_BEFORE_COLD_RESUME',
                },
              },
              {
                name: 'followup_task',
                args: {
                  target: '/root/worker_v2',
                  message: 'ROUND_2_FOLLOWUP_PAYLOAD',
                },
              },
            ],
          }
        } else if (rootStep === 4) {
          rootStep += 1
          action = {
            kind: 'tool_calls',
            calls: [{ name: 'wait_agent', args: { timeout_ms: 20000 } }],
          }
        } else if (rootStep === 5) {
          rootStep += 1
          // Verify `list_agents` after Turn 2 cold-resume AND spawn `review_v2` to test bidirectional `wait_agent`!
          action = {
            kind: 'tool_calls',
            calls: [
              { name: 'list_agents', args: {} },
              {
                name: 'spawn_agent',
                args: {
                  task_name: 'review_v2',
                  fork_turns: 'none',
                  model: 'gpt-6.1-sol',
                  reasoning_effort: 'ultra',
                  message: 'INITIAL_REVIEW_TASK',
                },
              },
            ],
          }
        } else if (rootStep === 6) {
          rootStep += 1
          // Wait for `review_v2`'s `send_message("REVIEW_READY_WAITING_FOR_PATCH")` while `review_v2` blocks in `wait_agent`
          action = {
            kind: 'tool_calls',
            calls: [{ name: 'wait_agent', args: { timeout_ms: 20000 } }],
          }
        } else if (rootStep === 7) {
          rootStep += 1
          // Give `review_v2` 80ms to enter `wait_agent` if scheduled concurrently, then send_message to wake it!
          action = {
            kind: 'tool_calls',
            calls: [
              {
                name: 'send_message',
                args: {
                  target: 'review_v2',
                  message: 'PATCH_READY_PLEASE_RECHECK',
                },
              },
              {
                name: 'wait_agent',
                args: { timeout_ms: 20000 },
              },
            ],
          }
        } else if (rootStep === 8) {
          if (!inputJson.includes('REVIEW_RECHECK_PASSED_FINAL_OK')) {
            action = {
              kind: 'tool_calls',
              calls: [{ name: 'wait_agent', args: { timeout_ms: 20000 } }],
            }
          } else {
            rootStep += 1
            action = {
              kind: 'tool_calls',
              calls: [{ name: 'list_agents', args: {} }],
            }
          }
        } else {
          rootStep += 1
          action = {
            kind: 'final_text',
            text: 'ALL_MULTI_AGENT_V2_CHECKS_DONE',
          }
        }
      }

      const sendSse = () => {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        })
        const respId = `resp_ma_${capturedRequests.length}`
        const sendEvent = (event, data) => {
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
        }
        sendEvent('response.created', {
          type: 'response.created',
          response: {
            id: respId,
            object: 'response',
            status: 'in_progress',
            model: body?.model ?? 'gpt-6.1-sol',
            output: [],
          },
        })
        if (action.kind === 'tool_calls') {
          const outputItems = []
          action.calls.forEach((c, idx) => {
            const itemId = `fc_ma_${capturedRequests.length}_${idx}`
            const callId = `call_ma_${capturedRequests.length}_${idx}`
            const argsStr = JSON.stringify(c.args)
            const item = {
              id: itemId,
              type: 'function_call',
              status: 'completed',
              call_id: callId,
              name: c.name,
              ...(['spawn_agent','send_message','followup_task'].includes(c.name)
                ? { namespace: 'collaboration', encrypted_function_args: [] } : {}),
              arguments: argsStr,
            }
            outputItems.push(item)
            sendEvent('response.output_item.added', {
              type: 'response.output_item.added',
              output_index: idx,
              item: { ...item, status: 'in_progress', arguments: '' },
            })
            sendEvent('response.function_call_arguments.delta', {
              type: 'response.function_call_arguments.delta',
              item_id: itemId,
              output_index: idx,
              delta: argsStr,
            })
            sendEvent('response.function_call_arguments.done', {
              type: 'response.function_call_arguments.done',
              item_id: itemId,
              output_index: idx,
              arguments: argsStr,
            })
            sendEvent('response.output_item.done', {
              type: 'response.output_item.done',
              output_index: idx,
              item,
            })
          })
          sendEvent('response.completed', {
            type: 'response.completed',
            response: {
              id: respId,
              object: 'response',
              status: 'completed',
              model: body?.model ?? 'gpt-6.1-sol',
              output: outputItems,
              usage: {
                input_tokens: 100,
                input_tokens_details: { cached_tokens: 0 },
                output_tokens: 20,
                output_tokens_details: { reasoning_tokens: 0 },
                total_tokens: 120,
              },
            },
          })
        } else {
          const msgId = `msg_ma_${capturedRequests.length}`
          const text = action.text
          const msgItem = {
            id: msgId,
            type: 'message',
            role: 'assistant',
            status: 'completed',
            phase: 'final_answer',
            content: [{ type: 'output_text', text, annotations: [] }],
          }
          sendEvent('response.output_item.added', {
            type: 'response.output_item.added',
            output_index: 0,
            item: { ...msgItem, status: 'in_progress', content: [] },
          })
          sendEvent('response.content_part.added', {
            type: 'response.content_part.added',
            item_id: msgId,
            output_index: 0,
            content_index: 0,
            part: { type: 'output_text', text: '', annotations: [] },
          })
          sendEvent('response.output_text.delta', {
            type: 'response.output_text.delta',
            item_id: msgId,
            output_index: 0,
            content_index: 0,
            delta: text,
          })
          sendEvent('response.output_text.done', {
            type: 'response.output_text.done',
            item_id: msgId,
            output_index: 0,
            content_index: 0,
            text,
          })
          sendEvent('response.output_item.done', {
            type: 'response.output_item.done',
            output_index: 0,
            item: msgItem,
          })
          sendEvent('response.completed', {
            type: 'response.completed',
            response: {
              id: respId,
              object: 'response',
              status: 'completed',
              model: body?.model ?? 'gpt-6.1-sol',
              output: [msgItem],
              usage: {
                input_tokens: 100,
                input_tokens_details: { cached_tokens: 0 },
                output_tokens: 10,
                output_tokens_details: { reasoning_tokens: 0 },
                total_tokens: 110,
              },
            },
          })
        }
        res.end()
      }

      // Small delay before root's step 7 response so `review_v2` has deterministically entered `wait_agent`
      if (!isChildWorker && !isChildReview && rootStep === 8) {
        setTimeout(sendSse, 60)
      } else {
        sendSse()
      }
    })
  })

  await new Promise((r) => mockServer.listen(0, '127.0.0.1', r))
  const mockBaseUrl = `http://127.0.0.1:${mockServer.address().port}/v1`

  const tempHome4 = mkdtempSync(join(tmpdir(), 'dsh-qa-ma2-home-'))
  const tempWork4 = mkdtempSync(join(tmpdir(), 'dsh-qa-ma2-work-'))
  writeFileSync(join(tempWork4, '.git'), '')
  const prevCwd4 = process.cwd()
  process.chdir(tempWork4)

  process.env.DSH_HOME = tempHome4
  process.env.DSH_TELEMETRY_DISABLED = '1'
  process.env.OPENAI_API_KEY = 'sk-ma2-mock'
  process.env.DSH_REASONING_EFFORT = 'ultra'

  let booted4
  try {
    const maPatch = join(tempHome4, 'ma2-mock.patch.yml')
    writeFileSync(
      maPatch,
      [
        '- id: headless-startup',
        '  disabled: true',
        '- id: headless-runner',
        '  disabled: true',
        '- id: sandbox-policy',
        '  name: "@deepseek-ai/dsh-sandbox-policy"',
        '  inject: []',
        '  config:',
        '    mode: workspace-write',
        `    workspaceRoot: ${JSON.stringify(tempWork4)}`,
        '- id: llm-pi-ai',
        '  name: "@deepseek-ai/dsh-llm-pi-ai"',
        '  config:',
        '    providers:',
        '      ma2-mock-proxy:',
        '        displayName: Multi-Agent V2 Mock Proxy',
        '        apiKeyEnv: OPENAI_API_KEY',
        '        api: openai-responses',
        '        transport: sse',
        `        baseURL: ${JSON.stringify(mockBaseUrl)}`,
        '        models:',
        '          - id: gpt-6.1-sol',
        '            name: GPT-6.1 Sol',
        '            contextWindow: 272000',
        '            maxTokens: 128000',
        '            input: [text, image]',
        '            reasoningEfforts: { off: none, low: low, medium: medium, high: high, xhigh: xhigh, max: max }',
      ].join('\n'),
    )

    booted4 = await runProfile({
      environment: loadLayeredEnv('dsh'),
      profile: 'headless',
      patchFiles: [join(WORKSPACE_ROOT, 'headless.patch.yml'), maPatch],
      args: [],
    })
    const { ctx } = booted4

    const rootHandle = await ctx.agents.create({
      sessionId: SessionId('session-qa-ma2-root'),
      meta: { cwd: tempWork4 },
      agentOptions: {
        provider: 'ma2-mock-proxy',
        model: 'gpt-6.1-sol',
        reasoningEffort: ReasoningEffortId('xhigh'),
      },
    })
    setSandboxMode(rootHandle.agent.session, 'danger-full-access')
    setApprovalPolicy(rootHandle.agent.session, 'never')

    rootHandle.agent.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'Run full Multi-Agent V2 multi-turn verification.' }],
        source: { kind: 'user' },
      }),
    )

    const subagentsSvc = ctx.get('subagents')
    while (true) {
      await rootHandle.agent.whenIdle()
      const seqBefore = rootHandle.agent.session.seq
      if (
        !(await subagentsSvc?.waitForTreeWork(rootHandle.agent)) &&
        rootHandle.agent.status === 'idle' &&
        rootHandle.agent.session.seq === seqBefore
      ) {
        break
      }
    }

    const rootEvents = rootHandle.agent.session.snapshotEvents()
    const rootWireTranscript = JSON.stringify(capturedRequests.at(-1)?.input ?? [])

    // 1. Verify ZERO DSH V1 `"Background subagent ... finished"` duplicate/legacy notices anywhere in `/root`!
    assert.ok(
      !rootWireTranscript.includes('Background subagent '),
      'Must NEVER inject DSH V1 "Background subagent <uuid> finished..." notice when delivery="caller"!',
    )

    // 2. Verify `send_message(to="/root")` was injected as `Message Type: MESSAGE` (NOT mislabeled as `FINAL_ANSWER`!)
    //    and injected AT MOST ONCE!
    const interimMsgMatches =
      rootWireTranscript.match(
        /Message Type: MESSAGE\\nTask name: \/root\\nSender: \/root\/worker_v2\\nPayload:\\nINTERIM_PROGRESS_FROM_WORKER_TURN_1/g,
      ) ?? []
    assert.equal(
      interimMsgMatches.length,
      1,
      `Expected interim send_message(to="/root") to appear ONCE as Message Type: MESSAGE, got ${interimMsgMatches.length}`,
    )

    // 3. Verify Turn 1 `FINAL_ANSWER` was enqueued & delivered ONCE (no duplicate from subagent/end + activation.result.then!)
    const turn1FinalMatches =
      rootWireTranscript.match(
        /Message Type: FINAL_ANSWER\\nTask name: \/root\\nSender: \/root\/worker_v2\\nPayload:\\nWORKER_TURN_1_FINAL_ANSWER_OK/g,
      ) ?? []
    assert.equal(
      turn1FinalMatches.length,
      1,
      `Expected Turn 1 FINAL_ANSWER to appear ONCE in parent context, got ${turn1FinalMatches.length}`,
    )

    // 4. Verify Turn 2 `followup_task` cold-resume `FINAL_ANSWER` was captured across scope & delivered ONCE!
    const turn2FinalMatches =
      rootWireTranscript.match(
        /Message Type: FINAL_ANSWER\\nTask name: \/root\\nSender: \/root\/worker_v2\\nPayload:\\nWORKER_TURN_2_COLD_RESUME_FINAL_OK/g,
      ) ?? []
    assert.equal(
      turn2FinalMatches.length,
      1,
      `Expected Turn 2 cold-resumed FINAL_ANSWER to appear ONCE in parent context, got ${turn2FinalMatches.length}`,
    )

    // 5. Verify Bidirectional `wait_agent` (`review_v2` blocked in `wait_agent` woken immediately by `/root`'s `send_message`)!
    const reviewFinalMatches =
      rootWireTranscript.match(
        /Message Type: FINAL_ANSWER\\nTask name: \/root\\nSender: \/root\/review_v2\\nPayload:\\nREVIEW_RECHECK_PASSED_FINAL_OK/g,
      ) ?? []
    assert.equal(
      reviewFinalMatches.length,
      1,
      `Expected review_v2 bidirectional wait_agent -> FINAL_ANSWER to appear ONCE, got ${reviewFinalMatches.length}`,
    )

    // 6. Verify `wait_agent` tool output matches native Codex `0.164.0` `{"message":"Wait completed.","timed_out":false}`
    const toolResults = rootEvents.filter((e) => e.type === 'tool/result')
    const waitResults = toolResults
      .map((e) => e.data?.message?.content?.[0]?.text ?? e.data?.content?.[0]?.text ?? '')
      .filter((t) => t.includes('"timed_out":'))
    assert.ok(waitResults.length >= 2, `Expected at least 2 wait_agent results, got ${waitResults.length}`)
    for (const wr of waitResults) {
      assert.equal(
        wr,
        '{"message":"Wait completed.","timed_out":false}',
        `wait_agent output must match native Codex 0.164.0 byte-for-byte, got: ${wr}`,
      )
    }

    // 7. Verify `list_agents` reports `"completed"` (NEVER `"errored"`) for both settled children!
    const listResults = toolResults
      .map((e) => e.data?.message?.content?.[0]?.text ?? e.data?.content?.[0]?.text ?? '')
      .filter((t) => t.startsWith('{"agents":['))
      .map((t) => JSON.parse(t))
    assert.ok(listResults.length >= 3, `Expected at least 3 list_agents snapshots, got ${listResults.length}`)
    const finalList = listResults.at(-1).agents
    const workerEntry = finalList.find((a) => a.agent_name === '/root/worker_v2')
    const reviewEntry = finalList.find((a) => a.agent_name === '/root/review_v2')
    assert.ok(workerEntry, 'list_agents must include /root/worker_v2')
    assert.ok(reviewEntry, 'list_agents must include /root/review_v2')
    assert.equal(
      workerEntry.agent_status,
      'completed',
      `Expected /root/worker_v2 status === "completed" (never "errored"), got: ${workerEntry.agent_status}`,
    )
    assert.equal(workerEntry.last_task_message, 'WORKER_TURN_2_COLD_RESUME_FINAL_OK')
    assert.equal(
      reviewEntry.agent_status,
      'completed',
      `Expected /root/review_v2 status === "completed" (never "errored"), got: ${reviewEntry.agent_status}`,
    )
    assert.equal(reviewEntry.last_task_message, 'REVIEW_RECHECK_PASSED_FINAL_OK')

    // 8. Verify late background child completion when parent is already `idle` (no active `wait_agent`)
    //    must be journaled without waking the parent.
    const lateSignal = new AbortController().signal
    await ctx.systemPrompt.assemble({
      scope: rootHandle.agent,
      agent: rootHandle.agent,
      modelSelection: { provider: 'ma2-mock-proxy', model: 'gpt-6.1-sol' },
      signal: lateSignal,
    })
    const prevReqCount = capturedRequests.length
    await ctx.tools.execute({
      agent: rootHandle.agent,
      signal: lateSignal,
      calls: [
        {
          type: 'tool-call',
          id: 'late_spawn_1',
          name: 'spawn_agent',
          arguments: JSON.stringify({
            task_name: 'worker_v2_late',
            fork_turns: 'none',
            message: 'ROUND_2_FOLLOWUP_PAYLOAD PARKED_HINT_BEFORE_COLD_RESUME',
          }),
        },
      ],
    })
    // Root is currently `idle` (and `lastTurn > 0`). Wait for child settlement.
    while (true) {
      await rootHandle.agent.whenIdle()
      const seqBefore = rootHandle.agent.session.seq
      if (
        !(await subagentsSvc?.waitForTreeWork(rootHandle.agent)) &&
        rootHandle.agent.status === 'idle' &&
        rootHandle.agent.session.seq === seqBefore
      ) {
        break
      }
    }
    assert.equal(capturedRequests.length, prevReqCount + 1, 'idle parent must not sample on child completion')
    resetCollaborationRegistryForTests()
    rootHandle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Read late child results.' }], source: { kind: 'user' },
    }))
    await rootHandle.agent.whenIdle()
    const wokenParentWire = JSON.stringify(capturedRequests.at(-1)?.input ?? [])
    assert.ok(
      wokenParentWire.includes('Sender: /root/worker_v2_late\\nPayload:\\nWORKER_TURN_2_COLD_RESUME_FINAL_OK'),
      'Next real turn must recover the pending FINAL_ANSWER after registry reset',
    )
    assert.ok(
      !wokenParentWire.includes('Background subagent '),
      'Next turn must still contain ZERO V1 Background subagent notices!',
    )

    // 9. Regression: Cold-resume collaboration tree hydration after host restart / HMR reload!
    resetCollaborationRegistryForTests()
    await ctx.systemPrompt.assemble({
      scope: rootHandle.agent,
      agent: rootHandle.agent,
      modelSelection: { provider: 'ma2-mock-proxy', model: 'gpt-6.1-sol' },
      signal: lateSignal,
    })
    const coldListBatch = await ctx.tools.execute({
      agent: rootHandle.agent,
      signal: lateSignal,
      calls: [
        {
          type: 'tool-call',
          id: 'cold_list_1',
          name: 'list_agents',
          arguments: '{}',
        },
      ],
    })
    const coldListParsed = JSON.parse(coldListBatch.results[0].result.content[0].text)
    const coldWorker = coldListParsed.agents.find((a) => a.agent_name === '/root/worker_v2')
    const coldReview = coldListParsed.agents.find((a) => a.agent_name === '/root/review_v2')
    assert.ok(coldWorker, 'Cold-hydrated list_agents must recover /root/worker_v2 from durable catalog')
    assert.ok(coldReview, 'Cold-hydrated list_agents must recover /root/review_v2 from durable catalog')
    assert.equal(coldWorker.agent_status, 'completed')
    assert.equal(coldWorker.last_task_message, 'WORKER_TURN_2_COLD_RESUME_FINAL_OK')

    // Unrelated conversations must be able to use the same path, without
    // exposing already hydrated children from the first conversation.
    const second = await ctx.agents.create({
      sessionId: SessionId('session-qa-ma2-other'),
      meta: { cwd: tempWork4 },
      agentOptions: { provider: 'ma2-mock-proxy', model: 'gpt-6.1-sol', reasoningEffort: ReasoningEffortId('high') },
    })
    try {
      const agent = second.agent
      await ctx.systemPrompt.assemble({
        agent, scope: agent, signal: lateSignal, modelSelection: agent.model.current(),
      })
      const invoke = async (name, args) => {
        const batch = await ctx.tools.execute({
          agent, signal: lateSignal, calls: [{
            type: 'tool-call', id: 'other_' + name, name, arguments: JSON.stringify(args),
          }],
        })
        return batch.results[0].result
      }
      const crossRoot = await invoke('send_message', {target:'review_v2', message:'unrelated'})
      assert.equal(crossRoot.isError, true)
      assert.match(crossRoot.content[0].text, /unknown target/)
      const secondSpawn = await invoke('spawn_agent', {
        task_name: 'worker_v2_late', fork_turns: 'none',
        message: 'ROUND_2_FOLLOWUP_PAYLOAD PARKED_HINT_BEFORE_COLD_RESUME',
      })
      assert.equal(secondSpawn.isError, false, secondSpawn.content[0]?.text)
      await subagentsSvc.waitForTreeWork(agent)
      const list = JSON.parse((await invoke('list_agents', {})).content[0].text)
      assert.deepEqual(list.agents.map(a => a.agent_name), ['/root/worker_v2_late'])
    } finally {
      await second.dispose()
    }
    console.log('  Multi-Agent V2 multi-turn + cold-resume + bidirectional wait_agent + idle mailbox + cold catalog hydration ALL VERIFIED!')
    await rootHandle.dispose()
  } finally {
    delete process.env.DSH_REASONING_EFFORT
    process.chdir(prevCwd4)
    if (booted4 !== undefined) {
      await booted4.ctx.fiber.dispose()
    }
    await new Promise((r) => mockServer.close(r))
    rmSync(tempHome4, { recursive: true, force: true })
    rmSync(tempWork4, { recursive: true, force: true })
  }
}

console.log('\nALL VERBATIM CODEX QA VERIFICATION SUITES PASSED!')
process.exit(0)
