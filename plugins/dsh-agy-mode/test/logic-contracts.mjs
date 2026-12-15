import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import proof from '../docs/analysis/agy-1.5.30-logic.json' with { type: 'json' }
import { classifyAgyProviderFinish, classifyAgyFailureMessage, resolveAgyRejectedOutput } from '../src/envelopes.js'
import { AgyTranscriptLogger } from '../src/transcript.js'
import { truncateAgyToolOutput } from '../src/truncation.js'
import { AGY_FINISH_FEEDBACK } from '../src/finish.js'
import { cleanupAgySessionState, ensureAgySessionState } from '../src/session-state.js'
import { installEnvelopeProjection, prepareAgyReplay } from '../src/wire-bridge.js'
import { convertGeminiRequestToOpenAI } from '../eval/gemini-bridge-proxy.mjs'

test('decision matrices from response.go, cortex_model.go and run.go agree with the JS handlers', () => {
  assert.equal(proof.sha256, '54665b3dac7445b08a0c2807e6db12de03ff5872e3d3adb59f8a0a8b1ead9c78')
  const classes = { 0: null, 1: null, 3: 'max_tokens', 4: 'safety_block', 5: 'malformed_function_call',
    6: 'generation_error', 8: 'provider_stop' }
  for (const [reason, [, code]] of Object.entries(proof.gemini_to_proto_and_core)) {
    const classified = classifyAgyProviderFinish({ finishReason: reason, blockReasonMessage: 'detail' })
    assert.equal(classified?.kind ?? null, classes[code], reason)
    for (const [used, expected] of proof.output.used_0_through_5[code].entries()) {
      if (classified == null) {
        assert.equal(expected, 'accept')
        continue
      }
      const retry = resolveAgyRejectedOutput(classified, used)
      const actual = retry.exhausted ? 'exhausted' : !retry.text ? 'retry-silent' :
        'retry-feedback-' + retry.text.match(/Retries remaining: (\d+)$/)?.[1]
      assert.equal(actual, expected, reason + ' after ' + used)
      if (retry.text || retry.exhausted) assert.match(retry.text ?? retry.exhausted, /: detail\n/)
    }
  }
})

test('provider policy and transport errors retain DSH ownership', () => {
  assert.equal(classifyAgyFailureMessage({
    code: 'PROVIDER_FINISH_ERROR', message: 'Provider finish_reason: error',
  }), null)
  assert.equal(classifyAgyFailureMessage({ code: 'TRANSPORT', message: 'socket closed' }), null)
  assert.equal(classifyAgyProviderFinish({ finishReason: 'STOP', blockReason: 'OTHER' }).kind, 'safety_block')
  assert.equal(classifyAgyProviderFinish({ finishReason: 'STOP', blockReason: 'BLOCK_REASON_UNSPECIFIED' }), null)
  assert.equal(classifyAgyProviderFinish({ finishReason: 'length' }).kind, 'max_tokens')
  assert.equal(classifyAgyProviderFinish({ finishReason: 'tool_calls' }), null)
})

