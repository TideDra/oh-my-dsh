// Exercise the actual one-shot binaries. No model traffic leaves loopback.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import * as zlib from 'node:zlib'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startMockResponsesServer } from './mock-responses.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const model = 'gpt-6.3-astra'
const spawnWorker = (task_name) => ({
  kind: 'tool_calls',
  calls: [
    {
      name: 'spawn_agent',
      namespace: 'collaboration',
      encrypted: false,
      args: { task_name, fork_turns: 'none', message: 'Wait for the command.' },
    },
  ],
})
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function checkJournal(home, scenario, natural) {
  const journals = readdirSync(join(home, 'sessions'), { recursive: true })
    .filter((path) => path.endsWith('session.v4.jsonl.zstd'))
    .map((path) =>
      zlib
        .zstdDecompressSync(readFileSync(join(home, 'sessions', path)))
        .toString('utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
    )
  const children = journals.filter((events) => events[0].origin === 'subagent')
  assert.equal(children.length, scenario === 'nested' ? 2 : 1)
  for (const events of journals) {
    const last = events.findLast((e) => e.type === 'turn/end')
    const expected =
      events[0].origin === 'subagent'
        ? natural
          ? 'completed'
          : 'aborted'
        : scenario === 'failure'
          ? 'error'
          : 'completed'
    assert.equal(last?.data.reason.kind, expected)
    if (!natural)
      assert.ok(
        !events.some((e) => e.type === 'plugin:codex-mode/mail' && e.data.messageType === 'FINAL_ANSWER'),
        'Shutdown must not be relayed as a new assignment result',
      )
  }
}

async function check(scenario, native = false, bundle = root) {
  const baseline = bundle !== root
  const natural = baseline || scenario === 'wait'
  const slowMs = 4000
  const dir = mkdtempSync(join(tmpdir(), 'codex-drain-'))
  const home = join(dir, 'home')
  const pidFile = join(dir, 'child.pid')
  const started = Promise.withResolvers()
  const requests = new Map()
  const blocked = new Set()
  let releasedAt, closeAt, proc, watchdog, escalation, failed, reaped
  const server = await startMockResponsesServer(async (body, _, res) => {
    const meta = body.client_metadata
    const key = meta.thread_id
    const step = (requests.get(key) ?? 0) + 1
    requests.set(key, step)
    if (!meta.parent_turn_id) {
      if (step === 1) return spawnWorker('worker')
      await started.promise
      if (scenario === 'wait' && step === 2) {
        return {
          kind: 'tool_calls',
          calls: [{ name: 'wait_agent', namespace: 'collaboration', args: { timeout_ms: 10000 } }],
        }
      }
      releasedAt = performance.now()
      if (scenario === 'signal') {
        proc.kill('SIGINT')
        await once(res, 'close')
      }
      return scenario === 'failure'
        ? { kind: 'failure', text: 'fixture root failure' }
        : { kind: 'final_text', text: 'ROOT_DONE' }
    }
    const nested = scenario === 'nested' && meta['x-codex-parent-thread-id'] === meta.session_id
    if (step === 1) {
      if (nested) return spawnWorker('nested')
      const cmd = 'echo $$ > child.pid\nexec sleep 60'
      return {
        kind: 'tool_calls',
        calls: [
          { input: 'text(await tools.exec_command(' + JSON.stringify({ cmd, yield_time_ms: 250 }) + '))' },
        ],
      }
    }
    blocked.add(key)
    if (!['slow', 'wait'].includes(scenario)) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.flushHeaders()
    }
    const closed = once(res, 'close')
    if (blocked.size === (scenario === 'nested' ? 2 : 1)) started.resolve()
    closed.then(() => {
      closeAt = performance.now()
      blocked.delete(key)
    })
    if (['slow', 'wait'].includes(scenario)) {
      let timer
      await Promise.race([
        closed,
        new Promise((resolve) => {
          timer = setTimeout(resolve, scenario === 'wait' ? 500 : slowMs)
        }),
      ])
      clearTimeout(timer)
      return { kind: 'final_text', text: 'WORKER_DONE' }
    }
    await closed
  })
  const env = {
    ...process.env,
    DSH_HOME: home,
    CODEX_HOME: dir,
    DSH_TELEMETRY_DISABLED: '1',
    DSH_TRIAL_BASE_URL: server.baseUrl,
    OPENAI_BASE_URL: server.baseUrl,
    OPENAI_API_KEY: 'local-test',
    DSH_REASONING_EFFORT: 'ultra',
    DSH_EVAL_MODEL: model,
  }
  for (const key of ['DSH_SESSION_ID', 'DSH_PROFILE_DIR', 'DSH_PROFILE', 'DSH_WEB_URL']) delete env[key]
  const dshArgs = [
    '--profile',
    'headless',
    '--patch',
    join(bundle, 'headless.patch.yml'),
    '--patch',
    join(bundle, 'eval/local-proxy.patch.yml'),
    '--permission-mode',
    'danger-full-access',
    '--approval-policy',
    'never',
    '--json',
    'Run the shutdown fixture.',
  ]
  const nativeArgs = [
    'exec',
    '--skip-git-repo-check',
    '--dangerously-bypass-approvals-and-sandbox',
    '-m',
    model,
    '-c',
    'model_reasoning_effort="ultra"',
    '--json',
    'Run the shutdown fixture.',
  ]
  let output = ''
  try {
    writeFileSync(
      join(dir, 'config.toml'),
      readFileSync(join(root, 'eval/codex-config.toml'), 'utf8').replace(
        'http://host.docker.internal:4141/v1',
        server.baseUrl,
      ),
    )
    proc = spawn(native ? env.CODEX_BINARY_PATH : 'dsh', native ? nativeArgs : dshArgs, {
      cwd: dir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    })
    for (const stream of [proc.stdout, proc.stderr])
      stream.on('data', (chunk) => {
        output += chunk
      })
    watchdog = setTimeout(() => {
      failed = true
      try {
        process.kill(-proc.pid, 'SIGTERM')
      } catch {}
      escalation = setTimeout(() => {
        try {
          process.kill(-proc.pid, 'SIGKILL')
        } catch {}
      }, 3000)
    }, 18000)
    const [code, signal] = await once(proc, 'exit')
    clearTimeout(watchdog)
    clearTimeout(escalation)
    const elapsed = performance.now() - releasedAt
    await delay(100)
    const diagnostic = () => [scenario, code, signal, [...requests.values()], output.slice(-1100)].join(' ')
    if (failed || !existsSync(pidFile)) throw new Error(diagnostic())
    assert.equal(requests.size, scenario === 'nested' ? 3 : 2, diagnostic())
    if (scenario === 'wait') {
      assert.deepEqual([...requests.values()], [3, 2])
      assert.ok(JSON.stringify(server.capturedRequests.at(-1).body.input).includes('WORKER_DONE'))
    } else {
      assert.ok(
        [...requests.values()].every((n) => n === 2),
        diagnostic(),
      )
    }
    if (scenario === 'slow') assert.ok(baseline ? elapsed >= slowMs - 100 : elapsed < slowMs, diagnostic())
    assert.ok(closeAt && blocked.size === 0, diagnostic())
    assert.ok(elapsed < 10000, diagnostic())
    if (scenario === 'signal') assert.equal(code, 130, diagnostic())
    else if (scenario === 'failure') {
      assert.equal(code, 1, diagnostic())
      assert.match(output, /fixture root failure/, diagnostic())
    } else {
      assert.equal(code, 0, diagnostic())
      assert.match(output, /ROOT_DONE/, diagnostic())
    }
    const pid = Number(readFileSync(pidFile, 'utf8').trim())
    assert.ok(Number.isSafeInteger(pid) && pid > 1)
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, 'child process survived shutdown')
    assert.throws(() => process.kill(-pid, 0), { code: 'ESRCH' }, 'child process group survived shutdown')
    reaped = true
    if (!native && scenario !== 'signal' && zlib.zstdDecompressSync) checkJournal(home, scenario, natural)
    console.log(native ? 'native' : baseline ? 'old' : 'dsh', scenario, {
      code,
      ms: Math.round(elapsed),
      closedMs: scenario === 'wait' ? undefined : Math.round(closeAt - releasedAt),
      requests: [...requests.values()],
    })
  } finally {
    clearTimeout(watchdog)
    clearTimeout(escalation)
    started.resolve()
    if (proc?.pid && proc.exitCode === null && proc.signalCode === null) {
      try {
        process.kill(-proc.pid, 'SIGKILL')
      } catch {}
    }
    if (!reaped && existsSync(pidFile)) {
      const pid = Number(readFileSync(pidFile, 'utf8').trim())
      if (Number.isSafeInteger(pid) && pid > 1) {
        try {
          process.kill(-pid, 'SIGKILL')
        } catch {}
      }
    }
    await server.close()
    rmSync(dir, { recursive: true, force: true })
  }
}
if (process.env.DSH_SHUTDOWN_BASELINE) await check('slow', false, process.env.DSH_SHUTDOWN_BASELINE)
for (const scenario of ['success', 'failure', 'signal', 'nested', 'slow', 'wait']) {
  await check(scenario)
  if (process.env.CODEX_BINARY_PATH && ['success', 'slow'].includes(scenario)) await check(scenario, true)
}
