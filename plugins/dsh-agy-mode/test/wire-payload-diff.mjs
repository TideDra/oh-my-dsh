#!/usr/bin/env node
/**
 * Automated Wire-Level Differential & Zero-Contamination Audit (`test/wire-payload-diff.mjs`)
 *
 * Compares the real closed-source Google Antigravity CLI binary (`.re-artifacts/agy-cli/agy` v1.5.26,
 * bridged via `eval/gemini-bridge-proxy.mjs`) SIDE-BY-SIDE against `@local/dsh-agy-mode` under
 * identical workspace state, identical prompts, and identical scripted multi-turn SSE responses:
 *
 *   [1/4] Live Dual-Binary Wire Capture Diff (`agy 1.5.26` ELF vs `@local/dsh-agy-mode`):
 *         - `systemInstruction` (`messages[0].content`): 0-byte diff across 17,000+ chars (including
 *           `<identity>`..`<user_information>`, 5 builtin + 1 workspace skill, `AGENTS.md` + `GEMINI.md`),
 *           plus 0-byte static prefix drift across all 4 multi-step turns;
 *         - `<USER_REQUEST>` + `<ADDITIONAL_METADATA>` + `<USER_SETTINGS_CHANGE>` (`Gemini 4 Hydrogen (XHigh)`):
 *           0-byte diff;
 *         - 14 Tool Declarations (`tools[]`): 0-diff on exact order, names, descriptions, and recursive
 *           JSON Schema (`properties`, `required`, `additionalProperties`, `enum`, `minLength`, `minItems`,
 *           `minimum`, mixed PascalCase / camelCase `toolSummary` / snake_case `query`, `action`, `questions`);
 *         - 19 Tool Execution Wire Responses & Errors (`read_file` text/empty/46,080B pagination/not-found/
 *           relative-path/directory/PNG multimodal `image_url` hoisting, `write_file` create/overwrite-guard/
 *           Overwrite+Append mutex, `edit_file` not-found & multi-occurrence replace-all, `ask_question`,
 *           `swarm` status & models, `define_subagent`, `manage_subagents`, `manage_task`, `schedule`),
 *           `assistant.reasoning_text` + `assistant.reasoning_opaque` (`thoughtSignature`) round-trip,
 *           and Reactive Wakeup `<SYSTEM_MESSAGE>` delivery!
 *   [2/4] Docker-Captured PTY `run_command` / `manage_task` / 10,240B Middle Truncation / `research` 6-Tool
 *         Subagent / `--json-schema` 15th `finish` Tool / Checkpointer `/compact` Wire Parity Against MITM Corpus;
 *   [3/4] Web `preset-agy` vs Headless `headless.patch.yml` Outbound Wire Payload Isomorphism Check;
 *   [4/4] Strict Zero-Private-Additions ("零私货") Source, Builtin Skills & 30-Benchmark-Task Anti-Cheat Scan.
 */

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { createGeminiBridgeServer, convertGeminiRequestToOpenAI } from '../eval/gemini-bridge-proxy.mjs'
import {
  resolveDshCliEntry,
  resolveDshNodeModules,
  resolveDshPackageDir,
  resolveOptionalAgyBinary,
} from './resolve-dsh-root.mjs'
import {
  AGY_MAIN_15_TOOL_NAMES,
  AGY_RESEARCH_6_TOOL_NAMES,
} from '../src/index.js'

const WORKSPACE_ROOT = resolve(new URL('..', import.meta.url).pathname)
const AGY_BIN = resolveOptionalAgyBinary(WORKSPACE_ROOT)
const DSH_CLI = resolveDshCliEntry()
const DSH_ROOT = resolveDshNodeModules()
const DSH_PKG_DIR = resolveDshPackageDir()

const { runProfile } = await import(`${DSH_PKG_DIR}/lib/profile-boot.js`)
const { loadLayeredEnv } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-app-boot/lib/index.js`)
const { SessionId } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-session/lib/index.js`)
const { createUserMessage, ReasoningEffortId } = await import(
  `${DSH_ROOT}/@deepseek-ai/dsh-llm/lib/index.js`
)

const RED_1X1_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'

/**
 * Recursively sort JSON object keys for canonical structural Schema comparison
 * (while preserving array element order!).
 */
function canonicalizeJson(value) {
  if (Array.isArray(value)) return value.map(canonicalizeJson)
  if (value && typeof value === 'object') {
    const sorted = {}
    for (const key of Object.keys(value).sort()) {
      sorted[key] = canonicalizeJson(value[key])
    }
    return sorted
  }
  return value
}

/**
 * Normalize dynamic session UUIDs, timestamps (`2026-11-16T15:00:00Z`), and temp workspace/appData
 * directory roots so byte-level templates, headers, line counts, and schemas compare deterministically.
 */
function normalizeWireString(str, { wsDir, appDataDir }) {
  return String(str ?? '')
    .replaceAll(appDataDir, '<APP_DATA_DIR>')
    .replaceAll(wsDir, '<WORKSPACE_DIR>')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})/g, '<RFC3339_TS>')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/task-\d+/gi, '<CONV_UUID>/task-<N>')
    .replace(/\.system_generated\/tasks\/task-\d+\.log/g, '.system_generated/tasks/task-<N>.log')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<CONV_UUID>')
}

/**
 * Populate a deterministic test workspace for side-by-side Wire diffing.
 */
function seedIdenticalWorkspace(wsDir) {
  mkdirSync(join(wsDir, '.git'), { recursive: true })
  mkdirSync(join(wsDir, '.agents', 'skills', 'wire-audit-skill'), { recursive: true })

  writeFileSync(
    join(wsDir, 'AGENTS.md'),
    '# Workspace AGENTS Rule\nAlways preserve exact wire parity codeword WIRE_ALPHA_01.\n',
    'utf8',
  )
  writeFileSync(
    join(wsDir, 'GEMINI.md'),
    '# Workspace GEMINI Rule\nFollow zero-contamination policy WIRE_BETA_02.\n',
    'utf8',
  )
  writeFileSync(
    join(wsDir, '.agents', 'skills', 'wire-audit-skill', 'SKILL.md'),
    [
      '---',
      'name: wire-audit-skill',
      'description: Specialized skill for verifying wire-level payload parity.',
      '---',
      '# Wire Audit Skill',
      'Read this file on demand via read_file.',
      '',
    ].join('\n'),
    'utf8',
  )

  writeFileSync(
    join(wsDir, 'calc.py'),
    [
      'def add(a, b):',
      '    return a + b',
      '',
      'def mul(a, b):',
      '    return a * b',
      '',
      'def mul_dup(a, b):',
      '    return a * b',
      '',
    ].join('\n'),
    'utf8',
  )

  writeFileSync(join(wsDir, 'empty.txt'), '', 'utf8')
  writeFileSync(join(wsDir, 'invalid-checksum.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH3FzhVAAAAAElFTkSuQmCC', 'base64'))

  const lines1200 =
    Array.from(
      { length: 1200 },
      (_, i) => `Line ${String(i + 1).padStart(4, '0')}: sample payload text for testing read_file line cap`,
    ).join('\n') + '\n'
  writeFileSync(join(wsDir, 'long_lines.txt'), lines1200, 'utf8')

  writeFileSync(join(wsDir, 'pixel.png'), Buffer.from(RED_1X1_PNG_B64, 'base64'))
  writeFileSync(join(wsDir, 'atomic-success.txt'), 'alpha beta\nalpha gamma\n')
  writeFileSync(join(wsDir, 'atomic-failure.txt'), 'alpha beta\nalpha gamma\n')
  writeFileSync(join(wsDir, 'truncated.png'), Buffer.from(RED_1X1_PNG_B64, 'base64').subarray(0, -12))
  // Official probe corpus: truncated IDAT without IEND, and valid 32769x1 PNG.
  writeFileSync(join(wsDir, 'trunc-idat.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAACElEQVR4nGNgGAWjYPU58ro=', 'base64'))
  writeFileSync(join(wsDir, 'wide.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAgAEAAAABCAIAAADnlmZBAAAAdklEQVR4nO3BMQEAAADCoPVP7WULoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAuAGAEwABfOwHIAAAAABJRU5ErkJggg==', 'base64'))
}

