import assert from 'node:assert/strict'
import { test } from 'node:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pair, call, normalized } from './pair-harness.mjs'

const run = async (scripts, extra = {}) => {
  const trace = await pair({
    timeoutMs: 35000,
    prepare({ cwd }) { writeFileSync(join(cwd, 'bad.py'), 'raise KeyError("missing")') },
    respond(body, step, { cwd }) {
      if (!step) return {
        reasoningOpaque: 'workflow',
        toolCalls: scripts.map((script, index) => ({
          id: 'wf' + index, name: 'run_workflow',
          args: {
            WaitMsBeforeAsync: 9000,
            ...(typeof script === 'function' ? script(cwd) : { Script: script, Description: 'Test' }),
          },
        })),
      }
      if (body.tools.some(t => t.function.name === 'finish')) {
        return { ...call('finish', { result: 'ok' }, 'answer' + step), ...extra }
      }
      return { content: 'Done' }
    },
  })
  const request = trace => normalized(trace).at(-1).messages.filter(m => m.role === 'tool').map(m => m.content)
  const actual = request(trace.candidate)
  if (trace.native) {
    const expected = request(trace.native)
    assert.deepEqual(actual, expected)
    assert.deepEqual(normalized(trace.candidate), normalized(trace.native))
  }
  assert.equal(actual.length, scripts.length)
  return actual
}

test('workflow prelude exposes top-level await, step views and repeatable map promises', async () => {
  const out = await run([
    'print(phase("begin"));log("first",2);print(STEP_INDEX, len(WORKSPACES));return 42',
    'import asyncio\np=parallel([1,2], lambda v: asyncio.sleep(0, result=v))\nprint(await p,await p)\nawait pipeline([3],lambda v: asyncio.sleep(0, result=v))',
    'print(type((await trajectory())[0]).__name__); print(await trajectory(max_index=1))',
    'print(phase(27));log("kept");print("before")',
    'async def go():\n    return "a"\nresult = await go()\nresult',
    'print(repr(agent(role="Worker")))',
    () => ({ Script: 'return 123' }),
  ])
  assert.match(out[0], /- \[phase\] begin\n- first 2\nOutput:\nbegin\n2 1\n42$/)
  assert.match(out[1], /\[1, 2\] \[1, 2\]\n\[3\]$/)
  assert.match(out[2], /Step\n.*USER_INPUT.*Check the sample\..*PLANNER_RESPONSE/)
})

test('workflow prelude reports script frames, unused turns and validation failures', async () => {
  const out = await run([
    'if True:\n  return 3', 'def sub(x):\n  return 42 // x\nsub(0)', 'x=',
    'log("log");print("before");raise RuntimeError("halt")',
    'a = agent("single", {"type":"string"})',
    'a = agent(role="Chat");t = a("one",{"type":"string"})',
    'log()', 'print(await trajectory(types="BAD"))', 'print(await trajectory(last=0))',
    'await parallel([1,2],lambda x:x+1)', 'a = agent(role="Worker")\nawait a', 'a=agent("")',
    'a=agent("hi",{"type":"string"}); t=a("turn");del a;print(await t)',
    'a=agent("hi", "broken"); print(await a)',
    'a=agent("single",{"type":"string"},model="xyz")\nprint(await a)',
    'a=agent("a",{"type":"string"},type_name="NoSuchType")\nawait a',
    cwd => ({ ScriptPath: join(cwd, 'bad.py') }),
  ])
  assert.ok(out.every(x => JSON.parse(x).error.startsWith('Encountered error in tool execution: workflow')))
  assert.match(out[4], /was never awaited/)
  assert.match(out[12], /was deleted/)
})

test('workflow host rejects invalid script combinations, paths and wait values', async () => {
  const out = await run([
    () => ({}), cwd => ({ Script: '1', ScriptPath: join(cwd, 'bad.py') }),
    cwd => ({ ScriptPath: join(cwd, 'missing.py') }), () => ({ ScriptPath: 'bad.py' }),
    cwd => ({ Script: 'print(3)', Cwd: join(cwd, 'absent') }),
    () => ({ Script: 'print(4)', Cwd: 'local' }),
    cwd => ({ Script: 'print(5)', Cwd: join(cwd, 'bad.py') }),
    () => ({ Script: 'print(6)', WaitMsBeforeAsync: -1 }),
  ])
  assert.ok(out.every(x => JSON.parse(x).error))
})