test('resume uses durable message IDs, preserves denials and never modifies frozen DSH inputs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-replay-'))
  const id = 'session-' + randomUUID()
  const messages = []
  const events = []
  const expected = []
  const sameText = '{"error":"Encountered error in tool validation: still a legal answer"}'
  const sameError = 'Error: unknown tool "misspelled"'
  function batch(name, text, isError, fields, wire) {
    const call = Object.freeze({ type: 'tool-call', id: 'same', name, arguments: '{}' })
    const result = Object.freeze({ id: randomUUID(), role: 'tool', toolCallId: 'same', isError,
      content: Object.freeze([Object.freeze({ type: 'text', text })]) })
    messages.push(Object.freeze({ role: 'assistant', content: Object.freeze([call]) }), result)
    events.push({ type: 'tool/result', data: { message: result, ...fields } })
    expected.push(wire ?? text)
  }
  batch('finish', sameText, false, { meta: { agyFinish: 'object' } }, AGY_FINISH_FEEDBACK)
  batch('finish', sameText, false, { meta: { agyFinish: 'invalid' } })
  batch('finish', sameText, true, { error: { code: 'DENIED' }, meta: { agyFinish: 'object' } })
  batch('elsewhere', sameText, false, {})
  batch('misspelled', sameError, true, { error: { code: 'UNKNOWN_TOOL' } },
    JSON.stringify({ error: 'Encountered error in tool validation: unknown tool: "misspelled" — check spelling' }))
  batch('misspelled', sameError, true, { error: { code: 'DENIED' } })
  batch('misspelled', sameError, false, {})
  batch('misspelled', 'Approval declined by host', true, { error: { code: 'UNKNOWN_TOOL' } })
  for (const kind of ['max-tokens', 'stop']) {
    const message = Object.freeze({ id: randomUUID(), role: 'assistant',
      content: Object.freeze([Object.freeze({ type: 'text', text: 'identical' })]) })
    messages.push(message)
    events.push({ type: 'assistant/message', data: { message,
      stream: [{ type: 'chunk', chunk: { type: 'finish', reason: { kind } } }] } })
  }
  const agent = { id, session: { id, snapshotEvents: () => events } }
  const original = options => options
  const llm = { forAdapter: original }
  const cleanup = []
  const ctx = { get: key => key === 'llm' ? llm : undefined,
    effect: setup => cleanup.push(setup()), workingDirectory: { get: () => dir } }
  const state = ensureAgySessionState(ctx, agent, { appDataDir: join(dir, 'app') })
  try {
    assert.equal(installEnvelopeProjection(ctx), true)
    const input = Object.freeze({ sessionId: id, messages: Object.freeze(messages) })
    const before = structuredClone(input)
    for (const purpose of [undefined, 'compaction']) {
      const view = llm.forAdapter({ ...input, purpose })
      assert.equal(view.messages.length, messages.length - 1)
      assert.equal(view.messages.at(-1).id, messages.at(-1).id)
      assert.deepEqual(view.messages.filter(m => m.role === 'tool').map(m => m.content[0].text), expected)
    }
    for (const options of [{ ...input, sessionId: 'other' }, { ...input, purpose: 'title' }]) {
      assert.equal(llm.forAdapter(options), options)
    }
    assert.deepEqual(input, before)
    assert.equal(state.finishCalled, false, 'old finish ended a new turn')
  } finally {
    for (const dispose of cleanup.reverse()) dispose()
    await cleanupAgySessionState(state)
    rmSync(dir, { recursive: true, force: true })
  }
  assert.equal(llm.forAdapter, original)
})

test('a signed thought is replayed only at its matching recovery on the same provider, model and API', () => {
  const model = { id: 'gemini-4-hydrogen', provider: 'gateway', api: 'openai-completions' }
  const block = { type: 'thinking', thinking: 'sample',
    thinkingSignature: JSON.stringify({ field: 'reasoning_text', reasoning_opaque: 'synthetic' }) }
  const previous = { role: 'assistant', api: model.api, provider: model.provider, model: model.id, content: [block] }
  const error = { role: 'user', content: 'Error: model output error: model output must contain either output text or tool calls, these cannot both be empty, please try again' }
  const context = { messages: [previous, error] }
  assert.equal(prepareAgyReplay(context, model).recoveries[0].reasoning_opaque, 'synthetic')
  for (const change of [{ id: 'gemini-4-argon' }, { provider: 'another' }, { api: 'another' }]) {
    const replay = prepareAgyReplay(context, { ...model, ...change })
    assert.deepEqual(replay.recoveries, [null])
    assert.deepEqual(replay.context.messages[0].content, [])
  }
  for (const b of [{ ...block, redacted: true }, { ...block, thinkingSignature: 'other' }]) {
    const replay = prepareAgyReplay({ messages: [{ ...previous, content: [b] }, error] }, model)
    assert.deepEqual(replay.recoveries, [null])
  }
  assert.deepEqual(prepareAgyReplay({ messages: [previous, { role: 'user', content: 'next' }, error] }, model).recoveries, [null])
})

