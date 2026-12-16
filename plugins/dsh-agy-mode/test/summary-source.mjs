import assert from 'node:assert/strict'
import { test } from 'node:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { call, pair, normalized } from './pair-harness.mjs'
import { resolveCompactOverride } from '../src/compaction-hook.js'

test('context_window.go parses unsigned integers and exact decimal ratios', () => {
  for (const [input, want] of [['0.29K',290],['2.009K',2009],['0.29%',2900],
    [' 80.25% ',802500],['89.99999999999999999999%',899999],['800.0',null],
    ['4 K',null],['.5M',null],['2.M',null],['1.00m',1000000],['100%',1000000],['1.1m',null]]) {
    assert.equal(resolveCompactOverride(input, 1000000), want, input)
  }
})

function compact(status, summary = '<summary>Ready</summary>') {
  test('context_summary.go ' + status, async () => {
    const prompt = status === 'utf8' ? 'Start' + '你好a'.repeat(3300) + 'tail' : 'first\n\n  next'
    let current = 0
    const { native, candidate } = await pair({
      prompt,
      prepare({ cwd }) {
        current = 0
        writeFileSync(join(cwd, 'notes'), 'Some text on the project.\n'.repeat(320))
      },
      respond(body, step, { cwd }) {
        if (!step) {
          const first = call('read_file', { Path: join(cwd, 'notes') })
          if (status === 'running') first.toolCalls.unshift({ id: 'timer', name: 'schedule',
            args: { Prompt: 'done', DurationSeconds: 8 } })
          return { ...first, usage: { prompt_tokens: 520000, completion_tokens: 10, total_tokens: 520010 } }
        }
        const content = body.messages.at(-1).content
        if (String(content).includes('Wrap your response in <summary>')) {
          const n = ++current
          if (status === 'repair' && n === 1) return { content: '  ' }
          if (status === 'repair' && n === 2) return call('manage_task', { Action: 'list' }, 'bad')
          if (status === 'repair' && n === 3) return { content: '\t' }
          if (status === 'repair' && n === 4) return { content: '   ' }
          return { content: summary, ...(status === 'length' ? { finishReason: 'length' } : {}) }
        }
        if (status === 'running' && String(content).startsWith('<CONTEXT_SUMMARY>')) {
          return call('manage_task', { Action: 'kill', TaskId: 'task-2' }, 'stop')
        }
        return { content: 'Done' }
      },
    })
    const requests = source => normalized(source).map(b => {
      for (const m of b.messages) {
        if (!String(m.content).startsWith('<CONTEXT_SUMMARY>')) continue
        if (status === 'running') {
          const stamp = /"startTime": +"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z)"/
          assert.ok(Number.isFinite(Date.parse(m.content.match(stamp)?.[1])))
          m.content = m.content.replace(stamp, '"startTime":  "<time>"')
        }
      }
      return b
    })
    const actual = requests(candidate)
    if (native) assert.deepEqual(actual, requests(native))
    const resume = actual.find(b => String(b.messages.at(-1).content).startsWith('<CONTEXT_SUMMARY>'))
    const content = resume?.messages.at(-1).content
    assert.ok(content, 'missing checkpoint')
    if (status === 'utf8') assert.match(content, /<truncated \d+ bytes>\n\n# Previous Session Summary:/)
    else assert.ok(content.includes('1. first\n\n  next\n\n# Previous Session Summary:\n' + summary + '\n\n'))
    if (status === 'repair') {
      assert.equal(actual.length, 7)
      for (const req of actual.slice(2, 6)) {
        const prompt = req.messages.at(-1).content
        assert.equal(prompt.split('Compaction failed.').length, 2)
        assert.match(prompt, /0 tool calls\.$/)
      }
      assert.ok(!JSON.stringify(resume).includes('"bad"'))
    }
    if (status === 'running') assert.match(content, /# Running Background Tasks/)
  })
}
compact('raw', 'notes\n\n  keep this')
compact('surrounding text', 'before\n<summary>content</summary>\nafter\n')
compact('repair')
compact('length', '<summary>cut')
compact('utf8')
compact('running')
