import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolveDshNodeModules } from './resolve-dsh-root.mjs'
import { CapturedStream, HeadTailBuffer, renderCapturedStream, truncateMiddleByTokens } from '../src/truncation.js'
import { collectProcessSubtreePids, detectApplyPatchInvocation, formatUnifiedExecResponse } from '../src/unified-exec.js'
import { hunkDestinationPath, hunkPaths, normalizeRequestedSandboxMode } from '../src/patch-tool.js'
import {
  MAX_MIXED_MODE_DECLARATION_BYTES,
  OMITTED_EXEC_TOOLS_GUIDANCE,
  SIGNATURE_ALL_TOOLS,
  SIGNATURE_NESTED_TOOL_TYPES,
  ToolCatalogFormat,
  buildAllToolsMetadata,
  buildExecToolDescriptionAndDefinitions,
  deriveCollabToolSignature,
  isMultiAgentInCodeModeModel,
  parseExecSourceAndPragma,
} from '../src/code-mode.js'
import {
  DEFAULT_SPAWN_AGENT_MODELS_0177,
  formatSpawnAgentModelsDescription,
  normalizeStopReasonStatus,
  resolveCanonicalTaskPath,
} from '../src/collab-tools.js'
import { resolveBundledRipgrepDir } from '../src/dsh-deps.js'
import {
  FALLBACK_BASE_INSTRUCTIONS,
  GPT_5_5_BASE_INSTRUCTIONS,
  GPT_5_6_BASE_INSTRUCTIONS,
  GPT_6_3_ASTRA_BASE_INSTRUCTIONS,
  GPT_6_2_BASE_INSTRUCTIONS,
  GPT_6_1_SOL_BASE_INSTRUCTIONS,
  GPT_6_ASTRA_BASE_INSTRUCTIONS,
  GPT_6_BASE_INSTRUCTIONS,
  GPT_6_SOL_BASE_INSTRUCTIONS,
  MULTI_AGENT_CHILD_FORK_HANDOFF_TEXT,
  renderCollaborationModeInstructions,
  renderMultiAgentModeInstructions,
  renderMultiAgentRoleInstructions,
  modelSupportsMultiAgentInCodeMode,
  renderPermissionsInstructions,
  renderPersistentModeInstructions,
  renderPersistentTurnBudgetInstructions,
  resolveAsyncUserMessageTool,
  resolveCodexToolMode,
  selectCodexBaseInstructions,
  withoutUpdatePlanInstructions,
} from '../src/prompts.js'
import {
  buildEnvironmentInfoPayload,
  isProactiveMultiAgentActive,
  renderFilesystemCompact,
  resolvePersistentTurnBudgetTransition,
} from '../src/env-context.js'
import {
  MAX_RETAINED_AGENT_MESSAGE_TOKENS,
  collectCoordinatedLiveMailboxItems,
  extractRetainedPendingMail,
  insertCompactionSummaryBeforePending,
  pendingMailSequence,
  sampledThrough,
} from '../src/compaction-hook.js'

console.log('1. Testing HeadTailBuffer symmetric 50%/50% retention...')
{
  const buf = new HeadTailBuffer(2048)
  const headPart = 'HEAD_START_' + 'A'.repeat(1013)
  const middlePart = 'M'.repeat(5000)
  const tailPart = 'B'.repeat(1015) + '_TAIL_END'
  buf.push(headPart)
  buf.push(middlePart)
  buf.push(tailPart)
  const drained = buf.drain()
  assert.equal(drained.hadData, true)
  assert.equal(drained.omittedBytes, 5000)
  assert.ok(drained.text.startsWith('HEAD_START_'))
  assert.ok(drained.text.endsWith('_TAIL_END'))
  assert.ok(drained.text.includes('... 5000 bytes omitted ...'))
  assert.equal(buf.drain().hadData, false)
}

console.log('2. Testing truncateMiddleByTokens UTF-8 safety & formatting...')
{
  const longText = 'FirstErrorLine: fatal bug\n' + 'x'.repeat(20_000) + '\nFinalSummary: 1 failed'
  const res = truncateMiddleByTokens(longText, 100)
  assert.equal(res.truncated, true)
  assert.ok(res.text.startsWith('Warning: truncated output (original token count:'))
  assert.ok(res.text.includes('Total output lines: 3'))
  assert.ok(res.text.includes('FirstErrorLine: fatal bug'))
  assert.ok(res.text.endsWith('FinalSummary: 1 failed'))
  assert.ok(res.text.includes('tokens truncated…'))

  const cjk = '中文测试开头' + '字'.repeat(1000) + '中文测试结尾'
  const cjkRes = truncateMiddleByTokens(cjk, 25)
  assert.equal(cjkRes.truncated, true)
  assert.ok(!cjkRes.text.includes('\uFFFD'), 'Must not produce replacement characters on UTF-8 split')
  assert.ok(cjkRes.text.includes('中文测试开头'))
  assert.ok(cjkRes.text.endsWith('中文测试结尾'))
}

