// Run in a disposable Linux container with an actual PTY, CLI and DSH.
// The build host may not grant pseudo-terminal access to both CLIs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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

test('clamped async wait, local task alias and background command status', async () => {
  const { native, candidate } = await pair({
    async respond(_, i) {
      if (!i) return group([command('printf "ready"; sleep 15', { WaitMsBeforeAsync: 20 })])
      if (i < 3) return call('manage_task', { Action: i === 1 ? 'status' : 'kill', TaskId: 'task-2' }, 'act' + i)
      if (i === 3) {
        await new Promise(resolve => setTimeout(resolve, 250))
        return call('manage_task', { Action: 'status', TaskId: 'task-2' }, 'late')
      }
      if (i === 4) return call('manage_task', { Action: 'list' }, 'list')
      return { content: 'OK' }
    },
  })
  const byId = (req, id) => req.messages.find(m => m.tool_call_id === id).content
  const expected = normalized(native)
  const actual = normalized(candidate)
  for (const [step, id] of [[1, 't0'], [2, 'act1'], [3, 'act2'], [4, 'late'], [5, 'list']]) {
    assert.equal(byId(actual[step], id), byId(expected[step], id))
  }
  assert.ok(byId(actual[1], 't0').includes('ready'))
  assert.match(byId(actual[4], 'late'), /Status: CANCELED/)
  const full = JSON.stringify(actual.at(-1))
  assert.equal(full.split('priority=MESSAGE_PRIORITY_LOW').length, 2)
  assert.deepEqual(actual, expected)
})