test('workflow and nested budget scopes account agent identity and time separately', async () => {
  const out = await run([
    'async def test(scope):\n a=scope.agent(role="Worker")\n print(scope.created,scope.remaining,scope.remaining_tokens,tokens_used(scope))\n scope.agent(role="worker")\ntry:await with_budget(test,max_tokens=10,max_agents=1)\nexcept BudgetExceeded as e:print(e)',
    'import asyncio\ntry:await with_budget(asyncio.sleep(2),max_seconds=0.04)\nexcept BudgetExceeded as e:print(e)',
    'import asyncio\nawait with_budget(asyncio.sleep(1),max_tokens=-1)',
    'import asyncio\nawait with_budget(asyncio.sleep(1),max_seconds=0.1,timeout=0.1)',
    'async def use(b):\n agent(role="first")\n await with_budget(lambda: use2(),max_agents=2)\nasync def use2():\n agent(role="second")\ntry:await with_budget(use,max_agents=1)\nexcept BudgetExceeded as e:print(e)',
    'print(tokens_used());print(await with_budget(lambda: 1))',
    'a=agent(role="worker");p=a("hi", {"type":"string"});await with_budget(p,max_agents=0)',
  ])
  assert.match(out[0], /1 0 10 .*budget of 1 agent/s)
  assert.match(out[1], /budget of 0.04 s exceeded/)
  assert.match(out[4], /budget of 1 agent/)
})

test('workflow tokens use per-turn child metadata including cache reads and generations', async () => {
  const out = await run([
    'a=agent("one",{"type":"string"})\ntry:print(await with_budget(a,max_tokens=100))\nexcept BudgetExceeded as e:print(e,tokens_used(a),tokens_used())',
    'a=agent("system",{"type":"string"})\nprint(await a("one"),tokens_used(a))\nprint(await a("two"),tokens_used(a))\nprint(tokens_used())',
    `a=agent("three",'{"type":"string"}')\nprint(await a,await a,tokens_used(a))`,
  ])
  assert.match(out[0], /budget of 100 token/)
  assert.match(out[0], /'cache_read_tokens': 900, 'total_tokens': 1280/)
  assert.match(out[1], /'total_tokens': 2560/)
  assert.match(out[2], /ok ok .*'total_tokens': 1280/)
})

// Native lines 379-384 and 464-475 raise a failed agent reply before
// unwrapping a result. These counters differ from provider billing.
test('a failed turn remains billable but is excluded from the workflow result budget', async () => {
  const { native, candidate } = await pair({
    respond(body, i) {
      if (!i) return call('run_workflow', { Description: 'Retry', WaitMsBeforeAsync: 9999, Script: [
        'a=agent("sys", {"type":"string"})',
        'async def go(b):',
        '    try: await a("first")',
        '    except Exception as e:',
        '        print(type(e).__name__, tokens_used(a), tokens_used(b), tokens_used(), b.remaining_tokens)',
        '    print(await a("retry"), tokens_used(a), tokens_used(b), tokens_used(), b.remaining_tokens)',
        'await with_budget(go, max_tokens=1300)',
      ].join('\n') })
      if (!body.tools.some(t => t.function.name === 'finish')) return { content: 'Done' }
      const usage = { prompt_tokens: 1200, completion_tokens: 80, total_tokens: 1280 }
      if (body.messages.at(-1).content.includes('retry')) return { ...call('finish', { result: 'yes' }), usage }
      return { content: 'No result', usage }
    },
  })
  const actual = normalized(candidate)
  assert.equal(actual.length, 7)
  const out = actual.at(-1).messages.at(-1).content
  assert.match(out, /WorkflowError .*'total_tokens': 0\} 1300\nyes .*'total_tokens': 1280\} 20$/)
  if (native) assert.deepEqual(actual, normalized(native))
})

// Exercise the native Step(dict) view, including dynamic background
// state, while leaving DSH's original tool events and assistant history intact.
const readSteps = (filter = '', id = 'view') => call('run_workflow', {
  Script: `import json\nprint(json.dumps([dict(s) for s in await trajectory(${filter})], sort_keys=True))`,
  Description: 'Read steps', WaitMsBeforeAsync: 6000,
}, id)
const textOnly = { content: 'Ready' }

