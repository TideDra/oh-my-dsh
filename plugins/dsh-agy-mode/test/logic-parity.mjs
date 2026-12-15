// Compare the next requests, terminal values and side effects of the same
// event sequence. The Go executable and DSH run in separate temporary homes.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { normalized, pair } from './pair-harness.mjs'
import { AGY_FINISH_FEEDBACK } from '../src/finish.js'
import { AGY_EMPTY_MODEL_OUTPUT_ERROR_TEXT } from '../src/envelopes.js'

const schema = {
  type: 'object', properties: { answer: { type: 'integer' } },
  required: ['answer'], additionalProperties: false,
}
const finish = answer => ['finish', { answer }]
const wake = ['schedule', { Prompt: 'wake', DurationSeconds: 1 }]
const list = ['manage_task', { Action: 'list' }]
const write = (Path, Content) => ['write_file', { Path, Content, Overwrite: true }]
const invalidEdit = ['edit_file', { Path: 'record', Edits: [{ Target: 'old' }] }]
const unknown = ['bad_tool', { s: 1 }]
const rejected = ['edit_file', { Path: 'record', Target: 'missing', Replacement: 'test' }]
const thought = { content: '', reasoningText: 'Compute candidate', reasoningOpaque: 'split-signature' }
const example = { content: 'Done' }
const empty = { content: '' }
const stop = finishReason => ({ content: 'discarded', finishReason })

function generate(step, index, cwd) {
  if (!Array.isArray(step)) return step
  const failed = typeof step.at(-1) === 'string'
  const calls = failed ? step.slice(0, -1) : step
  return {
    reasoningOpaque: 'test-signature-' + index,
    ...(failed ? { finishReason: step.at(-1) } : {}),
    // Intentionally reuse all call IDs in subsequent batches.
    toolCalls: calls.map(([name, args], i) => ({
      name, id: 'id-' + i, args: args.Path ? { ...args, Path: join(cwd, args.Path) } : args,
    })),
  }
}

function readSteps(app) {
  const brain = join(app, 'brain')
  const logs = readdirSync(brain, { recursive: true }).filter(s => s.endsWith('/transcript_full.jsonl'))
  assert.equal(logs.length, 1)
  return readFileSync(join(brain, logs[0]), 'utf8').trim().split('\n').map(line => JSON.parse(line))
}

function results(trace) {
  return trace.result.stdout.trim().split('\n').map(line => JSON.parse(line))
    .filter(e => e.type === 'tool_result' && !e.isError)
}

function checkRequests(traces, count) {
  assert.equal(traces.candidate.bodies.length, count)
  const requests = normalized(traces.candidate)
  if (traces.native) {
    assert.equal(traces.native.bodies.length, count)
    const reference = normalized(traces.native)
    for (let i = 0; i < requests.length; i++) {
      assert.deepEqual(requests[i], reference[i], 'request ' + (i + 1))
    }
  }
  return requests
}

function scenario(label, steps, { answer, files, replies } = {}) {
  test(label, async () => {
    const traces = await pair({
      schema: answer == null ? undefined : schema,
      prepare({ cwd }) { writeFileSync(join(cwd, 'record'), 'old') },
      respond(_, i, { cwd }) {
        assert.ok(i < steps.length, 'unexpected extra request ' + i)
        return generate(steps[i], i, cwd)
      },
      inspect({ cwd }) {
        const expected = { record: 'old', ...files }
        for (const name of ['record', 'one', 'two', 'bad', 'tail']) {
          const file = join(cwd, name)
          assert.equal(existsSync(file) ? readFileSync(file, 'utf8') : undefined, expected[name], name)
        }
      },
    })
    checkRequests(traces, steps.length)
    if (answer == null) return
    if (traces.native) assert.deepEqual(JSON.parse(traces.native.result.stdout).structured_output, { answer })
    // DSH publishes all committed results. Only successful finish values
    // participate in choosing the final answer.
    const answers = results(traces.candidate).flatMap(e => {
      if (!e.result?.startsWith('{"answer":')) return []
      return [JSON.parse(e.result).answer]
    })
    assert.deepEqual(answers, replies ?? [answer])
    assert.equal(answers.at(-1), answer)
  })
}

