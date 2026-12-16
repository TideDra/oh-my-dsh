// Run in a disposable Linux container with an actual PTY, CLI and DSH.
// The build host may not grant pseudo-terminal access to both CLIs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { call, pair, normalized, hasNative } from './pair-harness.mjs'

assert.ok(hasNative, 'The PTY comparison requires AGY_BIN')
const command = (CommandLine, options = {}) => ({
  name: 'run_command',
  args: { CommandLine, WaitMsBeforeAsync: 2000, toolSummary: 'Check a command', ...options },
})
const group = tools => ({
  reasoningOpaque: 'batch',
  toolCalls: tools.map((tc, i) => ({ ...tc, id: 't' + i })),
})

test('run_command validates before dispatch and returns PTY line endings and status', async () => {
  const commands = [
    command(''), command(' '), command('true'), command('printf hi'),
    command('echo hello; echo err >&2; exit 2'),
    command('true', { WaitMsBeforeAsync: -1 }),
    command('true', { NotificationTimeoutSeconds: -1 }),
    command('true', { toolSummary: '' }), command('test -t 1 && echo tty'),
    command('printf "a\\tb"'), command('printf "你好🚀"'),
    command('true', { WaitMsBeforeAsync: 0 }), command('true', { WaitMsBeforeAsync: 999999 }),
  ]
  const { native, candidate } = await pair({
    respond: (_, i) => i ? { content: 'OK' } : group(commands),
  })
  const output = trace => normalized(trace)[1].messages.filter(m => m.role === 'tool').map(m => m.content)
  assert.match(output(native)[8], /tty\r\n/)
  assert.deepEqual(output(candidate), output(native))
  assert.deepEqual(normalized(candidate), normalized(native))
})

test('default ToolRuntime serializes shell siblings and preserves the result order', async () => {
  const sequence = Array.from({ length: 6 }, (_, n) => n)
  const commands = sequence.map(n => command(`echo ${n}S >> order; sleep .12; echo ${n}E >> order; echo ${n}`))
  const { native, candidate } = await pair({
    respond: (_, i) => i ? { content: 'OK' } : group(commands),
    inspect({ cwd }) {
      const actual = readFileSync(join(cwd, 'order'), 'utf8').trim().split('\n')
      assert.deepEqual(actual, sequence.flatMap(n => [n + 'S', n + 'E']))
    },
  })
  assert.deepEqual(normalized(candidate), normalized(native))
})

// A fast process may exit on either side of the next request. Control
// the order explicitly, then compare every request including the exact
// tool result carrying the passive notification.
for (const timing of ['before', 'after']) {
  test('clamped wait and command cancellation ' + timing + ' acknowledgement', async () => {
    const late = timing === 'after'
    const { native, candidate } = await pair({
      prepare({ cwd }) {
        if (!late) return
        writeFileSync(join(cwd, 'wait_for_release.py'), [
          'import os, signal, time',
          'for sig in (signal.SIGHUP, signal.SIGINT, signal.SIGTERM):',
          '    signal.signal(sig, lambda *_: None)',
          'print("ready", end="", flush=True)',
          'end = time.monotonic() + 15',
          'while not os.path.exists("release") and time.monotonic() < end:',
          '    time.sleep(0.01)',
        ].join('\n'))
      },
      async respond(_, i, { cwd }) {
        if (!i) {
          const line = late ? 'exec python3 wait_for_release.py' : 'printf ready; sleep 15'
          return group([command(line, { WaitMsBeforeAsync: 20 })])
        }
        if (i === 1) return call('manage_task', { Action: 'status', TaskId: 'task-2' }, 'now')
        if (i === 2) {
          const kill = call('manage_task', { Action: 'kill', TaskId: 'task-2' }, 'kill')
          if (!late) kill.toolCalls.push({ ...command('sleep .9; printf barrier'), id: 'barrier' })
          return kill
        }
        if (i === 3) {
          if (late) {
            await new Promise(resolve => setTimeout(resolve, 100))
            writeFileSync(join(cwd, 'release'), 'done')
          }
          await new Promise(resolve => setTimeout(resolve, 1050))
          return call('manage_task', { Action: 'status', TaskId: 'task-2' }, 'late')
        }
        if (i === 4) return call('manage_task', { Action: 'list' }, 'list')
        return { content: 'OK' }
      },
    })
    const actual = normalized(candidate)
    const byId = id => actual.at(-1).messages.find(m => m.tool_call_id === id).content
    assert.equal(actual.length, 6)
    assert.ok(byId('t0').includes('ready'))
    assert.match(byId('now'), /Status: RUNNING/)
    assert.match(byId('kill'), /cancelled\.$/)
    assert.match(byId('late'), /Status: CANCELED/)
    assert.match(byId(late ? 'late' : 'barrier'), /priority=MESSAGE_PRIORITY_LOW/)
    assert.equal(JSON.stringify(actual.at(-1)).split('priority=MESSAGE_PRIORITY_LOW').length, 2)
    assert.deepEqual(actual, normalized(native))
  })
}

// The shell can ignore inherited signals. Reset the disposition inside
// the disposable child so the test always observes a real wait signal.
function selfSignal(name) {
  const reset = name === 'KILL' ? '' : 'signal.signal(s,signal.SIG_DFL);'
  return `exec python3 -c "import os,signal;s=signal.SIG${name};${reset}os.kill(os.getpid(),s)"`
}

