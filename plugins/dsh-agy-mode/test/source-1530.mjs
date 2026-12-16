// Every test corresponds to a branch in tools/agy1530/contracts.py.
// Expectations come from the original CLI, not from plugin-generated data.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, readFileSync, writeFileSync, truncateSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { call, pair, normalized } from './pair-harness.mjs'

function batch(name, prepare, check, inspect) {
  test(name, async () => {
    let commands
    const { native, candidate } = await pair({
      prepare(env) { commands = prepare(env) },
      respond(_, step) {
        return step === 0
          ? { reasoningOpaque: 'fixture', toolCalls: commands.map(([name, args], i) => ({ name, args, id: 'c' + i })) }
          : { content: 'Done' }
      }, inspect,
    })
    const actual = normalized(candidate)
    assert.equal(actual.length, 2)
    const results = body => body[1].messages.filter(m => m.role === 'tool').map(m => m.content)
    const output = results(actual)
    assert.equal(output.length, commands.length)
    if (native) {
      const reference = normalized(native)
      const expected = results(reference)
      const mismatches = output.flatMap((text, i) => text === expected[i] ? [] : [{
        i, tool: commands[i][0], actual: text.slice(0, 200), native: expected[i]?.slice(0, 200),
      }])
      assert.deepEqual(mismatches, [])
      assert.deepEqual(actual, reference)
    }
    check?.(output)
  })
}

batch('toolbox.go validates nested values, types, required fields and error count', ({ cwd }) => {
  const Path = join(cwd, 'sample')
  writeFileSync(Path, 'unchanged')
  return [
    ['read_file', {}], ['read_file', { Path: 4 }], ['read_file', { Path, StartLine: 1.5 }],
    ['read_file', { Path, EndLine: null }], ['read_file', { Path, Unexpected: 5 }],
    ['edit_file', { Path, Edits: [{}] }], ['edit_file', { Path, Edits: [{ Target: 'unchanged' }] }],
    ['edit_file', { Path, Target: 'x', AllowMultiple: false }], ['write_file', {}],
    ['write_file', { Path: '', Content: 'example' }], ['manage_task', { Action: 'unknown' }],
    ['run_command', { CommandLine: 'true' }], ['schedule', { Prompt: 'hi', DurationSeconds: 1.1 }],
    ['swarm', { action: 'status', n: 0 }], ['ask_question', { questions: [{ question: 'Pick' }] }],
    ['update_steps', { steps: Array.from({ length: 13 }, () => ({})) }],
  ]
}, out => {
  assert.ok(out.every(x => JSON.parse(x).error.includes('tool validation')))
  assert.match(out.at(-1), /\(and 4 more\)/)
}, ({ cwd }) => assert.equal(readFileSync(join(cwd, 'sample'), 'utf8'), 'unchanged'))

batch('read_file.go clamps lines and distinguishes requested offsets from page ends', ({ cwd }) => {
  const Path = join(cwd, 'example')
  writeFileSync(Path, 'one\ntwo\nlast')
  const variants = [
    { StartLine: 0 }, { EndLine: -1 }, { StartLine: 2, EndLine: 1 },
    { StartLine: 10 }, { EndLine: 2 }, { ByteOffset: 5 }, { ByteOffset: 21 },
    { ByteOffset: 22 }, { ByteOffset: -3 }, { StartLine: 8, EndLine: 10, ByteOffset: 7 },
  ]
  return variants.map(args => ['read_file', { Path, ...args }])
}, out => {
  assert.equal(out[3], 'Showing lines 3-3 of 3\n3: last\n(no newline at end of file)')
  assert.equal(out[4], 'Showing lines 1-2 of 3\n1: one\n2: two')
  assert.match(out[7], /21 bytes/)
})

