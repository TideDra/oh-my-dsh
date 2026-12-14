import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { resolveCompactOverride } from '../src/compaction-hook.js'
import { loadWorkflowFiles } from '../src/workflow-files.js'
import { call, capture } from './pair-harness.mjs'

test('valid auto-compaction limits follow the active model', () => {
  for (const [input, count] of [['800K', 800000], ['0.5M', 500000], ['80%', 838860], ['700000', 700000]]) {
    assert.equal(resolveCompactOverride(input, 1048576), count)
  }
  assert.equal(resolveCompactOverride('80%', 128000), 102400)
  for (const invalid of ['101%', '', '0', 'garbage', '1MB', '-1', '2M']) {
    assert.equal(resolveCompactOverride(invalid, 1048576), null)
  }
})

test('workflow script and manifest enforce regular files and the 1 MiB boundary', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-script-'))
  try {
    const path = join(dir, 'example.py')
    const manifest = join(dir, 'workflow.json')
    writeFileSync(path, 'x'.repeat(1024 * 1024))
    assert.equal(loadWorkflowFiles(path).text.length, 1024 * 1024)
    writeFileSync(path, 'x'.repeat(1024 * 1024 + 1))
    assert.throws(() => loadWorkflowFiles(path), /1 MiB/)
    writeFileSync(path, 'print(1)')
    writeFileSync(manifest, 'x'.repeat(1024 * 1024 + 1))
    assert.throws(() => loadWorkflowFiles(path), /1 MiB/)
    rmSync(manifest)
    mkdirSync(manifest)
    assert.throws(() => loadWorkflowFiles(path), /regular file/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('large workflow source travels on stdin with the original file name', async () => {
  const trace = await capture(false, {
    prepare({ cwd }) {
      writeFileSync(join(cwd, 'large.py'), '#' + 'x'.repeat(350000) + '\nprint("LARGE_SCRIPT_OK")')
    },
    respond(_, step, { cwd }) {
      return step ? { content: 'OK' } : call('run_workflow',
        { Description: 'Large source', ScriptPath: join(cwd, 'large.py'), WaitMsBeforeAsync: 8000 })
    },
  })
  assert.match(trace.bodies[1].messages.at(-1).content, /Output:\nLARGE_SCRIPT_OK$/)
})

function initRepo({ cwd }) {
  const git = args => execFileSync('git', args, { cwd, stdio: 'pipe' })
  git(['init', '-q'])
  writeFileSync(join(cwd, 'sample.txt'), 'file')
  git(['add', 'sample.txt'])
  git(['-c', 'user.name=Test', '-c', 'user.email=agy@example.invalid', 'commit', '-qm', 'fixture'])
}
function clean({ cwd, app }) {
  const workspaces = join(app, 'workspaces')
  if (existsSync(workspaces)) assert.deepEqual(readdirSync(workspaces), [])
  const trees = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd, encoding: 'utf8' })
  assert.equal(trees.split('\n').filter(line => line.startsWith('worktree ')).length, 1)
}
for (const workspace of ['branch', 'share']) {
  test('one-shot ' + workspace + ' cleaned on success and failure', async () => {
    const trace = await capture(false, {
      prepare: initRepo, inspect: clean,
      respond(body, step) {
        if (step === 0) {
          const Script = [
            'a = agent("run", {"type":"string"}, workspace="' + workspace + '")',
            'assert a.conversation_id is None',
            'try: a.conversation_id = "bad"',
            'except AttributeError: log("read only")',
            'log(await a, a.conversation_id)',
            'b = agent("fail", {"type":"string"}, workspace="' + workspace + '")',
            'try: await b',
            'except Exception: log("failed", b.conversation_id)',
          ].join('\n')
          return call('run_workflow', { Script, Description: 'Workspace', WaitMsBeforeAsync: 9500 })
        }
        if (step === 1) return call('finish', { result: 'success' }, 'done')
        return { content: 'OK' }
      },
    })
    const result = trace.bodies.at(-1).messages.at(-1).content
    assert.match(result, /read only/)
    assert.match(result, /success [\da-f-]{36}/)
    assert.match(result, /failed [\da-f-]{36}/)
    assert.equal(trace.bodies.length, 7)
  })
}

test('reusable workflow agent changes its structured output type between turns', async () => {
  const trace = await capture(false, {
    respond(body, step) {
      if (step === 0) return call('run_workflow', { Script: [
        'a=agent(role="worker")',
        'print(await a("round one", {"type":"string"}))',
        'print(await a("round two", {"type":"integer"}))',
      ].join('\n'), Description: 'Dynamic schema', WaitMsBeforeAsync: 9500 })
      if (body.tools.some(t => t.function.name === 'finish')) {
        return call('finish', { result: step === 1 ? 'first' : 2 }, 'turn_' + step)
      }
      return { content: 'OK' }
    },
  })
  assert.equal(trace.bodies.length, 4, trace.bodies.at(-1).messages.at(-1).content)
  assert.equal(trace.bodies[2].tools.at(-1).function.parameters.properties.result.type, 'integer')
  assert.match(trace.bodies[3].messages.at(-1).content, /Output:\nfirst\n2/)
})

test('cancel an active workflow agent without leaving a shared checkout', { timeout: 35000 }, async () => {
  const child = Promise.withResolvers()
  let stopped = false
  const trace = await capture(false, {
    prepare: initRepo, inspect: clean, timeoutMs: 24000,
    async respond(body, step) {
      if (!step) return call('run_workflow', {
        Script: 'await agent("wait", {"type":"string"}, workspace="share")',
        Description: 'Cancellation', WaitMsBeforeAsync: 10,
      })
      if (body.tools.some(t => t.function.name === 'finish')) {
        child.resolve()
        await delay(1200)
        return call('finish', { result: 'late' }, 'late')
      }
      if (!stopped) {
        stopped = true
        await child.promise
        const task = body.messages.find(m => m.role === 'tool').content.match(/task id: (.*)/)?.[1]
        assert.ok(task)
        return call('manage_task', { Action: 'kill', TaskId: task }, 'cancel')
      }
      return { content: 'OK' }
    },
  })
  assert.match(trace.bodies.at(-1).messages.find(m => m.tool_call_id === 'cancel').content, /cancelled/)
  assert.doesNotMatch(JSON.stringify(trace.bodies.at(-1)), /finished with result/)
})

test('a timed out Python await cancels its agent and keeps conversation_id unset', async () => {
  const stop = Promise.withResolvers()
  const trace = await capture(false, {
    prepare: initRepo, inspect: clean, timeoutMs: 20000,
    async respond(body, step) {
      if (!step) return call('run_workflow', {
        Description: 'Deadline', WaitMsBeforeAsync: 8500,
        Script: [
          'import asyncio', 'a = agent("hang", {"type":"string"}, workspace="branch")',
          'try: await asyncio.wait_for(a, timeout=1.5)',
          'except asyncio.TimeoutError: print("AFTER TIMEOUT", a.conversation_id)',
        ].join('\n'),
      })
      if (body.tools.some(t => t.function.name === 'finish')) {
        await Promise.race([stop.promise, delay(10000, undefined, { ref: false })])
        return call('finish', { result: 'late result' }, 'late')
      }
      stop.resolve()
      return { content: 'OK' }
    },
  })
  const final = trace.bodies.at(-1).messages.at(-1).content
  assert.match(final, /AFTER TIMEOUT None/)
  assert.doesNotMatch(final, /late result|running as a background task/)
})