test('go_command.go separates delivered HUP/INT/TERM from other signals and explicit exit codes', async () => {
  const commands = ['HUP', 'INT', 'TERM', 'KILL', 'PIPE'].map(selfSignal).concat('exit 143', 'exit 7')
  const { native, candidate } = await pair({
    respond(_, step) {
      if (!step) return group(commands.map(line => command(line)))
      if (step === 1) return { reasoningOpaque: 'status', toolCalls: commands.map((_, i) => ({
        id: 'status' + i, name: 'manage_task', args: { Action: 'status', TaskId: 'task-' + (2 + i) },
      })) }
      return { content: 'Done' }
    },
  })
  const requests = normalized(candidate)
  assert.deepEqual(requests, normalized(native))
  const tools = requests.at(-1).messages.filter(m => m.role === 'tool').map(m => m.content)
  for (const [i, code] of [null, null, null, 137, 141, 143, 7].entries()) {
    if (code == null) assert.equal(tools[i], '{"error":"Tool execution was canceled"}')
    else assert.ok(tools[i].startsWith('Command exited with code ' + code + '.'))
    assert.ok(tools[commands.length + i].includes('Status: ' + (code == null ? 'CANCELED' : 'DONE')))
  }
})

test('background nonzero exit has a result, signal cancellation has one passive notice', async () => {
  for (const [line, canceled] of [[selfSignal('TERM'), true], ['exit 143', false]]) {
    const { native, candidate } = await pair({
      async respond(_, step) {
        if (!step) return group([command('sleep 1.2; ' + line, { WaitMsBeforeAsync: 500 })])
        if (step === 1) {
          await new Promise(resolve => setTimeout(resolve, 1400))
          return call('manage_task', { Action: 'status', TaskId: 'task-2' }, 'check')
        }
        return { content: 'OK' }
      },
    })
    function timed(trace) {
      const requests = normalized(trace)
      assert.equal(requests.length, 3)
      const reply = requests[2].messages.find(m => m.tool_call_id === 'check')
      assert.ok(reply.content.includes('Status: ' + (canceled ? 'CANCELED' : 'DONE')))
      const notice = canceled ? 'priority=MESSAGE_PRIORITY_LOW' : 'priority=MESSAGE_PRIORITY_HIGH'
      assert.equal(reply.content.split(notice).length, 2)
      if (!canceled) {
        assert.match(reply.content, /Duration: [1-9]\d*s\nCommand exited with code 143\./)
        reply.content = reply.content.replace(/Duration: [1-9]\d*s\n/, 'Duration: <elapsed>\n')
      }
      return requests
    }
    assert.deepEqual(timed(candidate), timed(native))
  }
})

test('a deferred long command saves the timed result at its dispatch index', async () => {
  const outputs = []
  const { native, candidate } = await pair({
    respond: (_, step) => step ? { content: 'OK' } :
      group([command('sleep 1.2; printf "%012345d" 1', { WaitMsBeforeAsync: 500 })]),
    inspect({ app }) {
      const conversation = readdirSync(join(app, 'brain')).find(x => /^[0-9a-f-]{36}$/.test(x))
      const full = readFileSync(join(app, 'brain', conversation, '.system_generated', 'steps', '2', 'output.txt'), 'utf8')
      assert.match(full, /^Duration: [1-9]\d*s\nCommand exited with code 0\.\n\nCommand output:\n0{12344}1$/)
      outputs.push(full.replace(/^Duration: \d+s/, 'Duration: <elapsed>'))
    },
  })
  const requests = normalized(candidate)
  assert.equal(requests.length, 3)
  assert.equal(outputs[0], outputs[1])
  const reference = normalized(native)
  for (const trace of [requests, reference]) {
    const message = trace.at(-1).messages.at(-1)
    assert.match(message.content, /\/steps\/2\/output\.txt/)
    assert.match(message.content, /1\nLog: file:\/\/.+\/tasks\/task-2\.log/)
    message.content = message.content.replace(/Duration: [1-9]\d*s\n/, 'Duration: <elapsed>\n')
  }
  assert.deepEqual(requests, reference)
})

test('PTY exit keeps every trailing byte and assigns separate files to long siblings', async () => {
  const tails = Array.from({ length: 8 }, (_, i) => `turn-${i}-🧪${i}${i}${i}${i}${i}${i}`)
  const text = '界⚙🚀'.repeat(2459)
  const commands = tails.map(marker => command(
    `exec python3 -c "import sys; sys.stdout.write('界⚙🚀'*2459+'${marker}')"`,
  ))
  const { native, candidate } = await pair({
    respond: (_, step) => step ? { content: 'OK' } : group(commands),
    inspect({ app }) {
      const base = join(app, 'brain')
      const id = readdirSync(base).find(s => /^[0-9a-f-]{36}$/.test(s))
      for (const [i, tail] of tails.entries()) {
        const file = join(base, id, '.system_generated', 'steps', String(i + 2), 'output.txt')
        assert.equal(readFileSync(file, 'utf8'), 'Command exited with code 0.\n\nCommand output:\n' + text + tail)
      }
    },
  })
  const actual = normalized(candidate)
  assert.deepEqual(actual, normalized(native))
  for (const [i, tail] of tails.entries()) {
    const message = actual[1].messages.find(m => m.tool_call_id === 't' + i)
    assert.ok(message.content.endsWith(tail))
    assert.ok(!message.content.includes('\uFFFD'))
  }
})