batch('read_file.go BOM, binary sniff, stream splits and continuation', ({ cwd }) => {
  const files = {
    'u8': '\ufeffhello\n🌏\n',
    'u16le': Buffer.from('\ufeff你好\nworld', 'utf16le'),
    'u16be': Buffer.from('\ufeffHello\n', 'utf16le').swap16(),
    'eol': 'a\r\nb\r\n',
    'fake.pdf': 'plain',
    'empty': '\ufeff',
    'raw': Buffer.from([88, 0, 90, 10]),
    'page': 'A'.repeat(46076) + '🚀abcde',
    'wide': 'A'.repeat(65533) + '🚀'.repeat(20000) + '\nend',
    'offset': '🚀hello',
    'multiline': 'X\n'.repeat(42000),
  }
  for (const [name, content] of Object.entries(files)) writeFileSync(join(cwd, name), content)
  const read = (name, args = {}) => ['read_file', { Path: join(cwd, name), ...args }]
  return [
    ...Object.keys(files).slice(0, 7).map(k => read(k)),
    read('page'), read('page', { ByteOffset: 46079 }), read('offset', { ByteOffset: 4 }),
    read('wide', { StartLine: 2 }), read('wide', { StartLine: 1, EndLine: 1, ByteOffset: 110000 }),
    read('multiline', { StartLine: 50000 }), read('multiline', { StartLine: 32767, EndLine: 32770 }),
  ]
}, out => {
  assert.match(out[7], /ByteOffset=46079\./)
  assert.doesNotMatch(out[7], /�/)
  assert.match(out[8], /🚀abcde\n\(no newline/)
  assert.match(out[10], /2: end/)
})

batch('text_encoding.go and edit_file.go preserve encoding and normalize homogeneous line endings', ({ cwd }) => {
  const files = {
    cr: 'one\r\ntwo\r\n',
    mix: 'one\r\ntwo\n',
    le: Buffer.from('\ufeffone\ntwo\n', 'utf16le'),
    be: Buffer.from('\ufeffone\ntwo\n', 'utf16le').swap16(),
    bom: '\ufeffone\ntwo\n',
    append: 'previous', appendcr: 'a\r\nb', replace: '\ufefforiginal',
    repeated: 'cat\ncat\n', eof: 'ok', multi: 'aa\r\nbb\r\ncc\r\n',
  }
  for (const [key, content] of Object.entries(files)) writeFileSync(join(cwd, key), content)
  const edit = (key, args) => ['edit_file', { Path: join(cwd, key), ...args }]
  const write = (key, args) => ['write_file', { Path: join(cwd, key), ...args }]
  return [
    ...['cr', 'mix', 'le', 'be', 'bom'].map(n => edit(n, { Target: 'one\ntwo', Replacement: 'a\nb' })),
    write('append', { Append: true, Content: 'tail' }),
    write('appendcr', { Append: true, Content: 'c\nd' }),
    write('replace', { Overwrite: true, Content: 'new' }),
    write('script.ps1', { Content: '中文' }),
    edit('repeated', { Target: 'cat' }), edit('eof', { Target: 'ok', Replacement: 'ok\n' }),
    edit('multi', { Edits: [{ Target: 'aa\nbb', Replacement: 'AA\nBB' }, { Target: 'cc', Replacement: 'CC' }] }),
  ]
}, null, ({ cwd }) => {
  const contents = name => readFileSync(join(cwd, name))
  assert.equal(contents('cr').toString(), 'a\r\nb\r\n')
  assert.equal(contents('mix').toString(), 'one\r\ntwo\n')
  assert.equal(contents('le').toString('utf16le'), '\ufeffa\nb\n')
  assert.equal(contents('be').swap16().toString('utf16le'), '\ufeffa\nb\n')
  assert.equal(contents('bom').toString(), '\ufeffa\nb\n')
  assert.equal(contents('append').toString(), 'previous\ntail')
  assert.equal(contents('appendcr').toString(), 'a\r\nb\r\nc\r\nd')
  assert.equal(contents('replace').toString(), '\ufeffnew')
  assert.equal(contents('script.ps1').toString(), '\ufeff中文')
  assert.equal(contents('multi').toString(), 'AA\r\nBB\r\nCC\r\n')
})

batch('read_file.go rejects oversized sparse files and non-regular nodes before reading', ({ cwd }) => {
  const big = join(cwd, 'sparse')
  const fifo = join(cwd, 'queue')
  writeFileSync(big, '')
  truncateSync(big, 104857601)
  execFileSync('mkfifo', [fifo])
  return [['read_file', { Path: big }], ['read_file', { Path: fifo }]]
}, out => {
  assert.match(out[0], /104857601 bytes \/ 100.0 MB.*100 MB limit/)
  assert.match(out[1], /device, pipe, or socket/)
})

batch('schedule.go validates alternatives and timer cancellation conditions', () => [
  {}, { DurationSeconds: 0 }, { DurationSeconds: -1 },
  { DurationSeconds: 1, MaxIterations: 1 }, { DurationSeconds: 1, ExactTiming: true },
  { DurationSeconds: 1, IsDaemon: true }, { DurationSeconds: 1, TimerCondition: 'unknown' },
  { DurationSeconds: 1, CronExpression: '* * * * *' }, { CronExpression: 'bad' },
  { CronExpression: '* * * * *', TimerCondition: 'never' },
  { CronExpression: 'bad', MaxIterations: -2 },
].map(args => ['schedule', { Prompt: 'demo', ...args }]), out => assert.ok(out.every(x => JSON.parse(x).error)))

batch('schedule_args.go validates calendar bounds and descriptors', () => [
  'bad expression', '61 * * * *', '0 0 * *', '*/0 * * * *', '*/3 * * * 6-2', '* * * * * *',
  '0 0 * * 0-7', '0 0 0 * *', 'x * * * *', '@every invalid', '@reboot', 'TZ=UTC', '   ',
].map(CronExpression => ['schedule', { Prompt: 'demo', CronExpression, IsDaemon: true }]),
out => assert.ok(out.every(x => JSON.parse(x).error)))

batch('manage_task.go resolves local and qualified IDs against existing and pending steps', () => [
  ['kill'], ['send_input', 'task-0'], ['status', 'invalid'], ['status', 'task-0'], ['status', 'task-1'],
  ['kill', 'task-1'], ['status', 'task-008'], ['status', 'task-11'], ['status', 'task-999'],
  ['status', 'foreign/task-1'], ['status', 'foreign/task-1a'], ['status', 'a/bad'], ['status', 'task--3'],
].map(([Action, TaskId]) => ['manage_task', { Action, TaskId }]), out => {
  assert.match(out[3], /Status: DONE/)
  assert.match(out[6], /Status: RUNNING/)
  assert.match(out[7], /Status: PENDING/)
})

test('timer conflict, managed cancellation and completion status', async () => {
  const { native, candidate } = await pair({
    respond(body, step) {
      if (step === 0) return { reasoningOpaque: 'first', toolCalls: [0, 1].map(i => ({ id: 'schedule' + i, name: 'schedule',
        args: { Prompt: 'demo', DurationSeconds: 6, TimerCondition: 'any' } })) }
      if (step === 1) return { reasoningOpaque: 'again' + step, toolCalls: ['status', 'kill'].map(action => ({
        id: action, name: 'manage_task', args: { Action: action, TaskId: 'task-2' },
      })) }
      if (step === 2) return { reasoningOpaque: 'again' + step, toolCalls: ['status', 'kill'].map(action => ({
        id: action + 'again', name: 'manage_task', args: { Action: action, TaskId: 'task-2' },
      })) }
      return { content: 'OK' }
    },
  })
  const last = normalized(candidate).at(-1)
  const tool = id => last.messages.find(m => m.tool_call_id === id).content
  assert.match(tool('schedule1'), /conflicting early termination/)
  assert.match(tool('status'), /Status: RUNNING/)
  assert.match(tool('statusagain'), /Status: DONE/)
  assert.match(tool('killagain'), /nothing to kill/)
  if (native) assert.deepEqual(normalized(candidate), normalized(native))
})

test('schedule.go cron wakes for each iteration and sends a final completion message', async () => {
  const { native, candidate } = await pair({
    respond: (_, i) => i === 0 ? { reasoningOpaque: 'timer', toolCalls: [{ id: 'timer', name: 'schedule', args: {
      // The next tick is computed from a whole-second boundary. A 1s
      // cadence can legitimately deliver its first notification on the
      // tool response. Leave a full second for the intervening model turn.
      Prompt: 'demo', CronExpression: '@every 2s', MaxIterations: 2, ExactTiming: true,
    } }] } : { content: 'OK' },
  })
  const messages = normalized(candidate).at(-1).messages
  const text = messages.filter(m => m.role === 'user').map(m => m.content)
  assert.match(text.at(-3), /demo \(iteration 1\)/)
  assert.match(text.at(-2), /demo \(iteration 2\)/)
  assert.match(text.at(-1), /maximum of 2 iterations/)
  if (native) assert.deepEqual(normalized(candidate), normalized(native))
})

for (const codes of [
  ['CONTINUATION', 'MODEL_ARMOR', 'PUP_LIMITED_DISABLED', 'ESCALATION'],
  ['MAX_TOKENS', 'SAFETY', 'MALFORMED_FUNCTION_CALL', 'UNEXPECTED_TOOL_CALL'],
]) {
  test('response.go and run.go stop details ' + codes.join(', '), async () => {
    const { native, candidate } = await pair({
      respond: (_, step) => step === 4 ? { content: 'Done' } :
        { content: 'partial', finishReason: codes[step], detail: 'test detail ' + step },
    })
    assert.equal(candidate.bodies.length, 5)
    for (let i = 1; i <= 4; i++) {
      const messages = candidate.bodies[i].messages
      assert.match(messages.at(-1).content, new RegExp('test detail ' + (i-1) + '\n'))
      assert.match(messages.at(-1).content, new RegExp('Retries remaining: ' + (4-i)))
      assert.equal(messages.some(m => m.role === 'assistant'), false)
    }
    if (native) assert.deepEqual(normalized(candidate), normalized(native))
  })
}

for (const finishReason of ['MISSING_THOUGHT_SIGNATURE', 'FINISH_REASON_UNSPECIFIED']) {
  test('response.go normal end ' + finishReason, async () => {
    const { native, candidate } = await pair({ respond: () => ({ content: 'Complete', finishReason }) })
    assert.equal(candidate.bodies.length, 1)
    assert.match(candidate.result.stdout, /Complete/)
    if (native) assert.deepEqual(normalized(candidate), normalized(native))
  })
}

test('provider boundary for unsigned tool history', async () => {
  const { native, candidate } = await pair({
    respond: (_, step) => step ? { content: 'OK' } :
      { toolCalls: [{ id: 'unsigned', name: 'manage_task', args: { Action: 'list' } }] },
  })
  const a = normalized(candidate)
  assert.equal(a[1].messages[2].reasoning_opaque, undefined)
  if (native) {
    const b = normalized(native)
    // genaisdk/request.go:500-501 inserts a Google-specific fallback.
    // The DSH CAPI route must not invent a provider signature.
    const message = b[1].messages[2]
    assert.equal(message.reasoning_opaque, 'skip_thought_signature_validator')
    delete message.reasoning_opaque
    assert.deepEqual(a, b)
  }
})


batch('agentname.Validate, direct recipient errors and inactive child management', () => {
  const define = (Name, Description = 'Review') => ['define_subagent', { Name, Description, SystemPrompt: 'Check' }]
  const manage = (Action, ConversationIds) => ['manage_subagents', { Action, ConversationIds }]
  const invoke = extra => ['invoke_subagent', { TypeName: 'missing', Prompt: 'test', Role: 'role', ...extra }]
  const send = Recipient => ['send_message', { Recipient, Message: 'sample' }]
  return [
    define('self'), define('research'), define('image-generator'), define('a.b'),
    define('a.b', 'replacement'), define('A-B'), define('A B'), define('工作'), define('.'), define('..'),
    define('x/y'), define('z\\v'), define('a'.repeat(64)), define('a'.repeat(65)), define('_bad'),
    invoke({}), invoke({ TypeName: '' }), invoke({ Prompt: '' }), invoke({ Workspace: 'unknown' }),
    manage('kill'), manage('kill', ['no-agent']), manage('kill', []), manage('kill_all'), manage('list'),
    send('not-a-test-conversation'), send('test/task-1'), send('@children'),
  ]
}, out => {
  assert.match(out[3], /defined successfully/)
  assert.match(out[4], /already exists/)
  assert.match(out[13], /65 bytes, limit is 64/)
  assert.match(out[20], /nothing was killed/)
})

test('invoke_subagent empty role fallback, idle signal and atomic kill list', async () => {
  const { native, candidate } = await pair({
    async respond(body, step) {
      if (!step) return call('invoke_subagent', { Role: '', TypeName: 'self', Prompt: 'work' }, 'invoke')
      if (body.messages[0].content.includes('<subagent_reminder>')) {
        await new Promise(resolve => setTimeout(resolve, 300))
        return { content: 'done from child' }
      }
      const result = id => body.messages.find(m => m.tool_call_id === id)?.content
      if (!result('invoke') || result('invoke').includes('error')) return { content: 'failed' }
      const id = result('invoke').match(/"conversationId":\s*"([^"]+)"/)[1]
      if (!result('busy')) return call('manage_subagents', { Action: 'list' }, 'busy')
      if (!result('attempt')) {
        await new Promise(resolve => setTimeout(resolve, 750))
        return call('manage_subagents', { Action: 'kill', ConversationIds: [id, 'missing'] }, 'attempt')
      }
      if (!result('idle')) return call('manage_subagents', { Action: 'list' }, 'idle')
      if (!result('kill')) return call('manage_subagents', { Action: 'kill', ConversationIds: [id, id] }, 'kill')
      if (!result('after')) return call('manage_subagents', { Action: 'list' }, 'after')
      return { content: 'OK' }
    },
  })
  const results = trace => normalized(trace).filter(b => b.messages[0].content.includes('Conversation ID: <conv-0>'))
    .at(-1).messages.filter(m => m.role === 'tool').map(m => m.content.replace(
      /"lastStepTime":"([\d\-T:]+Z)"/g, (_, stamp) => {
        assert.ok(Number.isFinite(Date.parse(stamp)))
        return '"lastStepTime":"<time>"'
      }))
  const out = results(candidate)
  if (native) assert.deepEqual(out, results(native))
  assert.match(out[1], /"role":"self".*"state":"running"/)
  assert.match(out[2], /nothing was killed/)
  assert.match(out[3], /"state":"idle"/)
  assert.match(out[4], /Successfully killed 2 subagent.*\nKilled roles: self, self/)
  assert.match(out[5], /0 active subagent/)
})