console.log('3. Testing detectApplyPatchInvocation heredoc & bare patch interception...')
{
  const heredocCmd = `apply_patch <<'EOF'
*** Begin Patch
*** Add File: hello.txt
+hello world
*** End Patch
EOF`
  const intercepted = detectApplyPatchInvocation(heredocCmd)
  assert.equal(intercepted.kind, 'patch')
  assert.ok(intercepted.patch.startsWith('*** Begin Patch'))
  assert.ok(intercepted.patch.endsWith('*** End Patch'))

  const bare = detectApplyPatchInvocation('*** Begin Patch\n*** Delete File: a.txt\n*** End Patch')
  assert.equal(bare.kind, 'bare_patch_error')
  assert.equal(detectApplyPatchInvocation('rg --files src/').kind, 'none')
}

console.log('4. Testing CodeMode // @exec pragma parser & task path canonicalizer...')
{
  const plain = parseExecSourceAndPragma('const x = 1;\ntext(x);')
  assert.equal(plain.yieldTimeMs, 30_000)
  assert.equal(plain.maxOutputTokens, 10_000)
  assert.equal(plain.source, 'const x = 1;\ntext(x);')

  const withPragma = parseExecSourceAndPragma(
    '  // @exec: {"yield_time_ms": 5000, "max_output_tokens": 1200}\nconst r = 42;\ntext(r);',
  )
  assert.equal(withPragma.yieldTimeMs, 5_000)
  assert.equal(withPragma.maxOutputTokens, 1_200)
  assert.equal(withPragma.source, 'const r = 42;\ntext(r);')

  assert.equal(resolveCanonicalTaskPath('/root', 'worker_1'), '/root/worker_1')
  assert.equal(resolveCanonicalTaskPath('/root/worker_1', 'sub-2'), '/root/worker_1/sub-2')
  assert.equal(resolveCanonicalTaskPath('/root/worker_1', '/root/other'), '/root/other')
  assert.throws(() => resolveCanonicalTaskPath('/root', 'root'))
  assert.throws(() => resolveCanonicalTaskPath('/root', 'BadUpper'))

  assert.equal(normalizeStopReasonStatus('completed'), 'completed')
  assert.equal(normalizeStopReasonStatus({ kind: 'completed' }), 'completed')
  assert.equal(normalizeStopReasonStatus('aborted'), 'interrupted')
  assert.equal(normalizeStopReasonStatus('interrupted'), 'interrupted')
  assert.equal(normalizeStopReasonStatus({ kind: 'aborted' }), 'interrupted')
  assert.equal(normalizeStopReasonStatus('error'), 'errored')
  assert.equal(normalizeStopReasonStatus('max-tokens'), 'errored')
  assert.equal(normalizeStopReasonStatus('refusal'), 'errored')
  assert.equal(normalizeStopReasonStatus({ kind: 'error' }), 'errored')
  assert.equal(normalizeStopReasonStatus(undefined), 'errored')
}