describe('batch, structured finish and wake decisions', { concurrency: 2 }, () => {
  scenario('write after finish', [[finish(1), write('tail', 'value')]], { answer: 1, files: { tail: 'value' } })
  scenario('finish between writes', [[write('one', '1'), finish(1), write('tail', 'value')]],
    { answer: 1, files: { one: '1', tail: 'value' } })
  scenario('invalid finish with write', [[finish('bad'), write('one', '1')], [finish(2)]],
    { answer: 2, files: { one: '1' } })
  scenario('last successful finish wins', [[finish(1), finish(2)]], { answer: 2, replies: [1, 2] })
  scenario('valid before invalid', [[finish(1), finish('bad')]], { answer: 1 })
  scenario('invalid before valid', [[finish('bad'), finish(1)]], { answer: 1 })
  scenario('retry invalid calls independently of output budget',
    [[finish('oops')], [finish('oops')], [finish('oops')], [finish('oops')], [finish(9)]], { answer: 9 })
  scenario('force invocation after invalid call',
    [[finish('bad')], example, example, example, [finish(9)]], { answer: 9 })
  scenario('missing required answer', [[['finish', {}]], [finish(1)]], { answer: 1 })
  scenario('extra property', [[['finish', { extra: 1, answer: 1 }]], [finish(2)]], { answer: 2 })
  scenario('truncated finish', [[finish(1), 'length'], [finish(2)]], { answer: 2 })
  scenario('blocked finish', [[finish(2), 'SAFETY'], [finish(4)]], { answer: 4 })
  scenario('finish before timer', [[finish(1), wake], example], { answer: 1 })
  scenario('timer before finish', [[wake, finish(1)], example], { answer: 1 })
  scenario('new finish on wake', [[finish(1), wake], [finish(9)]], { answer: 9, replies: [1, 9] })
  scenario('invalid finish on wake', [[finish(1), wake], [finish('bad')], example], { answer: 1 })
  scenario('unknown alone', [[unknown], example])
  scenario('unknown then write', [[unknown, write('record', 'ok')], example], { files: { record: 'ok' } })
  scenario('invalid sibling', [[write('one', '1'), invalidEdit, write('two', '2')], example],
    { files: { one: '1', two: '2' } })
  scenario('same call id across requests', [[write('record', 'pass1')], [write('record', 'pass2')], example],
    { files: { record: 'pass2' } })
  scenario('silent rejection with write', [[write('bad', 'no'), 'MALFORMED_RESPONSE'], [write('one', 'yes')], example],
    { files: { one: 'yes' } })
  scenario('length rejection with write', [[write('bad', 'no'), 'length'], [write('record', 'yes')], example],
    { files: { record: 'yes' } })
  scenario('reset after valid call', [stop('length'), stop('SAFETY'), [write('record', 'yes')], stop('length'), example],
    { files: { record: 'yes' } })
  scenario('reset after tool execution failure', [stop('length'), [rejected], stop('SAFETY'), example])
  scenario('silent stops consume the same budget', [stop('MALFORMED_RESPONSE'), stop('OTHER'), stop('length'), example])
})

