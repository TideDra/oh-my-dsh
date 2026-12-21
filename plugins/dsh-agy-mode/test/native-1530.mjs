import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readdirSync, existsSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { call, pair, normalized, hasNative } from './pair-harness.mjs'
import { AGY_MAIN_15_TOOL_NAMES, buildFinishToolSpec } from '../src/schemas.js'

console.log(hasNative ? 'Comparing native 1.5.30 and isolated DSH' : 'DSH only. Native 1.5.30 unavailable.')
const check = (native, candidate) => {
  if (native) assert.deepEqual(normalized(candidate), normalized(native))
}

for (const [model, effort, prompt] of [
  ['gemini-4-hydrogen', 'xhigh', '/plan Design the demo'],
  ['gemini-4-hydrogen', 'xhigh', '/grill-me Clarify the demo'],
  ['gemini-4-hydrogen', 'xhigh', '/plan /grill-me Design and clarify'],
  ['gemini-4-hydrogen', 'high', 'Design with the switch'],
  ['gemini-4-neon', 'xhigh', 'Inspect the example'],
  ['gemini-4-argon', 'medium', 'Summarize the sample'],
  ['gemini-4-carbon', 'low', 'Read the question'],
  ['gemini-3.8-flash', 'high', 'Use a short answer'],
]) {
  test(model + ' / ' + effort + ' / ' + prompt, async () => {
    const mode = prompt.endsWith('switch') ? 'plan' : 'auto'
    const { native, candidate } = await pair({ model, effort, prompt, mode, respond: () => ({ content: 'OK' }) })
    assert.equal(candidate.bodies.length, 1)
    const [first] = candidate.bodies
    assert.deepEqual(first.tools.map(t => t.function.name), AGY_MAIN_15_TOOL_NAMES)
    assert.equal(first.model, model)
    assert.equal(first.reasoning_effort, effort)
    assert.equal(first.messages[1].content.includes('<PLAN>'), mode === 'plan' || prompt.includes('/plan'))
    assert.equal(first.messages[1].content.includes('<GRILL_ME>'), prompt.includes('/grill-me'))
    check(native, candidate)
  })
}

for (const stops of [
  ['IMAGE_OTHER', 'OTHER', 'MALFORMED_RESPONSE', 'UNEXPECTED_TOOL_CALL'],
  ['IMAGE_RECITATION', 'UNKNOWN_REASON', 'NO_IMAGE', 'length'],
  ['TOO_MANY_TOOL_CALLS', 'MALFORMED_FUNCTION_CALL', 'LANGUAGE', 'IMAGE_PROHIBITED_CONTENT'],
]) {
  test('shared recovery budget ' + stops.join('/'), async () => {
    const { native, candidate } = await pair({ respond: (_, step) =>
      step < stops.length ? { content: 'discard me', finishReason: stops[step] } : { content: 'RECOVERED' } })
    assert.match(candidate.result.stdout, /RECOVERED/)
    assert.equal(candidate.bodies.length, stops.length + 1)
    for (const body of candidate.bodies) assert.doesNotMatch(JSON.stringify(body.messages), /discard me/)
    assert.match(candidate.bodies.at(-1).messages.at(-1).content, /Retries remaining: 0/)
    check(native, candidate)
  })
}

test('unclassified provider stops retry the identical request, at most four times', async () => {
  const { native, candidate } = await pair({
    success: false, respond: () => ({ content: '', finishReason: 'MALFORMED_RESPONSE' }),
  })
  assert.notEqual(candidate.result.code, 0)
  assert.equal(candidate.bodies.length, 5)
  for (const body of candidate.bodies) assert.deepEqual(body, candidate.bodies[0])
  check(native, candidate)
})

test('schema references stay local and the finish contract survives the host', async () => {
  for (const keyword of ['$ref', '$schema', '$dynamicRef']) {
    for (const path of ['file:///sample.json', 'nested.json', 'https://example.invalid/sample']) {
      assert.throws(() => buildFinishToolSpec({
        type: 'object', properties: { name: { [keyword]: path } },
      }), /external/)
    }
  }
  assert.throws(() => buildFinishToolSpec({ type: 'string' }), /object/)
  const schema = { type: 'object', properties: { text: { $ref: '#/$defs/s' } },
    required: ['text'], $defs: { s: { type: 'string' } } }
  const { native, candidate } = await pair({ schema,
    respond: () => call('finish', { text: 'done' }) })
  assert.equal(candidate.bodies.length, 1)
  assert.deepEqual(candidate.bodies[0].tools.at(-1).function.parameters, schema)
  const events = candidate.result.stdout.trim().split('\n').map(line => JSON.parse(line))
  const finish = events.find(ev => ev.type === 'tool_result' && ev.callId === 'call_1')
  assert.ok(finish && !finish.isError)
  assert.deepEqual(JSON.parse(finish.result), { text: 'done' })
  if (native) assert.deepEqual(JSON.parse(native.result.stdout).structured_output, JSON.parse(finish.result))
  check(native, candidate)
})

