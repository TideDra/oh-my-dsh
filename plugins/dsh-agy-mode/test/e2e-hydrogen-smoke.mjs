import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer, request as httpRequest } from 'node:http'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { resolveDshCliEntry } from './resolve-dsh-root.mjs'

const WORKSPACE_ROOT = resolve(new URL('..', import.meta.url).pathname)
const DSH_CLI = resolveDshCliEntry()
const UPSTREAM_HOST = process.env.SMOKE_UPSTREAM_HOST || '127.0.0.1'
const UPSTREAM_PORT = Number(process.env.SMOKE_UPSTREAM_PORT || 4141)

function httpGetText(url) {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = httpRequest(url, { method: 'GET', timeout: 5000 }, (res) => {
      let data = ''
      res.setEncoding('utf8')
      res.on('data', (c) => {
        data += c
      })
      res.on('end', () => resolvePromise({ status: res.statusCode, body: data }))
    })
    req.on('error', rejectPromise)
    req.on('timeout', () => {
      req.destroy(new Error('HTTP GET timeout'))
    })
    req.end()
  })
}

// Start a transparent wire-recording forward proxy to `127.0.0.1:4141` so we can assert
// exact wire payloads sent to real `gemini-4-hydrogen` (`reasoning_effort: "xhigh"`)!
const capturedPayloads = []
const wireTapProxy = createServer((clientReq, clientRes) => {
  const chunks = []
  clientReq.on('data', (c) => chunks.push(c))
  clientReq.on('end', () => {
    const bodyBuf = Buffer.concat(chunks)
    if (clientReq.method === 'POST' && clientReq.url?.includes('/chat/completions')) {
      try {
        capturedPayloads.push(JSON.parse(bodyBuf.toString('utf8')))
      } catch {}
    }
    const upstreamReq = httpRequest(
      {
        hostname: UPSTREAM_HOST,
        port: UPSTREAM_PORT,
        path: clientReq.url,
        method: clientReq.method,
        headers: {
          ...clientReq.headers,
          host: `${UPSTREAM_HOST}:${UPSTREAM_PORT}`,
        },
      },
      (upstreamRes) => {
        clientRes.writeHead(upstreamRes.statusCode || 200, upstreamRes.headers)
        upstreamRes.pipe(clientRes)
      },
    )
    upstreamReq.on('error', (err) => {
      clientRes.writeHead(502)
      clientRes.end(String(err))
    })
    upstreamReq.end(bodyBuf)
  })
})

await new Promise((r) => wireTapProxy.listen(0, '127.0.0.1', r))
const tapPort = wireTapProxy.address().port