async function workflowHistory(sequence, { expected = sequence.length, delayAt } = {}) {
  const { native, candidate } = await pair({
    async respond(_, i) {
      if (i === delayAt) await new Promise(resolve => setTimeout(resolve, 950))
      return sequence[i] ?? textOnly
    },
  })
  const requests = normalized(candidate)
  assert.equal(requests.length, expected)
  if (native) assert.deepEqual(requests, normalized(native))
  return id => {
    const result = requests.at(-1).messages.find(m => m.tool_call_id === id)
    assert.ok(result, 'missing history response ' + id)
    return JSON.parse(result.content.split('Output:\n').at(-1))
  }
}

test('workflowStepAt retains errors as steps without adding rendered diagnostic text or invalid output', async () => {
  const get = await workflowHistory([
    { content: 'discarded', finishReason: 'length' }, { content: '' },
    call('bad_tool', { example: 1 }, 'unknown'),
    call('edit_file', { Path: 'x', Edits: [{ Target: 'x' }] }, 'invalid'),
    readSteps(), textOnly,
  ])
  const steps = get('view')
  const errors = steps.filter(s => s.type === 'ERROR_MESSAGE')
  assert.equal(errors.length, 2)
  assert.ok(errors.every(s => !Object.hasOwn(s, 'text')))
  const invalid = steps.filter(s => s.status === 'INVALID')
  assert.deepEqual(invalid.map(s => s.tool), ['bad_tool', 'edit_file'])
  assert.ok(invalid.every(s => !Object.hasOwn(s, 'output')))
  assert.deepEqual(invalid[0].args, { example: 1 })
})

test('workflowTrajectory folds step types only and applies last after inclusive bounds', async () => {
  const list = i => call('manage_task', { Action: 'list' }, 'list-' + i)
  const get = await workflowHistory([list(0), list(1),
    readSteps("types=['gEnErIc'],tools=['manage_task'],min_index=1,max_index=4,last=1", 'filtered'),
    readSteps("tools=['MANAGE_TASK']", 'case'), readSteps('max_index=0', 'zero'), textOnly])
  assert.deepEqual(get('filtered').map(s => s.index), [4])
  assert.deepEqual(get('case'), [])
  assert.equal(get('zero')[0].type, 'USER_INPUT')
})

test('the same step becomes done when a one-shot timer fires and exposes the raw system payload', async () => {
  const get = await workflowHistory([call('schedule', { Prompt: 'tick', DurationSeconds: 2 }, 'timer'),
    readSteps('min_index=2,max_index=2', 'early'), textOnly, readSteps('', 'late'), textOnly])
  const [early] = get('early')
  assert.equal(early.status, 'RUNNING')
  assert.ok(!Object.hasOwn(early, 'output'))
  const late = get('late')
  assert.equal(late[2].status, 'DONE')
  assert.equal(late[2].output, 'Duration: 2s')
  const system = late.filter(s => s.type === 'SYSTEM_MESSAGE')
  assert.equal(system.length, 1)
  assert.match(system[0].text, /^\[Message\] timestamp=<time> .*content=tick$/)
})

test('the initial background handoff never becomes the script result on failure', async () => {
  const get = await workflowHistory([
    call('run_workflow', { Script: 'import asyncio\nawait asyncio.sleep(1)\nraise ValueError("test")',
      Description: 'Example', WaitMsBeforeAsync: 10 }, 'child'),
    textOnly, readSteps('min_index=2,max_index=2'), textOnly,
  ])
  const [step] = get('view')
  assert.equal(step.status, 'ERROR')
  assert.ok(!Object.hasOwn(step, 'output'))
})

test('a passive workflow cancellation is admitted after the in-flight call and retains its own step index', async () => {
  const get = await workflowHistory([
    call('run_workflow', { Script: 'import asyncio\nawait asyncio.sleep(12)',
      Description: 'Example', WaitMsBeforeAsync: 10 }, 'child'),
    call('manage_task', { Action: 'kill', TaskId: 'task-2' }, 'kill'),
    call('manage_task', { Action: 'list' }, 'list'), readSteps(), textOnly,
  ], { delayAt: 2 })
  const steps = get('view')
  assert.equal(steps[2].status, 'CANCELED')
  assert.ok(!Object.hasOwn(steps[2], 'output'))
  assert.equal(steps[6].tool, 'manage_task')
  assert.equal(steps[7].type, 'SYSTEM_MESSAGE')
  assert.match(steps[7].text, /priority=MESSAGE_PRIORITY_LOW/)
})
