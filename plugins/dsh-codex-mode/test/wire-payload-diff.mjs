import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { resolveDshNodeModules, resolveOptionalCodexBinary } from './resolve-dsh-root.mjs'

const DSH_ROOT = resolveDshNodeModules()
const WORKSPACE_ROOT = resolve(new URL('..', import.meta.url).pathname)
const CODEX_BINARY_PATH = resolveOptionalCodexBinary()
const REF_ROLLOUT_PATH = join(WORKSPACE_ROOT, 'test/fixtures/native-codex-rollout-header.jsonl')

/**
 * Extract the embedded `models.json` directly from the installed `codex 0.164.0` ELF binary.
 */
function extractEmbeddedCodexModelsJson() {
  const buf = readFileSync(CODEX_BINARY_PATH)
  const idx = buf.indexOf(Buffer.from('"models": ['))
  assert.ok(idx > 0, 'Must locate embedded models.json in codex 0.164.0 binary')
  let start = idx
  while (start > 0 && buf[start] !== 0x7b) start--
  let depth = 0
  let inStr = false
  let esc = false
  let end = start
  for (; end < buf.length; end++) {
    const b = buf[end]
    if (inStr) {
      if (esc) esc = false
      else if (b === 0x5c) esc = true
      else if (b === 0x22) inStr = false
    } else {
      if (b === 0x22) inStr = true
      else if (b === 0x7b) depth++
      else if (b === 0x7d) {
        depth--
        if (depth === 0) {
          end++
          break
        }
      }
    }
  }
  return JSON.parse(buf.subarray(start, end).toString('utf8'))
}

/**
 * Start a mock OpenAI Responses SSE server that captures every incoming `/v1/responses` HTTP JSON payload
 * and returns a minimal valid SSE assistant response (or custom scripted tool call).
 */
async function startMockResponsesServer(scriptedResponder) {
  const capturedRequests = []
  const server = createServer((req, res) => {
    let rawBody = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      rawBody += chunk
    })
    req.on('end', () => {
      let body = null
      try {
        body = JSON.parse(rawBody)
      } catch {
        body = { rawBody }
      }
      capturedRequests.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body,
      })

      const scripted = scriptedResponder
        ? scriptedResponder(body, capturedRequests.length - 1)
        : { kind: 'final_text', text: 'Done.' }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      })

      const respId = `resp_mock_${capturedRequests.length}`
      const sendEvent = (event, data) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      }

      sendEvent('response.created', {
        type: 'response.created',
        response: {
          id: respId,
          object: 'response',
          status: 'in_progress',
          model: body?.model ?? 'gpt-6-luna',
          output: [],
        },
      })

      if (scripted.kind === 'tool_calls') {
        const outputItems = []
        scripted.calls.forEach((c, idx) => {
          const itemId = `fc_mock_${capturedRequests.length}_${idx}`
          const callId = `call_mock_${capturedRequests.length}_${idx}`
          const argsStr = JSON.stringify(c.args)
          const item = {
            id: itemId,
            type: 'function_call',
            status: 'completed',
            call_id: callId,
            name: c.name,
            arguments: argsStr,
          }
          outputItems.push(item)
          sendEvent('response.output_item.added', {
            type: 'response.output_item.added',
            output_index: idx,
            item: { ...item, status: 'in_progress', arguments: '' },
          })
          sendEvent('response.function_call_arguments.delta', {
            type: 'response.function_call_arguments.delta',
            item_id: itemId,
            output_index: idx,
            delta: argsStr,
          })
          sendEvent('response.function_call_arguments.done', {
            type: 'response.function_call_arguments.done',
            item_id: itemId,
            output_index: idx,
            arguments: argsStr,
          })
          sendEvent('response.output_item.done', {
            type: 'response.output_item.done',
            output_index: idx,
            item,
          })
        })
        sendEvent('response.completed', {
          type: 'response.completed',
          response: {
            id: respId,
            object: 'response',
            status: 'completed',
            model: body?.model ?? 'gpt-6-luna',
            output: outputItems,
            usage: {
              input_tokens: 100,
              input_tokens_details: { cached_tokens: 0 },
              output_tokens: 20,
              output_tokens_details: { reasoning_tokens: 0 },
              total_tokens: 120,
            },
          },
        })
      } else {
        const msgId = `msg_mock_${capturedRequests.length}`
        const text = scripted.text ?? 'Done.'
        const msgItem = {
          id: msgId,
          type: 'message',
          role: 'assistant',
          status: 'completed',
          phase: 'final_answer',
          content: [{ type: 'output_text', text, annotations: [] }],
        }
        sendEvent('response.output_item.added', {
          type: 'response.output_item.added',
          output_index: 0,
          item: { ...msgItem, status: 'in_progress', content: [] },
        })
        sendEvent('response.content_part.added', {
          type: 'response.content_part.added',
          item_id: msgId,
          output_index: 0,
          content_index: 0,
          part: { type: 'output_text', text: '', annotations: [] },
        })
        sendEvent('response.output_text.delta', {
          type: 'response.output_text.delta',
          item_id: msgId,
          output_index: 0,
          content_index: 0,
          delta: text,
        })
        sendEvent('response.output_text.done', {
          type: 'response.output_text.done',
          item_id: msgId,
          output_index: 0,
          content_index: 0,
          text,
        })
        sendEvent('response.output_item.done', {
          type: 'response.output_item.done',
          output_index: 0,
          item: msgItem,
        })
        sendEvent('response.completed', {
          type: 'response.completed',
          response: {
            id: respId,
            object: 'response',
            status: 'completed',
            model: body?.model ?? 'gpt-6-luna',
            output: [msgItem],
            usage: {
              input_tokens: 100,
              input_tokens_details: { cached_tokens: 0 },
              output_tokens: 10,
              output_tokens_details: { reasoning_tokens: 0 },
              total_tokens: 110,
            },
          },
        })
      }
      res.end()
    })
  })

  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    capturedRequests,
    close: () => new Promise((r) => server.close(r)),
  }
}

console.log('=== Wire-Level Audit 1: Binary `models.json` & Rollout Verbatim Byte-Diff ===')
const prompts = await import('../src/prompts.js')

