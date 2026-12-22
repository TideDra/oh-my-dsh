import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

import {
  CODEX_EXEC_LARK_GRAMMAR,
  WIRE_IMAGE_REGISTRY_SYM,
  buildCodexAdditionalToolsItem,
  clearOriginalImageWireRegistry,
  installCodexResponsesWireAdapter,
  isResponsesEndpointUrl,
  registerOriginalImageWirePayload,
  restoreOriginalImagesInParts,
  splitCodexWorldStateBlocks,
  transformResponsesRequestBody,
  wrapExecCustomToolCallChunks,
} from '../src/responses-wire-adapter.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = join(__dirname, '..')

console.log('1. Verifying exact byte-for-byte Lark grammar parity with native codex-cli 0.177.4 capture...')
{
  const nativeTools = JSON.parse(readFileSync(join(__dirname, 'fixtures/native-tools-0.177.4.json'), 'utf8'))
  const nativeExec = nativeTools[0].tools.find(t => t.name === 'exec')
  assert.equal(nativeExec.type, 'custom')
  assert.equal(nativeExec.format.type, 'grammar')
  assert.equal(nativeExec.format.syntax, 'lark')
  assert.equal(
    CODEX_EXEC_LARK_GRAMMAR,
    nativeExec.format.definition,
    'CODEX_EXEC_LARK_GRAMMAR must match native codex-cli 0.177.4 byte-for-byte',
  )
}

console.log('2. Testing isResponsesEndpointUrl (Responses vs non-Responses fallback)...')
{
  assert.equal(isResponsesEndpointUrl('http://localhost:4141/v1/responses'), true)
  assert.equal(isResponsesEndpointUrl('http://host.docker.internal:39227/trial/foo/v1/responses'), true)
  assert.equal(isResponsesEndpointUrl('https://api.openai.com/v1/responses/'), true)
  assert.equal(isResponsesEndpointUrl('http://localhost:4141/v1/chat/completions'), false)
  assert.equal(isResponsesEndpointUrl('https://api.anthropic.com/v1/messages'), false)
  assert.equal(isResponsesEndpointUrl('https://generativelanguage.googleapis.com/v1beta/models/gemini:streamGenerateContent'), false)
}

// Responses hosted search must not be exposed as a client-dispatched function.
{
  const search = { type: 'web_search', search_context_size: 'low' }
  const local = { type: 'function', name: 'web_search', parameters: { type: 'object' } }
  const input = [{ role: 'user', content: 'find the source' }]
  const options = { sessionKey: 'search' }
  const run = (tools, extra = {}) =>
    transformResponsesRequestBody({ input, tools, ...extra }, options)
  const plain = run([local])
  const mixed = run([local, search])
  assert.deepEqual(mixed.tools, [search])
  assert.deepEqual(mixed.input, plain.input)
  assert.deepEqual(run([search]).input, run([]).input)
  assert.deepEqual(run([search]).tools, [search])
  const next = transformResponsesRequestBody({
    previous_response_id: 'resp_test', input, tools: [local, search],
  }, { ...options, previousToolsId: plain.input[0].id })
  assert.deepEqual(next.tools, [search])
  assert.ok(!next.input.some(item => item.type === 'additional_tools'))
  const existing = run([search], { input: plain.input })
  assert.deepEqual(existing.tools, [search])
  assert.deepEqual(existing.input, plain.input)
}