console.log('5. Verifying 100% verbatim byte-for-byte parity with ref-codex-30 rollout JSONL & zero custom prose...')
{
  const rolloutPath = new URL('./fixtures/native-codex-rollout-header.jsonl', import.meta.url)
  const rollout = readFileSync(rolloutPath, 'utf8')
    .trim()
    .split('\n')
    .map(JSON.parse)

  // In rust-v0.177.4, GPT-6 templates updated skills authority ("cloud") & Plugins and Apps sections,
  // and approvalPolicy="never" + sandboxMode="danger-full-access" uses verbatim never_full_access.md.
  assert.ok(GPT_6_BASE_INSTRUCTIONS.includes('You are Codex, an agent based on GPT-6.'))
  assert.ok(GPT_6_BASE_INSTRUCTIONS.includes('# Plugins and Apps'))
  assert.ok(
    renderPermissionsInstructions({ sandboxMode: 'danger-full-access', approvalPolicy: 'never' }).includes(
      'Approval policy is currently never.',
    ),
  )
  assert.ok(
    !renderPermissionsInstructions({ sandboxMode: 'danger-full-access', approvalPolicy: 'never' }).includes(
      'sandbox_permissions',
    ),
  )
  assert.ok(
    renderPermissionsInstructions({ sandboxMode: 'workspace-write', approvalPolicy: 'never' }).includes(
      'sandbox_permissions',
    ),
  )
  assert.equal(
    renderCollaborationModeInstructions('gpt-6-luna'),
    rollout[4].payload.content[2].text,
  )
  assert.equal(
    renderMultiAgentRoleInstructions({ isSubagent: false, concurrencySlots: 4, isCodeMode: true }),
    rollout[5].payload.content[0].text,
  )
  assert.equal(renderMultiAgentModeInstructions(false), rollout[6].payload.content[0].text)
  assert.ok(
    renderMultiAgentModeInstructions(true).includes('Proactive multi-agent delegation is active.'),
  )

  // Ensure ZERO custom v1/v2 sentences remain anywhere in templates
  for (const tpl of [
    GPT_6_BASE_INSTRUCTIONS,
    GPT_5_6_BASE_INSTRUCTIONS,
    GPT_5_5_BASE_INSTRUCTIONS,
    FALLBACK_BASE_INSTRUCTIONS,
  ]) {
    assert.ok(!tpl.includes('Persistent daemons & servers'))
    assert.ok(!tpl.includes('Strict specification & output format fidelity'))
    assert.ok(!tpl.includes('NEVER emit a turn whose only tool call is'))
  }

  // Model routing & sub-family template checks (P1-3)
  assert.equal(resolveCodexToolMode('gpt-6-luna'), 'code_mode_only')
  assert.equal(resolveCodexToolMode('gpt-6.1-sol'), 'code_mode_only')
  assert.equal(resolveCodexToolMode('gpt-5.6-sol'), 'code_mode_only')
  assert.equal(resolveCodexToolMode('gpt-5.5'), 'direct')
  assert.equal(resolveCodexToolMode('deepseek-chat'), 'direct')
  assert.equal(selectCodexBaseInstructions('gpt-6-luna'), GPT_6_BASE_INSTRUCTIONS)
  assert.equal(selectCodexBaseInstructions('gpt-6.1-sol'), GPT_6_1_SOL_BASE_INSTRUCTIONS)
  assert.equal(selectCodexBaseInstructions('gpt-6-astra'), GPT_6_ASTRA_BASE_INSTRUCTIONS)
  assert.equal(selectCodexBaseInstructions('gpt-6-sol'), GPT_6_SOL_BASE_INSTRUCTIONS)
  assert.equal(
    selectCodexBaseInstructions('deepseek-reasoner', { includeUpdatePlan: false }),
    withoutUpdatePlanInstructions(FALLBACK_BASE_INSTRUCTIONS),
  )
  assert.ok(MULTI_AGENT_CHILD_FORK_HANDOFF_TEXT.startsWith('You are now a newly spawned child agent.'))

  // P0-2 check: ONLY `ultra` triggers proactive multi-agent mode; `max` MUST stay false!
  assert.equal(isProactiveMultiAgentActive({ reasoningEffort: 'high' }, {}), false)
  assert.equal(isProactiveMultiAgentActive({ reasoningEffort: 'max' }, {}), false)
  assert.equal(isProactiveMultiAgentActive({ reasoningEffort: 'ultra' }, {}), true)
}

console.log('6. Testing normalizeRequestedSandboxMode & bundled rg / subtree helpers...')
{
  assert.equal(normalizeRequestedSandboxMode(undefined, 'workspace-write'), undefined)
  assert.equal(normalizeRequestedSandboxMode('use_default', 'read-only'), undefined)
  assert.equal(normalizeRequestedSandboxMode('workspace-write', 'danger-full-access'), undefined)
  assert.equal(normalizeRequestedSandboxMode('danger-full-access', 'workspace-write'), 'danger-full-access')
  assert.equal(normalizeRequestedSandboxMode('require_escalated', 'workspace-write'), 'danger-full-access')

  resolveDshNodeModules()
  const rgDir = resolveBundledRipgrepDir()
  assert.ok(typeof rgDir === 'string' && rgDir.length > 0)
  assert.ok(collectProcessSubtreePids(process.pid).includes(process.pid))

  const out = formatUnifiedExecResponse({
    chunkId: 'a1b2c3',
    wallSeconds: 0.1234,
    exited: false,
    exitCode: null,
    exitSignal: null,
    sessionId: 3,
    rawOutput: 'Listening on 8080\n',
    maxOutputTokens: 1000,
  })
  assert.ok(out.includes('Process running with session ID 3'))
}