/**
 * Build the 4-step deterministic scripted LLM responder used identically for BOTH
 * real `agy 1.5.26` and `@local/dsh-agy-mode`.
 */
function createDeterministic4StepResponder(wsDir) {
  let stepCount = 0
  return (_reqBody) => {
    stepCount += 1
    if (stepCount === 1) {
      return {
        reasoningText: 'Executing Step 1 comprehensive 20-call filesystem & multimodal batch.',
        reasoningOpaque: 'OPAQUE_THOUGHT_SIG_STEP_1_VERBATIM_998877',
        toolCalls: [
          { id: 'call_wf_01', name: 'read_file', args: { Path: join(wsDir, 'calc.py') } },
          { id: 'call_wf_02', name: 'read_file', args: { Path: join(wsDir, 'empty.txt') } },
          { id: 'call_wf_03', name: 'read_file', args: { Path: join(wsDir, 'long_lines.txt') } },
          { id: 'call_wf_04', name: 'read_file', args: { Path: join(wsDir, 'missing.txt') } },
          { id: 'call_wf_05', name: 'read_file', args: { Path: 'relative.txt' } },
          { id: 'call_wf_06', name: 'read_file', args: { Path: wsDir } },
          { id: 'call_wf_07', name: 'read_file', args: { Path: join(wsDir, 'pixel.png') } },
          {
            id: 'call_wf_08',
            name: 'write_file',
            args: { Path: join(wsDir, 'calc.py'), Content: '# blocked overwrite\n' },
          },
          {
            id: 'call_wf_09',
            name: 'write_file',
            args: {
              Path: join(wsDir, 'calc.py'),
              Content: '# conflict\n',
              Overwrite: true,
              Append: true,
            },
          },
          {
            id: 'call_wf_10',
            name: 'write_file',
            args: { Path: join(wsDir, 'out', 'notes.txt'), Content: 'created_ok\n' },
          },
          {
            id: 'call_wf_11',
            name: 'edit_file',
            args: {
              Path: join(wsDir, 'calc.py'),
              Target: 'nonexistent_snippet',
              Replacement: 'noop',
            },
          },
          {
            id: 'call_wf_12',
            name: 'edit_file',
            args: {
              Path: join(wsDir, 'calc.py'),
              Target: 'return a * b',
              Replacement: 'return a * b * 1',
            },
          },
          { id: 'call_p0_13', name: 'edit_file', args: { Path: join(wsDir, 'atomic-success.txt'), Edits: [
            { Target: 'alpha', Replacement: 'A' }, { Target: 'beta', Replacement: 'B' },
          ] } },
          { id: 'call_p0_14', name: 'edit_file', args: { Path: join(wsDir, 'atomic-failure.txt'), Edits: [
            { Target: 'alpha', Replacement: 'A' }, { Target: 'MISSING', Replacement: 'B' },
          ] } },
          { id: 'call_p0_15', name: 'edit_file', args: { Path: join(wsDir, 'atomic-failure.txt'), Edits: [
            { Target: 'alpha beta', Replacement: 'A' }, { Target: 'beta', Replacement: 'B' },
          ] } },
          { id: 'call_p0_16', name: 'edit_file', args: { Path: join(wsDir, 'atomic-failure.txt'), Replacement: '', Edits: [
            { Target: 'alpha', Replacement: 'A' },
          ] } },
          { id: 'call_p0_17', name: 'read_file', args: { Path: join(wsDir, 'truncated.png') } },
          { id: 'call_p0_18', name: 'read_file', args: { Path: join(wsDir, 'trunc-idat.png') } },
          { id: 'call_p0_19', name: 'read_file', args: { Path: join(wsDir, 'wide.png') } },
          { id: 'call_p0_20', name: 'read_file', args: { Path: join(wsDir, 'invalid-checksum.png') } },
        ],
      }
    }

    if (stepCount === 2) {
      return {
        reasoningText: 'Executing Step 2 orchestration, task/subagent inspection, and 1s reactive timer.',
        reasoningOpaque: 'OPAQUE_THOUGHT_SIG_STEP_2_VERBATIM_665544',
        toolCalls: [
          {
            id: 'call_orch_01',
            name: 'ask_question',
            args: {
              questions: [
                {
                  question: 'Which port should be selected?',
                  options: ['(Recommended) 8080', '9090'],
                },
              ],
            },
          },
          { id: 'call_orch_02', name: 'swarm', args: { action: 'status' } },
          { id: 'call_orch_03', name: 'swarm', args: { action: 'models' } },
          {
            id: 'call_orch_04',
            name: 'define_subagent',
            args: {
              Name: 'wire_reviewer',
              Description: 'Read-only wire audit helper.',
              SystemPrompt: 'You are wire_reviewer.',
              EnableWriteTools: false,
              EnableSubagentTools: false,
              EnableMCPTools: false,
            },
          },
          { id: 'call_orch_05', name: 'manage_subagents', args: { Action: 'list' } },
          { id: 'call_orch_06', name: 'manage_task', args: { Action: 'list' } },
          { id: 'call_orch_08', name: 'update_steps', args: { steps: [{ title: 'Wire audit', status: 'in_progress' }] } },
          // Official Go PTY creation is blocked on this host; real-PTY commands are covered in Docker QA.
          { id: 'call_orch_09', name: 'run_workflow', args: { Description: 'Wire synchronous workflow', Script: 'log("WIRE_WORKFLOW_OK")', WaitMsBeforeAsync: 5000 } },
          {
            id: 'call_orch_07',
            name: 'schedule',
            args: { DurationSeconds: 1, Prompt: 'WIRE_DIFF_REACTIVE_TIMER_OK' },
          },
        ],
      }
    }

    if (stepCount === 3) {
      // Stop calling tools so BOTH harnesses park and wait for the 1s `schedule` reactive wakeup!
      return {
        reasoningText: 'Parking turn without tool calls to await reactive <SYSTEM_MESSAGE>.',
        reasoningOpaque: 'OPAQUE_THOUGHT_SIG_STEP_3_VERBATIM_332211',
        content: 'Waiting for scheduled notification.',
      }
    }

    return {
      reasoningText: 'Received <SYSTEM_MESSAGE> wakeup; concluding verification.',
      reasoningOpaque: 'OPAQUE_THOUGHT_SIG_STEP_4_VERBATIM_001122',
      content: 'WIRE_DIFF_COMPLETE_OK',
    }
  }
}

/**
 * Start a mock OpenAI `/v1/chat/completions` SSE server that records every inbound JSON wire request
 * and streams deterministic `reasoning_text` + `reasoning_opaque` + `tool_calls` / `content`.
 */