function runDshHeadless({ cwd, prompt, envOverrides = {} }) {
  return new Promise((resolvePromise, rejectPromise) => {
    const args = [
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
      prompt,
    ]
    const child = spawn(process.execPath, [DSH_CLI, ...args], {
      cwd,
      env: {
        ...process.env,
        OPENAI_API_KEY: 'sk-1234',
        OPENAI_BASE_URL: `http://127.0.0.1:${tapPort}/v1`,
        DSH_EVAL_MODEL: 'gemini-4-hydrogen',
        DSH_REASONING_EFFORT: 'xhigh',
        DSH_PERMISSION_MODE: 'danger-full-access',
        DSH_TELEMETRY_DISABLED: '1',
        ...envOverrides,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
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
}

const tempRoot = mkdtempSync(join(tmpdir(), 'dsh-agy-e2e-hydrogen-'))
const daemonPort = 28100 + Math.floor(Math.random() * 1500)
let daemonPidToClean = null

try {
  // === Smoke Test 1: Multi-tool file read + multi-occurrence edit_file + run_command verification ===
  console.log('=== [E2E 1/2] Live gemini-4-hydrogen (xhigh) Multi-Step File Edit & Command Verification ===')
  const ws1 = join(tempRoot, 'ws1')
  const dshHome1 = join(tempRoot, 'dsh-home-1')
  const appData1 = join(tempRoot, 'agy-appdata-1')
  mkdirSync(ws1, { recursive: true })
  mkdirSync(dshHome1, { recursive: true })
  mkdirSync(appData1, { recursive: true })

  writeFileSync(
    join(ws1, 'math_mod.py'),
    [
      ' SCALE = 2',
      '',
      'def f1(x):',
      '    return x * SCALE + 1',
      '',
      'def f2(y):',
      '    return y * SCALE + 1',
      '',
    ].join('\n'),
    'utf8',
  )

  const res1 = await runDshHeadless({
    cwd: ws1,
    prompt:
      `Read ${join(ws1, 'math_mod.py')} with read_file, fix the leading indentation typo on line 1 and change both "+ 1" occurrences to "+ 10" using edit_file, then run python3 with run_command to print f1(3) + f2(4) and state the integer result.`,
    envOverrides: {
      DSH_HOME: dshHome1,
      XDG_RUNTIME_DIR: join(tempRoot, 'rt1'),
      AGY_APP_DATA_DIR: appData1,
    },
  })

  assert.equal(
    res1.code,
    0,
    `Expected dsh headless exit 0, got ${res1.code}\nSTDOUT:\n${res1.stdout}\nSTDERR:\n${res1.stderr}`,
  )
  // f1(3) = 3*2+10 = 16, f2(4) = 4*2+10 = 18 => 34
  assert.equal(readFileSync(join(ws1, 'math_mod.py'), 'utf8').match(/\+ 10\b/g)?.length, 2)
  assert.ok(res1.stdout.includes('34'), `Expected final answer to contain 34, got: ${res1.stdout}`)

  // Inspect captured wire requests sent to `gemini-4-hydrogen`
  assert.ok(capturedPayloads.length >= 2, `Expected >=2 LLM turns, got ${capturedPayloads.length}`)
  const firstWire = capturedPayloads[0]
  assert.equal(firstWire.model, 'gemini-4-hydrogen')
  assert.equal(firstWire.reasoning_effort, 'xhigh')
  assert.equal(firstWire.max_completion_tokens ?? firstWire.max_tokens, 65536)
  assert.equal(firstWire.messages[0].role, 'system')
  assert.deepEqual(
    firstWire.tools.map((t) => t.function.name),
    [
      'read_file',
      'run_command',
      'manage_task',
      'update_steps',
      'send_message',
      'schedule',
      'invoke_subagent',
      'define_subagent',
      'manage_subagents',
      'write_file',
      'edit_file',
      'search_web',
      'run_workflow',
      'swarm',
      'ask_question',
    ],
    'Must send all 15 Antigravity tools in native agy 1.5.30 order on the wire!',
  )
  assert.ok(firstWire.messages[0].content.startsWith('<identity>\nYou are Antigravity'))
  // Verify multi-turn `reasoning_text` / `reasoning_opaque` preservation on Turn 2+
  const lastWire = capturedPayloads.at(-1)
  const assistantWithTools = lastWire.messages.find((m) => m.role === 'assistant' && m.tool_calls?.length > 0)
  assert.ok(assistantWithTools, 'Expected historical assistant tool_calls message')
  assert.ok(
    typeof assistantWithTools.reasoning_opaque === 'string' && assistantWithTools.reasoning_opaque.length > 0,
    'Historical assistant message MUST preserve reasoning_opaque (thoughtSignature) across turns!',
  )

  // Verify dual transcripts (`transcript.jsonl` & `transcript_full.jsonl`) were written on disk
  const brainDirs = readdirSync(join(appData1, 'brain'))
  assert.equal(brainDirs.length, 1)
  const fullTranscript = readFileSync(
    join(appData1, 'brain', brainDirs[0], '.system_generated', 'logs', 'transcript_full.jsonl'),
    'utf8',
  )
  assert.ok(fullTranscript.includes('"type":"PLANNER_RESPONSE"'))
  console.log(`  -> Live gemini-4-hydrogen multi-step smoke PASS (${capturedPayloads.length} LLM steps, answer verified, reasoning_opaque preserved)!`)

  // === Smoke Test 2: Live `gemini-4-hydrogen` (`xhigh`) `IsDaemon: true` HTTP Server Survival Across CLI Exit ===
  console.log('=== [E2E 2/2] Live gemini-4-hydrogen IsDaemon=true Background Server Survival Across CLI Exit ===')
  const ws2 = join(tempRoot, 'ws2')
  const dshHome2 = join(tempRoot, 'dsh-home-2')
  const appData2 = join(tempRoot, 'agy-appdata-2')
  mkdirSync(ws2, { recursive: true })
  mkdirSync(dshHome2, { recursive: true })
  mkdirSync(appData2, { recursive: true })

  const pidFile = join(ws2, 'server.pid')
  writeFileSync(
    join(ws2, 'daemon_srv.py'),
    [
      'import http.server, os, sys',
      `open(${JSON.stringify(pidFile)}, "w").write(str(os.getpid()))`,
      'class H(http.server.BaseHTTPRequestHandler):',
      '    def do_GET(self):',
      '        print("ACCESS_LOG_LINE", flush=True)',
      '        self.send_response(200)',
      '        self.end_headers()',
      '        self.wfile.write(b"AGY_DAEMON_ALIVE_OK")',
      `http.server.HTTPServer(("127.0.0.1", ${daemonPort}), H).serve_forever()`,
    ].join('\n'),
    'utf8',
  )

  const res2 = await runDshHeadless({
    cwd: ws2,
    prompt:
      `Start "python3 ${join(ws2, 'daemon_srv.py')}" in the background using run_command with IsDaemon=true and WaitMsBeforeAsync=1000, verify http://127.0.0.1:${daemonPort}/ returns AGY_DAEMON_ALIVE_OK, and leave it running.`,
    envOverrides: {
      DSH_HOME: dshHome2,
      XDG_RUNTIME_DIR: join(tempRoot, 'rt2'),
      AGY_APP_DATA_DIR: appData2,
    },
  })

  assert.equal(
    res2.code,
    0,
    `Expected dsh headless daemon test exit 0, got ${res2.code}\nSTDOUT:\n${res2.stdout}\nSTDERR:\n${res2.stderr}`,
  )
  if (existsSync(pidFile)) {
    daemonPidToClean = Number(readFileSync(pidFile, 'utf8').trim())
  }

  // Send 3 HTTP GET requests AFTER the `dsh` CLI process has completely exited!
  // This proves BOTH process survival AND immunity to `SIGPIPE` / `BrokenPipeError` on stdout!
  for (let i = 0; i < 3; i++) {
    const check = await httpGetText(`http://127.0.0.1:${daemonPort}/`)
    assert.equal(check.status, 200)
    assert.equal(check.body, 'AGY_DAEMON_ALIVE_OK')
  }
  console.log('  -> Live IsDaemon=true server survived CLI exit and served 3 post-exit HTTP requests with ZERO SIGPIPE!')

  console.log('\nALL LIVE gemini-4-hydrogen (xhigh) END-TO-END SMOKE TESTS PASSED!')
} finally {
  const pidPath = join(tempRoot, 'ws2', 'server.pid')
  if (existsSync(pidPath)) daemonPidToClean = Number(readFileSync(pidPath, 'utf8').trim())
  if (Number.isSafeInteger(daemonPidToClean) && daemonPidToClean > 1) {
    try {
      process.kill(-daemonPidToClean, 'SIGKILL')
    } catch {
      try {
        process.kill(daemonPidToClean, 'SIGKILL')
      } catch {}
    }
  }
  await new Promise((r) => wireTapProxy.close(r))
  rmSync(tempRoot, { recursive: true, force: true })
}
process.exit(0)