console.log('3. Testing P0 additional_tools namespaces, custom exec, & Turn-2 replay...')
{
  const sampleTools = [
    { type: 'function', name: 'wait_agent', description: 'wait', parameters: { type: 'object', properties: {} } },
    { type: 'function', name: 'sleep', description: 'sleep', parameters: { type: 'object', properties: {} } },
    { type: 'function', name: 'exec', description: 'Run JS', parameters: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] } },
    { type: 'function', name: 'spawn_agent', description: 'spawn', parameters: { type: 'object', properties: {} } },
    { type: 'function', name: 'wait', description: 'wait cell', parameters: { type: 'object', properties: {} } },
    { type: 'function', name: 'list_agent_models', description: 'models', parameters: { type: 'object', properties: {} } },
  ]

  const at1 = buildCodexAdditionalToolsItem(sampleTools, { sessionKey: 'sess-1' })
  const at2 = buildCodexAdditionalToolsItem(sampleTools, { sessionKey: 'sess-1' })
  assert.equal(at1.type, 'additional_tools')
  assert.equal(at1.role, 'developer')
  assert.equal(at1.id, at2.id, 'additional_tools id must be prompt-cache-stable across turns')
  assert.ok(at1.id.startsWith('at_'))
  assert.deepEqual(
    at1.tools.map((ns) => ns.name),
    ['functions', 'clock', 'collaboration'],
  )
  assert.equal(at1.tools[0].description, '')
  assert.equal(at1.tools[1].description, 'Tools for reading and waiting on time.')
  assert.equal(at1.tools[2].description, 'Tools for spawning and managing sub-agents.')

  const fnTools = at1.tools[0].tools
  assert.deepEqual(
    fnTools.map((t) => t.name),
    ['exec', 'wait', 'list_agent_models'],
  )
  assert.equal(fnTools[0].type, 'custom')
  assert.equal(fnTools[0].format.syntax, 'lark')
  assert.equal(fnTools[0].parameters, undefined)
  assert.equal(fnTools[0].strict, undefined)
  assert.equal(fnTools[1].strict, false)
  assert.equal(fnTools[1].parameters.additionalProperties, false)

  // Full Turn-2 body transformation
  const dshBody = {
    model: 'gpt-6.3-astra',
    stream: true,
    store: false,
    prompt_cache_key: 'session-abc',
    max_output_tokens: 128000,
    reasoning: { effort: 'high', summary: 'auto' },
    include: ['reasoning.encrypted_content'],
    tools: sampleTools,
    input: [
      { role: 'developer', content: 'You are Codex, an agent based on GPT-6.' },
      {
        role: 'user',
        content: [
          {
            type: 'input_text',
            text:
              '<permissions instructions>\nFilesystem...\n</permissions instructions>\n\n' +
              '<multi_agent_role>You are `/root`</multi_agent_role>\n\n' +
              '<multi_agent_mode>Any earlier...</multi_agent_mode>\n\n' +
              '<environment_context>\n  <cwd>/app</cwd>\n</environment_context>',
          },
        ],
      },
      {
        role: 'user',
        content: [{ type: 'input_text', text: 'Solve the task. Note: do not confuse <permissions instructions> in prose.' }],
      },
      {
        role: 'user',
        content: [
          {
            type: 'input_text',
            text: '<system-reminder>\nThe following information describes your current session:\n\nCurrent working directory: "/app".\n</system-reminder>',
          },
        ],
      },
      {
        type: 'function_call',
        call_id: 'call_exec_1',
        name: 'exec',
        status: 'completed',
        arguments: JSON.stringify({ code: 'text(await tools.exec_command({ cmd: "ls" }))' }),
      },
      {
        type: 'function_call_output',
        call_id: 'call_exec_1',
        output: 'Script completed\nWall time 0.1 seconds\nOutput:\nok',
      },
      {
        type: 'function_call',
        call_id: 'call_sleep_1',
        name: 'sleep',
        status: 'completed',
        arguments: '{"seconds":1}',
      },
      {
        type: 'function_call_output',
        call_id: 'call_sleep_1',
        output: 'slept 1s',
      },
    ],
  }

  const wired = transformResponsesRequestBody(dshBody)
  // P0: tools moved into input[0] additional_tools
  assert.equal(wired.tools, undefined)
  assert.equal(wired.input[0].type, 'additional_tools')
  assert.equal(wired.input[0].role, 'developer')

  // P1: top-level params
  assert.deepEqual(wired.text, { verbosity: 'low' })
  assert.deepEqual(wired.reasoning, { effort: 'high', context: 'all_turns' })
  assert.equal(wired.max_output_tokens, undefined)
  assert.equal(wired.parallel_tool_calls, false)
  assert.equal(wired.tool_choice, 'auto')

  // P1: developer roles + WorldState splitting + stray system-reminder dropped + user prompt untouched
  assert.equal(wired.input[1].type, 'message')
  assert.equal(wired.input[1].role, 'developer')
  assert.equal(wired.input[1].content[0].text, 'You are Codex, an agent based on GPT-6.')

  assert.equal(wired.input[2].role, 'developer')
  assert.ok(wired.input[2].content[0].text.startsWith('<permissions instructions>'))
  assert.equal(wired.input[3].role, 'developer')
  assert.ok(wired.input[3].content[0].text.startsWith('<multi_agent_role>'))
  assert.equal(wired.input[4].role, 'developer')
  assert.ok(wired.input[4].content[0].text.startsWith('<multi_agent_mode>'))
  assert.equal(wired.input[5].role, 'user')
  assert.ok(wired.input[5].content[0].text.startsWith('<environment_context>'))

  // Real user prompt preserved as role: user (not misclassified!)
  assert.equal(wired.input[6].role, 'user')
  assert.ok(wired.input[6].content[0].text.includes('Solve the task.'))

  // Stray <system-reminder> was dropped, so input[7] is custom_tool_call!
  assert.equal(wired.input[7].type, 'custom_tool_call')
  assert.equal(wired.input[7].name, 'exec')
  assert.equal(wired.input[7].call_id, 'call_exec_1')
  assert.equal(wired.input[7].input, 'text(await tools.exec_command({ cmd: "ls" }))')

  assert.equal(wired.input[8].type, 'custom_tool_call_output')
  assert.equal(wired.input[8].call_id, 'call_exec_1')
  assert.ok(wired.input[8].id.startsWith('ctco_'))
  assert.deepEqual(wired.input[8].output, [
    { type: 'input_text', text: 'Script completed\nWall time 0.1 seconds\nOutput:\nok' },
  ])

  // Non-exec tool call stays function_call / function_call_output
  assert.equal(wired.input[9].type, 'function_call')
  assert.equal(wired.input[9].name, 'sleep')
  assert.equal(wired.input[10].type, 'function_call_output')
  assert.equal(wired.input[10].call_id, 'call_sleep_1')
}