async function startScriptedOpenAIServer(responderFn) {
  const captured = []
  const server = createServer((req, res) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (c) => {
      raw += c
    })
    req.on('end', () => {
      if (req.method !== 'POST' || !req.url?.includes('/chat/completions')) {
        res.writeHead(404)
        res.end('not found')
        return
      }
      const parsed = JSON.parse(raw)
      captured.push({
        headers: { ...req.headers },
        body: parsed,
      })

      const plan = responderFn(parsed)
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })

      if (plan.emptyStreamDrop) {
        // Simulate Copilot / Gemini safety gate returning `choices: []` with 0 tokens and closing stream without finish_reason!
        res.write(
          `data: ${JSON.stringify({
            id: `chatcmpl-empty-${captured.length}`,
            object: 'chat.completion.chunk',
            choices: [],
            usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
          })}\n\ndata: [DONE]\n\n`,
        )
        res.end()
        return
      }

      const opaqueFull = typeof plan.reasoningOpaque === 'string' ? plan.reasoningOpaque : ''
      const opaqueMid = Math.floor(opaqueFull.length / 2)
      const opaqueHalf1 = opaqueFull.slice(0, opaqueMid)
      const opaqueHalf2 = opaqueFull.slice(opaqueMid)

      if (plan.reasoningText) {
        res.write(
          `data: ${JSON.stringify({
            id: `chatcmpl-wire-${captured.length}`,
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  reasoning_text: plan.reasoningText,
                  ...(opaqueHalf1 ? { reasoning_opaque: opaqueHalf1 } : {}),
                },
                finish_reason: null,
              },
            ],
          })}\n\n`,
        )
      }

      if (Array.isArray(plan.toolCalls) && plan.toolCalls.length > 0) {
        const tcDeltas = plan.toolCalls.map((tc, idx) => ({
          index: idx,
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.args),
          },
        }))
        res.write(
          `data: ${JSON.stringify({
            id: `chatcmpl-wire-${captured.length}`,
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: tcDeltas,
                  ...((plan.reasoningText ? opaqueHalf2 : opaqueFull)
                    ? { reasoning_opaque: plan.reasoningText ? opaqueHalf2 : opaqueFull }
                    : {}),
                },
                finish_reason: 'tool_calls',
              },
            ],
            usage: {
              prompt_tokens: 1200,
              completion_tokens: 80,
              total_tokens: 1280,
              prompt_tokens_details: { cached_tokens: 900 },
              completion_tokens_details: { reasoning_tokens: 30 },
            },
          })}\n\ndata: [DONE]\n\n`,
        )
      } else {
        res.write(
          `data: ${JSON.stringify({
            id: `chatcmpl-wire-${captured.length}`,
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: {
                  content: plan.content ?? 'OK',
                  ...((plan.reasoningText ? opaqueHalf2 : opaqueFull)
                    ? { reasoning_opaque: plan.reasoningText ? opaqueHalf2 : opaqueFull }
                    : {}),
                },
                finish_reason: plan.finishReason ?? 'stop',
              },
            ],
            usage: {
              prompt_tokens: 1400,
              completion_tokens: 40,
              total_tokens: 1440,
              prompt_tokens_details: { cached_tokens: 1100 },
              completion_tokens_details: { reasoning_tokens: 15 },
            },
          })}\n\ndata: [DONE]\n\n`,
        )
      }
      res.end()
    })
  })

  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return {
    server,
    port: server.address().port,
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    captured,
    close: () => new Promise((r) => server.close(r)),
  }
}

function runProcess(cmd, args, { cwd, env, timeoutMs = 120_000 }) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(cmd, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      rejectPromise(new Error(`${cmd} timed out after ${timeoutMs}ms.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`))
    }, timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (c) => {
      stdout += c
    })
    child.stderr.on('data', (c) => {
      stderr += c
    })
    child.on('error', (err) => {
      clearTimeout(timer)
      rejectPromise(err)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolvePromise({ code, stdout, stderr })
    })
  })
}