describe('recovery, task numbers and history', { concurrency: 2 }, () => {
  for (const [name, prefix, index, structured] of [
    ['normal', [], 2], ['length', [stop('length')], 4], ['empty', [empty], 4],
    ['generation error', [stop('LANGUAGE')], 3], ['unknown stop', [stop('OTHER')], 3],
    ['blocked', [stop('SAFETY')], 4], ['mixed', [stop('length'), empty, stop('length')], 8],
    ['rejected tool delta', [[list, 'length']], 4], ['signed thought', [thought], 4],
    ['invalid tool', [[unknown]], 4], ['reminder', [example], 4, true],
    ['two reminders with a tool', [example, [list], example], 8, true],
  ]) {
    test(name + ' then timer', async () => {
      const logs = {}
      const steps = [...prefix, [wake], structured ? [finish(1)] : example, structured ? [finish(2)] : example]
      const traces = await pair({
        schema: structured ? schema : undefined,
        respond(_, i, { cwd }) { return generate(steps[i] ?? example, i, cwd) },
        inspect({ app, native }) {
          logs[native ? 'native' : 'candidate'] = readSteps(app).slice(0, index)
            .map(e => [e.step_index, e.type, e.status, e.error])
        },
      })
      const requests = checkRequests(traces, steps.length)
      const result = requests[prefix.length + 1].messages.findLast(m => m.role === 'tool')
      assert.ok(result.content.includes('/task-' + index + '\n'), 'wrong timer index')
      if (logs.native) assert.deepEqual(logs.candidate, logs.native)
    })
  }

  for (const [name, step] of [
    ['unsigned thought', { ...thought, reasoningOpaque: '' }],
    ['signature without thought', { content: '', reasoningOpaque: 'opaque' }],
    ['signed thought', thought],
  ]) {
    test(name + ' does not shift the next signature', async () => {
      const steps = [step, [list], example]
      const traces = await pair({ respond: (_, i, { cwd }) => generate(steps[i], i, cwd) })
      const requests = checkRequests(traces, 3)
      assert.equal(requests[1].messages.at(-1).content, AGY_EMPTY_MODEL_OUTPUT_ERROR_TEXT)
      const actions = requests[2].messages.filter(m => m.role === 'assistant')
      assert.equal(actions.at(-1).reasoning_opaque, 'test-signature-1')
      assert.equal(actions.length, step === thought ? 2 : 1)
    })
  }

  test('a successful structured error object is independent of validation feedback', async () => {
    const answer = { error: 'Encountered error in tool validation: the user supplied this string' }
    const traces = await pair({
      schema: { type: 'object', properties: { error: { type: 'string' } }, required: ['error'] },
      respond: (_, i, { cwd }) => i ? example : generate([['finish', answer], wake], i, cwd),
    })
    const requests = checkRequests(traces, 2)
    const reply = requests[1].messages.find(m => m.role === 'tool' && m.tool_call_id === 'id-0')
    assert.equal(reply.content, AGY_FINISH_FEEDBACK)
    assert.deepEqual(JSON.parse(results(traces.candidate).find(e => e.callId === 'id-0').result), answer)
    if (traces.native) assert.deepEqual(JSON.parse(traces.native.result.stdout).structured_output, answer)
  })

  for (const code of ['LANGUAGE', 'TOO_MANY_TOOL_CALLS', 'OTHER', 'MAX_TOKENS', 'SAFETY', 'MALFORMED_FUNCTION_CALL']) {
    test(code + ' exhausts with no extra feedback step', async () => {
      const logs = {}
      const traces = await pair({
        success: false, respond: () => ({ ...stop(code), detail: 'reason detail' }),
        inspect({ native, result, app }) {
          assert.notEqual(result.code, 0)
          assert.match(result.stderr + result.stdout, /Output retries exhausted after 4 attempts/)
          logs[native ? 'native' : 'candidate'] = readSteps(app).map(s => [s.type, s.status, s.error])
        },
      })
      checkRequests(traces, 5)
      if (logs.native) assert.deepEqual(logs.candidate, logs.native)
      const last = logs.candidate.at(-1)
      assert.deepEqual(last.slice(0, 2), ['PLANNER_RESPONSE', 'ERROR'])
      assert.match(last[2], /: reason detail$/)
    })
  }
})