// Regression: nested self-referential <collaboration_mode> inside <collaboration_mode>
{
  const nested =
    "<permissions instructions>ok</permissions instructions>\n\n" +
    "<collaboration_mode>Outer mentions <collaboration_mode>inner</collaboration_mode> tag</collaboration_mode>\n\n" +
    "<environment_context><cwd>/app</cwd></environment_context>"
  const split = splitCodexWorldStateBlocks(nested)
  assert.ok(split && split.length === 3, "nested <collaboration_mode> must split cleanly into 3 blocks")
  assert.equal(split[0].role, "developer")
  assert.equal(split[1].role, "developer")
  assert.ok(split[1].text.includes("<collaboration_mode>inner</collaboration_mode>"))
  assert.equal(split[2].role, "user")
}

console.log('4. Testing P1 lossless PNG + detail restoration & DSH boilerplate stripping...')
{
  clearOriginalImageWireRegistry()
  const fakeWebpBytes = Buffer.from('RIFF....WEBPfakewebpbytes')
  const webpSha = `sha256:${createHash('sha256').update(fakeWebpBytes).digest('hex')}`
  const fakePngBase64 = Buffer.from('\x89PNG\r\n\x1a\nfakepngbytes').toString('base64')
  const pngDataUrl = `data:image/png;base64,${fakePngBase64}`

  registerOriginalImageWirePayload(webpSha, {
    dataUrl: pngDataUrl,
    mimeType: 'image/png',
    detail: 'original',
  })

  const parts = [
    {
      type: 'input_text',
      text:
        'Script completed\nWall time 0.0 seconds\nOutput:\n\n' +
        `Image "codemode-image.png" (${webpSha}); request preview 1160x804px. Normalized copy (read-only; may be resized or re-encoded): "/logs/agent/dsh-home/attachments/v1/objects/ab/cd" (1160x804px, image/webp). Source dimensions, format, and byte size may differ. Copy to a writable path ending in .webp before editing.`,
    },
    {
      type: 'input_image',
      detail: 'auto',
      image_url: `data:image/webp;base64,${fakeWebpBytes.toString('base64')}`,
    },
  ]

  const restored = restoreOriginalImagesInParts(parts)
  assert.equal(restored.length, 2)
  assert.equal(restored[0].type, 'input_text')
  assert.ok(!restored[0].text.includes('Normalized copy'), 'DSH boilerplate should be stripped')
  assert.ok(restored[0].text.includes('Script completed'))
  assert.deepEqual(restored[1], {
    type: 'input_image',
    image_url: pngDataUrl,
    detail: 'original',
  })

  // Also test null detail -> omitted on wire (matching native code-from-image.jsonl)
  registerOriginalImageWirePayload(webpSha, {
    dataUrl: pngDataUrl,
    mimeType: 'image/png',
    detail: null,
  })
  const restoredNullDetail = restoreOriginalImagesInParts(parts)
  assert.deepEqual(restoredNullDetail[1], {
    type: 'input_image',
    image_url: pngDataUrl,
  })
  assert.equal('detail' in restoredNullDetail[1], false)

  // T6-R3 regression: Multi-image mixed hash-match + fallback cursor (A by hash, B by fallback, and vice versa)
  clearOriginalImageWireRegistry()
  const webpA = Buffer.from('RIFF....WEBP_IMAGE_A')
  const webpB = Buffer.from('RIFF....WEBP_IMAGE_B_ORIG')
  const webpBResized = Buffer.from('RIFF....WEBP_IMAGE_B_RESIZED_DIFFERENT_HASH')
  const webpC = Buffer.from('RIFF....WEBP_IMAGE_C_ORIG')
  const webpCResized = Buffer.from('RIFF....WEBP_IMAGE_C_RESIZED_DIFFERENT_HASH')
  const shaA = `sha256:${createHash('sha256').update(webpA).digest('hex')}`
  const shaB = `sha256:${createHash('sha256').update(webpB).digest('hex')}`
  const shaC = `sha256:${createHash('sha256').update(webpC).digest('hex')}`
  const pngA = `data:image/png;base64,${Buffer.from('PNG_A').toString('base64')}`
  const pngB = `data:image/png;base64,${Buffer.from('PNG_B').toString('base64')}`
  const pngC = `data:image/png;base64,${Buffer.from('PNG_C').toString('base64')}`

  registerOriginalImageWirePayload(shaA, { dataUrl: pngA, mimeType: 'image/png', detail: 'original' })
  registerOriginalImageWirePayload(shaB, { dataUrl: pngB, mimeType: 'image/png', detail: 'high' })
  registerOriginalImageWirePayload(shaC, { dataUrl: pngC, mimeType: 'image/png', detail: null })

  // Case 1: Image 1 (A) matches by hash, Image 2 (B) uses fallback -> B must NEVER be overwritten by A
  const mixedAB = restoreOriginalImagesInParts([
    {
      type: 'input_text',
      text:
        `Image "a.png" (${shaA}); request preview 100x100px. Normalized copy (read-only; may be resized or re-encoded): "/tmp/a" (100x100px, image/webp).
` +
        `Image "b.png" (${shaB}); request preview 200x200px. Normalized copy (read-only; may be resized or re-encoded): "/tmp/b" (200x200px, image/webp).`,
    },
    { type: 'input_image', detail: 'auto', image_url: `data:image/webp;base64,${webpA.toString('base64')}` },
    { type: 'input_image', detail: 'auto', image_url: `data:image/webp;base64,${webpBResized.toString('base64')}` },
  ])
  const imgsAB = mixedAB.filter((p) => p.type === 'input_image')
  assert.equal(imgsAB.length, 2)
  assert.deepEqual(imgsAB[0], { type: 'input_image', image_url: pngA, detail: 'original' })
  assert.deepEqual(imgsAB[1], { type: 'input_image', image_url: pngB, detail: 'high' })

  // Case 2: Image 1 (B) uses fallback, Image 2 (A) matches by hash, Image 3 (C) uses fallback
  const mixedBAC = restoreOriginalImagesInParts([
    {
      type: 'input_text',
      text:
        `Image "b.png" (${shaB}); request preview 200x200px. Normalized copy (read-only; may be resized or re-encoded): "/tmp/b" (200x200px, image/webp).
` +
        `Image "a.png" (${shaA}); request preview 100x100px. Normalized copy (read-only; may be resized or re-encoded): "/tmp/a" (100x100px, image/webp).
` +
        `Image "c.png" (${shaC}); request preview 300x300px. Normalized copy (read-only; may be resized or re-encoded): "/tmp/c" (300x300px, image/webp).`,
    },
    { type: 'input_image', detail: 'auto', image_url: `data:image/webp;base64,${webpBResized.toString('base64')}` },
    { type: 'input_image', detail: 'auto', image_url: `data:image/webp;base64,${webpA.toString('base64')}` },
    { type: 'input_image', detail: 'auto', image_url: `data:image/webp;base64,${webpCResized.toString('base64')}` },
  ])
  const imgsBAC = mixedBAC.filter((p) => p.type === 'input_image')
  assert.equal(imgsBAC.length, 3)
  assert.deepEqual(imgsBAC[0], { type: 'input_image', image_url: pngB, detail: 'high' })
  assert.deepEqual(imgsBAC[1], { type: 'input_image', image_url: pngA, detail: 'original' })
  assert.deepEqual(imgsBAC[2], { type: 'input_image', image_url: pngC })
  clearOriginalImageWireRegistry()
}