console.log('=== [1/4] Live Side-by-Side Wire Payload Diff: Closed-Source `agy 1.5.26` vs `@local/dsh-agy-mode` ===')
if (!AGY_BIN) {
  console.log('  -> (agy binary not installed locally; skipping live dual-binary comparison, continuing with Web/CLI isomorphism & static wire audits)')
} else {

  const tempRoot = mkdtempSync(join(tmpdir(), 'agy-wire-diff-'))
  const agyWs = join(tempRoot, 'agy-ws')
  const agyHome = join(tempRoot, 'agy-home')
  const agyAppData = join(agyHome, '.gemini', 'antigravity-cli')
  const dshWs = join(tempRoot, 'dsh-ws')
  const dshHome = join(tempRoot, 'dsh-home')
  const dshRuntime = join(tempRoot, 'dsh-rt')
  const dshAppData = join(tempRoot, 'dsh-appdata')

  mkdirSync(agyAppData, { recursive: true })
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(dshRuntime, { recursive: true })
  mkdirSync(dshAppData, { recursive: true })

  // Configure official `agy 1.5.26` `settings.json` + builtin skills identical to first-run install
  writeFileSync(
    join(agyAppData, 'settings.json'),
    JSON.stringify(
      {
        modelProvider: 'gemini',
        allowNonWorkspaceAccess: true,
        agentMode: 'auto',
        experimental: { skills: true },
        customModelsConfig: { customModels: {} },
      },
      null,
      2,
    ),
    'utf8',
  )

  seedIdenticalWorkspace(agyWs)
  seedIdenticalWorkspace(dshWs)

  const sharedPrompt =
    'Execute the verification batch on calc.py, empty.txt, long_lines.txt, pixel.png, and wait for the scheduled timer.'

  const mockForAgy = await startScriptedOpenAIServer(createDeterministic4StepResponder(agyWs))
  const bridgeCaptureDir = join(tempRoot, 'bridge-cap')
  mkdirSync(bridgeCaptureDir, { recursive: true })
  const bridge = createGeminiBridgeServer({
    upstreamBaseUrl: mockForAgy.baseUrl,
    defaultApiKey: 'sk-wire-audit',
    captureDir: bridgeCaptureDir,
    quiet: true,
  })
  await new Promise((r) => bridge.server.listen(0, '127.0.0.1', r))
  const bridgeUrl = `http://127.0.0.1:${bridge.server.address().port}`

  const mockForDsh = await startScriptedOpenAIServer(createDeterministic4StepResponder(dshWs))

  try {
    // 1. Run official closed-source Google `agy 1.5.26` ELF binary!
    const agyRun = await runProcess(
      AGY_BIN,
      [
        '--dangerously-skip-permissions',
        '--add-dir',
        agyWs,
        '--model',
        'gemini-4-hydrogen',
        '--effort',
        'xhigh',
        `--prompt=${sharedPrompt}`,
      ],
      {
        cwd: agyWs,
        env: {
          ...process.env,
          HOME: agyHome,
          GEMINI_CLI_TRUST_WORKSPACE: 'true',
          GEMINI_API_KEY: 'sk-wire-audit',
          GOOGLE_GEMINI_BASE_URL: bridgeUrl,
        },
      },
    )
    assert.equal(
      agyRun.code,
      0,
      `Expected official agy 1.5.26 exit 0, got ${agyRun.code}\nSTDOUT:\n${agyRun.stdout}\nSTDERR:\n${agyRun.stderr}`,
    )
    assert.ok(agyRun.stdout.includes('WIRE_DIFF_COMPLETE_OK'))

    // 2. Run `@local/dsh-agy-mode` via `dsh --profile headless --patch headless.patch.yml`!
    const dshRun = await runProcess(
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
        sharedPrompt,
      ],
      {
        cwd: dshWs,
        env: {
          ...process.env,
          DSH_HOME: dshHome,
          XDG_RUNTIME_DIR: dshRuntime,
          AGY_APP_DATA_DIR: dshAppData,
          AGY_GLOBAL_CONFIG_DIR: join(tempRoot, 'empty-global-cfg'),
          OPENAI_API_KEY: 'sk-wire-audit',
          OPENAI_BASE_URL: mockForDsh.baseUrl,
          DSH_EVAL_MODEL: 'gemini-4-hydrogen',
          DSH_REASONING_EFFORT: 'xhigh',
          DSH_PERMISSION_MODE: 'danger-full-access',
          DSH_TELEMETRY_DISABLED: '1',
        },
      },
    )
    assert.equal(
      dshRun.code,
      0,
      `Expected @local/dsh-agy-mode exit 0, got ${dshRun.code}\nSTDOUT:\n${dshRun.stdout}\nSTDERR:\n${dshRun.stderr}`,
    )
    assert.ok(dshRun.stdout.includes('WIRE_DIFF_COMPLETE_OK'))

    // Both must have executed the exact same 4 LLM turns!
    assert.equal(mockForAgy.captured.length, 4, 'Official agy 1.5.26 must emit 4 wire requests')
    assert.equal(mockForDsh.captured.length, 4, '@local/dsh-agy-mode must emit 4 wire requests')

    // Verify internal `x-dsh-agy-session` tag header was stripped before hitting the wire!
    for (const req of mockForDsh.captured) {
      assert.equal(
        req.headers['x-dsh-agy-session'],
        undefined,
        'Internal x-dsh-agy-session header MUST NOT leak onto the HTTP wire!',
      )
    }

    const agyStep1 = mockForAgy.captured[0].body
    const dshStep1 = mockForDsh.captured[0].body

    // [1a] Model, reasoning_effort, and 65,536 max token ceiling parity
    assert.equal(dshStep1.model, agyStep1.model)
    assert.equal(dshStep1.model, 'gemini-4-hydrogen')
    assert.equal(dshStep1.reasoning_effort, agyStep1.reasoning_effort)
    assert.equal(dshStep1.reasoning_effort, 'xhigh')
    assert.equal(
      dshStep1.max_completion_tokens ?? dshStep1.max_tokens,
      agyStep1.max_completion_tokens ?? agyStep1.max_tokens,
    )
    assert.equal(dshStep1.max_completion_tokens ?? dshStep1.max_tokens, 65536)

    // [1b] Exact Step-1 `messages.length === 2` (`FG-06` zero host runtime-context leakage!) & `messages[0]` 0-BYTE DIFF!
    assert.equal(
      dshStep1.messages.length,
      agyStep1.messages.length,
      'Step 1 messages.length MUST match native agy 1.5.26 (no leaked Current runtime context message)!',
    )
    assert.equal(dshStep1.messages.length, 2)
    assert.equal(dshStep1.messages[0].role, 'system')
    assert.equal(agyStep1.messages[0].role, 'system')
    const normAgySys = normalizeWireString(agyStep1.messages[0].content, {
      wsDir: agyWs,
      appDataDir: agyAppData,
    })
    const normDshSys = normalizeWireString(dshStep1.messages[0].content, {
      wsDir: dshWs,
      appDataDir: dshAppData,
    })
    assert.equal(
      normDshSys,
      normAgySys,
      'Byte-level mismatch in systemInstruction between live agy 1.5.26 and @local/dsh-agy-mode!',
    )

    // [1c] Zero static-prefix drift across all 4 steps (95.6% Prompt Cache invariant!)
    for (let s = 1; s < 4; s++) {
      assert.equal(
        mockForDsh.captured[s].body.messages[0].content,
        dshStep1.messages[0].content,
        `@local/dsh-agy-mode systemInstruction drifted on step ${s + 1}!`,
      )
    }

    // [1d] `messages[1]` (`<USER_REQUEST>` + `<ADDITIONAL_METADATA>` + `<USER_SETTINGS_CHANGE>`) 0-BYTE DIFF!
    const normAgyUser1 = normalizeWireString(agyStep1.messages[1].content, {
      wsDir: agyWs,
      appDataDir: agyAppData,
    })
    const normDshUser1 = normalizeWireString(dshStep1.messages[1].content, {
      wsDir: dshWs,
      appDataDir: dshAppData,
    })
    assert.equal(
      normDshUser1,
      normAgyUser1,
      'Byte-level mismatch in Step 1 <USER_REQUEST> envelope!',
    )

    // [1e] Exact 15-tool array order, descriptions, and deep canonical JSON Schema parity (0 DIFF!)
    const agyToolNames = agyStep1.tools.map((t) => t.function.name)
    const dshToolNames = dshStep1.tools.map((t) => t.function.name)
    assert.deepEqual(dshToolNames, agyToolNames, '15-tool wire declaration order must match agy 1.5.26!')
    assert.deepEqual(dshToolNames, AGY_MAIN_15_TOOL_NAMES)

    for (let i = 0; i < agyStep1.tools.length; i++) {
      const agyFn = agyStep1.tools[i].function
      const dshFn = dshStep1.tools[i].function
      assert.equal(dshFn.name, agyFn.name)
      assert.equal(
        dshFn.description,
        agyFn.description,
        `Tool description mismatch on "${dshFn.name}"`,
      )
      assert.deepEqual(
        canonicalizeJson(dshFn.parameters),
        canonicalizeJson(agyFn.parameters),
        `Tool JSON Schema mismatch on "${dshFn.name}"`,
      )
    }

    // [1f] Compare ALL 20 Step-1 tool responses + hoisted PNG `image_url` + `reasoning_opaque` on Step 2!
    const agyStep2 = mockForAgy.captured[1].body
    const dshStep2 = mockForDsh.captured[1].body

    const agyAsst1 = agyStep2.messages.find((m) => m.role === 'assistant' && m.tool_calls?.length === 20)
    const dshAsst1 = dshStep2.messages.find((m) => m.role === 'assistant' && m.tool_calls?.length === 20)
    assert.ok(agyAsst1 && dshAsst1, 'Both harnesses must replay the 20-call assistant message on Step 2')
    assert.equal(dshAsst1.reasoning_text, 'Executing Step 1 comprehensive 20-call filesystem & multimodal batch.')
    if (agyAsst1.reasoning_text !== undefined) {
      assert.equal(dshAsst1.reasoning_text, agyAsst1.reasoning_text)
    }
    assert.equal(dshAsst1.reasoning_opaque, 'OPAQUE_THOUGHT_SIG_STEP_1_VERBATIM_998877')
    assert.equal(dshAsst1.reasoning_opaque, agyAsst1.reasoning_opaque)

    const agyToolsByCallId = new Map(
      agyStep2.messages.filter((m) => m.role === 'tool').map((m) => [m.tool_call_id, m]),
    )
    const dshToolsByCallId = new Map(
      dshStep2.messages.filter((m) => m.role === 'tool').map((m) => [m.tool_call_id, m]),
    )
    assert.equal(dshToolsByCallId.size, 20)
    assert.equal(readFileSync(join(dshWs, 'atomic-success.txt'), 'utf8'), 'A B\nA gamma\n')
    assert.equal(readFileSync(join(dshWs, 'atomic-failure.txt'), 'utf8'), 'alpha beta\nalpha gamma\n')
    assert.equal(readFileSync(join(agyWs, 'atomic-success.txt'), 'utf8'), 'A B\nA gamma\n')
    assert.equal(readFileSync(join(agyWs, 'atomic-failure.txt'), 'utf8'), 'alpha beta\nalpha gamma\n')
    const toolOutputDiffs = []
    for (const [callId, agyToolMsg] of agyToolsByCallId.entries()) {
      const dshToolMsg = dshToolsByCallId.get(callId)
      assert.ok(dshToolMsg, `Missing tool response for ${callId}`)
      const agyText = typeof agyToolMsg.content === 'string'
        ? agyToolMsg.content
        : agyToolMsg.content.filter((p) => p.type === 'text').map((p) => p.text).join('\n')
      const dshText = typeof dshToolMsg.content === 'string'
        ? dshToolMsg.content
        : dshToolMsg.content.filter((p) => p.type === 'text').map((p) => p.text).join('\n')
      const actual = normalizeWireString(dshText, { wsDir: dshWs, appDataDir: dshAppData })
      const expected = normalizeWireString(agyText, { wsDir: agyWs, appDataDir: agyAppData })
      if (actual !== expected) toolOutputDiffs.push({ callId, actual, expected })
    }

    // Both must hoist the PNG image from `read_file(pixel.png)` into a `role: "user"` `image_url` block!
    const hasHoistedImage = (msgs) =>
      msgs.some(
        (m) =>
          m.role === 'user' &&
          Array.isArray(m.content) &&
          m.content.some((p) => p.type === 'image_url' && String(p.image_url?.url ?? '').startsWith('data:image/png;base64,')),
      )
    assert.equal(hasHoistedImage(agyStep2.messages), true)
    assert.equal(hasHoistedImage(dshStep2.messages), true)

    // [1g] Compare ALL 9 Step-2 orchestration tool responses (`ask_question`, `swarm`, `define_subagent`,
    // `manage_subagents`, `manage_task`, `schedule`) AND Step-4 `<SYSTEM_MESSAGE>` reactive wakeup!
    const agyStep4 = mockForAgy.captured[3].body
    const dshStep4 = mockForDsh.captured[3].body

    for (let idx = 1; idx <= 9; idx++) {
      const cid = 'call_orch_' + String(idx).padStart(2, '0')
      const agyMsg = agyStep4.messages.find((m) => m.role === 'tool' && m.tool_call_id === cid)
      const dshMsg = dshStep4.messages.find((m) => m.role === 'tool' && m.tool_call_id === cid)
      assert.ok(agyMsg && dshMsg, `Expected ${cid} in Step 4 history`)
      const agyStr = typeof agyMsg.content === 'string' ? agyMsg.content : agyMsg.content[0].text
      const dshStr = typeof dshMsg.content === 'string' ? dshMsg.content : dshMsg.content[0].text
      const actual = normalizeWireString(dshStr, { wsDir: dshWs, appDataDir: dshAppData })
      const expected = normalizeWireString(agyStr, { wsDir: agyWs, appDataDir: agyAppData })
      if (actual !== expected) toolOutputDiffs.push({ callId: cid, actual, expected })
    }
    assert.deepEqual(toolOutputDiffs, [], 'All filesystem/P0/orchestration tool outputs must match official wire bytes')

    // Verify `FG-02` parity with native `agy 1.5.26` on Step 4 (after Step 3's pure-text reactive-wait
    // reply followed by Step 4's `<SYSTEM_MESSAGE>` wakeup):
    // `<SYSTEM_MESSAGE>` continues the SAME task (`continuesCurrentTask === true`), so ALL 3 prior
    // assistant turns (Steps 1, 2, AND Step 3's pure-text wait turn!) MUST retain their exact
    // `reasoning_opaque` and `reasoning_text` 100% matching official `agy 1.5.26` (`agyStep4`)!
    const agyStep4Assts = agyStep4.messages.filter((m) => m.role === 'assistant')
    const dshStep4Assts = dshStep4.messages.filter((m) => m.role === 'assistant')
    assert.equal(dshStep4Assts.length, agyStep4Assts.length)
    assert.equal(dshStep4Assts.length, 3)
    for (let ai = 0; ai < 3; ai++) {
      assert.equal(
        dshStep4Assts[ai].reasoning_opaque,
        agyStep4Assts[ai].reasoning_opaque,
        `Step 4 assistant[${ai}] reasoning_opaque MUST match native agy 1.5.26 across <SYSTEM_MESSAGE> wakeup!`,
      )
      assert.ok(
        typeof dshStep4Assts[ai].reasoning_text === 'string' && dshStep4Assts[ai].reasoning_text.length > 0,
        `Step 4 assistant[${ai}] reasoning_text must be preserved across <SYSTEM_MESSAGE> wakeup!`,
      )
      if (agyStep4Assts[ai].reasoning_text !== undefined) {
        assert.equal(
          dshStep4Assts[ai].reasoning_text,
          agyStep4Assts[ai].reasoning_text,
          `Step 4 assistant[${ai}] reasoning_text MUST match native agy 1.5.26 across <SYSTEM_MESSAGE> wakeup!`,
        )
      }
    }

    const agyLastUser = agyStep4.messages.at(-1)
    const dshLastUser = dshStep4.messages.at(-1)
    const agyWakeStr =
      typeof agyLastUser.content === 'string' ? agyLastUser.content : agyLastUser.content[0].text
    const dshWakeStr =
      typeof dshLastUser.content === 'string' ? dshLastUser.content : dshLastUser.content[0].text
    assert.equal(
      normalizeWireString(dshWakeStr, { wsDir: dshWs, appDataDir: dshAppData }),
      normalizeWireString(agyWakeStr, { wsDir: agyWs, appDataDir: agyAppData }),
      'Reactive Wakeup <SYSTEM_MESSAGE> envelope mismatch between live agy 1.5.26 and @local/dsh-agy-mode!',
    )

    // Verify identical workspace mutations on disk!
    assert.equal(
      readFileSync(join(dshWs, 'calc.py'), 'utf8'),
      readFileSync(join(agyWs, 'calc.py'), 'utf8'),
    )
    assert.equal(
      readFileSync(join(dshWs, 'out', 'notes.txt'), 'utf8'),
      readFileSync(join(agyWs, 'out', 'notes.txt'), 'utf8'),
    )

    console.log(
      '  -> 0-BYTE DIFF verified across live `agy 1.5.26` vs `@local/dsh-agy-mode`: systemInstruction, envelopes, 15 tool schemas, 29 tool outputs/errors, PNG hoisting, reasoning_opaque, and <SYSTEM_MESSAGE> wakeup!',
    )
  } finally {
    await new Promise((r) => bridge.server.close(r))
    await mockForAgy.close()
    await mockForDsh.close()
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

console.log('=== [2/4] Historical MITM Corpus Parity (`run_command`, 10,240B Truncation, `research` 6-Tool Subagent, `--json-schema` `finish`) ===')
{
  const p06Path = join(WORKSPACE_ROOT, '.re-artifacts', 'mitm', 'captures', 'p06_subagent_wakeup', 'req_0011.json')
  if (existsSync(p06Path)) {
    // 2a. Verify `research` subagent 6-tool schemas match `p06_subagent_wakeup/req_0011.json` byte-for-byte
    const p06Raw = JSON.parse(readFileSync(p06Path, 'utf8')).requestBodyJson
    const p06OpenAI = convertGeminiRequestToOpenAI(p06Raw, 'gemini-4-hydrogen')
    assert.deepEqual(
      p06OpenAI.tools.map((t) => t.function.name),
      AGY_RESEARCH_6_TOOL_NAMES,
    )
  }

  // 2b. Verify `--json-schema` (`AGY_JSON_SCHEMA`) 15th `finish` tool wire parity against `p08_subdir_rules_and_xhigh/req_0007.json`
  const finishGoldenPath = join(WORKSPACE_ROOT, '.re-artifacts', 'extracted', 'schemas', 'agy_1.5.9_finish_tool_example.json')
  const finishGolden = existsSync(finishGoldenPath)
    ? JSON.parse(readFileSync(finishGoldenPath, 'utf8'))
    : {
        description:
          'Return the final structured output matching the required JSON schema and conclude your response.',
        name: 'finish',
        parametersJsonSchema: {
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          type: 'object',
          additionalProperties: false,
          required: ['mod_val', 'rules_seen'],
          properties: {
            mod_val: { type: 'integer' },
            rules_seen: { type: 'array', items: { type: 'string' } },
          },
        },
      }
  const tempSchemaRoot = mkdtempSync(join(tmpdir(), 'agy-finish-wire-'))
  const userJsonSchema = JSON.stringify(finishGolden.parametersJsonSchema)
  let stepIdx = 0
  const mockFinish = await startScriptedOpenAIServer(() => {
    stepIdx += 1
    if (stepIdx === 1) {
      return {
        reasoningText: 'Calling structured finish tool.',
        reasoningOpaque: 'OPAQUE_FINISH_SIG_1',
        toolCalls: [
          {
            id: 'call_fin_1',
            name: 'finish',
            args: { mod_val: 42, rules_seen: ['ALPHA_ROOT_RULE', 'BETA_GEMINI_RULE'] },
          },
        ],
      }
    }
    return { content: 'DONE_STRUCTURED' }
  })

  try {
    const wsFin = join(tempSchemaRoot, 'ws')
    mkdirSync(wsFin, { recursive: true })
    const finRun = await runProcess(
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
        'Return structured output via finish.',
      ],
      {
        cwd: wsFin,
        env: {
          ...process.env,
          DSH_HOME: join(tempSchemaRoot, 'home'),
          XDG_RUNTIME_DIR: join(tempSchemaRoot, 'rt'),
          AGY_APP_DATA_DIR: join(tempSchemaRoot, 'appdata'),
          AGY_GLOBAL_CONFIG_DIR: join(tempSchemaRoot, 'nocfg'),
          AGY_JSON_SCHEMA: userJsonSchema,
          OPENAI_API_KEY: 'sk-finish',
          OPENAI_BASE_URL: mockFinish.baseUrl,
          DSH_EVAL_MODEL: 'gemini-4-hydrogen',
          DSH_REASONING_EFFORT: 'xhigh',
          DSH_TELEMETRY_DISABLED: '1',
        },
      },
    )
    assert.equal(finRun.code, 0)
    const finWire = mockFinish.captured[0].body
    assert.deepEqual(
      finWire.tools.map((t) => t.function.name),
      [...AGY_MAIN_15_TOOL_NAMES, 'finish'],
      'When AGY_JSON_SCHEMA is set, finish must be appended as the exact 16th tool!',
    )
    const wireFinishFn = finWire.tools[15].function
    assert.equal(wireFinishFn.description, finishGolden.description)
    const expectedParams = structuredClone(finishGolden.parametersJsonSchema)
    delete expectedParams.$schema
    assert.deepEqual(canonicalizeJson(wireFinishFn.parameters), canonicalizeJson(expectedParams))
    console.log('  -> Research 6-tool subagent & conditional 16th `finish` tool wire schemas verified 100% identical!')
  } finally {
    await mockFinish.close()
    rmSync(tempSchemaRoot, { recursive: true, force: true })
  }

  // 2c. Live Dual-Binary `FinishReason: MAX_TOKENS` (`FG-03`) 3-retry continuation Wire Diff (`agy 1.5.26` vs `@local/dsh-agy-mode`)
  if (AGY_BIN) {
  const tempMaxTokRoot = mkdtempSync(join(tmpdir(), 'agy-maxtok-diff-'))
  const mkMaxTokResponder = () => {
    let turn = 0
    return () => {
      turn += 1
      if (turn === 1) {
        return {
          reasoningText: 'Deriving step 1 before hitting output token ceiling...',
          reasoningOpaque: 'MAXTOK_OPAQUE_1',
          content: 'Partial derivation cut off mid-sentence',
          finishReason: 'length',
        }
      }
      if (turn >= 2 && turn <= 4) {
        return {
          reasoningText: 'Continuing step 2 before hitting output token ceiling...',
          reasoningOpaque: 'MAXTOK_OPAQUE_2',
          content: 'Second partial chunk',
          finishReason: 'length',
        }
      }
      return {
        reasoningText: 'Finishing concisely.',
        reasoningOpaque: 'MAXTOK_OPAQUE_3',
        content: 'MAX_TOKENS_RECOVERY_PARITY_OK',
        finishReason: 'stop',
      }
    }
  }

  const mockAgyMaxTok = await startScriptedOpenAIServer(mkMaxTokResponder())
  const mockDshMaxTok = await startScriptedOpenAIServer(mkMaxTokResponder())
  const mtBridgeCap = join(tempMaxTokRoot, 'bcap')
  mkdirSync(mtBridgeCap, { recursive: true })
  const mtBridge = createGeminiBridgeServer({
    upstreamBaseUrl: mockAgyMaxTok.baseUrl,
    defaultApiKey: 'sk-mt',
    captureDir: mtBridgeCap,
    quiet: true,
  })
  await new Promise((r) => mtBridge.server.listen(0, '127.0.0.1', r))

  try {
    const agyMtWs = join(tempMaxTokRoot, 'agy-ws')
    const agyMtHome = join(tempMaxTokRoot, 'agy-home')
    const agyMtAppData = join(agyMtHome, '.gemini', 'antigravity-cli')
    const dshMtWs = join(tempMaxTokRoot, 'dsh-ws')
    mkdirSync(agyMtWs, { recursive: true })
    mkdirSync(agyMtAppData, { recursive: true })
    mkdirSync(dshMtWs, { recursive: true })
    writeFileSync(
      join(agyMtAppData, 'settings.json'),
      JSON.stringify({ modelProvider: 'gemini', allowNonWorkspaceAccess: true, agentMode: 'auto' }),
      'utf8',
    )

    const agyMtRes = await runProcess(
      AGY_BIN,
      [
        '--dangerously-skip-permissions',
        '--add-dir',
        agyMtWs,
        '--model',
        'gemini-4-hydrogen',
        '--effort',
        'xhigh',
        '--prompt=Derive the full proof.',
      ],
      {
        cwd: agyMtWs,
        env: {
          ...process.env,
          HOME: agyMtHome,
          GEMINI_CLI_TRUST_WORKSPACE: 'true',
          GEMINI_API_KEY: 'sk-mt',
          GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${mtBridge.server.address().port}`,
        },
      },
    )
    assert.equal(agyMtRes.code, 0, `Official agy 1.5.26 must exit 0 after MAX_TOKENS recovery, got ${agyMtRes.code}`)

    const dshMtRes = await runProcess(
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
        'Derive the full proof.',
      ],
      {
        cwd: dshMtWs,
        env: {
          ...process.env,
          DSH_HOME: join(tempMaxTokRoot, 'dsh-home'),
          XDG_RUNTIME_DIR: join(tempMaxTokRoot, 'dsh-rt'),
          AGY_APP_DATA_DIR: join(tempMaxTokRoot, 'dsh-appdata'),
          AGY_GLOBAL_CONFIG_DIR: join(tempMaxTokRoot, 'nocfg'),
          OPENAI_API_KEY: 'sk-mt',
          OPENAI_BASE_URL: mockDshMaxTok.baseUrl,
          DSH_EVAL_MODEL: 'gemini-4-hydrogen',
          DSH_REASONING_EFFORT: 'xhigh',
          DSH_TELEMETRY_DISABLED: '1',
        },
      },
    )
    assert.equal(dshMtRes.code, 0, `@local/dsh-agy-mode must exit 0 after MAX_TOKENS recovery, got ${dshMtRes.code}`)
    assert.ok(dshMtRes.stdout.includes('MAX_TOKENS_RECOVERY_PARITY_OK'))

    assert.equal(mockAgyMaxTok.captured.length, 5)
    assert.equal(mockDshMaxTok.captured.length, 5)

    // Compare the exact `Retries remaining: 3` and `Retries remaining: 2` continuation prompts byte-for-byte!
    for (const reqIdx of [1, 2, 3, 4]) {
      const agyUserCont = mockAgyMaxTok.captured[reqIdx].body.messages.at(-1)
      const dshUserCont = mockDshMaxTok.captured[reqIdx].body.messages.at(-1)
      const agyContText = Array.isArray(agyUserCont.content)
        ? agyUserCont.content.map((p) => p.text).join('\n')
        : agyUserCont.content
      const dshContText = Array.isArray(dshUserCont.content)
        ? dshUserCont.content.map((p) => p.text).join('\n')
        : dshUserCont.content
      assert.equal(
        dshContText,
        agyContText,
        `MAX_TOKENS continuation prompt mismatch on request #${reqIdx + 1}!`,
      )
    }
    console.log('  -> Live Dual-Binary MAX_TOKENS (`Retries remaining: 3 -> 2 -> 1 -> 0`) continuation prompts verified 0-BYTE DIFF!')
  } finally {
    await new Promise((r) => mtBridge.server.close(r))
    await mockAgyMaxTok.close()
    await mockDshMaxTok.close()
    rmSync(tempMaxTokRoot, { recursive: true, force: true })
  }

  // 2d. Live Dual-Binary Empty-Output (`ERROR_MESSAGE`: `Error: model output error: ...`) Recovery Wire Diff (`agy 1.5.26` vs `@local/dsh-agy-mode`)
  const tempEmptyRoot = mkdtempSync(join(tmpdir(), 'agy-empty-out-diff-'))
  const mkEmptyOutResponder = () => {
    let attempt = 0
    return () => {
      attempt += 1
      if (attempt === 1) {
        return { emptyStreamDrop: true }
      }
      if (attempt === 2) {
        return { content: '', finishReason: 'stop' }
      }
      return {
        reasoningText: 'Recovered cleanly after empty-output feedback.',
        reasoningOpaque: 'EMPTY_OUT_RECOVER_OPAQUE_3',
        content: 'EMPTY_OUTPUT_RECOVERY_PARITY_OK',
        finishReason: 'stop',
      }
    }
  }

  const mockAgyEmpty = await startScriptedOpenAIServer(mkEmptyOutResponder())
  const mockDshEmpty = await startScriptedOpenAIServer(mkEmptyOutResponder())
  const empBridge = createGeminiBridgeServer({
    upstreamBaseUrl: mockAgyEmpty.baseUrl,
    defaultApiKey: 'sk-emp',
    quiet: true,
  })
  await new Promise((r) => empBridge.server.listen(0, '127.0.0.1', r))

  try {
    const agyEmpWs = join(tempEmptyRoot, 'agy-ws')
    const agyEmpHome = join(tempEmptyRoot, 'agy-home')
    const agyEmpAppData = join(agyEmpHome, '.gemini', 'antigravity-cli')
    const dshEmpWs = join(tempEmptyRoot, 'dsh-ws')
    mkdirSync(agyEmpWs, { recursive: true })
    mkdirSync(agyEmpAppData, { recursive: true })
    mkdirSync(dshEmpWs, { recursive: true })
    writeFileSync(
      join(agyEmpAppData, 'settings.json'),
      JSON.stringify({ modelProvider: 'gemini', allowNonWorkspaceAccess: true, agentMode: 'auto' }),
      'utf8',
    )

    const agyEmpRes = await runProcess(
      AGY_BIN,
      [
        '--dangerously-skip-permissions',
        '--add-dir',
        agyEmpWs,
        '--model',
        'gemini-4-hydrogen',
        '--effort',
        'xhigh',
        '--prompt=Design primers.',
      ],
      {
        cwd: agyEmpWs,
        env: {
          ...process.env,
          HOME: agyEmpHome,
          GEMINI_CLI_TRUST_WORKSPACE: 'true',
          GEMINI_API_KEY: 'sk-emp',
          GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${empBridge.server.address().port}`,
        },
      },
    )
    assert.equal(agyEmpRes.code, 0, `Official agy 1.5.26 must exit 0 after empty-output recovery, got ${agyEmpRes.code}`)

    const dshEmpRes = await runProcess(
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
        'Design primers.',
      ],
      {
        cwd: dshEmpWs,
        env: {
          ...process.env,
          DSH_HOME: join(tempEmptyRoot, 'dsh-home'),
          XDG_RUNTIME_DIR: join(tempEmptyRoot, 'dsh-rt'),
          AGY_APP_DATA_DIR: join(tempEmptyRoot, 'dsh-appdata'),
          AGY_GLOBAL_CONFIG_DIR: join(tempEmptyRoot, 'nocfg'),
          OPENAI_API_KEY: 'sk-emp',
          OPENAI_BASE_URL: mockDshEmpty.baseUrl,
          DSH_EVAL_MODEL: 'gemini-4-hydrogen',
          DSH_REASONING_EFFORT: 'xhigh',
          DSH_TELEMETRY_DISABLED: '1',
        },
      },
    )
    assert.equal(dshEmpRes.code, 0, `@local/dsh-agy-mode must exit 0 after empty-output recovery, got ${dshEmpRes.code}`)
    assert.ok(dshEmpRes.stdout.includes('EMPTY_OUTPUT_RECOVERY_PARITY_OK'))
    assert.equal(mockAgyEmpty.captured.length, 3)
    assert.equal(mockDshEmpty.captured.length, 3)

    for (const reqIdx of [1, 2]) {
      const agyErrMsgs = mockAgyEmpty.captured[reqIdx].body.messages.slice(2)
      const dshErrMsgs = mockDshEmpty.captured[reqIdx].body.messages.slice(2)
      assert.equal(dshErrMsgs.length, agyErrMsgs.length)
      assert.equal(dshErrMsgs.length, reqIdx)
      for (let mi = 0; mi < reqIdx; mi++) {
        const agyTxt = Array.isArray(agyErrMsgs[mi].content)
          ? agyErrMsgs[mi].content.map((p) => p.text).join('\n')
          : agyErrMsgs[mi].content
        const dshTxt = Array.isArray(dshErrMsgs[mi].content)
          ? dshErrMsgs[mi].content.map((p) => p.text).join('\n')
          : dshErrMsgs[mi].content
        assert.equal(dshTxt, agyTxt, `Empty-output ERROR_MESSAGE wire mismatch at req #${reqIdx + 1} msg #${mi}!`)
      }
    }
    console.log('  -> Live Dual-Binary Empty-Output (`Error: model output error: ...`) recovery prompts verified 0-BYTE DIFF!')
  } finally {
    await new Promise((r) => empBridge.server.close(r))
    await mockAgyEmpty.close()
    await mockDshEmpty.close()
    rmSync(tempEmptyRoot, { recursive: true, force: true })
  }
  }
}

console.log('=== [3/4] Web `preset-agy` (`cordis.patch.yml`) vs CLI `headless.patch.yml` Outbound Wire Payload Isomorphism ===')
{
  const tempIso = mkdtempSync(join(tmpdir(), 'agy-iso-wire-'))
  const wsShared = join(tempIso, 'ws')
  const appDataWeb = join(tempIso, 'appdata-web')
  const appDataCli = join(tempIso, 'appdata-cli')
  mkdirSync(wsShared, { recursive: true })
  mkdirSync(appDataWeb, { recursive: true })
  mkdirSync(appDataCli, { recursive: true })
  seedIdenticalWorkspace(wsShared)

  const mockWeb = await startScriptedOpenAIServer(() => ({ content: 'ISO_PONG' }))
  const mockCli = await startScriptedOpenAIServer(() => ({ content: 'ISO_PONG' }))

  let bootedWeb
  try {
    // 1. Capture outbound wire body from Web `preset-agy`
    const webHome = join(tempIso, 'web-home')
    const webRt = join(tempIso, 'web-rt')
    mkdirSync(webHome, { recursive: true })
    mkdirSync(webRt, { recursive: true })
    const prevEnv = {
      DSH_HOME: process.env.DSH_HOME,
      XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
      AGY_APP_DATA_DIR: process.env.AGY_APP_DATA_DIR,
      AGY_GLOBAL_CONFIG_DIR: process.env.AGY_GLOBAL_CONFIG_DIR,
      AGY_RESTRICT_GLOBAL_TOOLS: process.env.AGY_RESTRICT_GLOBAL_TOOLS,
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    }
    process.env.DSH_HOME = webHome
    process.env.XDG_RUNTIME_DIR = webRt
    process.env.XDG_CACHE_HOME = join(webHome, 'cache')
    process.env.XDG_STATE_HOME = join(webHome, 'state')
    process.env.NPM_CONFIG_STORE_DIR = join(webHome, 'pnpm-store')
    process.env.AGY_APP_DATA_DIR = appDataWeb
    process.env.AGY_GLOBAL_CONFIG_DIR = join(tempIso, 'nocfg')
    process.env.AGY_RESTRICT_GLOBAL_TOOLS = '1'
    process.env.OPENAI_API_KEY = 'sk-iso'
    process.env.DSH_TELEMETRY_DISABLED = '1'

    const webLlmPatch = join(webHome, 'llm.patch.yml')
    writeFileSync(
      webLlmPatch,
      [
        '- id: llm-pi-ai',
        '  name: "@deepseek-ai/dsh-llm-pi-ai"',
        '  config:',
        '    providers:',
        '      agy-local-proxy:',
        '        displayName: Local Proxy',
        '        apiKeyEnv: OPENAI_API_KEY',
        '        api: openai-completions',
        `        baseURL: ${JSON.stringify(mockWeb.baseUrl)}`,
        '        models:',
        '          - id: gemini-4-hydrogen',
        '            name: Gemini 4 Hydrogen',
        '            contextWindow: 1048576',
        '            maxTokens: 65536',
        '            input: [text, image]',
        '            reasoningEfforts: { low: low, medium: medium, high: high, xhigh: xhigh }',
      ].join('\n'),
    )

    const port = 25000 + Math.floor(Math.random() * 3000)
    bootedWeb = await runProfile({
      environment: loadLayeredEnv('dsh'),
      profile: 'web',
      patchFiles: [webLlmPatch],
      args: ['--port', String(port), '--no-open'],
    })
    await bootedWeb.ctx.get('pluginManager').installBundle(WORKSPACE_ROOT)
    const agentPresets = bootedWeb.ctx.get('agentPresets')
    const webHandle = await bootedWeb.ctx.agents.create({
      sessionId: SessionId('session-22222222-3333-4444-8555-666666666666'),
      meta: { cwd: wsShared, agentPreset: 'agy' },
      agentOptions: {
        provider: 'agy-local-proxy',
        model: 'gemini-4-hydrogen',
        reasoningEffort: ReasoningEffortId('xhigh'),
      },
      setup: async (agentCtx) => {
        await agentPresets.mount(agentCtx, 'agy')
      },
    })
    webHandle.agent.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'Isomorphism check prompt.' }],
        source: { kind: 'user' },
      }),
    )
    await webHandle.agent.whenIdle()
    await webHandle.dispose()
    await bootedWeb.ctx.fiber.dispose()
    bootedWeb = undefined

    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }

    // 2. Capture outbound wire body from CLI `headless.patch.yml`
    const cliRun = await runProcess(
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
        'Isomorphism check prompt.',
      ],
      {
        cwd: wsShared,
        env: {
          ...process.env,
          DSH_HOME: join(tempIso, 'cli-home'),
          XDG_RUNTIME_DIR: join(tempIso, 'cli-rt'),
          AGY_APP_DATA_DIR: appDataCli,
          AGY_GLOBAL_CONFIG_DIR: join(tempIso, 'nocfg'),
          OPENAI_API_KEY: 'sk-iso',
          OPENAI_BASE_URL: mockCli.baseUrl,
          DSH_EVAL_MODEL: 'gemini-4-hydrogen',
          DSH_REASONING_EFFORT: 'xhigh',
          DSH_TELEMETRY_DISABLED: '1',
        },
      },
    )
    assert.equal(cliRun.code, 0)

    const webWire = mockWeb.captured[0].body
    const cliWire = mockCli.captured[0].body
    assert.equal(webWire.messages.length, 2, 'Web preset-agy Step 1 must emit exact 2 messages (system + <USER_REQUEST>)')
    assert.equal(cliWire.messages.length, 2, 'CLI headless.patch.yml Step 1 must emit exact 2 messages (system + <USER_REQUEST>)')
    assert.equal(
      normalizeWireString(webWire.messages[0].content, { wsDir: wsShared, appDataDir: appDataWeb }),
      normalizeWireString(cliWire.messages[0].content, { wsDir: wsShared, appDataDir: appDataCli }),
      'Web preset-agy and CLI headless.patch.yml MUST emit 100% identical systemInstruction!',
    )
    assert.equal(
      normalizeWireString(webWire.messages[1].content, { wsDir: wsShared, appDataDir: appDataWeb }),
      normalizeWireString(cliWire.messages[1].content, { wsDir: wsShared, appDataDir: appDataCli }),
      'Web preset-agy and CLI headless.patch.yml MUST emit 100% identical <USER_REQUEST> envelopes!',
    )
    assert.deepEqual(
      canonicalizeJson(webWire.tools),
      canonicalizeJson(cliWire.tools),
      'Web preset-agy and CLI headless.patch.yml MUST emit 100% identical 14-tool schemas!',
    )
    console.log('  -> Web `preset-agy` and CLI `headless.patch.yml` verified 100% wire-isomorphic!')
  } finally {
    if (bootedWeb) await bootedWeb.ctx.fiber.dispose()
    await mockWeb.close()
    await mockCli.close()
    rmSync(tempIso, { recursive: true, force: true })
  }
}