test('the bridge preserves JSON Schema and converts only legacy Gemini Schema', () => {
  const json = { type: 'object', properties: { x: { type: ['string', 'integer'] },
    y: { properties: { z: { const: 'value' } } } } }
  const legacy = { type: 'OBJECT', properties: { value: { type: 'INTEGER', nullable: true } } }
  for (const [tool, response] of [['parametersJsonSchema', 'responseJsonSchema'],
    ['parameters_json_schema', 'response_json_schema']]) {
    const example = { tools: [{ functionDeclarations: [
      { name: 'one', [tool]: { ...json, $schema: 'https://json-schema.org/draft/2020-12/schema' } },
      { name: 'two', parameters: legacy },
    ] }], generationConfig: { responseMimeType: 'application/json', [response]: json } }
    const before = structuredClone(example)
    const body = convertGeminiRequestToOpenAI(example, 'gemini-4-hydrogen')
    assert.deepEqual(body.tools[0].function.parameters, json)
    assert.deepEqual(body.tools[1].function.parameters.properties.value.type, ['integer', 'null'])
    assert.deepEqual(body.response_format.json_schema.schema, json)
    assert.deepEqual(example, before)
  }
})

test('workflow tail scan spans UTF-8 buffers, skips damaged lines and resumes at the committed step', t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-trajectory-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const location = { appDataDir: dir, conversationId: randomUUID() }
  const log = new AgyTranscriptLogger(location)
  const text = '🙂中a'.repeat(28000)
  log.appendStep({ type: 'USER_INPUT', content: 'initial' })
  log.appendStep({ type: 'PLANNER_RESPONSE', content: text })
  log.appendStep({ type: 'GENERIC', toolName: 'sample', content: '🌏'.repeat(200001) })
  appendFileSync(log.fullPath, '\ninvalid JSON\n')
  const restored = new AgyTranscriptLogger(location)
  assert.equal(restored.peekNextStepIndex(), 3)
  assert.equal(restored.readTrajectory({ last: 1, types: ['planner_response'] })[0].text, text)
  assert.deepEqual(restored.readTrajectory({ beforeStepIndex: 2, last: 1 }).map(e => e.index), [1])
  assert.deepEqual(restored.readTrajectory({ last: 2 }).map(e => e.index), [1, 2])
  assert.equal(restored.readTrajectory({ tools: ['sample'] })[0].output, '🌏'.repeat(200000) + '…[truncated]')
})

test('workflow JSON limit preserves the newest matching suffix without splitting records', t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-trajectory-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const log = new AgyTranscriptLogger({ appDataDir: dir, conversationId: randomUUID() })
  const template = { index: 1, type: 'USER_INPUT', status: 'DONE', text: '' }
  const content = 'a'.repeat(16 * 1024 * 1024 - 2 - Buffer.byteLength(JSON.stringify(template)))
  log.appendStep({ type: 'USER_INPUT', content: 'old' })
  log.appendStep({ type: 'USER_INPUT', content })
  assert.deepEqual(log.readTrajectory().map(step => step.index), [1])
  log.appendStep({ type: 'USER_INPUT', content: 'new' })
  assert.deepEqual(log.readTrajectory().map(step => step.index), [2])
})

test('truncateOutput reuses the original step file and omits unavailable file links', t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-spill-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const [bytes, action] of Object.entries(proof.truncation.over_limit)) {
    const input = 'a'.repeat(Number(bytes))
    const options = { artifactDir: dir, stepIndex: Number(bytes) }
    const result = truncateAgyToolOutput(input, options)
    assert.equal(result.truncated, action === 'truncate')
    if (!result.truncated) continue
    assert.equal(readFileSync(result.outputFilePath, 'utf8'), input)
    const [head, tail] = result.text.split('truncated:\n').at(-1).split(/\n<truncated [^>]+>\n/)
    assert.equal(head.length, tail.length)
    assert.equal(head.length * 2 + result.omittedBytes, Number(bytes))
    truncateAgyToolOutput('b'.repeat(Number(bytes)), options)
    assert.equal(readFileSync(result.outputFilePath, 'utf8'), input)
  }
  const blocked = join(dir, 'not-a-directory')
  writeFileSync(blocked, 'original')
  const preview = truncateAgyToolOutput('x'.repeat(11000), { artifactDir: blocked })
  assert.equal(preview.outputFilePath, null)
  assert.ok(!preview.text.includes('file://'))
  assert.equal(readFileSync(blocked, 'utf8'), 'original')
})