console.log('5. Testing wrapExecCustomToolCallChunks (custom_tool_call {"input":...} -> {"code":...})...')
{
  async function* mockChunks() {
    yield { type: 'block-start', index: 0, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index: 0, id: 'call_1|ctc_1', name: 'exec', argumentsDelta: '{"input":"console.log(' }
    yield { type: 'tool-call-delta', index: 0, id: 'call_1|ctc_1', name: 'exec', argumentsDelta: '1)"}' }
    yield {
      type: 'block-end',
      index: 0,
      block: {
        type: 'tool-call',
        id: 'call_1|ctc_1',
        name: 'exec',
        arguments: JSON.stringify({ input: 'console.log(1)' }),
      },
    }
    yield {
      type: 'block-end',
      index: 1,
      block: {
        type: 'tool-call',
        id: 'call_2|fc_2',
        name: 'sleep',
        arguments: JSON.stringify({ seconds: 2 }),
      },
    }
  }

  const out = []
  for await (const c of wrapExecCustomToolCallChunks(mockChunks())) {
    out.push(c)
  }
  assert.equal(out[1].argumentsDelta, '{"code":"console.log(')
  assert.equal(out[2].argumentsDelta, '1)"}')
  assert.equal(out[3].block.arguments, JSON.stringify({ code: 'console.log(1)' }))
  assert.equal(out[4].block.arguments, JSON.stringify({ seconds: 2 }))
}

