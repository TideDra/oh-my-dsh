import test from 'node:test'
import assert from 'node:assert/strict'
import {
  clampHistoryWindowRequest,
  slimEventsPage,
  slimFollowFrame,
  slimStreamRecords,
  slimWireEvent,
} from '../src/slim.js'

function deepFreeze(obj) {
  if (!obj || typeof obj !== 'object') return obj
  Object.freeze(obj)
  for (const key of Object.keys(obj)) {
    deepFreeze(obj[key])
  }
  return obj
}

test('slimWireEvent never mutates frozen Host events and strips replayState + compacts settled streams', () => {
  const hugeCiphertext = 'A'.repeat(1_000_000)
  const frozenEvent = deepFreeze({
    type: 'assistant/message',
    seq: 5305,
    time: 1795350000500,
    surfaceOp: 'append',
    data: {
      turn: 29,
      step: 200,
      usage: { inputTokens: 120000, outputTokens: 800, totalTokens: 120800 },
      message: {
        id: 'msg-1',
        role: 'assistant',
        source: {
          kind: 'model',
          provider: 'github-copilot-live',
          model: 'gpt-6.1-sol',
          replayState: { response: { encrypted_content: hugeCiphertext } },
        },
        content: [
          { type: 'reasoning', text: 'Thinking step by step...' },
          { type: 'text', text: 'Final visible answer.' },
        ],
      },
      stream: [
        {
          type: 'reasoning-chunks',
          time0: 1795350000100,
          index: 0,
          dt: [12, 15],
          texts: ['Thinking ', 'step ', 'by step...'],
        },
        {
          type: 'text-chunks',
          time0: 1795350000200,
          index: 1,
          dt: [10],
          texts: ['Final visible ', 'answer.'],
        },
        {
          type: 'chunk',
          time: 1795350000490,
          chunk: {
            type: 'usage',
            usage: { inputTokens: 120000, outputTokens: 800 },
          },
        },
        {
          type: 'chunk',
          time: 1795350000500,
          chunk: {
            type: 'finish',
            reason: { kind: 'stop' },
            replayState: { response: { encrypted_content: hugeCiphertext } },
          },
        },
      ],
    },
  })

  const slimmed = slimWireEvent(frozenEvent)

  // Original frozen event remains 100% intact for Host LLM context replay
  assert.equal(frozenEvent.data.message.source.replayState.response.encrypted_content.length, 1_000_000)
  assert.equal(frozenEvent.data.stream.length, 4)

  // Slimmed wire event omits replayState and compacts stream while preserving exact TTFT, visible-text flag, usage, and content
  assert.equal('replayState' in slimmed.data.message.source, false)
  assert.deepEqual(slimmed.data.message.content, frozenEvent.data.message.content)
  assert.equal(slimmed.data.stream[0].type, 'reasoning-chunks')
  assert.equal(slimmed.data.stream[0].time0, 1795350000100)
  assert.deepEqual(slimmed.data.stream[0].dt, [])
  assert.deepEqual(slimmed.data.stream[0].texts, ['x'])
  assert.equal(slimmed.data.stream[1].type, 'text-chunks')
  assert.equal(slimmed.data.stream[1].time0, 1795350000200)
  assert.equal(slimmed.data.stream[2].chunk.type, 'usage')
  assert.equal(slimmed.data.stream[3].chunk.type, 'finish')
  assert.equal('replayState' in slimmed.data.stream[3].chunk, false)
  assert.ok(JSON.stringify(slimmed).length < 1000)
})

test('slimFollowFrame preserves live activeAttempt chunks while stripping replayState on finish', () => {
  const frame = deepFreeze({
    type: 'snapshot',
    header: { version: 4, id: 'session-test', createdAt: 1, isSeeded: false },
    cursor: 10,
    hasMore: false,
    projections: { asOfSeq: 10, values: {} },
    records: [],
    assistantStream: {
      revision: 1,
      activeAttempt: {
        attemptId: 'att-1',
        startedAfterSeq: 10,
        turn: 1,
        step: 1,
        nextIndex: 2,
        stream: [
          { type: 'text-chunks', time0: 100, index: 0, dt: [5], texts: ['Hello ', 'world'] },
          {
            type: 'chunk',
            time: 110,
            chunk: { type: 'finish', reason: { kind: 'stop' }, replayState: { blob: 'SECRET' } },
          },
        ],
      },
    },
  })

  const slimmed = slimFollowFrame(frame)
  // Live streaming text-chunks MUST NOT be compacted
  assert.deepEqual(slimmed.assistantStream.activeAttempt.stream[0].texts, ['Hello ', 'world'])
  assert.equal('replayState' in slimmed.assistantStream.activeAttempt.stream[1].chunk, false)

  const liveFinishFrame = deepFreeze({
    type: 'assistant-stream',
    frame: {
      type: 'chunk',
      attemptId: 'att-1',
      revision: 1,
      index: 3,
      time: 120,
      chunk: { type: 'finish', reason: { kind: 'stop' }, replayState: { blob: 'SECRET' } },
    },
  })
  const slimLive = slimFollowFrame(liveFinishFrame)
  assert.equal('replayState' in slimLive.frame.chunk, false)

  const page = slimEventsPage({ cursor: 1, hasMore: false, records: [{ type: 'event', event: { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } } }] })
  assert.equal(page.records.length, 1)
  assert.equal(slimStreamRecords([]).length, 0)

  const clampedFollow = clampHistoryWindowRequest(
    { maxMessages: 500, turnWindow: { minMessages: 50, minTurns: 2 } },
    'follow',
  )
  assert.equal(clampedFollow.maxMessages, 60)
  assert.deepEqual(clampedFollow.turnWindow, { minMessages: 20, minTurns: 1 })
})