test('discard tool deltas on a length stop and execute the subsequent complete call only', async () => {
  const { native, candidate } = await pair({
    respond(_, step, { cwd }) {
      if (step < 2) {
        const args = { Path: join(cwd, 'discarded'), Content: 'partial' }
        return { ...call('write_file', args, 'truncated-' + step), finishReason: 'length' }
      }
      if (step === 2) return call('write_file', { Path: join(cwd, 'accepted'), Content: 'complete' }, 'accepted')
      return { content: 'Done' }
    },
    inspect({ cwd }) {
      assert.equal(existsSync(join(cwd, 'discarded')), false)
      assert.equal(readFileSync(join(cwd, 'accepted'), 'utf8'), 'complete')
    },
  })
  const requests = normalized(candidate)
  assert.equal(requests.length, 4)
  assert.match(requests[1].messages.at(-1).content, /Retries remaining: 3$/)
  assert.match(requests[2].messages.at(-1).content, /Retries remaining: 2$/)
  assert.equal(requests[3].messages.filter(m => m.role === 'tool').length, 1)
  assert.doesNotMatch(JSON.stringify(requests[3].messages), /truncated-[01]/)
  if (native) assert.deepEqual(requests, normalized(native))
})

test('machine_hooks.go resets rejected-output budget on an empty STOP before posthook recovery', async () => {
  const { native, candidate } = await pair({
    respond(_, i) {
      if (i === 0 || i === 2) return { content: 'discard', finishReason: 'length' }
      if (i === 1) return { content: '', finishReason: 'stop' }
      return { content: 'OK' }
    },
  })
  const requests = normalized(candidate)
  assert.equal(requests.length, 4)
  const retry = requests[1].messages.at(-1)
  assert.match(retry.content, /Retries remaining: 3$/)
  assert.match(requests[2].messages.at(-1).content, /model output must contain/)
  assert.deepEqual(requests[3].messages.at(-1), retry)
  if (native) assert.deepEqual(requests, normalized(native))
})

test('an early cron notification and its completion attach to the last tool exactly once', async () => {
  const { native, candidate } = await pair({
    respond: (_, i) => i === 0 ? { reasoningOpaque: 'timer', toolCalls: [
      { name: 'schedule', id: 'timer', args: {
        Prompt: 'tick', CronExpression: '@every 1s', MaxIterations: 1, ExactTiming: true,
      } },
      { name: 'run_workflow', id: 'pause', args: {
        Script: 'import asyncio\nawait asyncio.sleep(1.3)', Description: 'Hold a step', WaitMsBeforeAsync: 8000,
      } },
    ] } : { content: 'OK' },
  })
  const requests = normalized(candidate)
  assert.equal(requests.length, 2)
  const tail = requests[1].messages.at(-1)
  assert.equal(tail.tool_call_id, 'pause')
  assert.equal(tail.content.match(/content=tick \(iteration 1\)/g)?.length, 1)
  assert.equal(tail.content.match(/content=Cron schedule completed/g)?.length, 1)
  assert.ok(tail.content.indexOf('content=tick') < tail.content.indexOf('content=Cron'))
  if (native) assert.deepEqual(requests, normalized(native))
})