console.log('6. Testing P2 AbortSignal cancellation, preset isolation, and fetch cleanup...')
{
  const capturedBodies = []
  let cancelledBody = false
  let lastFetchSignal = null
  const origFetch = globalThis.fetch

  const mockFetch = async (url, init) => {
    lastFetchSignal = init?.signal ?? null
    capturedBodies.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null })
    const fakeStream = {
      async cancel() {
        cancelledBody = true
      },
    }
    return { ok: true, status: 200, body: fakeStream }
  }
  globalThis.fetch = mockFetch

  try {
    // Build a minimal mock Cordis ctx for headless (unscoped) mode
    const listeners = new Map()
    const effects = []
    const mockCtx = {
      on(event, fn) {
        if (!listeners.has(event)) listeners.set(event, [])
        listeners.get(event).push(fn)
        return () => {}
      },
      effect(fn) {
        const dispose = fn()
        effects.push(dispose)
        return dispose
      },
      get() {
        return undefined
      },
    }

    await installCodexResponsesWireAdapter(mockCtx, {})
    const llmStreamHandler = listeners.get('llm/stream')[0]
    assert.equal(typeof llmStreamHandler, 'function')

    // 6a. Verify Responses POST is transformed inside llm/stream
    const ac = new AbortController()
    const stream = llmStreamHandler(
      { sessionId: 'sess-abort', signal: ac.signal },
      async function* () {
        await globalThis.fetch('http://localhost:4141/v1/responses', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'content-length': '999' },
          body: JSON.stringify({
            model: 'gpt-6.3-astra',
            max_output_tokens: 128000,
            reasoning: { effort: 'high', summary: 'auto' },
            tools: [{ type: 'function', name: 'exec', description: 'd', parameters: { type: 'object', properties: { code: { type: 'string' } } } }],
            input: [{ role: 'developer', content: 'You are Codex' }],
          }),
        })
        yield { type: 'text-delta', text: 'hi' }
        // Simulate hanging stream until abort
        if (!ac.signal.aborted) {
          await new Promise((resolve) => {
            ac.signal.addEventListener('abort', resolve, { once: true })
          })
        }
      },
    )

    const it = stream[Symbol.asyncIterator]()
    const first = await it.next()
    assert.equal(first.value.type, 'text-delta')
    assert.equal(capturedBodies.length, 1)
    assert.equal(capturedBodies[0].body.tools, undefined)
    assert.equal(capturedBodies[0].body.input[0].type, 'additional_tools')
    assert.equal(capturedBodies[0].body.max_output_tokens, undefined)
    assert.deepEqual(capturedBodies[0].body.text, { verbosity: 'low' })
    assert.deepEqual(capturedBodies[0].body.reasoning, { effort: 'high', context: 'all_turns' })

    // Trigger abort -> must immediately abort fetch signal AND cancel response.body!
    assert.equal(lastFetchSignal.aborted, false)
    ac.abort(new Error('timeout'))
    assert.equal(lastFetchSignal.aborted, true, 'in-flight fetch signal must abort immediately')
    assert.equal(cancelledBody, true, 'open response.body must be cancelled immediately')
    await it.next()

    // 6b. Verify non-Responses endpoint is left completely untouched
    const nonRespStream = llmStreamHandler(
      { sessionId: 'sess-chat' },
      async function* () {
        await globalThis.fetch('http://localhost:4141/v1/chat/completions', {
          method: 'POST',
          body: JSON.stringify({ model: 'gpt-4o', max_output_tokens: 128000, messages: [] }),
        })
        yield { type: 'finish' }
      },
    )
    for await (const _ of nonRespStream) {}
    assert.equal(capturedBodies[1].body.max_output_tokens, 128000)

    // 6c. Verify outside llm/stream (other presets / ambient fetch), fetch is untouched
    await globalThis.fetch('http://localhost:4141/v1/responses', {
      method: 'POST',
      body: JSON.stringify({ model: 'other-preset', max_output_tokens: 9999, input: [] }),
    })
    assert.equal(capturedBodies[2].body.max_output_tokens, 9999)

    // 6d. Dispose restores original fetch cleanly
    for (const d of effects) d?.()
    assert.equal(globalThis.fetch, mockFetch, 'globalThis.fetch must be restored on dispose')
  } finally {
    globalThis.fetch = origFetch
  }
}

console.log('All responses-wire-adapter assertions passed!')
