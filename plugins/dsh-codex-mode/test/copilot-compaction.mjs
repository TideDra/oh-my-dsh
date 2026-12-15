import assert from 'node:assert/strict'
import { installCodexCompactionPromptHook } from '../src/compaction-hook.js'
import { importDshPackage } from '../src/dsh-deps.js'
import { resolveDshNodeModules } from './resolve-dsh-root.mjs'

resolveDshNodeModules()
const { BasicCompactionEngine } = await importDshPackage('@deepseek-ai/dsh-compaction-basic')
const { Context } = await importDshPackage('@deepseek-ai/cordis')
const bus = new Context()
let prompt
bus.on('copilot-live/max-prompt-tokens', () => prompt, { global: true })
let total, restore, pruned = 0
const config = Object.freeze({
  modelPolicies: [], thresholdRatio: 0.8, headroomTokens: 65536, retainRatio: 0.16, compactionRetries: 1,
})
const service = Object.create(BasicCompactionEngine.prototype)
Object.assign(service, {
  config,
  ctx: {
    get: key => key === 'toolResultPruner' ? { pruneSession() { pruned++ } } : undefined,
    llm: { resolveModelInfo: async () => ({ context: { contextWindow: window }, defaultMaxTokens: output }) },
    tokenMeter: { measure: () => ({ totalTokens: total, nodes: [{ seq: 0, tokens: total - 200000 }, { seq: 1, tokens: 200000 }] }) },
  },
  async compactRegion(start, end) {
    assert.deepEqual([start, end], [0, 0])
    total = 200000
    return 'compacted'
  },
})
const original = service.compactIfNeeded
const ctx = {
  get: key => key === 'compaction' ? service : undefined,
  on() {},
  bail: (...args) => bus.bail(...args),
  inject: (_, apply) => apply(ctx),
  effect: setup => { restore = setup() },
}
let window
const output = 128000
async function verify(options, openaiThreshold) {
  await installCodexCompactionPromptHook(ctx, options)
  try {
    for (const [provider, model, capacity, cap, threshold] of [
      ['github-copilot-live', 'gpt-6.3-astra', 1050000, 1050000, 829800],
      ['github-copilot-live', 'gpt-6.1-sol', 1050000, 922000, 829800],
      ['github-copilot-live', 'gpt-6.1-terra', 1000000, 1000000, 784800],
      ['github-copilot-live', 'future', 1050000, 700000, 630000],
      ['github-copilot-live', 'future', 1050000, undefined, 829800],
      ['github-copilot', 'future', 1050000, 700000, 829800],
      ['openai', 'gpt-6.3-astra', 1050000, 700000, openaiThreshold],
    ]) {
      window = capacity
      prompt = cap
      const header = Object.freeze({ config: Object.freeze({ provider, model, maxTokens: options ? 64 : output }) })
      const session = { requestHeader: () => header, seq: 2, surface: { nodes: [0, 1] },
        eventAt: seq => ({ type: 'user/message', seq, data: {} }) }
      const check = trigger => service.compactIfNeeded({ session }, trigger, AbortSignal.timeout(1000))
      pruned = 0
      total = threshold - 1
      assert.equal(await check('pressure'), null)
      assert.equal(pruned, 0)
      total++
      assert.equal(await check('pressure'), 'compacted', model)
      assert.equal(pruned, 1)
      assert.equal(service.config, config)
      assert.equal(await check('context-overflow'), 'compacted')
    }
  } finally {
    restore()
  }
  assert.equal(service.compactIfNeeded, original)
}
try {
  await verify(undefined, 945000)
  await verify({ nativePressure: false, copilotPressure: true }, 840000)
} finally {
  await bus.fiber.dispose()
}
console.log('Copilot pressure thresholds and host compaction verified')
