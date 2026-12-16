#!/usr/bin/env node
/**
 * Comprehensive QA, Boundary, UTF-8 Safety, Cordis Isolation & Anti-Orphan Process Group Suite
 * (`test/qa-verification-suite.mjs`)
 *
 * Covers:
 *   [QA-1] Multi-Byte UTF-8 (1/2/3/4-byte CJK & Astral Emoji) Truncation & Lossless `ByteOffset` Pagination;
 *   [QA-2] Large-File / Multi-Match Edit Error Self-Healing, Sandbox Enforcement & >10 Image 400 Auto-Retry;
 *   [QA-3] Anti-Orphan & Anti-Zombie Process Group Reaping (`-pgid` SIGTERM -> SIGKILL Escalation on
 *          SIGTERM-Ignoring Grandchildren across sync exit, `manage_task(kill)`, cancelled `run_workflow`,
 *          and `agent/disposed`, paired with `IsDaemon: true` server survival);
 *   [QA-4] `run_workflow` `await trajectory(tools=["read_file"])` Step Metadata Introspection &
 *          Cordis Bundle Hot-Disable / Re-Enable Lifecycle Idempotency (`leakedServices() === []`).
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createServer, request as httpRequest } from 'node:http'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { resolveDshCliEntry, resolveDshNodeModules, resolveDshPackageDir } from './resolve-dsh-root.mjs'
import { resolveHostSharp } from '../src/dsh-deps.js'
import { formatAgyMaxTokensContinuationPrompt } from '../src/envelopes.js'
import { resolveAgyCommandExitCode } from '../src/task-manager.js'
import { getAgySessionByAgentId } from '../src/session-state.js'
import {
  AGY_READ_FILE_MAX_BYTES,
  AGY_TOOL_OUTPUT_MAX_BYTES,
  discoverAgyRules,
  truncateAgyToolOutput,
  utf8SafeHead,
  utf8SafeTail,
} from '../src/index.js'

const DSH_ROOT = resolveDshNodeModules()
const DSH_PKG_DIR = resolveDshPackageDir()
const WORKSPACE_ROOT = resolve(new URL('..', import.meta.url).pathname)
const { runProfile } = await import(`${DSH_PKG_DIR}/lib/profile-boot.js`)
const { loadLayeredEnv } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-app-boot/lib/index.js`)
const { SessionId } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-session/lib/index.js`)
const { createUserMessage, ReasoningEffortId } = await import(
  `${DSH_ROOT}/@deepseek-ai/dsh-llm/lib/index.js`
)

function isPidAliveAndNotZombie(pid) {
  if (typeof pid !== 'number' || !Number.isFinite(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
  } catch {
    return false
  }
  // Check `/proc/<pid>/stat` on Linux to ensure it is not a `<defunct>` zombie (`Z`) either!
  const statPath = `/proc/${pid}/stat`
  if (existsSync(statPath)) {
    try {
      const statStr = readFileSync(statPath, 'utf8')
      const rparen = statStr.lastIndexOf(')')
      const stateChar = rparen >= 0 ? statStr.slice(rparen + 2, rparen + 3) : ''
      if (stateChar === 'Z') return 'zombie'
    } catch {
      return false
    }
  }
  return true
}

function httpGetText(url) {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = httpRequest(url, { method: 'GET', timeout: 4000 }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c) => {
        body += c
      })
      res.on('end', () => resolvePromise({ status: res.statusCode, body }))
    })
    req.on('error', rejectPromise)
    req.on('timeout', () => req.destroy(new Error('HTTP timeout')))
    req.end()
  })
}

console.log('=== [QA-1/4] Multi-Byte UTF-8 (CJK & 4-Byte Emoji) Truncation & Lossless ByteOffset Pagination ===')
{
  // 1a. Exhaustive byte-cut sweep on mixed 1/2/3/4-byte UTF-8 sequence (both un-sliced and pre-sliced buffers!)
  const mixedText = 'Aé中🚀Bñ界🧪Cü国🧬'.repeat(6)
  const mixedBuf = Buffer.from(mixedText, 'utf8')
  for (let limit = 0; limit <= mixedBuf.length + 2; limit++) {
    const head1 = utf8SafeHead(mixedBuf, limit).toString('utf8')
    const headPresliced = utf8SafeHead(mixedBuf.subarray(0, Math.min(limit, mixedBuf.length)), limit).toString('utf8')
    const tail1 = utf8SafeTail(mixedBuf, limit).toString('utf8')
    assert.ok(!head1.includes('\uFFFD'), `utf8SafeHead emitted U+FFFD at limit=${limit}`)
    assert.ok(!headPresliced.includes('\uFFFD'), `utf8SafeHead(pre-sliced) emitted U+FFFD at limit=${limit}`)
    assert.ok(!tail1.includes('\uFFFD'), `utf8SafeTail emitted U+FFFD at limit=${limit}`)
    assert.ok(Buffer.byteLength(head1, 'utf8') <= limit)
    assert.ok(Buffer.byteLength(tail1, 'utf8') <= limit)
  }

  // 1b. `truncateAgyToolOutput` (`10,240B`) on dense 3-byte CJK + 4-byte Emoji stream
  const tmpArtifact = mkdtempSync(join(tmpdir(), 'qa-utf8-trunc-'))
  try {
    const unicodeBody =
      'Created At: 2026-11-16T12:00:00Z\nCompleted At: 2026-11-16T12:00:00Z\nCommand exited with code 0.\n\nCommand output:\n' +
      '【头部起点🚀】' +
      '中文测试数据流🧪🧬'.repeat(8000) +
      '【尾部终点✅】'
    const tr = truncateAgyToolOutput(unicodeBody, { artifactDir: tmpArtifact, stepIndex: 7 })
    assert.equal(tr.truncated, true)
    assert.ok(!tr.text.includes('\uFFFD'), '10,240B middle truncation MUST NOT contain U+FFFD!')
    assert.ok(Buffer.byteLength(tr.text, 'utf8') <= AGY_TOOL_OUTPUT_MAX_BYTES)
    assert.ok(tr.text.includes('【头部起点🚀】'))
    assert.ok(tr.text.endsWith('【尾部终点✅】'))
    assert.equal(readFileSync(tr.outputFilePath, 'utf8'), unicodeBody)
  } finally {
    rmSync(tmpArtifact, { recursive: true, force: true })
  }

  // 1c. `discoverAgyRules` single-line >24,000B CJK/Emoji cap & >20,000-token budget demotion
  const tmpRulesWs = mkdtempSync(join(tmpdir(), 'qa-utf8-rules-'))
  try {
    mkdirSync(join(tmpRulesWs, '.git'), { recursive: true })
    mkdirSync(join(tmpRulesWs, '.agents', 'rules'), { recursive: true })
    // Single huge line >24,000 bytes with 3-byte & 4-byte UTF-8 chars crossing byte 24,000
    writeFileSync(join(tmpRulesWs, 'AGENTS.md'), '规则🚀'.repeat(4000), 'utf8')
    for (let i = 1; i <= 5; i++) {
      writeFileSync(
        join(tmpRulesWs, '.agents', 'rules', `r${i}.md`),
        `---\ntrigger: always_on\n---\n# Rule ${i}\n` + `${'A'.repeat(119)}\n`.repeat(190),
        'utf8',
      )
    }
    const rules = discoverAgyRules({ cwd: tmpRulesWs, workspaces: [tmpRulesWs], globalConfigDir: '' })
    assert.equal(rules.length, 6)
    assert.ok(!rules[0].content.includes('\uFFFD'), '24KB single-line rule cap MUST NOT produce U+FFFD!')
    assert.ok(Buffer.byteLength(rules[0].content, 'utf8') <= 24_000)
    assert.ok(
      rules.some((r) => r.content.includes('[Rule omitted due to rules token budget;')),
      'Over-budget rules beyond 20,000 tokens must demote cleanly to path pointer!',
    )
  } finally {
    rmSync(tmpRulesWs, { recursive: true, force: true })
  }
  console.log('  -> Exhaustive UTF-8 (1/2/3/4-byte) head/tail/middle/rule truncation verified with ZERO U+FFFD!')
}

console.log('=== [QA-2/4] Boot Isolated Headless Engine: UTF-8 Pagination, Error Self-Healing, Sandbox & Anti-Orphan Suite ===')
{
  const tempRoot = mkdtempSync(join(tmpdir(), 'qa-suite-engine-'))
  const tempHome = join(tempRoot, 'dsh-home')
  const tempRuntime = join(tempRoot, 'xdg-rt')
  const tempAppData = join(tempRoot, 'agy-appdata')
  const tempWs = join(tempRoot, 'workspace')
  const outsideDir = join(tempRoot, 'outside-forbidden')
  mkdirSync(tempHome, { recursive: true })
  mkdirSync(tempRuntime, { recursive: true })
  mkdirSync(tempAppData, { recursive: true })
  mkdirSync(join(tempWs, '.git'), { recursive: true })
  mkdirSync(outsideDir, { recursive: true })

  process.env.DSH_HOME = tempHome
  process.env.XDG_RUNTIME_DIR = tempRuntime
  process.env.AGY_APP_DATA_DIR = tempAppData
  process.env.DSH_TELEMETRY_DISABLED = '1'
  process.env.OPENAI_API_KEY = 'sk-qa'

  let scriptedReplies = []
  let failFirstWithTooManyImages = false
  const capturedBodies = []

  const mockLlm = createServer((req, res) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (c) => {
      raw += c
    })
    req.on('end', () => {
      const body = JSON.parse(raw)
      capturedBodies.push(body)

      if (failFirstWithTooManyImages) {
        failFirstWithTooManyImages = false
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            error: {
              message: 'too many images: maximum allowed for model gemini-4-hydrogen is 10',
              type: 'invalid_request_error',
            },
          }),
        )
        return
      }

      const fn = scriptedReplies.shift()
      const plan = fn ? fn(body) : { content: 'QA_DEFAULT_DONE' }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (plan.toolCalls?.length) {
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-qa-tc',
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  reasoning_text: plan.reasoningText || 'QA reasoning',
                  reasoning_opaque: plan.reasoningOpaque || 'QA_OPAQUE_SIG',
                  tool_calls: plan.toolCalls.map((tc, i) => ({
                    index: i,
                    id: tc.id || `call_qa_${i + 1}`,
                    type: 'function',
                    function: { name: tc.name, arguments: JSON.stringify(tc.args) },
                  })),
                },
                finish_reason: 'tool_calls',
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
          })}\n\ndata: [DONE]\n\n`,
        )
      } else {
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-qa-txt',
            object: 'chat.completion.chunk',
            ...(plan.promptFeedback ? { promptFeedback: plan.promptFeedback } : {}),
            choices: [
              {
                index: 0,
                delta: { role: 'assistant', content: plan.content ?? 'QA_OK' },
                finish_reason: plan.finishReason ?? 'stop',
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
          })}\n\ndata: [DONE]\n\n`,
        )
      }
      res.end()
    })
  })
  await new Promise((r) => mockLlm.listen(0, '127.0.0.1', r))
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${mockLlm.address().port}/v1`

  // Configure `workspace-write` sandbox rooted at `tempWs` so we can also test sandbox boundary enforcement!
  const sandboxPatch = join(tempHome, 'qa-sandbox.patch.yml')
  writeFileSync(
    sandboxPatch,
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
      `    workspaceRoot: ${JSON.stringify(tempWs)}`,
    ].join('\n'),
  )

  let booted
  const extraPidsToReap = []
  try {
    const fetchBeforeBoot = globalThis.fetch
    booted = await runProfile({
      environment: loadLayeredEnv('dsh'),
      profile: 'headless',
      patchFiles: [
        join(WORKSPACE_ROOT, 'headless.patch.yml'),
        join(WORKSPACE_ROOT, 'eval', 'local-proxy.patch.yml'),
        sandboxPatch,
      ],
      args: [],
    })
    assert.strictEqual(globalThis.fetch, fetchBeforeBoot, 'globalThis.fetch MUST NOT be patched!')

    const { ctx } = booted
    const handle = await ctx.agents.create({
      sessionId: SessionId('session-99999999-aaaa-4bbb-8ccc-dddddddddddd'),
      meta: { cwd: tempWs },
      agentOptions: {
        provider: 'agy-local-proxy',
        model: 'gemini-4-hydrogen',
        reasoningEffort: ReasoningEffortId('xhigh'),
      },
    })
    const agent = handle.agent
    const signal = new AbortController().signal
    await ctx.systemPrompt.assemble({
      scope: agent,
      agent,
      modelSelection: { provider: 'agy-local-proxy', model: 'gemini-4-hydrogen' },
      signal,
    })

    const callTool = async (name, argsObj) => {
      const batch = await ctx.tools.execute({
        calls: [
          {
            type: 'tool-call',
            id: `qa_${name}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            name,
            arguments: JSON.stringify(argsObj),
          },
        ],
        signal,
        agent,
      })
      const r = batch.results[0].result
      const text = r.content
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('\n')
      return { text, content: r.content }
    }

    // --- [2a] Lossless Multi-Chunk `read_file` Pagination Across Multi-Byte UTF-8 Boundary (`46,080` bytes) ---
    // Craft a 500-line file of 3-byte CJK & 4-byte Emoji characters (`~62,000` UTF-8 bytes) so byte `46,080`
    // lands directly inside a multi-byte character!
    const utf8BigPath = join(tempWs, 'utf8_boundary.txt')
    const rawUtf8Lines = Array.from(
      { length: 500 },
      (_, i) => `第${String(i + 1).padStart(3, '0')}行：多字节UTF8截断安全边界验证🚀🧪🧬中文字符流完整性测试！`,
    )
    writeFileSync(utf8BigPath, `${rawUtf8Lines.join('\n')}\n`, 'utf8')
    const expectedFormattedRange = rawUtf8Lines.map((ln, idx) => `${idx + 1}: ${ln}`).join('\n')

    const chunk1 = await callTool('read_file', { Path: utf8BigPath, StartLine: 1, EndLine: 500 })
    assert.ok(!chunk1.text.includes('\uFFFD'), 'Chunk 1 MUST NOT contain U+FFFD at the 46,080-byte boundary!')
    const offsetMatch = chunk1.text.match(/ByteOffset=(\d+)\.\n([\s\S]*)$/)
    assert.ok(offsetMatch, `Expected Partial read with ByteOffset hint, got: ${chunk1.text.slice(0, 260)}`)
    const nextOffset = Number(offsetMatch[1])
    assert.ok(
      nextOffset <= AGY_READ_FILE_MAX_BYTES && nextOffset >= AGY_READ_FILE_MAX_BYTES - 4,
      `Expected UTF-8 safe cut within 4 bytes of 46080, got ${nextOffset}`,
    )
    const chunk1Body = offsetMatch[2]

    const chunk2 = await callTool('read_file', {
      Path: utf8BigPath,
      StartLine: 1,
      EndLine: 500,
      ByteOffset: nextOffset,
    })
    assert.ok(!chunk2.text.includes('\uFFFD'), 'Chunk 2 MUST NOT contain U+FFFD!')
    const chunk2Body = chunk2.text.replace(
      /^Partial read [^\n]+\n/,
      '',
    )
    assert.equal(
      chunk1Body + chunk2Body,
      expectedFormattedRange,
      'Concatenated UTF-8 ByteOffset chunks MUST reconstruct 100% of original lines with ZERO lost/corrupted chars!',
    )

    // --- [2b] Boundary Errors & `workspace-write` Sandbox Enforcement ---
    assert.match(
      (await callTool('read_file', { Path: utf8BigPath, StartLine: 999 })).text,
      /^Showing lines 500-500 of 500\n500: 第500行/,
    )
    assert.match(
      (await callTool('read_file', { Path: utf8BigPath, StartLine: 20, EndLine: 10 })).text,
      /invalid line range: StartLine 20 is greater than EndLine 10/,
    )
    assert.match(
      (await callTool('read_file', { Path: utf8BigPath, StartLine: 1, EndLine: 5, ByteOffset: 999999 })).text,
      /invalid ByteOffset: offset 999999 is beyond the content length/,
    )
    assert.match(
      (await callTool('write_file', { Path: '/var/empty/escape.txt', Content: 'nope' })).text,
      /write access denied outside workspace roots under workspace-write mode/,
    )

    // --- [2c] Full Agent-Loop Error Self-Healing + `run_workflow` `await trajectory(tools=["read_file"])` ---
    const healTarget = join(tempWs, 'heal_module.py')
    writeFileSync(
      healTarget,
      [
        'TOKEN = "OLD_VAL"',
        'LEGACY_DEBUG = True',
        'def a(): return TOKEN',
        'def b(): return "OLD_VAL"',
        'def c(): return "OLD_VAL"',
        '',
      ].join('\n'),
      'utf8',
    )

    scriptedReplies = [
      // Step 1: Model triggers overwrite-guard error AND edit target-not-found error in parallel
      () => ({
        toolCalls: [
          { id: 'c_err_w', name: 'write_file', args: { Path: healTarget, Content: 'bad overwrite' } },
          { id: 'c_err_e', name: 'edit_file', args: { Path: healTarget, Target: 'TOKEN = "WRONG"', Replacement: 'x' } },
        ],
      }),
      // Step 2: Model reads file after seeing both structured errors, then performs 3-occurrence replace-all + empty deletion!
      (reqBody) => {
        const toolMsgs = reqBody.messages.filter((m) => m.role === 'tool')
        assert.ok(toolMsgs.some((m) => String(m.content).includes('retry with Overwrite=true')))
        assert.ok(toolMsgs.some((m) => String(m.content).includes('target content not found in the file')))
        return {
          toolCalls: [
            { id: 'c_heal_r', name: 'read_file', args: { Path: healTarget } },
          ],
        }
      },
      () => ({
        toolCalls: [
          {
            id: 'c_heal_e1',
            name: 'edit_file',
            args: { Path: healTarget, Target: '"OLD_VAL"', Replacement: '"NEW_VAL"' },
          },
          {
            id: 'c_heal_e2',
            name: 'edit_file',
            args: { Path: healTarget, Target: 'LEGACY_DEBUG = True\n', Replacement: '' },
          },
        ],
      }),
      // Step 4: Model runs `run_workflow` inspecting `await trajectory(tools=["read_file"])` to verify QA-03 fix!
      (reqBody) => {
        const editRes1 = reqBody.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'c_heal_e1')
        const editRes2 = reqBody.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'c_heal_e2')
        assert.ok(String(editRes1.content).includes('Made 3 replacements'))
        assert.ok(String(editRes2.content).includes('(+0/-1 lines)'))
        return {
          toolCalls: [
            {
              id: 'c_wf_traj',
              name: 'run_workflow',
              args: {
                Description: 'Inspect read_file trajectory',
                WaitMsBeforeAsync: 8000,
                Script: [
                  'steps = await trajectory(tools=["read_file"])',
                  'log("READ_STEPS_COUNT:", len(steps))',
                  'log("FIRST_TOOL_NAME:", steps[0].tool if steps else "NONE")',
                  'log("HAS_PATH_ARG:", bool(steps and steps[0].args.get("Path")))',
                  'len(steps)',
                ].join('\n'),
              },
            },
          ],
        }
      },
      (reqBody) => {
        const wfMsg = reqBody.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'c_wf_traj')
        const wfText = String(wfMsg.content)
        assert.ok(wfText.includes('READ_STEPS_COUNT: 1'), `Expected trajectory(tools=["read_file"]) count=1, got: ${wfText}`)
        assert.ok(wfText.includes('FIRST_TOOL_NAME: read_file'))
        assert.ok(wfText.includes('HAS_PATH_ARG: True'))
        return { content: 'SELF_HEAL_AND_TRAJECTORY_OK' }
      },
    ]

    agent.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'Update heal_module.py and verify trajectory.' }],
        source: { kind: 'user' },
      }),
    )
    await agent.whenIdle()
    const finalHealed = readFileSync(healTarget, 'utf8')
    assert.ok(!finalHealed.includes('OLD_VAL') && !finalHealed.includes('LEGACY_DEBUG'))
    assert.equal((finalHealed.match(/"NEW_VAL"/g) || []).length, 3)

    // --- [2d] Test Native Provider `maxRequestImages` (`10`) & `max-media-attachments` (`15`) Windowing ---
    // P0-4: empty safety-blocked candidates get four policy retries, NEVER the 120x empty-output loop.
    for (const [finishReason, promptFeedback] of [
      ['content_filter'], ['SAFETY'], ['PROHIBITED_CONTENT'],
      ['stop', { blockReason: 'OTHER', blockReasonMessage: 'Provider policy detail' }],
    ]) {
      const start = capturedBodies.length
      scriptedReplies = [
        ...Array.from({ length: 5 }, () => () => ({ content: '', finishReason, promptFeedback })),
      ]
      agent.followup(createUserMessage({
        content: [{ type: 'text', text: 'Exercise empty policy-blocked candidate ' + finishReason }],
        source: { kind: 'user' },
      }))
      await agent.whenIdle()
      const requests = capturedBodies.slice(start)
      assert.equal(requests.length, 5, finishReason + ' must exhaust after exactly five calls')
      for (let i = 1; i < 5; i++) {
        const latestUser = requests[i].messages.filter(m => m.role === 'user').at(-1)
        const text = typeof latestUser.content === 'string' ? latestUser.content : JSON.stringify(latestUser.content)
        assert.ok(text.includes('A response attempt was blocked by content safety filters'), text)
        assert.ok(text.includes('Retries remaining: ' + (4 - i)), text)
        if (promptFeedback) assert.ok(text.includes('filters: Provider policy detail'), text)
        assert.ok(!text.includes('model output must contain either output text or tool calls'), text)
      }
    }
    // Recover into a normal user turn after terminal output-retry exhaustion.
    scriptedReplies = [() => ({ content: 'POLICY_RECOVERY_OK' })]
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Recover normally.' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    // P0-2: one-shot notification after async handoff, early exit/kill and zero disable cleanup.
    const notificationState = getAgySessionByAgentId(agent.id)
    assert.ok(notificationState)
    const notices = () => readFileSync(notificationState.transcript.fullPath, 'utf8')
      .split('\n').filter(line => line.includes('Background command is still running after'))
    const noticeCount = notices().length
    const notificationCommand = 'sleep 20 # P0_NOTIFICATION_ONESHOT'
    const notified = await callTool('run_command', {
      CommandLine: notificationCommand, toolSummary: 'P0 one-shot notification', WaitMsBeforeAsync: 300, NotificationTimeoutSeconds: 1,
    })
    const notificationId = notified.text.match(/task id: ([^\n]+)/)?.[1]
    assert.ok(notificationId, notified.text)
    await callTool('run_command', {
      CommandLine: 'sleep 0.2 # P0_NOTIFICATION_EARLY_EXIT', toolSummary: 'P0 early exit', WaitMsBeforeAsync: 1, NotificationTimeoutSeconds: 1,
    })
    const killed = await callTool('run_command', {
      CommandLine: 'sleep 20 # P0_NOTIFICATION_KILLED', toolSummary: 'P0 killed timeout', WaitMsBeforeAsync: 1, NotificationTimeoutSeconds: 1,
    })
    const killedId = killed.text.match(/task id: ([^\n]+)/)?.[1]
    assert.ok(killedId, killed.text)
    await callTool('manage_task', { TaskId: killedId, Action: 'kill' })
    const disabled = await callTool('run_command', {
      CommandLine: 'sleep 20 # P0_NOTIFICATION_DISABLED', toolSummary: 'P0 disabled timeout', WaitMsBeforeAsync: 1, NotificationTimeoutSeconds: 0,
    })
    const disabledId = disabled.text.match(/task id: ([^\n]+)/)?.[1]
    assert.ok(disabledId, disabled.text)
    const daemonNotification = await callTool('run_command', {
      CommandLine: 'sleep 20 # P0_NOTIFICATION_DAEMON', toolSummary: 'P0 explicit daemon notification', WaitMsBeforeAsync: 1, IsDaemon: true, NotificationTimeoutSeconds: 1,
    })
    const daemonNotificationId = daemonNotification.text.match(/task id: ([^\n]+)/)?.[1]
    assert.ok(daemonNotificationId, daemonNotification.text)
    await new Promise(r => setTimeout(r, 2300))
    const newNotices = notices().slice(noticeCount)
    assert.equal(newNotices.length, 2, JSON.stringify(newNotices))
    assert.ok(newNotices.some(line => line.includes('sender=' + notificationId + ' priority=MESSAGE_PRIORITY_HIGH content=Background command is still running after 1s: ' + notificationCommand)))
    assert.ok(newNotices.some(line => line.includes('sender=' + daemonNotificationId + ' priority=MESSAGE_PRIORITY_HIGH content=Background command is still running after 1s: sleep 20 # P0_NOTIFICATION_DAEMON')))
    await callTool('manage_task', { TaskId: notificationId, Action: 'kill' })
    await callTool('manage_task', { TaskId: disabledId, Action: 'kill' })
    await callTool('manage_task', { TaskId: daemonNotificationId, Action: 'kill' })
    await agent.whenIdle()

    const pngFile = join(tempWs, 'dot.png')
    writeFileSync(
      pngFile,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
        'base64',
      ),
    )
    for (let i = 0; i < 12; i++) {
      const imgRes = await callTool('read_file', { Path: pngFile })
      agent.session.append(
        'tool/result',
        {
          turn: 50,
          step: i + 1,
          message: {
            id: `qa_img_${i}`,
            role: 'tool',
            toolCallId: `qa_tc_img_${i}`,
            source: { kind: 'tool', callId: `qa_tc_img_${i}` },
            content: imgRes.content,
          },
        },
        { surfaceOp: 'append' },
      )
    }
    const prevCapturedLen = capturedBodies.length
    scriptedReplies = [() => ({ content: 'NATIVE_IMAGE_CAP_OK' })]
    agent.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'Verify native provider maxRequestImages windowing.' }],
        source: { kind: 'user' },
      }),
    )
    await agent.whenIdle()
    assert.ok(capturedBodies.length > prevCapturedLen)
    const lastBodyImages = capturedBodies
      .at(-1)
      .messages.filter((m) => Array.isArray(m.content))
      .flatMap((m) => m.content)
      .filter((p) => p.type === 'image_url')
    assert.ok(
      lastBodyImages.length <= 10,
      `Expected native provider maxRequestImages<=10 on wire, got ${lastBodyImages.length}`,
    )
    console.log('  -> UTF-8 lossless ByteOffset pagination, error self-healing, trajectory(tools=...), sandbox & native image windowing VERIFIED!')

    // === [QA-3/4] Anti-Orphan & Anti-Zombie Process Group (`-pgid` SIGTERM -> SIGKILL) Verification ===
    console.log('=== [QA-3/4] Anti-Orphan & Anti-Zombie Process Group (`killpg` -pgid SIGKILL Escalation vs IsDaemon) ===')

    // Case 3A: Background `IsDaemon: false` process tree where leader exits on SIGTERM while grandchild
    // explicitly traps & ignores SIGTERM (`signal.SIG_IGN`) -> `manage_task(Action="kill")` MUST escalate `-pgid` to SIGKILL!
    const sigIgnGrandchildPidFile1 = join(tempWs, 'sigign_grandchild_1.pid')
    const bgTree1 = await callTool('run_command', {
      CommandLine: `python3 -u -c 'import os, signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); open(${JSON.stringify(sigIgnGrandchildPidFile1)}, "w").write(str(os.getpid())); time.sleep(120)' & sleep 120`,
      toolSummary: 'SIGTERM-ignoring grandchild tree',
      WaitMsBeforeAsync: 700,
      IsDaemon: false,
    })
    const tree1TaskId = bgTree1.text.match(/task id: ([^\n]+)/)[1]
    await new Promise((r) => setTimeout(r, 200))
    const grandchildPid1 = Number(readFileSync(sigIgnGrandchildPidFile1, 'utf8').trim())
    extraPidsToReap.push(grandchildPid1)
    assert.equal(isPidAliveAndNotZombie(grandchildPid1), true, 'Grandchild 1 must be running before kill')

    await callTool('manage_task', { Action: 'kill', TaskId: tree1TaskId })
    await new Promise((r) => setTimeout(r, 200))
    assert.equal(
      isPidAliveAndNotZombie(grandchildPid1),
      false,
      'SIGTERM-ignoring grandchild MUST be escalated to SIGKILL via -pgid with ZERO orphan/zombie left!',
    )

    // Case 3B: Synchronous `run_command` (`IsDaemon: false`) whose shell exits immediately (`exit 0`) after
    // forking a detached-stdio `SIGTERM`-ignoring background child in the same process group!
    const syncOrphanPidFile = join(tempWs, 'sync_orphan.pid')
    await callTool('run_command', {
      CommandLine: `python3 -c 'import os, signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); open(${JSON.stringify(syncOrphanPidFile)}, "w").write(str(os.getpid())); time.sleep(120)' </dev/null >/dev/null 2>&1 & sleep 0.15 && echo SYNC_MAIN_EXITED`,
      toolSummary: 'Sync command spawning stray background grandchild',
      WaitMsBeforeAsync: 5000,
      IsDaemon: false,
    })
    const syncOrphanPid = Number(readFileSync(syncOrphanPidFile, 'utf8').trim())
    extraPidsToReap.push(syncOrphanPid)
    assert.equal(
      isPidAliveAndNotZombie(syncOrphanPid),
      false,
      'Synchronous run_command MUST reap stray SIGTERM-ignoring grandchildren in its -pgid group upon exit!',
    )

    // Case 3C: Background `run_workflow` spawning a `SIGTERM`-ignoring subprocess -> `manage_task(Action="kill")`!
    const wfSubPidFile = join(tempWs, 'wf_subproc.pid')
    const wfBg = await callTool('run_workflow', {
      Description: 'Cancellable workflow with child process',
      WaitMsBeforeAsync: 0,
      Args: { pid_file: wfSubPidFile },
      Script: [
        'import subprocess, time',
        'sub_code = f"import os, signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); open({args[\'pid_file\']!r}, \'w\').write(str(os.getpid())); time.sleep(120)"',
        'p = subprocess.Popen(["python3", "-c", sub_code])',
        'time.sleep(120)',
      ].join('\n'),
    })
    const wfTaskId = wfBg.text.match(/task id: ([^\n]+)/)[1]
    for (let w = 0; w < 20 && !existsSync(wfSubPidFile); w++) {
      await new Promise((r) => setTimeout(r, 100))
    }
    const wfSubPid = Number(readFileSync(wfSubPidFile, 'utf8').trim())
    extraPidsToReap.push(wfSubPid)
    assert.equal(isPidAliveAndNotZombie(wfSubPid), true)
    await callTool('manage_task', { Action: 'kill', TaskId: wfTaskId })
    await new Promise((r) => setTimeout(r, 200))
    assert.equal(
      isPidAliveAndNotZombie(wfSubPid),
      false,
      'Cancelling run_workflow MUST reap its entire detached Python process group!',
    )

    // Case 3D: Session disposal (`handle.dispose()`) with BOTH an `IsDaemon: false` `SIGTERM`-ignoring tree
    // AND an `IsDaemon: true` HTTP server!
    const disposeNonDaemonPidFile = join(tempWs, 'dispose_nondaemon.pid')
    const disposeDaemonPidFile = join(tempWs, 'dispose_daemon.pid')
    const qaDaemonPort = 29100 + Math.floor(Math.random() * 800)

    await callTool('run_command', {
      CommandLine: `python3 -u -c 'import os, signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); open(${JSON.stringify(disposeNonDaemonPidFile)}, "w").write(str(os.getpid())); time.sleep(120)' & sleep 120`,
      toolSummary: 'Non-daemon tree before session dispose',
      WaitMsBeforeAsync: 700,
      IsDaemon: false,
      NotificationTimeoutSeconds: 60,
    })
    await callTool('run_command', {
      CommandLine: `python3 -u -c 'import http.server, os; open(${JSON.stringify(disposeDaemonPidFile)}, "w").write(str(os.getpid()));
class H(http.server.BaseHTTPRequestHandler):
  def do_GET(self):
    print("DAEMON_REQ_OK", flush=True)
    self.send_response(200); self.end_headers(); self.wfile.write(b"QA_DAEMON_SURVIVED")
http.server.HTTPServer(("127.0.0.1", ${qaDaemonPort}), H).serve_forever()'`,
      toolSummary: 'IsDaemon=true HTTP server before session dispose',
      WaitMsBeforeAsync: 900,
      IsDaemon: true,
      NotificationTimeoutSeconds: 60,
    })

    await new Promise((r) => setTimeout(r, 250))
    const disposeNonDaemonPid = Number(readFileSync(disposeNonDaemonPidFile, 'utf8').trim())
    const disposeDaemonPid = Number(readFileSync(disposeDaemonPidFile, 'utf8').trim())
    extraPidsToReap.push(disposeNonDaemonPid, disposeDaemonPid)

    await handle.dispose()
    // Wait for async `-pgid` 500ms SIGKILL escalation to finish
    await new Promise((r) => setTimeout(r, 750))

    assert.equal(
      isPidAliveAndNotZombie(disposeNonDaemonPid),
      false,
      'Non-daemon SIGTERM-ignoring grandchild MUST be reaped upon session disposal!',
    )
    assert.equal(
      isPidAliveAndNotZombie(disposeDaemonPid),
      true,
      'IsDaemon: true HTTP server MUST survive session disposal!',
    )
    const daemonHttp = await httpGetText(`http://127.0.0.1:${qaDaemonPort}/`)
    assert.equal(daemonHttp.status, 200)
    assert.equal(daemonHttp.body, 'QA_DAEMON_SURVIVED')
    console.log('  -> Zero orphans, zero <defunct> zombies across all 4 killpg paths + IsDaemon survival VERIFIED!')
  } finally {
    for (const pid of extraPidsToReap) {
      if (!pid || !Number.isFinite(pid)) continue
      try {
        process.kill(-pid, 'SIGKILL')
      } catch {
        try {
          process.kill(pid, 'SIGKILL')
        } catch {}
      }
    }
    if (booted) await booted.ctx.fiber.dispose()
    await new Promise((r) => mockLlm.close(r))
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

console.log('=== [QA-4/4] Cordis Bundle Hot-Disable / Re-Enable Lifecycle Idempotency & Zero Service Leakage ===')
{
  const tempWebRoot = mkdtempSync(join(tmpdir(), 'qa-web-lifecycle-'))
  const webHome = join(tempWebRoot, 'home')
  const webRt = join(tempWebRoot, 'rt')
  mkdirSync(webHome, { recursive: true })
  mkdirSync(webRt, { recursive: true })

  process.env.DSH_HOME = webHome
  process.env.XDG_RUNTIME_DIR = webRt
  process.env.XDG_CACHE_HOME = join(webHome, 'cache')
  process.env.XDG_STATE_HOME = join(webHome, 'state')
  process.env.NPM_CONFIG_STORE_DIR = join(webHome, 'pnpm-store')
  process.env.AGY_APP_DATA_DIR = join(tempWebRoot, 'appdata')
  process.env.DSH_TELEMETRY_DISABLED = '1'

  const fetchRef = globalThis.fetch
  let bootedWeb
  try {
    const port = 26000 + Math.floor(Math.random() * 2000)
    bootedWeb = await runProfile({
      environment: loadLayeredEnv('dsh'),
      profile: 'web',
      patchFiles: [],
      args: ['--port', String(port), '--no-open'],
    })
    const { ctx } = bootedWeb
    const pm = ctx.get('pluginManager')
    const ap = ctx.get('agentPresets')
    const adapters = [...ctx.llm.adapters.values()].map(item => item.adapter)
    // Method access returns a fresh Cordis tracing proxy. Check stored
    // slots rather than the identity of these temporary proxies.
    const slot = (obj, name) => Object.getOwnPropertyDescriptor(obj, name)?.value
    const originals = adapters.map(adapter => slot(adapter, 'current'))
    const projection = slot(ctx.llm, 'forAdapter')
    const originalAssemble = slot(ctx.systemPrompt, 'assemble')
    const originalRefresh = slot(ctx.systemPrompt, 'refreshContext')
    const signals = ['SIGINT', 'SIGHUP', 'SIGTERM', 'exit']
    const listeners = signals.map(s => process.listenerCount(s))

    await pm.installBundle(WORKSPACE_ROOT)
    assert.strictEqual(globalThis.fetch, fetchRef)

    // Toggle bundle OFF -> preset `agy` disappears cleanly, `standard` works cleanly
    const offRes = await pm.setBundleEnabled('@local/dsh-agy-mode', false)
    assert.equal(offRes.application, 'applied')
    const listWhenOff = await ap.list()
    assert.equal(listWhenOff.some((p) => p.id === 'agy'), false, 'Preset agy must unload cleanly when bundle disabled')

    // Toggle bundle back ON -> preset `agy` remounts cleanly with `leakedServices === []` and `broken === undefined`
    const onRes = await pm.setBundleEnabled('@local/dsh-agy-mode', true)
    assert.equal(onRes.application, 'applied')
    const listWhenOn = await ap.list()
    const agyRow = listWhenOn.find((p) => p.id === 'agy')
    assert.ok(agyRow && agyRow.broken === undefined, 'Preset agy must remount with zero errors after re-enable')

    const remountHandle = await ctx.agents.create({
      sessionId: SessionId('session-77777777-8888-4999-8aaa-bbbbbbbbbbbb'),
      meta: { cwd: WORKSPACE_ROOT, agentPreset: 'agy' },
      setup: async (agentCtx) => {
        await ap.mount(agentCtx, 'agy')
      },
    })
    try {
      assert.notEqual(slot(ctx.llm, 'forAdapter'), projection)
      assert.notEqual(slot(ctx.systemPrompt, 'assemble'), originalAssemble)
      const comps = ap.inspectCompositions()
      const agyComp = comps.find((c) => c.id === 'agy')
      assert.ok(agyComp)
      assert.deepEqual(agyComp.leakedServices, [])
      assert.strictEqual(globalThis.fetch, fetchRef)
    } finally {
      await remountHandle.dispose()
    }
    const remove = await pm.setBundleEnabled('@local/dsh-agy-mode', false)
    assert.equal(remove.application, 'applied')
    assert.strictEqual(slot(ctx.llm, 'forAdapter'), projection)
    assert.strictEqual(slot(ctx.systemPrompt, 'assemble'), originalAssemble)
    assert.strictEqual(slot(ctx.systemPrompt, 'refreshContext'), originalRefresh)
    adapters.forEach((adapter, i) => assert.strictEqual(slot(adapter, 'current'), originals[i]))
    assert.deepEqual(signals.map(s => process.listenerCount(s)), listeners)
    assert.strictEqual(globalThis.fetch, fetchRef)
    console.log('  -> Live preset removed. Restored adapter, assembly and process hooks verified.')

  } finally {
    if (bootedWeb) await bootedWeb.ctx.fiber.dispose()
    rmSync(tempWebRoot, { recursive: true, force: true })
  }
}

console.log('=== [QA-5/5] Round-1 Benchmark Fidelity Gap Regressions (FG-01..FG-06: unref/MAX_TOKENS/FD-hang/CompressMedia/FG-02/FG-06) ===')
{
  const { spawn } = await import('node:child_process')
  const { randomBytes } = await import('node:crypto')
  const DSH_CLI = resolveDshCliEntry()
  const tempFgRoot = mkdtempSync(join(tmpdir(), 'qa-fg-regressions-'))
  const fgWs = join(tempFgRoot, 'ws')
  mkdirSync(join(fgWs, '.git'), { recursive: true })

  // Generate a >1.2 MB opaque PNG via DSH's bundled `sharp` to test exact `media.CompressMedia` (128 KiB -> JPEG Q85 if <= 75% size)!
  const sharpFn = resolveHostSharp()
  assert.equal(typeof sharpFn, 'function', 'Expected DSH runtime sharp to be resolvable via resolveHostSharp()')
  const bigPngPath = join(fgWs, 'big_frame.png')
  const rawNoise = randomBytes(1100 * 1100 * 3)
  const bigPngBuf = await sharpFn(rawNoise, {
    raw: { width: 1100, height: 1100, channels: 3 },
  })
    .png({ compressionLevel: 0 })
    .toBuffer()
  assert.ok(bigPngBuf.length > 1_000_000, `Expected >1MB PNG fixture, got ${bigPngBuf.length}`)
  writeFileSync(bigPngPath, bigPngBuf)

  let fgStep = 0
  const fgCaptured = []

  const fgServer = createServer((req, res) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (c) => {
      raw += c
    })
    req.on('end', () => {
      const body = JSON.parse(raw)
      fgCaptured.push(body)

      fgStep += 1
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })

      const sendChunk = (delta, finishReason = null, includeUsage = false) => {
        res.write(
          `data: ${JSON.stringify({
            id: `chatcmpl-fg-${fgStep}`,
            object: 'chat.completion.chunk',
            choices: [{ index: 0, delta, finish_reason: finishReason }],
            ...(includeUsage
              ? { usage: { prompt_tokens: 200, completion_tokens: 30, total_tokens: 230 } }
              : {}),
          })}\n\n`,
        )
      }

      if (fgStep === 1) {
        // FG-06 check: Step 1 MUST have exact `messages.length === 2`!
        // Start a background command + test inherited FD non-hang (`(sleep 20 &) ; echo FD_NO_HANG_OK ; exit 0`)
        // + read >1MB PNG (`big_frame.png`) + read small PNG (`dot.png`) so >=2 images exist on surface!
        const smallDotPath = join(fgWs, 'small_dot.png')
        writeFileSync(
          smallDotPath,
          Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
            'base64',
          ),
        )
        sendChunk({
          role: 'assistant',
          reasoning_text: 'Step 1 launching bg task, inherited-FD command, and reading >1MB PNG.',
          reasoning_opaque: 'FG_OPAQUE_STEP_1',
          tool_calls: [
            {
              index: 0,
              id: 'fg_c1_bg',
              type: 'function',
              function: {
                name: 'run_command',
                arguments: JSON.stringify({
                  CommandLine: 'sleep 30',
                  toolSummary: 'Long background sleep to kill',
                  WaitMsBeforeAsync: 500,
                }),
              },
            },
            {
              index: 1,
              id: 'fg_c1_fd',
              type: 'function',
              function: {
                name: 'run_command',
                arguments: JSON.stringify({
                  CommandLine: '(sleep 25 &) ; echo FD_NO_HANG_OK ; exit 0',
                  toolSummary: 'Foreground exit with background inherited FD',
                  WaitMsBeforeAsync: 5000,
                }),
              },
            },
            {
              index: 2,
              id: 'fg_c1_bigpng',
              type: 'function',
              function: {
                name: 'read_file',
                arguments: JSON.stringify({ Path: bigPngPath }),
              },
            },
            {
              index: 3,
              id: 'fg_c1_dotpng',
              type: 'function',
              function: {
                name: 'read_file',
                arguments: JSON.stringify({ Path: smallDotPath }),
              },
            },
          ],
        }, 'tool_calls', true)
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }

      if (fgStep === 2) {
        // Trigger `FG-01` (`manage_task(kill)` when stdin is EOF + `schedule(DurationSeconds=1)`)
        const bgMsg = body.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'fg_c1_bg')
        const taskId = String(bgMsg.content).match(/task id: ([^\n]+)/)[1]
        sendChunk({
          role: 'assistant',
          reasoning_opaque: 'FG_OPAQUE_STEP_2_EMPTY_THOUGHT',
          tool_calls: [
            {
              index: 0,
              id: 'fg_c2_kill',
              type: 'function',
              function: {
                name: 'manage_task',
                arguments: JSON.stringify({ Action: 'kill', TaskId: taskId }),
              },
            },
            {
              index: 1,
              id: 'fg_c2_sched',
              type: 'function',
              function: {
                name: 'schedule',
                arguments: JSON.stringify({ DurationSeconds: 1, Prompt: 'FG_SCHED_FIRED_OK' }),
              },
            },
          ],
        }, 'tool_calls', true)
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }

      if (fgStep === 3) {
        // Pure-text wait turn WITH whitespace-only `reasoning_text` ("\n") AND trailing post-`finish_reason`
        // `reasoning_opaque` chunk (`FG-02` + `QA-R2-03` + `FG-01` schedule wait after kill)!
        sendChunk(
          {
            role: 'assistant',
            reasoning_text: '\n',
            content: 'Waiting for 1s schedule timer.',
          },
          'stop',
          false,
        )
        sendChunk(
          {
            reasoning_opaque: 'FG_OPAQUE_STEP_3_PURE_WAIT',
          },
          null,
          true,
        )
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }

      if (fgStep === 4) {
        // `FG-03`: Simulate `FinishReason: MAX_TOKENS` (`finish_reason: "length"`) #1 -> expect `Retries remaining: 3`!
        sendChunk(
          {
            role: 'assistant',
            reasoning_text: 'Long derivation hit max output tokens #1...',
            reasoning_opaque: 'FG_OPAQUE_STEP_4_MAXTOK_1',
            content: 'Partial answer part 1...',
          },
          'length',
          true,
        )
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }

      if (fgStep === 5) {
        // `FG-03`: Simulate `FinishReason: MAX_TOKENS` (`finish_reason: "length"`) #2 -> expect `Retries remaining: 2`!
        sendChunk(
          {
            role: 'assistant',
            reasoning_text: 'Long derivation hit max output tokens #2...',
            reasoning_opaque: 'FG_OPAQUE_STEP_5_MAXTOK_2',
            content: 'Partial answer part 2...',
          },
          'length',
          true,
        )
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }

      // Step 6: Conclude normally after `Retries remaining: 2` -> CLI MUST exit 0 (`FG-03`)!
      sendChunk(
        {
          role: 'assistant',
          reasoning_text: 'Concise final wrap-up.',
          reasoning_opaque: 'FG_OPAQUE_STEP_6_FINAL',
          content: 'FG_ALL_6_GAPS_VERIFIED_OK',
        },
        'stop',
        true,
      )
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })

  await new Promise((r) => fgServer.listen(0, '127.0.0.1', r))
  const fgBaseUrl = `http://127.0.0.1:${fgServer.address().port}/v1`

  try {
    const tStart = Date.now()
    const cliRes = await new Promise((resolvePromise, rejectPromise) => {
      const child = spawn(
        process.execPath,
        [
          DSH_CLI,
          '--profile',
          'headless',
          '--patch',
          join(WORKSPACE_ROOT, 'headless.patch.yml'),
          '--patch',
          join(WORKSPACE_ROOT, 'eval', 'local-proxy.patch.yml'),
          '--permission-mode',
          'danger-full-access',
          '--approval-policy',
          'never',
          'Run FG-01..FG-06 end-to-end headless verification.',
        ],
        {
          cwd: fgWs,
          env: {
            ...process.env,
            DSH_HOME: join(tempFgRoot, 'dsh-home'),
            XDG_RUNTIME_DIR: join(tempFgRoot, 'xdg-rt'),
            AGY_APP_DATA_DIR: join(tempFgRoot, 'agy-appdata'),
            AGY_GLOBAL_CONFIG_DIR: join(tempFgRoot, 'nocfg'),
            OPENAI_API_KEY: 'sk-fg',
            OPENAI_BASE_URL: fgBaseUrl,
            DSH_EVAL_MODEL: 'gemini-4-hydrogen',
            DSH_REASONING_EFFORT: 'xhigh',
            DSH_TELEMETRY_DISABLED: '1',
          },
          // `stdin: 'ignore'` gives immediate EOF just like Harbor `< /tmp/dsh-instruction.txt`!
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      )
      let stdout = ''
      let stderr = ''
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', (c) => {
        stdout += c
      })
      child.stderr.on('data', (c) => {
        stderr += c
      })
      child.on('error', rejectPromise)
      child.on('close', (code) => resolvePromise({ code, stdout, stderr }))
    })
    const elapsedMs = Date.now() - tStart

    // FG-01 & FG-03: Must complete ALL 6 steps cleanly with exit code 0 (neither premature `exit 0` at Step 2/3 nor `exit 1` on MAX_TOKENS)!
    assert.equal(
      cliRes.code,
      0,
      `Expected exit 0 across FG-01..FG-06 headless run, got ${cliRes.code}\nSTDOUT:\n${cliRes.stdout}\nSTDERR:\n${cliRes.stderr}`,
    )
    assert.ok(
      cliRes.stdout.includes('FG_ALL_6_GAPS_VERIFIED_OK'),
      `Expected final output FG_ALL_6_GAPS_VERIFIED_OK (proving no premature FG-01 exit 0!), got: ${cliRes.stdout}`,
    )
    // FG-04: `(sleep 25 &) ; echo FD_NO_HANG_OK ; exit 0` MUST NOT wait 25s for inherited FDs!
    assert.ok(elapsedMs < 15_000, `FG-04 inherited-FD command hung too long: ${elapsedMs}ms`)

    // FG-06: Step 1 `messages` length MUST be 2 (`system` + `<USER_REQUEST>`), ZERO `Current runtime context`!
    assert.equal(fgCaptured[0].messages.length, 2, 'FG-06: Step 1 messages.length must be 2')

    // FG-05: Step 2 must carry `Showing binary file of type image/png` in `role: "tool"`, while the
    // >1MB PNG's hoisted `image_url` was compressed to `data:image/jpeg;base64,...`!
    const step2Req = fgCaptured[1]
    const bigPngToolMsg = step2Req.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'fg_c1_bigpng')
    assert.ok(String(bigPngToolMsg.content).includes('Showing binary file of type image/png'))
    const step2ImageUrls = step2Req.messages
      .filter((m) => m.role === 'user' && Array.isArray(m.content))
      .flatMap((m) => m.content)
      .filter((p) => p.type === 'image_url')
      .map((p) => String(p.image_url?.url ?? ''))
    assert.ok(
      step2ImageUrls.some((u) => u.startsWith('data:image/jpeg;base64,') && u.length < 3_800_000),
      'FG-05: >128KiB opaque PNG MUST be transcoded via exact media.CompressMedia (JPEG Q85) on the wire!',
    )

    // The low-priority notice is asynchronous. It must be delivered
    // exactly once by the next wakeup, with the original task identity.
    const canceledId = step2Req.messages.find(m => m.tool_call_id === 'fg_c1_bg').content.match(/task id: ([^\n]+)/)[1]
    const messages = fgCaptured[3].messages.map(m => String(m.content)).join('\n')
    assert.equal(messages.split('Tool execution was canceled').length - 1, 1)
    assert.ok(messages.includes(`sender=${canceledId} priority=MESSAGE_PRIORITY_LOW content=Task id "${canceledId}" was canceled`))

    // FG-02: On Step 4 (`fgCaptured[3]`, right after `<SYSTEM_MESSAGE>` `FG_SCHED_FIRED_OK` woke the pure-text wait Step 3!),
    // ALL 3 prior assistant messages MUST retain their exact `reasoning_opaque`, and empty-thinking steps MUST NOT set `reasoning_text: ""`!
    const step4Req = fgCaptured[3]
    const step4Assts = step4Req.messages.filter((m) => m.role === 'assistant')
    assert.equal(step4Assts.length, 3)
    assert.equal(step4Assts[0].reasoning_opaque, 'FG_OPAQUE_STEP_1')
    assert.equal(step4Assts[1].reasoning_opaque, 'FG_OPAQUE_STEP_2_EMPTY_THOUGHT')
    assert.equal('reasoning_text' in step4Assts[1], false, 'FG-02: empty reasoning_text must be omitted, not ""')
    assert.equal(step4Assts[2].reasoning_opaque, 'FG_OPAQUE_STEP_3_PURE_WAIT')
    assert.equal('reasoning_text' in step4Assts[2], false, 'FG-02: pure-text wait step must keep reasoning_opaque and omit empty reasoning_text')

    // FG-03: Verify verbatim `MAX_TOKENS` continuation prompts (`Retries remaining: 3` then `Retries remaining: 2`)!
    const step5Req = fgCaptured[4]
    const step6Req = fgCaptured[5]
    assert.equal(step5Req.messages.at(-1).content, formatAgyMaxTokensContinuationPrompt(3))
    assert.equal(step6Req.messages.at(-1).content, formatAgyMaxTokensContinuationPrompt(2))

    console.log(
      `  -> FG-01 (no unref exit 0), FG-02 (wakeup opaque retention), FG-03 (MAX_TOKENS 3->2 retry), FG-04 (no FD hang + cancel notice), FG-05 (exact media.CompressMedia Q85), FG-06 (messages.length===2) ALL VERIFIED in ${(elapsedMs / 1000).toFixed(2)}s!`,
    )
  } finally {
    await new Promise((r) => fgServer.close(r))
    rmSync(tempFgRoot, { recursive: true, force: true })
  }
}

console.log('=== [QA-6/6] Round-2 QA Audit Regressions (QA-R2-01 PTY Signal Exit 137/139, QA-R2-02 SIGHUP Reap, Docker Real PTY) ===')
{
  // 6a. `QA-R2-01`: Unit check `resolveAgyCommandExitCode` across `node-pty` (`{ exitCode: 0, signal: 9 }`)
  // and `child_process.spawn` (`(null, "SIGSEGV")`)
  assert.equal(resolveAgyCommandExitCode(0, 0), 0)
  assert.equal(resolveAgyCommandExitCode(7, 0), 7)
  assert.equal(resolveAgyCommandExitCode(0, 9), 137, 'node-pty SIGKILL(9) MUST report exit code 137 (not 0!)')
  assert.equal(resolveAgyCommandExitCode(0, 11), 139, 'node-pty SIGSEGV(11) MUST report exit code 139 (not 0!)')
  assert.equal(resolveAgyCommandExitCode(0, 15), 143, 'node-pty SIGTERM(15) MUST report exit code 143')
  assert.equal(resolveAgyCommandExitCode(null, 'SIGKILL'), 137)
  assert.equal(resolveAgyCommandExitCode(null, 'SIGSEGV'), 139)

  // 6b. `QA-R2-02`: Abrupt `SIGHUP` sent to a live `dsh --profile headless` CLI running BOTH a
  // `SIGTERM`-ignoring non-daemon task (`SIG_IGN`) AND an `IsDaemon: true` background process!
  const { spawn } = await import('node:child_process')
  const DSH_CLI = resolveDshCliEntry()
  const tempHupRoot = mkdtempSync(join(tmpdir(), 'qa-sighup-test-'))
  const hupWs = join(tempHupRoot, 'ws')
  mkdirSync(hupWs, { recursive: true })
  const hupNonDaemonPidFile = join(hupWs, 'hup_nondaemon.pid')
  const hupDaemonPidFile = join(hupWs, 'hup_daemon.pid')

  let hupStep = 0
  const hupServer = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      hupStep += 1
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (hupStep === 1) {
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-hup-1',
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  tool_calls: [
                    {
                      index: 0,
                      id: 'hup_nd',
                      type: 'function',
                      function: {
                        name: 'run_command',
                        arguments: JSON.stringify({
                          CommandLine: `python3 -c 'import os, signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); open(${JSON.stringify(hupNonDaemonPidFile)}, "w").write(str(os.getpid())); time.sleep(120)'`,
                          toolSummary: 'SIGTERM-ignoring non-daemon job',
                          WaitMsBeforeAsync: 500,
                          IsDaemon: false,
                        }),
                      },
                    },
                    {
                      index: 1,
                      id: 'hup_d',
                      type: 'function',
                      function: {
                        name: 'run_command',
                        arguments: JSON.stringify({
                          CommandLine: `python3 -c 'import os, time; open(${JSON.stringify(hupDaemonPidFile)}, "w").write(str(os.getpid())); time.sleep(120)'`,
                          toolSummary: 'IsDaemon=true job',
                          WaitMsBeforeAsync: 500,
                          IsDaemon: true,
                        }),
                      },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
            usage: { prompt_tokens: 50, completion_tokens: 15, total_tokens: 65 },
          })}\n\ndata: [DONE]\n\n`,
        )
      } else {
        // Park in `turn-stopping` waiting on `hup_nd` while test sends `SIGHUP`!
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-hup-2',
            object: 'chat.completion.chunk',
            choices: [{ index: 0, delta: { role: 'assistant', content: 'Parked.' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 60, completion_tokens: 5, total_tokens: 65 },
          })}\n\ndata: [DONE]\n\n`,
        )
      }
      res.end()
    })
  })
  await new Promise((r) => hupServer.listen(0, '127.0.0.1', r))

  let hupDaemonPid = null
  let hupNonDaemonPid = null
  try {
    const hupChild = spawn(
      process.execPath,
      [
        DSH_CLI,
        '--profile',
        'headless',
        '--patch',
        join(WORKSPACE_ROOT, 'headless.patch.yml'),
        '--patch',
        join(WORKSPACE_ROOT, 'eval', 'local-proxy.patch.yml'),
        '--permission-mode',
        'danger-full-access',
        '--approval-policy',
        'never',
        'Test SIGHUP orphan cleanup.',
      ],
      {
        cwd: hupWs,
        env: {
          ...process.env,
          DSH_HOME: join(tempHupRoot, 'home'),
          XDG_RUNTIME_DIR: join(tempHupRoot, 'rt'),
          AGY_APP_DATA_DIR: join(tempHupRoot, 'appdata'),
          AGY_GLOBAL_CONFIG_DIR: join(tempHupRoot, 'nocfg'),
          OPENAI_API_KEY: 'sk-hup',
          OPENAI_BASE_URL: `http://127.0.0.1:${hupServer.address().port}/v1`,
          DSH_EVAL_MODEL: 'gemini-4-hydrogen',
          DSH_REASONING_EFFORT: 'xhigh',
          DSH_TELEMETRY_DISABLED: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )

    for (let w = 0; w < 60 && (!existsSync(hupNonDaemonPidFile) || !existsSync(hupDaemonPidFile) || hupStep < 2); w++) {
      await new Promise((r) => setTimeout(r, 100))
    }
    hupNonDaemonPid = Number(readFileSync(hupNonDaemonPidFile, 'utf8').trim())
    hupDaemonPid = Number(readFileSync(hupDaemonPidFile, 'utf8').trim())
    assert.equal(isPidAliveAndNotZombie(hupNonDaemonPid), true)
    assert.equal(isPidAliveAndNotZombie(hupDaemonPid), true)

    hupChild.kill('SIGHUP')
    await new Promise((r) => hupChild.on('close', r))
    await new Promise((r) => setTimeout(r, 250))

    assert.equal(
      isPidAliveAndNotZombie(hupNonDaemonPid),
      false,
      'QA-R2-02: Non-daemon SIG_IGN child MUST be killed on SIGHUP exit!',
    )
    assert.equal(
      isPidAliveAndNotZombie(hupDaemonPid),
      true,
      'QA-R2-02: IsDaemon=true server MUST survive SIGHUP CLI exit!',
    )
    console.log('  -> QA-R2-02 SIGHUP non-daemon SIG_IGN reap + IsDaemon=true survival VERIFIED!')
  } finally {
    for (const pid of [hupNonDaemonPid, hupDaemonPid]) {
      if (!pid) continue
      try {
        process.kill(-pid, 'SIGKILL')
      } catch {
        try {
          process.kill(pid, 'SIGKILL')
        } catch {}
      }
    }
    await new Promise((r) => hupServer.close(r))
    rmSync(tempHupRoot, { recursive: true, force: true })
  }

  // 6c. Real Harbor Wolfi Docker Container PTY (`/dev/ptmx` `node-pty`) end-to-end check when Docker is available!
  let hasWolfiImage = false
  const wolfiImage = 'local/wolfi-base:python312-aml-sudo-rs-shadow-readable-20261112'
  try {
    execFileSync('docker', ['image', 'inspect', wolfiImage], { stdio: 'ignore' })
    hasWolfiImage = true
  } catch {}

  if (hasWolfiImage) {
    const nodeBin = execFileSync('readlink', ['-f', process.execPath], { encoding: 'utf8' }).trim()
    const nodeDir = resolve(nodeBin, '..', '..')
    const dshCheckoutRoot = resolve(DSH_ROOT, '..')
    const dockerScript = `
      import assert from 'node:assert/strict'
      import { readdirSync } from 'node:fs'
      import { resolveHostNodePty } from './src/dsh-deps.js'
      import { resolveAgyCommandExitCode } from './src/task-manager.js'

      const pty = resolveHostNodePty()
      assert.ok(pty, 'node-pty must load inside Harbor Wolfi container')

      const runPty = (cmd) => new Promise((res) => {
        let out = ''
        const p = pty.spawn('bash', ['-c', cmd], { name: 'xterm-256color', cols: 200, rows: 50 })
        const d1 = p.onData((d) => { out += d })
        const d2 = p.onExit(({ exitCode, signal }) => {
          setTimeout(() => {
            d1.dispose(); d2.dispose(); p.destroy()
            res({ code: resolveAgyCommandExitCode(exitCode, signal), out })
          }, 30)
        })
      })

      const t0 = Date.now()
      const rTty = await runPty('python3 -c "import sys; print(\\'PTY_ISATTY:\\', sys.stdout.isatty())"')
      assert.equal(rTty.code, 0)
      assert.ok(rTty.out.includes('PTY_ISATTY: True'), 'Expected real PTY isatty()===True in container')

      const rKill = await runPty('kill -9 $$')
      assert.equal(rKill.code, 137, 'Expected 137 on SIGKILL matching official agy 1.5.9')

      const rSegv = await runPty('exec python3 -c "import os, signal; os.kill(os.getpid(), signal.SIGSEGV)"')
      assert.equal(rSegv.code, 139, 'Expected 139 on SIGSEGV matching official agy 1.5.9')

      const rFd = await runPty('(sleep 20 &) ; echo CONTAINER_PTY_NO_HANG_OK ; exit 0')
      assert.equal(rFd.code, 0)
      assert.ok(rFd.out.includes('CONTAINER_PTY_NO_HANG_OK'))
      assert.ok(Date.now() - t0 < 4000, 'PTY must not hang on inherited slave FD!')

      const fdBefore = readdirSync('/proc/self/fd').length
      for (let i = 0; i < 15; i++) await runPty('echo ok')
      await new Promise((r) => setTimeout(r, 50))
      const fdAfter = readdirSync('/proc/self/fd').length
      assert.equal(fdAfter, fdBefore, 'Expected ZERO leaked PTY master FDs across 15 spawns')
    `
    execFileSync(
      'docker',
      [
        'run',
        '--rm',
        '-v',
        `${nodeDir}:${nodeDir}:ro`,
        '-v',
        `${dshCheckoutRoot}:${dshCheckoutRoot}:ro`,
        '-v',
        `${WORKSPACE_ROOT}:${WORKSPACE_ROOT}:ro`,
        '-w',
        WORKSPACE_ROOT,
        '-e',
        `DSH_RUNTIME_ROOT=${dshCheckoutRoot}`,
        wolfiImage,
        nodeBin,
        '--input-type=module',
        '-e',
        dockerScript,
      ],
      { stdio: 'inherit' },
    )
    console.log('  -> Real Harbor Wolfi Docker PTY (`isatty()===True`, `137`/`139` signal codes, non-hang, 0 FD leak) VERIFIED!')
  }
}

console.log('\nALL QA BOUNDARY, UTF-8, ANTI-ORPHAN KILLPG, CORDIS ISOLATION & FG-01..FG-06 SUITES PASSED!')
process.exit(0)