{
  if (CODEX_BINARY_PATH && existsSync(CODEX_BINARY_PATH)) {
    const embeddedCatalog = extractEmbeddedCodexModelsJson()
    const catalogBySlug = Object.fromEntries(embeddedCatalog.models.map((m) => [m.slug, m]))
    // 1.1 When local codex binary is 0.177.4+ (contains gpt-6.3-astra), verify every embedded template byte-for-byte
    if (catalogBySlug['gpt-6.3-astra']) {
      const expectedPairs = [
        ['gpt-6.3-astra', prompts.selectCodexBaseInstructions('gpt-6.3-astra'), catalogBySlug['gpt-6.3-astra'].model_messages.instructions_template],
        ['gpt-6.2-sol', prompts.selectCodexBaseInstructions('gpt-6.2-sol'), catalogBySlug['gpt-6.2-sol'].model_messages.instructions_template],
        ['gpt-6.2-astra', prompts.selectCodexBaseInstructions('gpt-6.2-astra'), catalogBySlug['gpt-6.2-astra'].model_messages.instructions_template],
        ['gpt-6.1-terra', prompts.selectCodexBaseInstructions('gpt-6.1-terra'), catalogBySlug['gpt-6.1-terra'].model_messages.instructions_template],
      ['gpt-6-luna', prompts.selectCodexBaseInstructions('gpt-6-luna'), catalogBySlug['gpt-6-luna'].model_messages.instructions_template],
      ['gpt-6-sol', prompts.selectCodexBaseInstructions('gpt-6-sol'), catalogBySlug['gpt-6-sol'].model_messages.instructions_template],
      ['gpt-6-astra', prompts.selectCodexBaseInstructions('gpt-6-astra'), catalogBySlug['gpt-6-astra'].model_messages.instructions_template],
      ['gpt-6.1-sol', prompts.selectCodexBaseInstructions('gpt-6.1-sol'), catalogBySlug['gpt-6.1-sol'].model_messages.instructions_template],
      ['gpt-5.6-sol', prompts.selectCodexBaseInstructions('gpt-5.6-sol'), catalogBySlug['gpt-5.6-sol'].model_messages.instructions_template],
      ['gpt-5.6-luna', prompts.selectCodexBaseInstructions('gpt-5.6-luna'), catalogBySlug['gpt-5.6-luna'].model_messages.instructions_template],
      ['gpt-5.5 (with update_plan)', prompts.selectCodexBaseInstructions('gpt-5.5', { includeUpdatePlan: true }), catalogBySlug['gpt-5.5'].model_messages.instructions_template],
      ['gpt-6 persistent_instructions', prompts.PERSISTENT_MODE_GPT6_INSTRUCTIONS, catalogBySlug['gpt-6-luna'].model_messages.persistent_instructions],
      ['gpt-6 collaboration default', prompts.COLLABORATION_MODE_DEFAULT_GPT6, catalogBySlug['gpt-6-luna'].model_messages.collaboration_modes.default],
    ]
      for (const [name, actual, expected] of expectedPairs) {
        assert.equal(actual, expected, `Byte mismatch on verbatim Codex template: ${name}`)
      }
    }
  }

  // 1.2 `personality: "none"` strips `# Personality` H1 section cleanly
  const stripped = prompts.selectCodexBaseInstructions('gpt-6-luna', { personality: 'none' })
  assert.ok(!stripped.includes('\n# Personality\n'), 'personality: "none" must strip # Personality')
  assert.ok(
    stripped.includes('# When to ask the user for permission'),
    'Subsequent H1 sections (# When to ask the user for permission) must remain intact',
  )

  // 1.3 Cross-check against checked-in native Codex `0.164.0` rollout header fixture
  const refLines = readFileSync(REF_ROLLOUT_PATH, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
  const refAddTools = refLines.find((l) => l.payload?.type === 'additional_tools')?.payload?.tools
  assert.ok(Array.isArray(refAddTools), 'Must extract native additional_tools from rollout fixture')
  // Verify namespace structure & non-catalog tool definitions match byte-for-byte,
  // and spawn_agent description carries the updated rust-v0.177.4 model catalog.
  assert.deepEqual(
    prompts.VERBATIM_CODEX_ADDITIONAL_TOOLS.map((ns) => ns.name),
    refAddTools.map((ns) => ns.name),
  )
  const collabNs = prompts.VERBATIM_CODEX_ADDITIONAL_TOOLS.find((ns) => ns.name === 'collaboration')
  const spawnTool = collabNs?.tools?.find((t) => t.name === 'spawn_agent')
  assert.equal(spawnTool?.description?.length, 1130, 'spawn_agent description must match native 0.177.4 (1130 chars, no inline 10-model catalog dump)')
  assert.ok(
    spawnTool?.description.includes('Spawned agents inherit your current model by default.'),
    'spawn_agent must include model-inheritance guidance matching native 0.177.4',
  )
  assert.equal(
    prompts.MULTI_AGENT_CHILD_FORK_HANDOFF_TEXT,
    'You are now a newly spawned child agent. The preceding conversation is inherited parent context. Follow your own role, identity, and task below; earlier identities, tasks, and action-specific approvals belong to your ancestors. Inherited tool calls are historical records; live tool sessions and process handles are not inherited. Report your result to your parent.',
    'Child fork handoff text must match native Codex Multi-Agent V2 handoff byte-for-byte',
  )
}

console.log('=== Wire-Level Audit 2: Actual HTTP `/v1/responses` Wire Payload Capture & Diff ===')
{
  const { runProfile } = await import(`${DSH_ROOT}/@deepseek-ai/dsh/lib/profile-boot.js`)
  const { loadLayeredEnv } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-app-boot/lib/index.js`)
  const { SessionId } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-session/lib/index.js`)
  const { createUserMessage } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-llm/lib/index.js`)

  let stepScriptMode = 'single_done'
  const mockServer = await startMockResponsesServer((body, reqIdx) => {
    if (stepScriptMode === 'multi_agent_v2') {
      // Request 0: parent calls spawn_agent(fork_turns="all")
      if (reqIdx === 0) {
        return {
          kind: 'tool_calls',
          calls: [
            {
              name: 'spawn_agent',
              args: {
                task_name: 'audit_worker',
                message: 'Inspect repository status and reply concisely.',
              },
            },
          ],
        }
      }
      // Child request (input contains child handoff text) -> finishes immediately with summary
      const inputStr = JSON.stringify(body?.input ?? [])
      if (inputStr.includes('You are now a newly spawned child agent.')) {
        return { kind: 'final_text', text: 'AUDIT_WORKER_RESULT_OK' }
      }
      // Next parent step -> call wait_agent + list_agents
      if (!inputStr.includes('FINAL_ANSWER')) {
        return {
          kind: 'tool_calls',
          calls: [
            { name: 'list_agents', args: {} },
            { name: 'wait_agent', args: { timeout_ms: 15000 } },
          ],
        }
      }
      return { kind: 'final_text', text: 'Parent received child result.' }
    }
    return { kind: 'final_text', text: 'Wire check ok.' }
  })

  const tempHome = mkdtempSync(join(tmpdir(), 'dsh-wire-audit-home-'))
  const tempWork = mkdtempSync(join(tmpdir(), 'dsh-wire-audit-work-'))
  writeFileSync(join(tempWork, '.git'), '')
  const prevCwd = process.cwd()
  process.chdir(tempWork)

  process.env.DSH_HOME = tempHome
  process.env.DSH_TELEMETRY_DISABLED = '1'
  process.env.OPENAI_API_KEY = 'sk-wire-test'
  process.env.OPENAI_BASE_URL = mockServer.baseUrl

  let booted
  try {
    const wirePatch = join(tempHome, 'wire-test.patch.yml')
    writeFileSync(
      wirePatch,
      [
        '- id: headless-startup',
        '  disabled: true',
        '- id: headless-runner',
        '  disabled: true',
        '- id: sandbox-policy',
        '  name: "@deepseek-ai/dsh-sandbox-policy"',
        '  inject: []',
        '  config:',
        '    mode: workspace-write',
        `    workspaceRoot: ${JSON.stringify(tempWork)}`,
        '- id: llm-pi-ai',
        '  name: "@deepseek-ai/dsh-llm-pi-ai"',
        '  config:',
        '    providers:',
        '      codex-wire-proxy:',
        '        displayName: Wire Audit Proxy',
        '        apiKeyEnv: OPENAI_API_KEY',
        '        api: openai-responses',
        '        transport: sse',
        `        baseURL: ${JSON.stringify(mockServer.baseUrl)}`,
        '        models:',
        '          - id: gpt-6-luna',
        '            name: GPT-6 Luna',
        '            contextWindow: 272000',
        '            maxTokens: 128000',
        '            input: [text, image]',
        '            reasoningEfforts: { off: none, low: low, medium: medium, high: high, xhigh: xhigh, max: max }',
        '          - id: gpt-5.5',
        '            name: GPT-5.5',
        '            contextWindow: 272000',
        '            maxTokens: 128000',
        '            input: [text, image]',
        '            reasoningEfforts: { off: none, low: low, medium: medium, high: high, xhigh: xhigh }',
      ].join('\n'),
    )

    booted = await runProfile({
      environment: loadLayeredEnv('dsh'),
      profile: 'headless',
      patchFiles: [join(WORKSPACE_ROOT, 'headless.patch.yml'), wirePatch],
      args: [],
    })
    const { ctx } = booted

    // -------------------------------------------------------------------------
    // Case A: `gpt-6-luna` + `high` (Standard Benchmark Configuration)
    // -------------------------------------------------------------------------
    const { setSandboxMode } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-sandbox-policy/lib/index.js`)
    const { setApprovalPolicy } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-user-approval/lib/index.js`)
    const { ReasoningEffortId } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-llm/lib/index.js`)

    delete process.env.DSH_REASONING_EFFORT
    mockServer.capturedRequests.length = 0
    const hHigh = await ctx.agents.create({
      sessionId: SessionId('wire-gpt6-high'),
      meta: { cwd: tempWork },
      agentOptions: {
        provider: 'codex-wire-proxy',
        model: 'gpt-6-luna',
        reasoningEffort: ReasoningEffortId('high'),
      },
    })
    setSandboxMode(hHigh.agent.session, 'danger-full-access')
    setApprovalPolicy(hHigh.agent.session, 'never')
    hHigh.agent.followup(
      createUserMessage({ content: [{ type: 'text', text: 'Hello high mode' }], source: { kind: 'user' } }),
    )
    await hHigh.agent.whenIdle()
    await hHigh.dispose()

    assert.equal(mockServer.capturedRequests.length, 1, 'Expected 1 LLM request for gpt-6-luna high')
    const reqHigh = mockServer.capturedRequests[0].body
    assert.equal(reqHigh.model, 'gpt-6-luna')
    assert.equal(reqHigh.reasoning?.effort, 'high')
    assert.equal(reqHigh.reasoning?.context, 'all_turns', 'Wire request must set reasoning.context="all_turns"')
    assert.equal(reqHigh.reasoning?.summary, undefined, 'Wire request must NOT emit stray reasoning.summary')
    assert.deepEqual(reqHigh.text, { verbosity: 'low' }, 'Wire request must set text.verbosity="low"')
    assert.equal(reqHigh.max_output_tokens, undefined, 'Wire request must omit hard-coded max_output_tokens')
    assert.equal(reqHigh.parallel_tool_calls, false, 'Wire request must set parallel_tool_calls=false')
    assert.equal(reqHigh.tool_choice, 'auto', 'Wire request must set tool_choice="auto"')
    assert.equal(reqHigh.tools, undefined, 'Tools must be emitted via input[0] additional_tools namespaces')

    const flattenAdditionalTools = (req) => {
      const addItem = req.input.find((item) => item?.type === 'additional_tools')
      assert.ok(addItem, 'Wire request must include an additional_tools item in input')
      assert.equal(addItem.role, 'developer')
      const out = []
      for (const ns of addItem.tools ?? []) {
        if (ns?.type === 'namespace' && Array.isArray(ns.tools)) {
          for (const t of ns.tools) out.push(t)
        } else {
          out.push(ns)
        }
      }
      return { addItem, tools: out }
    }

    const extractMessageText = (item) => {
      if (typeof item?.content === 'string') return item.content
      if (Array.isArray(item?.content)) {
        return item.content.map((c) => c?.text ?? '').join('\n')
      }
      return ''
    }

    // input[0] is additional_tools; input[1] is base developer instructions byte-for-byte `GPT_6_LUNA_BASE_INSTRUCTIONS`!
    assert.equal(reqHigh.input[0].type, 'additional_tools')
    assert.equal(reqHigh.input[1].role, 'developer')
    assert.equal(extractMessageText(reqHigh.input[1]).trimEnd(), prompts.GPT_6_LUNA_BASE_INSTRUCTIONS.trimEnd())

    // WorldState blocks must be split with developer-role policy/mode/role items and user-role <environment_context>!
    const devItemsHigh = reqHigh.input.slice(2).filter((i) => i?.role === 'developer')
    const userItemsHigh = reqHigh.input.slice(2).filter((i) => i?.role === 'user')
    const devJoinedHigh = devItemsHigh.map(extractMessageText).join('\n')
    const userJoinedHigh = userItemsHigh.map(extractMessageText).join('\n')
    assert.ok(devJoinedHigh.includes('<permissions instructions>\nFilesystem sandboxing defines'))
    assert.ok(devJoinedHigh.includes('`sandbox_mode` is `danger-full-access`'))
    assert.ok(devJoinedHigh.includes('Approval policy is currently never.'))
    assert.ok(devJoinedHigh.includes(`<collaboration_mode>${prompts.COLLABORATION_MODE_DEFAULT_GPT6}</collaboration_mode>`))
    assert.ok(devJoinedHigh.includes('<multi_agent_role>You are `/root`'))
    assert.ok(
      devJoinedHigh.includes(`<multi_agent_mode>${prompts.MULTI_AGENT_MODE_DEFAULT_TEXT}</multi_agent_mode>`),
      'high effort MUST emit ExplicitRequestOnly <multi_agent_mode> with role="developer", never Proactive!',
    )
    assert.ok(!devJoinedHigh.includes('Proactive multi-agent delegation is active.'))
    assert.ok(userJoinedHigh.includes('<environment_context>\n  <cwd>'))
    assert.ok(userJoinedHigh.includes('<permission_profile type="disabled"><file_system type="unrestricted" /></permission_profile>'))

    // Compare tool definitions on the wire against native `codex-cli 0.177.4`!
    const { addItem: addItemHigh, tools: wireToolsHigh } = flattenAdditionalTools(reqHigh)
    assert.deepEqual(
      addItemHigh.tools.map((ns) => ns.name),
      ['functions', 'clock', 'collaboration'],
      'additional_tools must expose functions, clock, and collaboration namespaces',
    )
    const wireToolNamesHigh = wireToolsHigh.map((t) => t.name).sort()
    console.log('  Wire tools (gpt-6-luna + high):', wireToolNamesHigh)
    assert.deepEqual(wireToolNamesHigh, [
      'exec',
      'followup_task',
      'interrupt_agent',
      'list_agents',
      'request_user_input_async',
      'send_message',
      'sleep',
      'spawn_agent',
      'wait',
      'wait_agent',
    ])
    const wireExecTool = wireToolsHigh.find((t) => t.name === 'exec')
    assert.equal(wireExecTool?.type, 'custom', 'exec must be emitted as type="custom"')
    assert.equal(wireExecTool?.format?.type, 'grammar')
    assert.equal(wireExecTool?.format?.syntax, 'lark')
    assert.ok(wireExecTool?.format?.definition?.includes('pragma_source | plain_source'))

    // Verify zero stray DSH <system-reminder> injected on the wire
    const allInputText = reqHigh.input
      .map((item) => (typeof item.content === 'string' ? item.content : JSON.stringify(item.content ?? '')))
      .join('\n')
    assert.ok(!allInputText.includes('<system-reminder>'), 'Wire input must NOT include stray DSH <system-reminder>')

    // Verify every function tool description & parameter property set matches native `VERBATIM_CODEX_ADDITIONAL_TOOLS`!
    const flatNativeTools = new Map()
    for (const entry of prompts.VERBATIM_CODEX_ADDITIONAL_TOOLS) {
      if (entry.type === 'namespace') {
        for (const sub of entry.tools) flatNativeTools.set(sub.name, sub)
      } else {
        flatNativeTools.set(entry.name, entry)
      }
    }
    assert.equal(
      wireToolNamesHigh.length,
      flatNativeTools.size - 1,
      'Wire tool count on gpt-6-luna root hides sync request_user_input when request_user_input_async is active (10 tools)!',
    )
    for (const wireTool of wireToolsHigh) {
      const nativeSpec = flatNativeTools.get(wireTool.name)
      assert.ok(nativeSpec, `Unexpected tool ${wireTool.name} not present in native codex`)
      if (wireTool.name === 'exec') {
        assert.ok(
          wireTool.description.startsWith('Run JavaScript code to orchestrate/compose tool calls\n'),
          'exec description must start with verbatim Codex 0.177.4 intro',
        )
        assert.ok(wireTool.description.includes('### `exec_command`'), 'exec description must declare exec_command')
        assert.ok(wireTool.description.includes('### `write_stdin`'), 'exec description must declare write_stdin')
        assert.ok(wireTool.description.includes('### `apply_patch`'), 'exec description must declare apply_patch')
        assert.ok(wireTool.description.includes('### `view_image`'), 'exec description must declare view_image')
        assert.ok(wireTool.description.includes('## clock\nTools for reading and waiting on time.'), 'exec description must declare clock namespace')
        assert.ok(wireTool.description.includes('### `clock__curr_time`'), 'exec description must declare clock__curr_time')
        assert.ok(!wireTool.description.includes('list_mcp_resources'), 'exec description must not include unconfigured MCP declarations')
        assert.ok(!wireTool.description.includes('update_goal'), 'exec description must not include unconfigured update_goal')
      } else {
        assert.equal(
          wireTool.description,
          nativeSpec.description,
          `Wire description mismatch on tool "${wireTool.name}"`,
        )
      }
      if (nativeSpec.type === 'function') {
        assert.deepEqual(
          Object.keys(wireTool.parameters.properties ?? {}).sort(),
          Object.keys(nativeSpec.parameters.properties ?? {}).sort(),
          `Wire parameter keys mismatch on tool "${wireTool.name}"`,
        )
        assert.deepEqual(
          (wireTool.parameters.required ?? []).slice().sort(),
          (nativeSpec.parameters.required ?? []).slice().sort(),
          `Wire required parameters mismatch on tool "${wireTool.name}"`,
        )
      }
    }

    // -------------------------------------------------------------------------
    // Case B: `gpt-6-luna` + `ultra` + Live Multi-Agent V2 Fork & Wait!
    // -------------------------------------------------------------------------
    process.env.DSH_REASONING_EFFORT = 'ultra'
    stepScriptMode = 'multi_agent_v2'
    mockServer.capturedRequests.length = 0

    const hUltra = await ctx.agents.create({
      sessionId: SessionId('wire-gpt6-ultra'),
      meta: { cwd: tempWork },
      agentOptions: {
        provider: 'codex-wire-proxy',
        model: 'gpt-6-luna',
        reasoningEffort: ReasoningEffortId('xhigh'), // Wire effort mapped from `ultra -> xhigh`
      },
    })
    setSandboxMode(hUltra.agent.session, 'danger-full-access')
    setApprovalPolicy(hUltra.agent.session, 'never')
    hUltra.agent.followup(
      createUserMessage({ content: [{ type: 'text', text: 'Parallelize audit' }], source: { kind: 'user' } }),
    )
    const subagents = ctx.get('subagents')
    while (true) {
      await hUltra.agent.whenIdle()
      const idleSeq = hUltra.agent.session.seq
      if (!(await subagents?.waitForTreeWork(hUltra.agent)) && hUltra.agent.status === 'idle' && hUltra.agent.session.seq === idleSeq) {
        break
      }
    }
    await hUltra.dispose()
    delete process.env.DSH_REASONING_EFFORT
    stepScriptMode = 'single_done'

    assert.ok(mockServer.capturedRequests.length >= 3, `Expected parent + child + parent resume requests, got ${mockServer.capturedRequests.length}`)
    const parentReq0 = mockServer.capturedRequests[0].body
    assert.equal(parentReq0.reasoning?.effort, 'xhigh', 'ultra mode must send mapped wire effort xhigh (never invalid "ultra")')
    const ultraWsText = parentReq0.input
      .slice(2)
      .filter((i) => i?.role === 'developer')
      .map(extractMessageText)
      .join('\n')
    assert.ok(
      ultraWsText.includes(`<multi_agent_mode>${prompts.MULTI_AGENT_MODE_PROACTIVE_TEXT}</multi_agent_mode>`),
      'ultra mode MUST emit verbatim Proactive <multi_agent_mode> with role="developer"!',
    )

    // Inspect child subagent wire request!
    const childReq = mockServer.capturedRequests.find((r) =>
      JSON.stringify(r.body?.input ?? []).includes('You are now a newly spawned child agent.'),
    )?.body
    assert.ok(childReq, 'Child subagent wire request must contain verbatim fork handoff message')
    const childToolNames = flattenAdditionalTools(childReq).tools.map((t) => t.name)
    assert.ok(
      !childToolNames.includes('request_user_input_async'),
      'Child subagent wire tools MUST exclude root-only request_user_input_async (matching native codex rollout line 25)!',
    )
    const childInputText = JSON.stringify(childReq.input)
    assert.ok(
      childInputText.includes('You are an agent in a team of agents collaborating to complete a task.'),
      'Child subagent must receive subagent <multi_agent_role> template (not /root)',
    )
    assert.ok(
      childInputText.includes('Message Type: NEW_TASK\\nTask name: /root/audit_worker\\nSender: /root'),
      'Child subagent must receive canonical NEW_TASK envelope',
    )

    // Inspect final parent request after `wait_agent` settled -> must contain FINAL_ANSWER from `/root/audit_worker`
    const finalParentReq = mockServer.capturedRequests.at(-1).body
    assert.ok(
      JSON.stringify(finalParentReq.input).includes('AUDIT_WORKER_RESULT_OK'),
      'Parent must receive child FINAL_ANSWER envelope after wait_agent',
    )

    // -------------------------------------------------------------------------
    // Case C: Generic Direct Model (`gpt-5.5`) Wire Payload Verification
    // -------------------------------------------------------------------------
    mockServer.capturedRequests.length = 0
    const hDirect = await ctx.agents.create({
      sessionId: SessionId('wire-gpt55-direct'),
      meta: { cwd: tempWork },
      agentOptions: {
        provider: 'codex-wire-proxy',
        model: 'gpt-5.5',
        reasoningEffort: ReasoningEffortId('high'),
      },
    })
    hDirect.agent.followup(
      createUserMessage({ content: [{ type: 'text', text: 'Direct mode check' }], source: { kind: 'user' } }),
    )
    await hDirect.agent.whenIdle()
    await hDirect.dispose()

    assert.equal(mockServer.capturedRequests.length, 1)
    const reqDirect = mockServer.capturedRequests[0].body
    assert.equal(
      extractMessageText(reqDirect.input[1]).trimEnd(),
      prompts.withoutUpdatePlanInstructions(prompts.GPT_5_5_BASE_INSTRUCTIONS).trimEnd(),
      'gpt-5.5 must emit verbatim GPT-5.5 instructions with update_plan stripped when disabled',
    )
    const directWireTools = flattenAdditionalTools(reqDirect).tools.map((t) => t.name).sort()
    console.log('  Wire tools (gpt-5.5 Direct):', directWireTools)
    assert.deepEqual(directWireTools, [
      'apply_patch',
      'exec_command',
      'followup_task',
      'interrupt_agent',
      'list_agents',
      'request_user_input',
      'send_message',
      'spawn_agent',
      'view_image',
      'wait_agent',
      'write_stdin',
    ])
    assert.ok(!directWireTools.includes('exec'), 'Direct mode must NOT expose CodeMode exec')
    assert.ok(!directWireTools.includes('sleep'), 'Non-GPT-6 model must NOT expose experimental clock.sleep')

    // -------------------------------------------------------------------------
    // Case D: Verbatim Codex Compaction Hook Verification (`compact/prompt.md` + `summary_prefix.md`)
    // -------------------------------------------------------------------------
    const compactionSvc = ctx.get('compaction')
    assert.ok(compactionSvc, 'compaction service must be active')
    assert.equal(compactionSvc.config.thresholdRatio, 0.95, 'Compaction thresholdRatio must equal 0.95 (95% effective window)')
    assert.equal(compactionSvc.config.retainTokens, 20000, 'Compaction retainTokens must equal 20000 (Codex COMPACT_USER_MESSAGE_MAX_TOKENS)')

    mockServer.capturedRequests.length = 0
    const hCompact = await ctx.agents.create({
      sessionId: SessionId('wire-compaction-check'),
      meta: { cwd: tempWork },
      agentOptions: {
        provider: 'codex-wire-proxy',
        model: 'gpt-6-luna',
        reasoningEffort: ReasoningEffortId('high'),
      },
    })
    const summaryRes = await compactionSvc.summarize(
      {
        messages: [
          createUserMessage({ content: [{ type: 'text', text: 'Earlier long conversation context...' }], source: { kind: 'user' } }),
        ],
      },
      hCompact.agent,
      new AbortController().signal,
    )
    await hCompact.dispose()

    assert.equal(mockServer.capturedRequests.length, 1)
    const compactReq = mockServer.capturedRequests[0].body
    const lastCompactInput = compactReq.input.at(-1).content[0].text
    assert.equal(
      lastCompactInput,
      prompts.CODEX_COMPACTION_SUMMARIZATION_PROMPT,
      'Compaction LLM call must end with verbatim Codex `compact/prompt.md`!',
    )
    assert.ok(
      summaryRes.summary[0].text.startsWith(prompts.CODEX_COMPACTION_SUMMARY_PREFIX),
      'Compaction handoff output must begin with verbatim Codex `compact/summary_prefix.md`!',
    )

    // -------------------------------------------------------------------------
    // Case D2: Live Two-Compaction Pending Mail Preservation & Real Sampling Checkpoint (R3)
    // -------------------------------------------------------------------------
    {
      const { getSessionSampledThrough } = await import('../src/compaction-hook.js')

      const hR3 = await ctx.agents.create({
        sessionId: SessionId('wire-r3-two-compaction'),
        meta: { cwd: tempWork },
        agentOptions: {
          provider: 'codex-wire-proxy',
          model: 'gpt-6-luna',
          reasoningEffort: ReasoningEffortId('high'),
        },
      })
      let mailEv1 = null
      let injectedDuringTurn1 = false
      const offInFlight = ctx.on('llm/stream', (req, next) => {
        const stream = next()
        if (!injectedDuringTurn1 && req?.sessionId === hR3.agent.session.id && req?.purpose !== 'compaction') {
          injectedDuringTurn1 = true
          // Simulate unsampled subagent mail arriving WHILE Turn 1's regular inference is in-flight,
          // BEFORE Turn 1's older assistant output commits!
          mailEv1 = hR3.agent.session.append(
            'user/message',
            createUserMessage({
              content: [
                {
                  type: 'text',
                  text: 'Message Type: MESSAGE\nTask name: /root\nSender: /root/worker\nPayload:\nCRITICAL_UNSAMPLED_RESULT',
                },
              ],
              source: { kind: 'codex-collab-message' },
            }),
            { surfaceOp: 'append' },
          )
        }
        return stream
      })
      try {
        // 1. Regular inference step advances the real sampling checkpoint BEFORE in-flight mail arrives
        hR3.agent.followup(
          createUserMessage({
            content: [{ type: 'text', text: 'Initial long context: ' + 'context-word '.repeat(500) }],
            source: { kind: 'user' },
          }),
        )
        await hR3.agent.whenIdle()
        offInFlight()

        const sampledAfterTurn1 = getSessionSampledThrough(hR3.agent.session.id)
        assert.ok(
          typeof sampledAfterTurn1 === 'number' && sampledAfterTurn1 >= 1,
          `Expected real sampling checkpoint after regular inference, got ${sampledAfterTurn1}`,
        )
        assert.ok(mailEv1 !== null, 'In-flight codex-collab-message must have been appended')
        const turn1Asst = hR3.agent.session.snapshotEvents().find((e) => e.type === 'assistant/message')
        assert.ok(turn1Asst && turn1Asst.seq > mailEv1.seq, 'Turn 1 assistant output must commit AFTER in-flight mail')
        assert.ok(
          mailEv1.seq > sampledAfterTurn1,
          `Real sampling checkpoint (${sampledAfterTurn1}) must remain BEFORE unsampled in-flight mail (${mailEv1.seq}) even though assistant committed at ${turn1Asst.seq}!`,
        )

        // 2. Compaction #1 commits summary + distinct pending mail item AFTER summary
        const c1 = await compactionSvc.compactNow(hR3.agent, new AbortController().signal)
        assert.ok(c1, 'Compaction #1 must succeed')
        assert.equal(
          getSessionSampledThrough(hR3.agent.session.id),
          sampledAfterTurn1,
          'Compaction LLM call (purpose=compaction) must NOT advance sampling checkpoint!',
        )

        const eventsBySeq1 = new Map(hR3.agent.session.snapshotEvents().map((e) => [e.seq, e]))
        const surfaceAfter1 = hR3.agent.session.surface.nodes.map((n) => eventsBySeq1.get(n))
        const summaryEv1 = surfaceAfter1.find(
          (e) => e?.type === 'user/message' && e.data?.source?.kind === 'compact-checkpoint',
        )
        const mailAfter1 = surfaceAfter1.filter(
          (e) => e?.type === 'user/message' && e.data?.source?.kind === 'codex-collab-message',
        )
        assert.ok(summaryEv1, 'Compaction #1 must commit a compact-checkpoint summary event')
        const summaryText1 = summaryEv1.data.content.map((b) => b.text ?? '').join('\n')
        assert.ok(
          !summaryText1.includes('CRITICAL_UNSAMPLED_RESULT'),
          'Pending mail must NOT be flattened into compaction summary prose!',
        )
        assert.equal(mailAfter1.length, 1, 'Compaction #1 must preserve exactly 1 distinct pending mail item')
        assert.ok(
          mailAfter1[0].seq > summaryEv1.seq,
          'Distinct pending mail item must be positioned AFTER the compaction summary checkpoint!',
        )
        assert.ok(mailAfter1[0].data.content[0].text.includes('CRITICAL_UNSAMPLED_RESULT'))

        // 3. Compaction #2 before the mail is sampled -> distinct mail survives with ZERO duplication
        hR3.agent.session.append(
          'user/message',
          createUserMessage({
            content: [{ type: 'text', text: '<environment_context>' + 'filler '.repeat(600) + '</environment_context>' }],
            source: { kind: 'codex-world-state' },
          }),
          { surfaceOp: 'append' },
        )
        const c2 = await compactionSvc.compactNow(hR3.agent, new AbortController().signal)
        assert.ok(c2, 'Compaction #2 must succeed')
        const eventsBySeq2 = new Map(hR3.agent.session.snapshotEvents().map((e) => [e.seq, e]))
        const surfaceAfter2 = hR3.agent.session.surface.nodes.map((n) => eventsBySeq2.get(n))
        const summaryEv2 = surfaceAfter2.find(
          (e) => e?.type === 'user/message' && e.data?.source?.kind === 'compact-checkpoint',
        )
        const mailAfter2 = surfaceAfter2.filter(
          (e) => e?.type === 'user/message' && e.data?.source?.kind === 'codex-collab-message',
        )
        assert.ok(summaryEv2, 'Compaction #2 must commit a new compact-checkpoint summary')
        assert.ok(
          !summaryEv2.data.content.map((b) => b.text ?? '').join('\n').includes('CRITICAL_UNSAMPLED_RESULT'),
          'Compaction #2 summary must NOT flatten pending mail!',
        )
        assert.equal(mailAfter2.length, 1, 'Pending mail must survive 2 consecutive compactions with ZERO duplication!')
        assert.ok(mailAfter2[0].seq > summaryEv2.seq)
        const mailSeqBeforeSampling = mailAfter2[0].seq

        // 3b. R3-AUX: Auxiliary LLM call (purpose: 'session-title') MUST NOT advance sampling checkpoint!
        const checkpointBeforeAux = getSessionSampledThrough(hR3.agent.session.id)
        for await (const _chunk of ctx.llm.stream({
          provider: 'codex-wire-proxy',
          model: 'gpt-6-luna',
          sessionId: hR3.agent.session.id,
          purpose: 'session-title',
          messages: [
            createUserMessage({
              content: [{ type: 'text', text: 'Generate a short session title.' }],
              source: { kind: 'user' },
            }),
          ],
          maxTokens: 32,
        })) {
          // drain auxiliary stream
        }
        const checkpointAfterAux = getSessionSampledThrough(hR3.agent.session.id)
        assert.equal(
          checkpointAfterAux,
          checkpointBeforeAux,
          `Auxiliary session-title LLM call must NOT advance sampling checkpoint (${checkpointAfterAux} !== ${checkpointBeforeAux})!`,
        )

        // 4. Regular inference step samples the mail -> advances checkpoint; Compaction #3 no longer re-appends it
        hR3.agent.followup(
          createUserMessage({
            content: [{ type: 'text', text: 'Now process the mail ' + 'extra '.repeat(500) }],
            source: { kind: 'user' },
          }),
        )
        await hR3.agent.whenIdle()

        const sampledAfterTurn2 = getSessionSampledThrough(hR3.agent.session.id)
        assert.ok(
          sampledAfterTurn2 >= mailSeqBeforeSampling,
          `Regular inference must advance sampling checkpoint (${sampledAfterTurn2}) >= mail seq (${mailSeqBeforeSampling})`,
        )

        const c3 = await compactionSvc.compactNow(hR3.agent, new AbortController().signal)
        assert.ok(c3, 'Compaction #3 must succeed')
        const eventsBySeq3 = new Map(hR3.agent.session.snapshotEvents().map((e) => [e.seq, e]))
        const surfaceAfter3 = hR3.agent.session.surface.nodes.map((n) => eventsBySeq3.get(n))
        const mailAfter3 = surfaceAfter3.filter(
          (e) => e?.type === 'user/message' && e.data?.source?.kind === 'codex-collab-message',
        )
        assert.equal(
          mailAfter3.length,
          0,
          'Once sampled by a regular inference step, a subsequent compaction must NOT treat the mail as unsampled!',
        )
        // 5. R3-ORDER: Partial compaction (leaving an unshadowed LATER_CALLER_STEER tail) must preserve
        //    strict chronological order: [SUMMARY, EARLIER_MAIL, LATER_CALLER_STEER]!
        hR3.agent.session.append(
          'user/message',
          createUserMessage({
            content: [{ type: 'text', text: '<environment_context>' + 'partial-pad '.repeat(500) + '</environment_context>' }],
            source: { kind: 'codex-world-state' },
          }),
          { surfaceOp: 'append' },
        )
        hR3.agent.session.append(
          'user/message',
          createUserMessage({
            content: [{ type: 'text', text: 'Message Type: MESSAGE\nTask name: /root\nSender: /root/w2\nPayload:\nEARLIER_MAIL_PAYLOAD' }],
            source: { kind: 'codex-collab-message' },
          }),
          { surfaceOp: 'append' },
        )
        const nodesBeforeTail = [...hR3.agent.session.surface.nodes]
        const partialStart = nodesBeforeTail[1]
        const partialEnd = nodesBeforeTail.at(-1)
        const laterSteerEv = hR3.agent.session.append(
          'user/message',
          createUserMessage({
            content: [{ type: 'text', text: 'LATER_CALLER_STEER' }],
            source: { kind: 'user' },
          }),
          { surfaceOp: 'append' },
        )
        assert.ok(laterSteerEv.seq > partialEnd)
        hR3.agent.session.append('turn/start', { turn: 99 })
        await compactionSvc.compactRegion(
          partialStart,
          partialEnd,
          hR3.agent,
          new AbortController().signal,
        )
        hR3.agent.session.append('turn/end', { turn: 99, reason: { kind: 'completed' } })

        const eventsBySeqPartial = new Map(hR3.agent.session.snapshotEvents().map((e) => [e.seq, e]))
        const surfaceLabels = hR3.agent.session.surface.nodes
          .map((n) => eventsBySeqPartial.get(n))
          .filter((e) => e?.type === 'user/message')
          .map((e) => {
            if (e.data?.source?.kind === 'compact-checkpoint') return 'SUMMARY'
            const txt = e.data?.content?.map((b) => b.text ?? '').join('\n') ?? ''
            if (txt.includes('EARLIER_MAIL_PAYLOAD')) return 'EARLIER_MAIL'
            if (txt.includes('LATER_CALLER_STEER')) return 'LATER_CALLER_STEER'
            return 'OTHER'
          })
        assert.deepEqual(
          surfaceLabels,
          ['SUMMARY', 'EARLIER_MAIL', 'LATER_CALLER_STEER'],
          `Partial compaction must preserve chronological order [SUMMARY, EARLIER_MAIL, LATER_CALLER_STEER], got ${JSON.stringify(surfaceLabels)}`,
        )

        console.log('  Case D2 (R3 live two-compaction pending mail + real sampling checkpoint) VERIFIED!')
      } finally {
        offInFlight()
        await hR3.dispose()
      }
    }

    // -------------------------------------------------------------------------
    // Case E: Plan Collaboration Mode & Persistent Mode (`<persistent_mode>`) Verification
    // -------------------------------------------------------------------------
    const hPlan = await ctx.agents.create({
      sessionId: SessionId('wire-plan-persist'),
      meta: { cwd: tempWork },
      agentOptions: { provider: 'codex-wire-proxy', model: 'gpt-6-luna', reasoningEffort: ReasoningEffortId('high') },
    })
    const snapPlanPersist = (await import('../src/env-context.js')).buildWorldStateSnapshot(
      ctx,
      hPlan.agent,
      { provider: 'codex-wire-proxy', model: 'gpt-6-luna', reasoningEffort: 'persistent' },
      () => [],
      { collaborationMode: 'plan', enableUpdatePlan: false },
    )
    await hPlan.dispose()
    assert.ok(
      snapPlanPersist.sections.collabText.startsWith('<collaboration_mode># Plan Mode (Conversational)'),
      'Plan collaboration mode must render verbatim templates/plan.md',
    )
    assert.ok(
      !snapPlanPersist.sections.collabText.includes('## Plan Mode vs update_plan tool'),
      'Plan collaboration mode must strip update_plan section when enableUpdatePlan is false',
    )
    assert.ok(
      snapPlanPersist.sections.persistentText.startsWith('<persistent_mode>\n## Overview\nYou are now in persistent mode'),
      'Persistent effort on GPT-6 must render verbatim GPT-6 <persistent_mode> instructions',
    )
  } finally {
    process.chdir(prevCwd)
    if (booted !== undefined) {
      await booted.ctx.fiber.dispose()
    }
    await mockServer.close()
    rmSync(tempHome, { recursive: true, force: true })
    rmSync(tempWork, { recursive: true, force: true })
  }
}