console.log('All unit assertions passed!')

console.log('7. Testing Codex CLI rust-v0.177.4 regressions (GPT-6.2/6.3, CodeMode Structured/Budget/Deferred, Multi-Agent V2, Compaction, Env, CapturedStream, Hunk::paths)...')
{
  // 7.1 Model routing for GPT-6.3-Astra, GPT-6.2-Sol/Astra, GPT-6.1-Terra
  assert.equal(resolveCodexToolMode('gpt-6.3-astra'), 'code_mode_only')
  assert.equal(resolveCodexToolMode('gpt-6.2-sol'), 'code_mode_only')
  assert.equal(resolveCodexToolMode('gpt-6.2-astra'), 'code_mode_only')
  assert.equal(resolveCodexToolMode('gpt-6.1-terra'), 'code_mode_only')
  assert.equal(selectCodexBaseInstructions('gpt-6.3-astra'), GPT_6_3_ASTRA_BASE_INSTRUCTIONS)
  assert.equal(selectCodexBaseInstructions('gpt-6.2-sol'), GPT_6_2_BASE_INSTRUCTIONS)
  assert.equal(selectCodexBaseInstructions('gpt-6.2-astra'), GPT_6_2_BASE_INSTRUCTIONS)
  assert.equal(selectCodexBaseInstructions('gpt-6.1-terra'), GPT_6_ASTRA_BASE_INSTRUCTIONS)
  assert.equal(modelSupportsMultiAgentInCodeMode('gpt-6.3-astra'), true)
  assert.equal(modelSupportsMultiAgentInCodeMode('gpt-6.2-sol'), true)
  assert.equal(modelSupportsMultiAgentInCodeMode('gpt-6.2-astra'), true)
  assert.equal(modelSupportsMultiAgentInCodeMode('gpt-6.1-sol'), false)
  assert.equal(isMultiAgentInCodeModeModel('gpt-6.3-astra'), true)
  assert.equal(isMultiAgentInCodeModeModel('gpt-6.1-sol'), false)
  assert.equal(resolveAsyncUserMessageTool('gpt-6.3-astra'), 'functions.send_message_to_user_async')
  assert.equal(resolveAsyncUserMessageTool('gpt-6.1-sol'), 'functions.send_user_message_async')

  // 7.2 Persistent mode & 24h turn budget on gpt-6.3-astra
  const p63 = renderPersistentModeInstructions('gpt-6.3-astra', true)
  assert.ok(p63.includes('12-hour') || p63.includes('12 hours') || p63.includes('persistent'))
  const budget = renderPersistentTurnBudgetInstructions({ modelId: 'gpt-6.3-astra', deadline: '2026-12-15 00:00:00 UTC' })
  assert.ok(typeof budget === 'string' && budget.includes('24-hour time budget') && budget.includes('2026-12-15 00:00:00 UTC'))
  assert.equal(renderPersistentTurnBudgetInstructions({ modelId: 'gpt-6.1-sol', deadline: '2026-12-15 00:00:00 UTC' }), '')

  // 7.3 Multi-Agent role instructions for Astra 6.2/6.3 + multi_agent_v2_in_code_mode
  const roleInCodeMode = renderMultiAgentRoleInstructions({
    modelId: 'gpt-6.3-astra',
    isSubagent: false,
    concurrencySlots: 4,
    isCodeMode: true,
    multiAgentInCodeMode: true,
  })
  assert.ok(!roleInCodeMode.includes('cannot be called from inside `functions.exec`'))
  const roleDirectOnly = renderMultiAgentRoleInstructions({
    modelId: 'gpt-6.1-sol',
    isSubagent: false,
    concurrencySlots: 4,
    isCodeMode: true,
    multiAgentInCodeMode: false,
  })
  assert.ok(roleDirectOnly.includes('cannot be called from inside `functions.exec`'))

  // 7.4 CodeMode ToolCatalogFormat.Structured, ExecDefinitions, 64KB mixed-mode cap, deferred clock__curr_time
  const { description: sDesc, definitions } = buildExecToolDescriptionAndDefinitions({
    enabledTools: [
      { name: 'exec_command', kind: 'function', description: 'Run cmd', signature: 'exec_command(args: { cmd: string }): Promise<string>;' },
    ],
    deferredTools: [
      { name: 'clock__curr_time', namespace: 'clock', kind: 'function', description: 'Return UTC time' },
    ],
    catalogFormat: ToolCatalogFormat.Structured,
    incrementalExecEnabled: true,
    codeModeOnly: true,
  })
  assert.ok(sDesc.includes(SIGNATURE_NESTED_TOOL_TYPES))
  assert.ok(sDesc.includes(SIGNATURE_ALL_TOOLS))
  assert.ok(!sDesc.includes('### `clock__curr_time`'))
  assert.ok(definitions.helperSignatures.includes('ALL_TOOLS:signature'))
  assert.equal(definitions.entries[0].key, 'Tool: tools.exec_command')

  const hugeTools = Array.from({ length: 10 }, (_, i) => ({
    name: `huge_tool_${i}`,
    kind: 'function',
    description: 'x'.repeat(10_000),
    signature: `huge_tool_${i}(args: {}): Promise<string>;`,
  }))
  const { description: mixedDesc } = buildExecToolDescriptionAndDefinitions({
    enabledTools: hugeTools,
    codeModeOnly: false,
  })
  assert.equal(MAX_MIXED_MODE_DECLARATION_BYTES, 64_000)
  assert.ok(mixedDesc.includes(OMITTED_EXEC_TOOLS_GUIDANCE))

  const allToolsMADefault = buildAllToolsMetadata({
    catalogFormat: ToolCatalogFormat.Structured,
    includeMultiAgentV2: true,
  })
  assert.ok(allToolsMADefault.some((t) => t.name === 'spawn_agent' && typeof t.signature === 'string'))
  assert.ok(!allToolsMADefault.some((t) => t.name === 'list_agent_models'), 'list_agent_models omitted when disabled')
  assert.ok(!allToolsMADefault.some((t) => t.name === 'stop_agent'), 'stop_agent omitted when disabled')
  assert.ok(!allToolsMADefault.find((t) => t.name === 'spawn_agent').signature.includes('service_tier'))
  assert.ok(!allToolsMADefault.find((t) => t.name === 'spawn_agent').signature.includes('environment_ids'))

  const allToolsMAOptIn = buildAllToolsMetadata({
    catalogFormat: ToolCatalogFormat.Structured,
    includeMultiAgentV2: true,
    includeListAgentModels: true,
    includeStopAgent: true,
    exposeServiceTier: true,
    exposeEnvironmentIds: true,
  })
  assert.ok(allToolsMAOptIn.some((t) => t.name === 'list_agent_models' && typeof t.signature === 'string'))
  assert.ok(allToolsMAOptIn.some((t) => t.name === 'stop_agent' && typeof t.signature === 'string'))
  assert.ok(allToolsMAOptIn.some((t) => t.name === 'clock__curr_time' && typeof t.signature === 'string'))
  assert.ok(allToolsMAOptIn.find((t) => t.name === 'spawn_agent').signature.includes('service_tier?: string'))
  assert.ok(allToolsMAOptIn.find((t) => t.name === 'spawn_agent').signature.includes('environment_ids?: string[]'))

  // 7.5 list_agent_models formatting
  const listing = formatSpawnAgentModelsDescription(DEFAULT_SPAWN_AGENT_MODELS_0177, { exposeServiceTier: true })
  assert.ok(listing.includes('`gpt-6.3-astra`'))
  assert.ok(listing.includes('persistent'))
  assert.ok(listing.includes('Service tiers: priority.'))

  // 7.6 Compaction pending mail & steer retention (compact_pending_input.rs parity)
  assert.equal(MAX_RETAINED_AGENT_MESSAGE_TOKENS, 10_000)
  const history = [
    { role: 'user', history_sequence: 1, content: [{ type: 'text', text: 'initial' }] },
    { role: 'assistant', history_sequence: 2, content: [{ type: 'text', text: 'ack' }] },
    {
      role: 'user',
      history_sequence: 3,
      source: { kind: 'codex-subagent-mail' },
      content: [{ type: 'text', text: 'Message Type: FINAL_ANSWER\nTask name: /root\nSender: /root/w1\nPayload:\ndone' }],
    },
    { role: 'user', history_sequence: 4, content: [{ type: 'text', text: 'user steer after mail' }] },
  ]
  const extracted = extractRetainedPendingMail(history)
  assert.equal(extracted.pendingSequence, 3)
  assert.equal(extracted.pendingMail.length, 1)
  assert.equal(extracted.pendingSteer.length, 1)
  const summaryItem = { role: 'user', content: [{ type: 'text', text: 'SUMMARY' }] }
  const merged = insertCompactionSummaryBeforePending(extracted.retainedItems, summaryItem, extracted.pendingSequence)
  assert.equal(merged[0], summaryItem)
  assert.equal(merged.length, 3)

  // 7.7 FileSystemFormat::Compact & environment_info payload
  const compactFs = renderFilesystemCompact({ mode: 'workspace-write', workspaceRoot: '/tmp/ws' }, '/tmp/ws')
  assert.ok(compactFs.includes('Managed, restricted. Read access to :root.'))
  assert.ok(compactFs.includes('Writable workspace roots: ["/tmp/ws"]'))
  const envInfo = buildEnvironmentInfoPayload({
    environmentId: 'local',
    cwd: '/tmp/ws',
    shell: 'bash',
    policy: { mode: 'workspace-write', workspaceRoot: '/tmp/ws' },
  })
  assert.equal(envInfo.id, 'local')
  assert.equal(envInfo.status, 'ready')
  assert.equal(envInfo.filesystem.access, 'restricted')

  // 7.8 CapturedStream & Hunk::paths()
  const capText = 'H'.repeat(200) + '\n... 12345 bytes omitted ...\n' + 'T'.repeat(200)
  const capRes = new CapturedStream(capText, 12345).render(10)
  assert.equal(capRes.truncated, true)
  assert.ok(capRes.text.includes('... 12345 bytes omitted ...'))
  assert.equal(renderCapturedStream({ text: 'ok', omittedBytes: 0, maxOutputTokens: 100 }).text, 'ok')
  assert.deepEqual(hunkPaths({ kind: 'update', path: 'old.js', moveTo: 'new.js' }), ['old.js', 'new.js'])
  assert.equal(hunkDestinationPath({ kind: 'update', path: 'old.js', moveTo: 'new.js' }), 'new.js')
}