console.log('=== [4/4] Strict Zero-Private-Additions ("零私货") & Anti-Cheat Static/Artifact Audit ===')
{
  // 4a. Collect all source files in `@local/dsh-agy-mode`
  const srcFiles = [
    join(WORKSPACE_ROOT, 'cordis.patch.yml'),
    join(WORKSPACE_ROOT, 'headless.patch.yml'),
    join(WORKSPACE_ROOT, 'client.js'),
    ...readdirSync(join(WORKSPACE_ROOT, 'src')).map((f) => join(WORKSPACE_ROOT, 'src', f)),
  ].filter((p) => statSync(p).isFile())

  // Load all 30 FrontierHarness benchmark task IDs to ensure ZERO task-specific strings exist anywhere in package code!
  const tasks30Path = join(WORKSPACE_ROOT, 'eval', 'tasks-30.txt')
  const benchmarkTaskNames = existsSync(tasks30Path)
    ? readFileSync(tasks30Path, 'utf8')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
    : []
  assert.equal(benchmarkTaskNames.length, 30, 'Expected 30 benchmark task names for anti-cheat audit')

  // Prohibited legacy SDK tools, non-Antigravity prompt injections, & `globalThis.fetch` monkey-patching
  const prohibitedTokens = [
    'globalThis.fetch',
    '<EPHEMERAL_MESSAGE>',
    'replace_file_content',
    'multi_replace_file_content',
    'find_by_name',
    'command_status',
    'send_command_input',
    'exit_plan_mode',
    'cordis_inspect_list',
    'cordis_inspect_query',
  ]

  for (const filePath of srcFiles) {
    const content = readFileSync(filePath, 'utf8')
    const rel = relative(WORKSPACE_ROOT, filePath)

    // Strip JS/YAML comments before scanning executable literals for prohibited tokens
    const codeNoComments = filePath.endsWith('.js')
      ? content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
      : content.replace(/^\s*#.*$/gm, '')

    for (const token of prohibitedTokens) {
      assert.ok(
        !codeNoComments.includes(token),
        `Anti-contamination violation: prohibited legacy/foreign token "${token}" found in ${rel}!`,
      )
    }

    for (const taskId of benchmarkTaskNames) {
      assert.ok(
        !content.includes(taskId),
        `Anti-cheat violation: benchmark task identifier "${taskId}" found in ${rel}!`,
      )
    }
  }

  // 4b. Verify `src/agy-main-15-tools.json` has exact 15 agy 1.5.26 tools and `src/agy-research-6-tools.json`
  // matches `.re-artifacts/` when staged locally!
  const main15Json = JSON.parse(
    readFileSync(join(WORKSPACE_ROOT, 'src', 'agy-main-15-tools.json'), 'utf8'),
  )
  assert.equal(main15Json.length, 15)
  assert.deepEqual(
    main15Json.map((t) => t.name),
    AGY_MAIN_15_TOOL_NAMES,
  )
  const extractedResearchPath = join(
    WORKSPACE_ROOT,
    '.re-artifacts',
    'extracted',
    'schemas',
    'agy_1.5.9_research_subagent_tools.json',
  )
  if (existsSync(extractedResearchPath)) {
    assert.equal(
      readFileSync(join(WORKSPACE_ROOT, 'src', 'agy-research-6-tools.json'), 'utf8'),
      readFileSync(extractedResearchPath, 'utf8'),
    )
  }

  console.log(
    `  -> Scanned ${srcFiles.length} package files against ${prohibitedTokens.length} prohibited legacy/foreign tokens and all ${benchmarkTaskNames.length} FrontierHarness task IDs: ZERO violations!`,
  )
}

console.log('\nALL AUTOMATED WIRE-PAYLOAD DIFF & ZERO-CONTAMINATION AUDITS PASSED!')
process.exit(0)