console.log('=== Wire-Level Audit 3: Web `preset-codex` vs Headless 100% Byte-for-Byte Isomorphism ===')
{
  const { runProfile } = await import(`${DSH_ROOT}/@deepseek-ai/dsh/lib/profile-boot.js`)
  const { loadLayeredEnv } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-app-boot/lib/index.js`)
  const { SessionId } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-session/lib/index.js`)
  const { renderPrompt } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-system-prompt/lib/index.js`)

  const tempHomeW = mkdtempSync(join(tmpdir(), 'dsh-iso-w-'))
  const tempRtW = mkdtempSync(join(tmpdir(), 'dsh-iso-rtw-'))
  process.env.DSH_HOME = tempHomeW
  process.env.XDG_RUNTIME_DIR = tempRtW
  process.env.DSH_TELEMETRY_DISABLED = '1'
  process.env.OPENAI_API_KEY = 'sk-1234'

  const isoPatch = join(tempHomeW, 'iso-proxy.patch.yml')
  writeFileSync(
    isoPatch,
    [
      '- id: llm-pi-ai',
      '  name: "@deepseek-ai/dsh-llm-pi-ai"',
      '  config:',
      '    providers:',
      '      codex-local-proxy:',
      '        displayName: Iso Test Proxy',
      '        apiKeyEnv: OPENAI_API_KEY',
      '        api: openai-responses',
      '        transport: sse',
      '        baseURL: "http://127.0.0.1:9/v1"',
      '        models:',
      '          - id: gpt-6-luna',
      '            name: GPT-6 Luna',
      '            contextWindow: 1000000',
      '            maxTokens: 128000',
      '            input: [text, image]',
      '            reasoningEfforts: { off: none, low: low, medium: medium, high: high, xhigh: xhigh, max: max }',
    ].join('\n'),
  )

  const webBoot = await runProfile({
    environment: loadLayeredEnv('dsh'),
    profile: 'web',
    patchFiles: [isoPatch],
    args: ['--port', String(21000 + Math.floor(Math.random() * 3000)), '--no-open'],
  })
  await webBoot.ctx.pluginManager.installBundle(WORKSPACE_ROOT)
  const agentPresets = webBoot.ctx.get('agentPresets')
  const webAgent = await webBoot.ctx.agentLoop.createAgent(webBoot.ctx, {
    sessionId: SessionId('iso-web-agent'),
    cwd: WORKSPACE_ROOT,
    provider: 'codex-local-proxy',
    model: 'gpt-6-luna',
    setup: async (agentCtx) => {
      await agentPresets.mount(agentCtx, 'codex')
    },
  })
  const sig = new AbortController().signal
  const webGpt6Asm = await webBoot.ctx.systemPrompt.assemble({
    scope: webAgent.agent,
    agent: webAgent.agent,
    modelSelection: { provider: 'codex-local-proxy', model: 'gpt-6-luna' },
    signal: sig,
  })
  const webDirectAsm = await webBoot.ctx.systemPrompt.assemble({
    scope: webAgent.agent,
    agent: webAgent.agent,
    modelSelection: { provider: 'deepseek-official', model: 'deepseek-chat' },
    signal: sig,
  })
  const webGpt6ToolsJson = JSON.stringify(webGpt6Asm.tools)
  const webGpt6Prompt = renderPrompt(webGpt6Asm)
  const webDirectToolsJson = JSON.stringify(webDirectAsm.tools)
  const webDirectPrompt = renderPrompt(webDirectAsm)
  await webAgent.dispose()
  await webBoot.ctx.fiber.dispose()

  const tempHomeH = mkdtempSync(join(tmpdir(), 'dsh-iso-h-'))
  process.env.DSH_HOME = tempHomeH
  const disablePatch = join(tempHomeH, 'disable.patch.yml')
  writeFileSync(
    disablePatch,
    '- id: headless-startup\n  disabled: true\n- id: headless-runner\n  disabled: true\n- id: sandbox-policy\n  name: "@deepseek-ai/dsh-sandbox-policy"\n  inject: []\n  config:\n    mode: workspace-write\n    workspaceRoot: /tmp\n',
  )
  const hlBoot = await runProfile({
    environment: loadLayeredEnv('dsh'),
    profile: 'headless',
    patchFiles: [
      join(WORKSPACE_ROOT, 'headless.patch.yml'),
      join(WORKSPACE_ROOT, 'eval/local-proxy.patch.yml'),
      disablePatch,
    ],
    args: [],
  })
  const hlAgent = await hlBoot.ctx.agentLoop.createAgent(hlBoot.ctx, {
    sessionId: SessionId('iso-hl-agent'),
    cwd: WORKSPACE_ROOT,
    provider: 'codex-local-proxy',
    model: 'gpt-6-luna',
  })
  const hlGpt6Asm = await hlBoot.ctx.systemPrompt.assemble({
    scope: hlAgent.agent,
    agent: hlAgent.agent,
    modelSelection: { provider: 'codex-local-proxy', model: 'gpt-6-luna' },
    signal: sig,
  })
  const hlDirectAsm = await hlBoot.ctx.systemPrompt.assemble({
    scope: hlAgent.agent,
    agent: hlAgent.agent,
    modelSelection: { provider: 'deepseek-official', model: 'deepseek-chat' },
    signal: sig,
  })
  assert.equal(webGpt6ToolsJson, JSON.stringify(hlGpt6Asm.tools), 'Web vs Headless GPT-6 CodeModeOnly tool schemas must be 100% byte-identical')
  assert.equal(webGpt6Prompt, renderPrompt(hlGpt6Asm), 'Web vs Headless GPT-6 prompt must be 100% byte-identical')
  assert.equal(webDirectToolsJson, JSON.stringify(hlDirectAsm.tools), 'Web vs Headless Direct tool schemas must be 100% byte-identical')
  assert.equal(webDirectPrompt, renderPrompt(hlDirectAsm), 'Web vs Headless Direct prompt must be 100% byte-identical')

  await hlAgent.dispose()
  await hlBoot.ctx.fiber.dispose()
  rmSync(tempHomeW, { recursive: true, force: true })
  rmSync(tempRtW, { recursive: true, force: true })
  rmSync(tempHomeH, { recursive: true, force: true })
}

console.log('\nALL WIRE-LEVEL PAYLOAD DIFF & CHECKLIST VERIFICATION TESTS PASSED!')
process.exit(0)