const workflow = (Script, Description = 'Sample') =>
  call('run_workflow', { Script, Description, WaitMsBeforeAsync: 9500 }, 'wf')
const noWorkspaces = ({ app }) => {
  const path = join(app, 'workspaces')
  if (existsSync(path)) assert.deepEqual(readdirSync(path), [])
}
const output = trace => trace.bodies.at(-1).messages.find(m => m.tool_call_id === 'wf')?.content
for (const [name, script, turns] of [
  ['one shot', [
    'a = agent("single", {"type":"string"})', 'log(a.conversation_id)',
    'v = await a', 'log(a.conversation_id)', 'assert v == await a', 'print(v)',
  ], 1],
  ['reusable', [
    'a = agent("standing", {"type":"string"})', 'print(a.conversation_id)',
    'print(await a("first"))', 'print(a.conversation_id)',
    'print(await a("second"))', 'print(a.conversation_id)',
  ], 2],
  ['after failure', [
    'a = agent("failed", {"type":"string"},role="Child")',
    'try: await a', 'except Exception as e: log(str(e), a.conversation_id)',
  ], 4],
]) {
  test('workflow ID ' + name, async () => {
    const { native, candidate } = await pair({
      inspect: noWorkspaces,
      respond(body, step) {
        if (!step) return workflow(script.join('\n'))
        if (body.tools.some(t => t.function.name === 'finish') && name !== 'after failure') {
          return call('finish', { result: 'test' }, 'job' + step)
        }
        return { content: 'OK' }
      },
    })
    assert.equal(candidate.bodies.length, 2 + turns, output(candidate))
    const text = output(candidate)
    const childId = candidate.bodies[1].messages[0].content.match(/Conversation ID: (.*)/)[1]
    assert.ok(text.includes(childId), text)
    assert.ok(text.includes(name === 'after failure' ? 'ended without calling finish' : 'test'))
    check(native, candidate)
  })
}

test('finished tasks are immutable under a late kill', async () => {
  const { native, candidate } = await pair({
    async respond(body, step) {
      if (!step) return call('run_workflow', { Description: 'brief', Script: 'import asyncio\nawait asyncio.sleep(.25)', WaitMsBeforeAsync: 1 }, 'bg')
      if (step === 1) {
        const TaskId = body.messages.find(m => m.tool_call_id === 'bg')?.content.match(/task id: (.*)/)?.[1]
        assert.match(TaskId, /\/task-2$/)
        await delay(2200)
        return call('manage_task', { Action: 'kill', TaskId }, 'kill')
      }
      return { content: 'OK' }
    },
  })
  const message = trace => trace.bodies[2].messages.find(m => m.tool_call_id === 'kill')
    .content.split('\n')[0].replace(/[\da-f-]{36}\/task-\d+/, '<task>')
  assert.equal(message(candidate), 'Task "<task>" is not running (status: DONE); nothing to kill.')
  if (native) assert.equal(message(candidate), message(native))
})

for (const type of ['research', 'self']) {
  test('child prompt, admission and idle notification ' + type, async () => {
    const { native, candidate } = await pair({
      respond(body, step) {
        if (!step) return call('invoke_subagent', { TypeName: type, Role: 'Reader', Prompt: 'Inspect the source' })
        if (body.messages[0].content.includes('<subagent_reminder>')) return { content: 'Child finished.' }
        return { content: 'Waiting' }
      },
    })
    const split = trace => {
      const messages = normalized(trace)
      const child = messages.filter(r => r.messages[0].content.includes('<subagent_reminder>'))
      const parent = messages.filter(r => !child.includes(r))
      assert.equal(child.length, 1)
      assert.equal(child[0].tools.length, type === 'research' ? 6 : 15)
      assert.match(child[0].messages.at(-1).content, /sender=<conv-0>.*content=Inspect the source/)
      assert.match(JSON.stringify(parent.at(-1)), /has gone idle.*Child finished/)
      return { child, parent }
    }
    const actual = split(candidate)
    if (native) {
      const expected = split(native)
      assert.deepEqual(actual.child, expected.child)
      const created = p => p.parent[1].messages.find(m => m.role === 'tool').content
      assert.equal(created(actual), created(expected))
      assert.equal(actual.parent.at(-1).messages.at(-1).content, expected.parent.at(-1).messages.at(-1).content)
    }
  })
}

