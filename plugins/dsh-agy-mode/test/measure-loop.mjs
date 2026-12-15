// A local timing control for the two harnesses. Every measured pair must
// agree on the whole normalized request history and on final file bytes.
// This measures host and loopback time only. There is no model sampling.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { call, capture, hasNative, normalized } from './pair-harness.mjs'

assert.ok(hasNative, 'timing requires the reference binary')
const cases = [
  ['manage_task', () => ({ Action: 'list' })],
  ['write_file', (Path, n) => ({ Path, Content: 'sample ' + n + '\n', Overwrite: true })],
  ['read_file', Path => ({ Path })],
  ['run_command', (_, n) => ({ CommandLine: 'printf ' + n, WaitMsBeforeAsync: 2000, toolSummary: 'Sample' })],
]
const repeat = 4
const count = repeat * cases.length
const ms = n => Number(n.toFixed(3))
const median = values => {
  const sorted = [...values].sort((a, b) => a - b)
  const k = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[k] : ms((sorted[k-1] + sorted[k]) / 2)
}

async function take(native) {
  const times = []
  let start, end
  const trace = await capture(native, {
    prepare() { start = performance.now() },
    respond(_, index, { cwd }) {
      times.push(performance.now())
      assert.ok(index <= count)
      if (index === count) return { content: 'Done' }
      const [tool, args] = cases[index % cases.length]
      return call(tool, args(join(cwd, 'sample'), Math.floor(index / cases.length)), 'call-' + index)
    },
    inspect({ cwd }) {
      end = performance.now()
      assert.equal(readFileSync(join(cwd, 'sample'), 'utf8'), 'sample ' + (repeat - 1) + '\n')
    },
  })
  assert.equal(times.length, count + 1)
  const intervals = {}
  for (let i = 0; i < count; i++) {
    const [tool] = cases[i % cases.length]
    ;(intervals[tool] ??= []).push(ms(times[i+1] - times[i]))
  }
  return { requests: normalized(trace), timing: {
    first: ms(times[0] - start), intervals, last: ms(end - times.at(-1)), wall: ms(end - start),
  } }
}

const runs = []
for (let i = 0; i < 6; i++) {
  const nativeFirst = i % 2 === 0
  const first = await take(nativeFirst)
  const second = await take(!nativeFirst)
  assert.deepEqual(first.requests, second.requests)
  runs.push({ nativeFirst,
    native: (nativeFirst ? first : second).timing, candidate: (nativeFirst ? second : first).timing })
}
const summary = {}
for (const key of ['native', 'candidate']) {
  const times = runs.map(run => run[key])
  summary[key] = Object.fromEntries([
    ...['first', 'last', 'wall'].map(label => [label, median(times.map(r => r[label]))]),
    ...cases.map(([tool]) => [tool, median(times.flatMap(r => r.intervals[tool]))]),
  ])
}
console.log(JSON.stringify({ units: 'ms', requestsPerRun: count + 1, medians: summary, runs }))