console.log('8. Testing auditor R1/R2/R3 deterministic regressions...')
{
  // R1: Dynamic spawn_agent signature derivation matches live registered parameters
  const sigPlain = deriveCollabToolSignature('spawn_agent', {
    parameters: { properties: { task_name: {}, message: {}, fork_turns: {}, model: {}, reasoning_effort: {} } },
  })
  assert.ok(!sigPlain.includes('service_tier') && !sigPlain.includes('environment_ids'))
  const sigGated = deriveCollabToolSignature('spawn_agent', {
    parameters: { properties: { task_name: {}, message: {}, service_tier: {}, environment_ids: {} } },
  })
  assert.ok(sigGated.includes('service_tier?: string') && sigGated.includes('environment_ids?: string[]'))

  // R2: persistent_turn_budget with deterministic mock clock (stable within turn, +12h refresh, reset on new turn)
  const t0 = Date.UTC(2026, 11, 15, 0, 0, 0)
  const step1 = resolvePersistentTurnBudgetTransition({
    persistentActive: true,
    modelId: 'gpt-6.3-astra',
    turnId: 'sess:turn:1',
    nowMs: t0,
    previousBudgetState: null,
  })
  assert.equal(step1.changed, true)
  assert.equal(step1.isRefresh, false)
  assert.ok(step1.diffText.includes('24-hour time budget'))
  assert.ok(step1.diffText.includes('2026-12-16 00:00:00 UTC'))

  // +2s within same turn -> exact same deadline, ZERO diff
  const step2 = resolvePersistentTurnBudgetTransition({
    persistentActive: true,
    modelId: 'gpt-6.3-astra',
    turnId: 'sess:turn:1',
    nowMs: t0 + 2_000,
    previousBudgetState: step1.state,
  })
  assert.equal(step2.changed, false)
  assert.equal(step2.diffText, '')
  assert.equal(step2.state.deadline, step1.state.deadline)

  // +12h within same turn -> refresh reminder ONLY (no full instructions repeat)
  const step3 = resolvePersistentTurnBudgetTransition({
    persistentActive: true,
    modelId: 'gpt-6.3-astra',
    turnId: 'sess:turn:1',
    nowMs: t0 + 12 * 3600 * 1000,
    previousBudgetState: step2.state,
  })
  assert.equal(step3.changed, true)
  assert.equal(step3.isRefresh, true)
  assert.ok(step3.diffText.includes('This replaces the previous task deadline.'))
  assert.ok(!step3.diffText.includes('24-hour time budget'))

  // New turn -> resets deadline and emits full instructions again
  const step4 = resolvePersistentTurnBudgetTransition({
    persistentActive: true,
    modelId: 'gpt-6.3-astra',
    turnId: 'sess:turn:2',
    nowMs: t0 + 12 * 3600 * 1000 + 5_000,
    previousBudgetState: step3.state,
  })
  assert.equal(step4.changed, true)
  assert.equal(step4.isRefresh, false)
  assert.ok(step4.diffText.includes('24-hour time budget'))
  assert.notEqual(step4.state.deadline, step1.state.deadline)

  // Inactive -> retirement notice
  const step5 = resolvePersistentTurnBudgetTransition({
    persistentActive: false,
    modelId: 'gpt-6.3-astra',
    turnId: 'sess:turn:2',
    nowMs: t0 + 12 * 3600 * 1000 + 10_000,
    previousBudgetState: step4.state,
  })
  assert.equal(step5.changed, true)
  assert.equal(step5.state, null)
  assert.ok(step5.diffText.includes('no longer apply'))

  // R3: Explicit sampling checkpoint (seq=5), unsampled mail (seq=6), non-checkpoint output (seq=7)
  const r3History = [
    { role: 'user', history_sequence: 1, content: [{ type: 'text', text: 'start' }] },
    { role: 'assistant', history_sequence: 5, metadata: { sampled_through: 5 }, content: [{ type: 'text', text: 'sampled checkpoint' }] },
    {
      role: 'user',
      history_sequence: 6,
      source: { kind: 'codex-subagent-mail' },
      content: [{ type: 'text', text: 'Message Type: FINAL_ANSWER\nTask name: /root\nSender: /root/worker\nPayload:\nimportant result' }],
    },
    { role: 'assistant', history_sequence: 7, content: [{ type: 'text', text: 'non-checkpoint trailing item' }] },
  ]
  assert.equal(sampledThrough(r3History), 5, 'explicit sampling checkpoint must not be overwritten by later non-checkpoint item')
  assert.equal(pendingMailSequence(r3History), 6)
  const r3Extracted = extractRetainedPendingMail(r3History)
  assert.equal(r3Extracted.pendingSequence, 6)
  assert.equal(r3Extracted.pendingMail.length, 1)
  assert.equal(r3Extracted.pendingMail[0].history_sequence, 6)

  // R3b: Coordinated live mailbox prevents duplicate delivery when only read-only snapshot is supplied
  const liveQueue = [{ role: 'user', content: [{ type: 'text', text: 'Message Type: MESSAGE\nTask name: /root\nSender: /root/w\nPayload:\nhi' }] }]
  const readOnlyCoord = collectCoordinatedLiveMailboxItems({ id: 'a1' }, {
    getPendingMailboxItems: () => [...liveQueue],
  })
  assert.equal(readOnlyCoord.retained.length, 0, 'read-only snapshot must NOT duplicate un-drained live mailbox items into summary')
  assert.equal(readOnlyCoord.deferredLiveMailboxCount, 1)
  assert.equal(liveQueue.length, 1, 'live mailbox remains intact for single delivery at agent/pre-step')

  const drainCoord = collectCoordinatedLiveMailboxItems({ id: 'a1' }, {
    drainPendingMailboxItems: () => liveQueue.splice(0),
  })
  assert.equal(drainCoord.retained.length, 1)
  assert.equal(drainCoord.deferredLiveMailboxCount, 0)
  assert.equal(liveQueue.length, 0)
}

