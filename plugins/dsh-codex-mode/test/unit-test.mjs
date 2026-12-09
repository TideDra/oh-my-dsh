import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolveDshNodeModules } from './resolve-dsh-root.mjs'
import { HeadTailBuffer, truncateMiddleByTokens } from '../src/truncation.js'
import { collectProcessSubtreePids, detectApplyPatchInvocation, formatUnifiedExecResponse } from '../src/unified-exec.js'
import { normalizeRequestedSandboxMode } from '../src/patch-tool.js'
import { parseExecSourceAndPragma } from '../src/code-mode.js'
import { normalizeStopReasonStatus, resolveCanonicalTaskPath } from '../src/collab-tools.js'
import { resolveBundledRipgrepDir } from '../src/dsh-deps.js'
import {
  FALLBACK_BASE_INSTRUCTIONS,
  GPT_5_5_BASE_INSTRUCTIONS,
  GPT_5_6_BASE_INSTRUCTIONS,
  GPT_6_1_SOL_BASE_INSTRUCTIONS,
  GPT_6_ASTRA_BASE_INSTRUCTIONS,
  GPT_6_BASE_INSTRUCTIONS,
  GPT_6_SOL_BASE_INSTRUCTIONS,
  MULTI_AGENT_CHILD_FORK_HANDOFF_TEXT,
  renderCollaborationModeInstructions,
  renderMultiAgentModeInstructions,
  renderMultiAgentRoleInstructions,
  renderPermissionsInstructions,
  resolveCodexToolMode,
  selectCodexBaseInstructions,
  withoutUpdatePlanInstructions,
} from '../src/prompts.js'
import { isProactiveMultiAgentActive } from '../src/env-context.js'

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

  assert.equal(GPT_6_BASE_INSTRUCTIONS, rollout[0].payload.base_instructions.text)
  assert.equal(
    renderPermissionsInstructions({ sandboxMode: 'danger-full-access', approvalPolicy: 'never' }),
    rollout[4].payload.content[1].text,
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