test('swarm worker, assignment, board and conditional coordinator tools', async () => {
  const opts = {
    async respond(body, step) {
      if (!step) return call('swarm', { action: 'add', name: 'silver', brief: 'Read the brief' })
      if (body.messages[0].content.includes('<swarm_worker>')) {
        if (!body.messages.some(m => m.tool_call_id === 'read')) return call('read_board', {}, 'read')
        if (!body.messages.some(m => m.tool_call_id === 'post')) return call('post_message', { text: '@coordinator [done] report' }, 'post')
        return { content: 'Worker done' }
      }
      if (!body.tools.some(t => t.function.name === 'read_board')) await delay(1100)
      return { content: 'OK' }
    },
  }
  const { native, candidate } = await pair(opts)
  const extract = trace => {
    const requests = normalized(trace)
    const worker = requests.filter(r => r.messages[0].content.includes('<swarm_worker>'))
    const owner = requests.filter(r => !worker.includes(r))
    assert.equal(worker.length, 3)
    assert.equal(worker[0].tools.length, 14)
    assert.doesNotMatch(worker[0].messages[0].content, /<subagents>|<subagent_reminder>/)
    assert.doesNotMatch(JSON.stringify(worker[0].tools.map(t => t.function.name)), /invoke_subagent|send_message/)
    const read = JSON.parse(worker[1].messages.find(m => m.tool_call_id === 'read').content)
    assert.equal(read.head, 1)
    assert.equal(read.messages[0].text, '@silver Read the brief')
    assert.match(read.messages[0].request_id, /^[a-f\d-]{36}$/)
    assert.match(read.messages[0].time, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/)
    const post = worker[2].messages.find(m => m.tool_call_id === 'post').content
    assert.deepEqual(JSON.parse(post), { status: 'posted', seq: 2 })
    assert.equal(owner[0].tools.length, 15)
    assert.equal(owner.at(-1).tools.length, 18)
    assert.match(JSON.stringify(owner.at(-1)), /\[swarm\] new board message #2/)
    return {
      child: worker[0], post, ownerTools: owner.at(-1).tools,
      added: owner[1].messages.find(m => m.role === 'tool').content,
      wake: owner.at(-1).messages.slice(-2),
    }
  }
  const actual = extract(candidate)
  if (native) assert.deepEqual(actual, extract(native))
})

for (const type of ['image-generator', 'custom']) {
  test('isolated child-only declaration ' + type, async () => {
    const { native, candidate } = await pair({
      respond(body, step) {
        if (type === 'custom' && !step) {
          return call('define_subagent', {
            Name: type, Description: 'Test role', SystemPrompt: 'Inspect the sample.',
            EnableWriteTools: true, EnableSubagentTools: true, EnableMCPTools: true,
          }, 'define')
        }
        if (step === (type === 'custom' ? 1 : 0)) {
          return call('invoke_subagent', { TypeName: type, Role: 'Assistant', Prompt: 'Describe available tools' }, 'spawn')
        }
        return { content: 'OK' }
      },
    })
    const child = trace => normalized(trace).find(r => r.messages[0].content.includes('<subagent_reminder>'))
    const actual = child(candidate)
    assert.ok(!candidate.bodies[0].tools.some(t => t.function.name === 'generate_image'))
    assert.ok(actual?.tools.some(t => t.function.name === 'generate_image'))
    if (native) assert.deepEqual(actual, child(native))
  })
}

for (const tier of ['flash', 'flash_lite', 'pro']) {
  test('delegation tier ' + tier, async () => {
    const { native, candidate } = await pair({
      respond: (body, step) => !step
        ? call('invoke_subagent', { TypeName: 'self', Model: tier, Role: 'Demo', Prompt: 'Reply OK' })
        : { content: 'OK' },
    })
    const child = trace => normalized(trace).find(r => r.messages[0].content.includes('<subagent_reminder>'))
    const actual = child(candidate)
    assert.ok(actual, candidate.bodies[1].messages.at(-1).content)
    if (native) assert.deepEqual(actual, child(native))
  })
}

test('rules, declared skills, version selection and global home paths', async () => {
  const { native, candidate } = await pair({
    prepare({ dir, cwd }) {
      const file = (folder, name, value) => {
        mkdirSync(folder, { recursive: true })
        writeFileSync(join(folder, name), value)
      }
      const skill = (folder, name) =>
        file(folder, 'SKILL.md', '---\nname: ' + name + '\ndescription: Sample ' + name + '\n---\nBody\n')
      const global = join(dir, '.gemini/config')
      const workspace = join(cwd, '.agents')
      mkdirSync(join(cwd, '.git'))
      skill(join(cwd, 'pkg/1.2.3'), 'early')
      skill(join(cwd, 'pkg/1.10.2'), 'current')
      skill(join(cwd, 'extra/local'), 'local')
      skill(join(cwd, 'extra/ignored'), 'ignored')
      skill(join(dir, 'personal/blue'), 'blue')
      skill(join(dir, 'personal/yellow'), 'yellow')
      file(global, 'skills.json', JSON.stringify({ inherits: [{ path: '~/common.json', include_only: ['blue'] }] }))
      file(dir, 'common.json', JSON.stringify({ entries: [{ path: '~/personal' }] }))
      file(workspace, 'skills.json', JSON.stringify({ entries: [{ path: 'pkg' }, { path: 'extra', exclude: ['ignored'] }] }))
      file(cwd, 'AGENTS.md', '---\ntrigger: manual\n---\nRetain the header.')
      file(join(workspace, 'rules'), 'always.md', '---\ntrigger: always_on\n---\nAlways present.\n')
      file(join(workspace, 'rules'), 'conditional.md', '---\ntrigger: model_decision\ndescription: When editing a file.\n---\nConditional body.')
      file(join(workspace, 'rules'), 'manual.md', '---\ntrigger: manual\n---\nManual body.')
    },
    respond: () => ({ content: 'OK' }),
  })
  const sys = candidate.bodies[0].messages[0].content
  assert.match(sys, /Sample current/)
  assert.match(sys, /Sample blue/)
  assert.match(sys, /Sample local/)
  assert.match(sys, /conditional\.md: When editing a file\./)
  assert.doesNotMatch(sys, /Sample (yellow|ignored|early)|Conditional body|Manual body/)
  check(native, candidate)
})

test('background workflow log preview and completion on the last tool response', async () => {
  const { native, candidate } = await pair({
    async respond(body, step) {
      if (!step) return call('run_workflow', {
        Description: 'Tail', Script: 'import asyncio\nawait asyncio.sleep(.1)\nprint("a\\n"*1700)',
        WaitMsBeforeAsync: 5,
      }, 'bg')
      if (step === 1) {
        const TaskId = body.messages.find(m => m.tool_call_id === 'bg').content.match(/task id: (.*)/)[1]
        await delay(2200)
        return call('manage_task', { Action: 'status', TaskId }, 'status')
      }
      return { content: 'OK' }
    },
  })
  const status = trace => {
    const requests = normalized(trace)
    const result = requests[2].messages.at(-1)
    assert.equal(result.role, 'tool')
    assert.equal(result.tool_call_id, 'status')
    assert.match(result.content, /task-2\nStatus: DONE\n/)
    assert.match(result.content, /<truncated 1201 lines>\n(a\n){500}\nLast progress: \d+s ago/)
    assert.match(result.content, /Duration: \d+(ms|s)\nWorkflow "Tail" completed/)
    return result.content.replace(/Duration: \d+(ms|s)/, 'Duration: <elapsed>')
      .replace(/Last progress: \d+s ago/, 'Last progress: <elapsed>')
  }
  const actual = status(candidate)
  if (native) assert.equal(actual, status(native))
})

for (const [model, effort, cap] of [
  ['gemini-4-hydrogen', 'xhigh', 16384],
  ['gemini-4-neon', 'xhigh', 32768],
  ['gemini-4-carbon', 'high', 32768],
  ['gemini-4-argon', 'high', 16384],
  ['gemini-3.8-flash', 'high', 16384],
]) {
  test('automatic summary budget ' + model, async () => {
    const probe = prompt_tokens => ({
      model, effort,
      prepare({ cwd }) {
        // DSH rejects checkpoints that do not reduce real message size.
        writeFileSync(join(cwd, 'notes.txt'), 'Notes on the sample.\n'.repeat(100))
      },
      respond(body, step, { cwd }) {
        if (step === 0) {
          return { ...call('read_file', { Path: join(cwd, 'notes.txt') }, 'inspect'),
            usage: { prompt_tokens, completion_tokens: 10, total_tokens: prompt_tokens + 10 } }
        }
        if (String(body.messages.at(-1).content).includes('Wrap your response in <summary>')) {
          return { content: '<summary>Inspection complete.</summary>' }
        }
        return { content: 'Done' }
      },
    })
    // Fixed tool result, matching native probes below and above 512K.
    const lower = await pair(probe(510000))
    assert.equal(lower.candidate.bodies.length, 2)
    check(lower.native, lower.candidate)
    const { native, candidate } = await pair(probe(520000))
    assert.equal(candidate.bodies.length, 3)
    const summary = candidate.bodies[1]
    assert.equal(summary.max_completion_tokens ?? summary.max_tokens, cap)
    assert.match(summary.messages.at(-1).content, /Wrap your response in <summary><\/summary> tags\.\n$/)
    assert.match(candidate.bodies[2].messages.at(-1).content, /^<CONTEXT_SUMMARY>/)
    check(native, candidate)
  })
}