console.log('9. Testing P1 wire-alignment regressions (lossless PNG registry, 2162 B multi_agent_role, list_agent_models, spawn_agent 1130 chars, minItems/encrypted, exec declarations)...')
{
  const { registerWireImagePayload } = await import('../src/view-image.js')
  const { decorateCodexWireToolSchemas } = await import('../src/collab-tools.js')
  const {
    modelSupportsListAgentModels,
    renderMultiAgentRoleInstructions,
    VERBATIM_CODEX_ADDITIONAL_TOOLS,
  } = await import('../src/prompts.js')
  const { buildAllToolsMetadata } = await import('../src/code-mode.js')

  // 9.1 Lossless PNG registry
  const regSym = Symbol.for('dsh.codexMode.wireImageRegistry')
  registerWireImagePayload('sha256:test-png-1', {
    dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    mimeType: 'image/png',
    detail: 'original',
    bytes: 95041,
  })
  const reg = globalThis[regSym]
  assert.ok(reg instanceof Map, 'wireImageRegistry must be a global Map')
  assert.deepEqual(reg.get('sha256:test-png-1'), {
    dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    mimeType: 'image/png',
    detail: 'original',
    bytes: 95041,
  })
  reg.delete('sha256:test-png-1')

  // 9.2 Exact 2,162 UTF-8 byte <multi_agent_role> for gpt-6.3-astra with 505 B direct-call warning
  const astraRole = renderMultiAgentRoleInstructions({
    modelId: 'gpt-6.3-astra',
    isSubagent: false,
    concurrencySlots: 4,
    isCodeMode: true,
    configToolsEnabled: false,
    multiAgentVersion: 'v2',
  })
  assert.equal(Buffer.byteLength(astraRole, 'utf8'), 2162, 'gpt-6.3-astra <multi_agent_role> must be exactly 2162 UTF-8 bytes')
  assert.ok(
    astraRole.includes('to=/root`\nNote that collaboration tools cannot be called from inside `functions.exec`.'),
    'gpt-6.3-astra <multi_agent_role> must include exact single-newline direct-call warning',
  )

  // 9.3 list_agent_models model gating & 1,130-char spawn_agent description
  assert.equal(modelSupportsListAgentModels('gpt-6.3-astra'), true)
  assert.equal(modelSupportsListAgentModels('gpt-6.2-sol'), true)
  assert.equal(modelSupportsListAgentModels('gpt-6-luna'), false)
  assert.equal(modelSupportsListAgentModels('gpt-5.5'), false)
  const collabNs = VERBATIM_CODEX_ADDITIONAL_TOOLS.find((ns) => ns.name === 'collaboration')
  const spawnSpec = collabNs?.tools?.find((t) => t.name === 'spawn_agent')
  assert.equal(spawnSpec?.description?.length, 1130)
  assert.ok(spawnSpec?.description?.includes('Spawned agents inherit your current model by default.'))
  assert.ok(!spawnSpec?.description?.includes('Available model overrides'))

  // 9.4 decorateCodexWireToolSchemas (minItems: 1, encrypted: true, additionalProperties: false)
  const decorated = decorateCodexWireToolSchemas([
    {
      name: 'request_user_input_async',
      parameters: {
        type: 'object',
        properties: {
          questions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                options: { type: 'array', items: { type: 'string' } },
                title: { type: 'string' },
              },
            },
          },
        },
      },
    },
    {
      name: 'spawn_agent',
      parameters: {
        type: 'object',
        properties: {
          task_name: { type: 'string' },
          message: { type: 'string' },
        },
      },
    },
    {
      name: 'followup_task',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string' },
          message: { type: 'string' },
        },
      },
    },
    {
      name: 'send_message',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string' },
          message: { type: 'string' },
        },
      },
    },
  ])
  assert.equal(decorated[0].parameters.additionalProperties, false)
  assert.equal(decorated[0].parameters.properties.questions.minItems, 1)
  assert.equal(decorated[0].parameters.properties.questions.items.properties.options.minItems, 1)
  assert.equal(decorated[1].parameters.additionalProperties, false)
  assert.equal(decorated[1].parameters.properties.message.encrypted, true)
  assert.equal(decorated[2].parameters.properties.message.encrypted, true)
  assert.equal(decorated[3].parameters.properties.message.encrypted, true)

  // 9.5 BASE_CODE_MODE_TOOLS native 0.177.4 declarations & ordering (clock__curr_time last)
  const baseAll = buildAllToolsMetadata({ catalogFormat: 'structured' })
  assert.deepEqual(
    baseAll.map((t) => t.name),
    ['apply_patch', 'exec_command', 'view_image', 'write_stdin', 'clock__curr_time'],
  )
  assert.equal(baseAll[0].signature, 'apply_patch(input: string): Promise<unknown>;')
  assert.ok(baseAll[1].signature.includes('sandbox_permissions?: "use_default" | "require_escalated";'))
  assert.ok(baseAll[2].signature.includes('image_url: string;') && !baseAll[2].signature.includes('detail?:'))
}