describe('background workflow settlement', { concurrency: 2 }, () => {
  const workflow = (script, wait = 10) => ['run_workflow', {
    Script: script, WaitMsBeforeAsync: wait, Description: 'Example',
  }]
  const status = ['manage_task', { Action: 'status', TaskId: 'task-2' }]
  const launched = 'import asyncio\nawait asyncio.sleep(1.1)\n'

  test('an error wakes the same task with the execution error, partial output and log', async () => {
    const steps = [[workflow(launched + 'print("before")\nraise ValueError("sample")')], example, [status], example]
    const traces = await pair({ respond: (_, i, { cwd }) => generate(steps[i] ?? example, i, cwd) })
    const requests = checkRequests(traces, 4)
    const wake = requests[2].messages.at(-1)
    assert.match(wake.content, /priority=MESSAGE_PRIORITY_HIGH content=Task id ".+" failed with result:\nEncountered error in tool execution:/)
    assert.match(wake.content, /ValueError: sample/)
    assert.match(wake.content, /Output:\nbefore\nLog: /)
    assert.match(requests[3].messages.at(-1).content, /Status: ERROR/)
  })

  test('a kill is acknowledged separately and its completion stays passive', async () => {
    const steps = [[workflow('import asyncio\nawait asyncio.sleep(12)')],
      [['manage_task', { Action: 'kill', TaskId: 'task-2' }]], [status], [status], example]
    const traces = await pair({ async respond(_, i, { cwd }) {
      // Let the process exit while generation is active. The next tool
      // result must carry the pending low-priority notification once.
      if (i === 2) await new Promise(resolve => setTimeout(resolve, 900))
      return generate(steps[i] ?? example, i, cwd)
    } })
    const requests = checkRequests(traces, 5)
    assert.match(requests[2].messages.at(-1).content, /cancelled\.$/)
    assert.match(requests[3].messages.at(-1).content, /Status: CANCELED/)
    const last = JSON.stringify(requests.at(-1).messages)
    assert.equal(last.split('priority=MESSAGE_PRIORITY_LOW').length, 2)
    assert.match(last, /Tool execution was canceled/)
  })

  for (const deferred of [false, true]) {
    test((deferred ? 'deferred' : 'immediate') + ' spill uses the planned tool index and UTF-8 bytes', async () => {
      const value = 'z😸中'.repeat(1600)
      const steps = [[workflow((deferred ? launched : '') + 'print("z😸中"*1600)', deferred ? 10 : 5000)], example]
      const full = []
      const traces = await pair({
        respond: (_, i, { cwd }) => generate(steps[i] ?? example, i, cwd),
        inspect({ app }) {
          const base = join(app, 'brain')
          const id = readdirSync(base).find(x => /^[0-9a-f-]{36}$/.test(x))
          const directory = join(base, id, '.system_generated', 'steps')
          const text = readFileSync(join(directory, '2', 'output.txt'), 'utf8')
          if (deferred) assert.match(text, /^Duration: [1-9]\d*s\n/)
          full.push(text.replace(/^Duration: [1-9]\d*s\n/, ''))
        },
      })
      for (const result of full) assert.equal(result, 'Workflow "Example" completed.\nOutput:\n' + value)
      const inspect = trace => {
        const requests = normalized(trace)
        assert.equal(requests.length, deferred ? 3 : 2)
        const item = requests.at(-1).messages.at(-1)
        assert.match(item.content, /\/steps\/2\/output\.txt/)
        assert.ok(!item.content.includes('\uFFFD'))
        if (deferred) {
          assert.match(item.content, /Duration: [1-9]\d*s\n/)
          item.content = item.content.replace(/Duration: [1-9]\d*s\n/, 'Duration: <elapsed>\n')
        }
        return requests
      }
      const actual = inspect(traces.candidate)
      if (traces.native) assert.deepEqual(actual, inspect(traces.native))
    })
  }
})
