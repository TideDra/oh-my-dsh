import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { resolveDshNodeModules, resolveDshPackageDir } from './resolve-dsh-root.mjs'
import {
  AGY_COMPACTION_ON_DEMAND_SUFFIX,
  AGY_COMPACTION_SUMMARIZER_PROMPT_BASE,
  AGY_CONVERSATION_TRANSCRIPT_SECTION,
  AGY_GRILL_ME_EXPANSION,
  AGY_MAIN_15_TOOL_NAMES,
  AGY_PLAN_MODE_EXPANSION,
  AGY_RESEARCH_6_TOOL_NAMES,
  AGY_SLASH_COMMANDS_SECTION,
  AGY_STEPS_RECORD_TYPE,
  AGY_TOOL_OUTPUT_MAX_BYTES,
  AGY_WORK_EFFICIENTLY_SECTION,
  buildAgyMainSystemInstruction,
  buildAgyResearchSubagentSystemInstruction,
  discoverAgyRules,
  discoverAgySkills,
  formatContextSummaryMessage,
  formatSystemMessageEnvelope,
  formatUserRequestEnvelope,
  getAgyMainToolSpecs,
  parseSkillFrontmatter,
  truncateAgyToolOutput,
  validateUpdateStepsArgs,
} from '../src/index.js'

import { classifyAgyFinishReason, formatAgyMaxTokensContinuationPrompt, formatAgyMaxTokensExhaustedError, formatAgySafetyBlockContinuationPrompt } from '../src/envelopes.js'
import { resolveHostSharp } from '../src/dsh-deps.js'
import { registerAgyFilesystemTools } from '../src/fs-tools.js'
import { scheduleLongTimeout } from '../src/task-manager.js'

const DSH_ROOT = resolveDshNodeModules()
const DSH_PKG_DIR = resolveDshPackageDir()
const WORKSPACE_ROOT = resolve(new URL('..', import.meta.url).pathname)
const { runProfile } = await import(`${DSH_PKG_DIR}/lib/profile-boot.js`)
const { loadLayeredEnv } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-app-boot/lib/index.js`)
const { SessionId } = await import(`${DSH_ROOT}/@deepseek-ai/dsh-session/lib/index.js`)
const { createUserMessage, ReasoningEffortId } = await import(
  `${DSH_ROOT}/@deepseek-ai/dsh-llm/lib/index.js`
)

console.log('=== [1/8] Byte-Exact Prompt, Envelope & 1.5.16 Section/Skill Discovery Parity ===')
{
  // 1a. Verify `agy 1.5.16` prompt sections: slim `<conversation_transcript>` + `<work_efficiently>`
  assert.ok(
    !AGY_CONVERSATION_TRANSCRIPT_SECTION.includes('# File Format'),
    '<conversation_transcript> must use slim agy 1.5.16 template (no # File Format block)',
  )
  assert.ok(
    AGY_WORK_EFFICIENTLY_SECTION.startsWith('<work_efficiently>\nEvery turn re-sends the whole conversation, so batch:'),
    '<work_efficiently> must match agy 1.5.16 verbatim',
  )

  const tempSkillRoot = mkdtempSync(join(tmpdir(), 'agy-skill-16-'))
  try {
    const ws = join(tempSkillRoot, 'ws')
    const appData = join(tempSkillRoot, 'appdata')
    const geminiRootSkills = join(tempSkillRoot, 'gemini-skills')
    const geminiCfgDir = join(tempSkillRoot, 'gemini-config')
    const agentsGlobalSkills = join(tempSkillRoot, 'agents-skills')
    mkdirSync(join(ws, '.git'), { recursive: true })
    mkdirSync(join(geminiRootSkills, 'shared-skill'), { recursive: true })
    mkdirSync(join(geminiCfgDir, 'skills', 'shared-skill'), { recursive: true })
    mkdirSync(join(geminiCfgDir, 'skills', 'cfg-only'), { recursive: true })
    mkdirSync(join(agentsGlobalSkills, 'shared-skill'), { recursive: true })
    mkdirSync(join(agentsGlobalSkills, 'cross-tool-skill'), { recursive: true })
    mkdirSync(join(agentsGlobalSkills, 'hidden-skill'), { recursive: true })

    writeFileSync(
      join(geminiRootSkills, 'shared-skill', 'SKILL.md'),
      '---\nname: shared-skill\ndescription: From ~/.gemini/skills\n---\nBody\n',
    )
    writeFileSync(
      join(geminiCfgDir, 'skills', 'shared-skill', 'SKILL.md'),
      '---\nname: shared-skill\ndescription: From ~/.gemini/config/skills\n---\nBody\n',
    )
    writeFileSync(
      join(geminiCfgDir, 'skills', 'cfg-only', 'SKILL.md'),
      '---\nname: cfg-only\ndescription: Config-dir only skill\n---\nBody\n',
    )
    writeFileSync(
      join(agentsGlobalSkills, 'shared-skill', 'SKILL.md'),
      '---\nname: shared-skill\ndescription: From ~/.agents/skills\n---\nBody\n',
    )
    writeFileSync(
      join(agentsGlobalSkills, 'cross-tool-skill', 'SKILL.md'),
      '---\nname: cross-tool-skill\ndescription: Cross-tool global skill\n---\nBody\n',
    )
    writeFileSync(
      join(agentsGlobalSkills, 'hidden-skill', 'SKILL.md'),
      '---\nname: hidden-skill\ndescription: Disabled for model invocation\ndisable-model-invocation: true\n---\nBody\n',
    )

    const parsedDisabled = parseSkillFrontmatter(
      readFileSync(join(agentsGlobalSkills, 'hidden-skill', 'SKILL.md'), 'utf8'),
    )
    assert.equal(parsedDisabled.disableModelInvocation, true)

    const discovered = discoverAgySkills({
      cwd: ws,
      workspaces: [ws],
      appDataDir: appData,
      globalConfigDir: geminiCfgDir,
      globalGeminiSkillsDir: geminiRootSkills,
      globalAgentsSkillsDir: agentsGlobalSkills,
    })
    const bySkillName = new Map(discovered.map((s) => [s.name, s]))
    assert.equal(
      bySkillName.get('shared-skill')?.description,
      'From ~/.gemini/skills',
      '~/.gemini/skills must take precedence over ~/.gemini/config/skills and ~/.agents/skills',
    )
    assert.equal(bySkillName.get('cfg-only')?.description, 'Config-dir only skill')
    assert.equal(bySkillName.get('cross-tool-skill')?.description, 'Cross-tool global skill')
    assert.equal(
      bySkillName.has('hidden-skill'),
      false,
      'Skills with disable-model-invocation: true must be omitted from model-facing catalog',
    )
    assert.equal(
      bySkillName.has('swarm'),
      false,
      'Builtin native_swarm has disable-model-invocation: true in agy 1.5.16 and must not appear in <skills>',
    )
    assert.equal(bySkillName.has('swarm_pane'), true, 'Builtin swarm_pane must be materialized')

    const sysMain = buildAgyMainSystemInstruction({
      osVersion: 'linux',
      workspaces: [ws],
      cwd: ws,
      appDataDir: appData,
      conversationId: 'c72630fa-ab23-4223-9b92-0f595b5d5e17',
      skills: discovered,
      rules: [],
    })
    const guidelinesIdx = sysMain.indexOf('</guidelines>')
    const workEffIdx = sysMain.indexOf('<work_efficiently>')
    const commIdx = sysMain.indexOf('<communication_style>')
    assert.ok(
      guidelinesIdx !== -1 && workEffIdx === -1 && commIdx > guidelinesIdx,
      'agy 1.5.26 removes <work_efficiently> from the assembled prompt',
    )
    const slashBlock = sysMain.match(/<slash_commands>[\s\S]*?<\/slash_commands>/)?.[0] ?? ''
    assert.equal(slashBlock, AGY_SLASH_COMMANDS_SECTION)
    for (const kept of ['/compact', '/plan', '/grill-me']) {
      assert.ok(slashBlock.includes(`- ${kept}:`), `Expected implemented ${kept} in <slash_commands>`)
    }
    for (const removed of ['/goal', '/schedule', '/browser', '/learn']) {
      assert.ok(!slashBlock.includes(removed), `Unimplemented ${removed} must not appear in <slash_commands>`)
    }
  } finally {
    rmSync(tempSkillRoot, { recursive: true, force: true })
  }

  // 1b-2. `/grill-me` solo, bare, and stacked with `/plan` (both orders + plan mode switch)
  {
    const solo = formatUserRequestEnvelope({
      rawPrompt: '/grill-me Add rate limiting',
      timestampIso: '2026-12-21T07:55:14Z',
      expandGrillMe: true,
    })
    assert.ok(solo.includes('<USER_REQUEST>\n/grill-me Add rate limiting\n</USER_REQUEST>'))
    assert.ok(solo.includes(AGY_GRILL_ME_EXPANSION))
    assert.ok(!solo.includes('<PLAN>'))

    const bare = formatUserRequestEnvelope({
      rawPrompt: '/grill-me',
      timestampIso: '2026-12-21T07:55:14Z',
      expandGrillMe: true,
    })
    assert.ok(bare.includes('<USER_REQUEST>\n/grill-me\n</USER_REQUEST>'))
    assert.ok(bare.includes(AGY_GRILL_ME_EXPANSION))

    const planThenGrill = formatUserRequestEnvelope({
      rawPrompt: '/plan /grill-me Add rate limiting',
      timestampIso: '2026-12-21T07:55:14Z',
      expandPlanMode: true,
      expandGrillMe: true,
    })
    assert.ok(planThenGrill.includes(`${AGY_PLAN_MODE_EXPANSION}\n${AGY_GRILL_ME_EXPANSION}`))

    const grillThenPlan = formatUserRequestEnvelope({
      rawPrompt: '/grill-me /plan Add rate limiting',
      timestampIso: '2026-12-21T07:55:14Z',
      expandPlanMode: true,
      expandGrillMe: true,
    })
    assert.ok(grillThenPlan.includes(`${AGY_GRILL_ME_EXPANSION}\n${AGY_PLAN_MODE_EXPANSION}`))

    const modePlanAndGrill = formatUserRequestEnvelope({
      rawPrompt: '/grill-me Add rate limiting',
      timestampIso: '2026-12-21T07:55:14Z',
      expandPlanMode: true,
      expandGrillMe: true,
    })
    assert.ok(modePlanAndGrill.includes('<USER_REQUEST>\n/plan /grill-me Add rate limiting\n</USER_REQUEST>'))
    assert.ok(modePlanAndGrill.includes(`${AGY_PLAN_MODE_EXPANSION}\n${AGY_GRILL_ME_EXPANSION}`))
  }

  const extractedDir = join(WORKSPACE_ROOT, '.re-artifacts', 'extracted', 'prompts')
  if (existsSync(extractedDir)) {
    const appDataDir = join(
      WORKSPACE_ROOT,
      '.re-artifacts',
      'mitm',
      'home',
      '.gemini',
      'antigravity-cli',
    )

    // 1c. Research subagent systemInstruction (unchanged in 1.5.16)
    const expectedResearch = readFileSync(
      join(extractedDir, 'agy_1.5.9_research_subagent_system_instruction.txt'),
      'utf8',
    )
    const cwd6 = join(WORKSPACE_ROOT, '.re-artifacts', 'probes', 'p06_subagent_wakeup')
    const actualResearch = buildAgyResearchSubagentSystemInstruction({
      osVersion: 'linux',
      workspaces: [cwd6],
      cwd: cwd6,
      appDataDir,
      conversationId: '65fcc142-ede7-435a-b473-48b674ff010b',
      callerId: 'd33e2b38-ae7a-4fd3-89fc-1bb4523e1170',
    })
    assert.equal(
      actualResearch,
      expectedResearch.replace(/# Scratch Scripts and Files[\s\S]*?(?=<\/artifacts>)/,
        '**Scratch files:** put one-off scripts, temporary data and intermediate outputs in `<appDataDir>/brain/<conversation-id>/scratch/` (persisted).\n\n'),
      'Research subagent systemInstruction must match Wire capture byte-for-byte',
    )

    // 1d. `/compact` Checkpointer summarizer prompt (unchanged in 1.5.16)
    const expectedCompactPrompt = readFileSync(
      join(extractedDir, 'agy_1.5.9_compaction_summarizer_prompt.txt'),
      'utf8',
    )
    assert.equal(
      `${AGY_COMPACTION_SUMMARIZER_PROMPT_BASE}${AGY_COMPACTION_ON_DEMAND_SUFFIX}`,
      expectedCompactPrompt,
      '/compact summarizer prompt must match Wire capture byte-for-byte',
    )

    // 1e. `/plan` user envelope expansion (unchanged in 1.5.16)
    const expectedPlanEnvelope = readFileSync(
      join(extractedDir, 'agy_1.5.9_plan_mode_user_envelope.txt'),
      'utf8',
    )
    const actualPlanEnvelope = formatUserRequestEnvelope({
      rawPrompt:
        '/plan First call read_file on subpkg/mod.py. After reading it, inspect any newly injected rules or messages, and return mod_val and all rule codewords you saw in the structured output.',
      timestampIso: '2026-11-16T08:14:59Z',
      expandPlanMode: true,
      previousModelLabel: null,
      currentModelLabel: 'Gemini 4 Hydrogen (XHigh)',
    })
    assert.equal(
      actualPlanEnvelope,
      expectedPlanEnvelope,
      '/plan user request envelope must match Wire capture byte-for-byte',
    )

    // 1f. `<CONTEXT_SUMMARY>` format check (unchanged in 1.5.16)
    const expectedSummaryExample = readFileSync(
      join(extractedDir, 'agy_1.5.9_context_summary_injected_example.txt'),
      'utf8',
    )
    const summaryMatch = expectedSummaryExample.match(/<summary>[\s\S]*?<\/summary>/)[0]
    const actualContextSummary = formatContextSummaryMessage({
      generatedAtIso: '2026-11-16T08:34:51Z',
      recentUserRequests: [
        'Read chunk1.txt lines 1-30 and remember secret code 778899.',
        '/compact',
      ],
      summaryXml: summaryMatch,
    })
    assert.equal(
      actualContextSummary,
      expectedSummaryExample,
      '<CONTEXT_SUMMARY> reconstructed block must match Wire capture byte-for-byte',
    )
  }

  const sysWake = formatSystemMessageEnvelope({
    timestampIso: '2026-11-16T08:10:19Z',
    sender: '65fcc142-ede7-435a-b473-48b674ff010b',
    content: 'Found 3 files.',
  })
  assert.equal(
    sysWake,
    'The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-11-16T08:10:19Z sender=65fcc142-ede7-435a-b473-48b674ff010b priority=MESSAGE_PRIORITY_HIGH content=Found 3 files.\n</SYSTEM_MESSAGE>',
  )
  console.log('  -> All agy 1.5.16 prompts, skill precedence, disable-model-invocation & golden envelopes verified!')
}

console.log('=== [2/8] Exact 15-Tool JSON Schema Inventory & Case-Sensitive Property Audit ===')
{
  assert.deepEqual(AGY_MAIN_15_TOOL_NAMES, [
    'read_file',
    'run_command',
    'manage_task',
    'update_steps',
    'send_message',
    'schedule',
    'invoke_subagent',
    'define_subagent',
    'manage_subagents',
    'write_file',
    'edit_file',
    'search_web',
    'run_workflow',
    'swarm',
    'ask_question',
  ])
  assert.deepEqual(AGY_RESEARCH_6_TOOL_NAMES, [
    'read_file',
    'search_web',
    'run_command',
    'send_message',
    'schedule',
    'manage_task',
  ])

  const specs = getAgyMainToolSpecs({ osName: 'linux', shellName: 'bash' })
  assert.equal(specs.length, 15)

  const byName = new Map(specs.map((s) => [s.name, s]))
  assert.deepEqual(Object.keys(byName.get('run_command').parameters.properties).sort(), [
    'CommandLine',
    'IsDaemon',
    'NotificationTimeoutSeconds',
    'WaitMsBeforeAsync',
    'toolSummary',
  ])
  assert.equal(byName.get('run_command').parameters.additionalProperties, false)
  assert.equal(byName.get('update_steps').parameters.additionalProperties, false)
  assert.equal(byName.get('update_steps').parameters.properties.steps.maxItems, 12)
  assert.equal(byName.get('swarm').parameters.additionalProperties, undefined)
  assert.ok(
    byName.get('swarm').description.includes('NEVER start or inspect a swarm on your own'),
    'swarm description must include agy 1.5.13+ anti-unprompted guard',
  )
  assert.equal(byName.get('send_message').parameters.properties.Message.minLength, 1)
  assert.equal(byName.get('ask_question').parameters.properties.questions.minItems, 1)

  // Validate `update_steps` schema validation edge cases
  assert.deepEqual(validateUpdateStepsArgs({ steps: [{ title: 'Inspect repo', status: 'in_progress' }] }), [])
  assert.ok(validateUpdateStepsArgs({ steps: [{ title: 'Bad status', status: 'completed' }] }).length === 1)
  assert.ok(
    validateUpdateStepsArgs({
      steps: Array.from({ length: 13 }, (_, i) => ({ title: `Step ${i}`, status: 'pending' })),
    }).some((e) => e.includes('maxItems')),
  )
  console.log('  -> All 15 tool schemas (incl. update_steps & swarm guard) verified!')
}

console.log('=== [3/7] 10,240-Byte Symmetric Head+Tail Middle Truncation & Spill File ===')
{
  const tempArtifact = mkdtempSync(join(tmpdir(), 'agy-trunc-test-'))
  try {
    const bigPayload =
      `Created At: 2026-11-16T08:14:51Z\nCompleted At: 2026-11-16T08:14:51Z\nCommand exited with code 0.\n\nCommand output:\n` +
      'HEAD_MARKER_' +
      'Z'.repeat(403_950) +
      '_TAIL_MARKER'
    const res = truncateAgyToolOutput(bigPayload, { artifactDir: tempArtifact, stepIndex: 3 })
    assert.equal(res.truncated, true)
    const outBytes = Buffer.byteLength(res.text, 'utf8')
    assert.ok(
      outBytes <= AGY_TOOL_OUTPUT_MAX_BYTES && outBytes >= AGY_TOOL_OUTPUT_MAX_BYTES - 10,
      `Expected truncated byte length near 10240 (<= 10240), got ${outBytes}`,
    )
    assert.ok(res.text.startsWith("The tool's output was truncated due to being too long."))
    assert.ok(res.text.includes('HEAD_MARKER_'))
    assert.ok(res.text.endsWith('_TAIL_MARKER'))
    assert.match(res.text, /<truncated \d+ of \d+ bytes from the middle of the output>/)
    assert.equal(readFileSync(res.outputFilePath, 'utf8'), bigPayload)
  } finally {
    rmSync(tempArtifact, { recursive: true, force: true })
  }
  console.log('  -> 10,240-byte symmetric Head + <truncated ...> + Tail + output.txt verified!')
}

console.log('=== [4/8] Boot Isolated Headless DSH Engine & Test All 15 Tools End-to-End ===')
{
  const tempRoot = mkdtempSync(join(tmpdir(), 'dsh-agy-unit-'))
  const tempHome = join(tempRoot, 'dsh-home')
  const tempRuntime = join(tempRoot, 'xdg-runtime')
  const tempAppData = join(tempRoot, 'agy-appdata')
  const tempWorkspace = join(tempRoot, 'workspace')
  mkdirSync(tempHome, { recursive: true })
  mkdirSync(tempRuntime, { recursive: true })
  mkdirSync(tempAppData, { recursive: true })
  mkdirSync(tempWorkspace, { recursive: true })
  mkdirSync(join(tempWorkspace, '.git'), { recursive: true })

  // Seed workspace rule & custom skill
  writeFileSync(join(tempWorkspace, 'AGENTS.md'), '# Unit Rule\nFollow RULE_UNIT_ALPHA.\n', 'utf8')
  mkdirSync(join(tempWorkspace, '.agents', 'skills', 'unit-skill'), { recursive: true })
  writeFileSync(
    join(tempWorkspace, '.agents', 'skills', 'unit-skill', 'SKILL.md'),
    '---\nname: unit-skill\ndescription: Custom unit skill description.\n---\n# Unit Skill\n',
    'utf8',
  )

  process.env.DSH_HOME = tempHome
  process.env.XDG_RUNTIME_DIR = tempRuntime
  process.env.AGY_APP_DATA_DIR = tempAppData
  process.env.DSH_PERMISSION_MODE = 'danger-full-access'
  process.env.DSH_TELEMETRY_DISABLED = '1'
  process.env.OPENAI_API_KEY = 'sk-1234'

  const capturedRequests = []
  let nextMockReplies = []

  const mockLlm = createServer((req, res) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (c) => {
      raw += c
    })
    req.on('end', () => {
      const parsed = JSON.parse(raw)
      capturedRequests.push(parsed)
      const replyFn = nextMockReplies.shift()
      const replyObj = replyFn
        ? replyFn(parsed)
        : { content: 'Mock response complete.', toolCalls: [] }

      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      if (replyObj.toolCalls && replyObj.toolCalls.length > 0) {
        const tcDeltas = replyObj.toolCalls.map((tc, i) => ({
          index: i,
          id: tc.id || `call_unit_${i + 1}`,
          type: 'function',
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.args),
          },
        }))
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-unit-tc',
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: { role: 'assistant', reasoning_text: 'Thinking...', tool_calls: tcDeltas },
                finish_reason: 'tool_calls',
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
          })}\n\ndata: [DONE]\n\n`,
        )
      } else {
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-unit-txt',
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: { role: 'assistant', content: replyObj.content || 'Done' },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
          })}\n\ndata: [DONE]\n\n`,
        )
      }
      res.end()
    })
  })
  await new Promise((r) => mockLlm.listen(0, '127.0.0.1', r))
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${mockLlm.address().port}/v1`

  let booted
  const daemonPidsToReap = []
  try {
    const disableRunnerPatch = join(tempHome, 'disable-runner.patch.yml')
    writeFileSync(
      disableRunnerPatch,
      [
        '- id: headless-startup',
        '  disabled: true',
        '- id: headless-runner',
        '  disabled: true',
        '- id: sandbox-policy',
        '  name: "@deepseek-ai/dsh-sandbox-policy"',
        '  inject: []',
        '  config:',
        '    mode: danger-full-access',
        `    workspaceRoot: ${JSON.stringify(tempWorkspace)}`,
      ].join('\n'),
    )

    booted = await runProfile({
      environment: loadLayeredEnv('dsh'),
      profile: 'headless',
      patchFiles: [
        join(WORKSPACE_ROOT, 'headless.patch.yml'),
        join(WORKSPACE_ROOT, 'eval', 'local-proxy.patch.yml'),
        disableRunnerPatch,
      ],
      args: [],
    })

    const { ctx } = booted
    const handle = await ctx.agents.create({
      sessionId: SessionId('session-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'),
      meta: { cwd: tempWorkspace },
      agentOptions: {
        provider: 'agy-local-proxy',
        model: 'gemini-4-hydrogen',
        reasoningEffort: ReasoningEffortId('xhigh'),
      },
    })
    const agent = handle.agent
    const signal = new AbortController().signal

    // Verify ONLY the exact 15 `agy 1.5.16` tools are registered & visible!
    const assembly = await ctx.systemPrompt.assemble({
      scope: agent,
      agent,
      modelSelection: { provider: 'agy-local-proxy', model: 'gemini-4-hydrogen' },
      signal,
    })
    const visibleToolNames = assembly.tools.map((tool) => tool.name).sort()
    assert.deepEqual(
      visibleToolNames,
      [...AGY_MAIN_15_TOOL_NAMES].sort(),
      `Expected ONLY the exact 15 agy tools, got: ${JSON.stringify(visibleToolNames)}`,
    )

    const callToolDirect = async (name, argsObj) => {
      const batch = await ctx.tools.execute({
        calls: [
          {
            type: 'tool-call',
            id: `call_${name}_${Date.now()}`,
            name,
            arguments: JSON.stringify(argsObj),
          },
        ],
        signal,
        agent,
      })
      const first = batch.results[0].result
      const text = first.content
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('\n')
      return { text, content: first.content }
    }

    // --- [4a] Test `read_file`, `write_file`, `edit_file` exact Wire contracts ---
    console.log('=== [5/7] Verifying read_file / write_file / edit_file Exact Contracts ===')
    assert.equal(
      (await callToolDirect('read_file', { Path: 'relative.txt' })).text,
      '{"error":"Encountered error in tool execution: declaring permissions: failed to parse path: relative.txt must be an absolute path: path is not absolute"}',
    )
    assert.equal(
      (await callToolDirect('read_file', { Path: join(tempWorkspace, 'missing.txt') })).text,
      '{"error":"Encountered error in tool execution: file does not exist"}',
    )
    assert.equal(
      (await callToolDirect('read_file', { Path: tempWorkspace })).text,
      '{"error":"Encountered error in tool execution: path is a directory, not a file"}',
    )

    const emptyFile = join(tempWorkspace, 'empty.txt')
    writeFileSync(emptyFile, '', 'utf8')
    assert.match(
      (await callToolDirect('read_file', { Path: emptyFile })).text,
      /^File is empty$/,
    )

    // `write_file` conflict, overwrite protection, auto-mkdir, and `Append: true`
    const calcPath = join(tempWorkspace, 'sub', 'calc.py')
    const calcInit = [
      'def add(a, b):',
      '    return a + b',
      '',
      'def mul(a, b):',
      '    return a * b',
      '',
      'def mul_dup(a, b):',
      '    return a * b',
      '',
    ].join('\n')
    assert.match(
      (await callToolDirect('write_file', { Path: calcPath, Content: calcInit })).text,
      /^Created file\.$/,
    )
    assert.equal(
      (
        await callToolDirect('write_file', {
          Path: calcPath,
          Content: 'x',
          Overwrite: true,
          Append: true,
        })
      ).text,
      '{"error":"Encountered error in tool execution: Overwrite and Append cannot both be true"}',
    )
    assert.equal(
      (await callToolDirect('write_file', { Path: calcPath, Content: 'x' })).text,
      JSON.stringify({
        error: `Encountered error in tool execution: ${calcPath} already exists. To overwrite it, retry with Overwrite=true. To edit it, view its contents first and use a code edit tool. Otherwise, choose a different file name`,
      }),
    )

    const readCalc = await callToolDirect('read_file', { Path: calcPath })
    assert.ok(readCalc.text.includes('Showing lines 1-8 of 8\n1: def add(a, b):\n2:     return a + b'))

    // 1200-line file pagination (`53,491` formatted bytes -> `0-46080` & `ByteOffset=46080`)
    const longLinesPath = join(tempWorkspace, 'long_lines.txt')
    const lines1200 = Array.from(
      { length: 1200 },
      (_, i) => `Line ${String(i + 1).padStart(4, '0')}: sample payload text for testing read_file line cap`,
    ).join('\n') + '\n'
    writeFileSync(longLinesPath, lines1200, 'utf8')
    const readLong1 = await callToolDirect('read_file', { Path: longLinesPath })
    assert.ok(
      readLong1.text.includes(
        'Partial read (lines 1-800 of 1200). Showing bytes 0-46080 of 53491 in this line range, truncated at the 46080-byte limit. To read the rest of this line range, call this tool again with the same StartLine and EndLine and ByteOffset=46080.',
      ),
      `Unexpected 1200-line header: ${readLong1.text.slice(0, 320)}`,
    )
    assert.equal(Buffer.byteLength(readLong1.text, 'utf8'), 46318)

    const readLongRest = await callToolDirect('read_file', {
      Path: longLinesPath,
      StartLine: 1,
      EndLine: 800,
      ByteOffset: 46080,
    })
    assert.ok(
      readLongRest.text.includes(
        'Partial read (lines 1-800 of 1200). Showing bytes 46080-53491 of 53491 in this line range.',
      ),
    )

    // Multimodal PNG image + PDF binary fallback
    const pngPath = join(tempWorkspace, 'tiny.png')
    writeFileSync(
      pngPath,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
        'base64',
      ),
    )
    const readPng = await callToolDirect('read_file', { Path: pngPath })
    assert.ok(readPng.text.includes('Showing binary file of type image/png'))
    assert.equal(readPng.content.some((b) => b.type === 'image'), true, 'PNG must attach multimodal image block')

    const pdfPath = join(tempWorkspace, 'doc.pdf')
    writeFileSync(pdfPath, '%PDF-1.4\n1 0 obj\n<<>>\nendobj\n', 'utf8')
    const readPdf = await callToolDirect('read_file', { Path: pdfPath })
    assert.ok(readPdf.text.includes('Showing binary file of type application/pdf'))
    assert.equal(readPdf.content.some((b) => b.type === 'image'), false, 'PDF must NOT attach image_url block!')

    // `edit_file` not-found error & multi-match replace-all (`Made 2 replacements ... starting at line 5 (+2/-2 lines).`)
    assert.equal(
      (await callToolDirect('edit_file', { Path: calcPath, Target: 'nope', Replacement: 'x' })).text,
      '{"error":"Encountered error in tool execution: target content not found in the file; the Target must exactly match existing file text, including whitespace"}',
    )
    const editMulti = await callToolDirect('edit_file', {
      Path: calcPath,
      Target: 'return a * b',
      Replacement: 'return a * b * 1',
    })
    assert.ok(
      editMulti.text.includes(
        `Made 2 replacements in ${calcPath} starting at line 5 (+2/-2 lines).`,
      ),
      `Unexpected edit_file output: ${editMulti.text}`,
    )

    // --- [4b] Test `run_command`, `manage_task`, `IsDaemon: true` survival, `schedule` ---
    console.log('=== [6/7] Verifying run_command, manage_task, IsDaemon Survival & Reactive Wakeup ===')
    // agy 1.5.26: pre-call matching, adjacent spans, deduplication and atomic rollback.
    const atomicPath = join(tempWorkspace, 'atomic.txt')
    const originalAtomic = 'alpha beta\nalpha gamma\n'
    writeFileSync(atomicPath, originalAtomic)
    const atomic = await callToolDirect('edit_file', { Path: atomicPath, Edits: [
      { Target: 'alpha', Replacement: 'A' }, { Target: 'beta', Replacement: 'B' },
    ] })
    assert.ok(atomic.text.includes('Applied 2 edits (3 replacements) in ' + atomicPath + ' (+2/-2 lines).'), atomic.text)
    assert.equal(readFileSync(atomicPath, 'utf8'), 'A B\nA gamma\n')
    for (const edits of [
      [{ Target: 'alpha', Replacement: 'A' }, { Target: 'MISSING', Replacement: 'B' }],
      [{ Target: 'alpha beta', Replacement: 'A' }, { Target: 'beta', Replacement: 'B' }],
      [{ Target: 'alpha', Replacement: 'A' }, { Target: 'alpha', Replacement: 'B' }],
    ]) {
      writeFileSync(atomicPath, originalAtomic)
      const failed = await callToolDirect('edit_file', { Path: atomicPath, Edits: edits })
      assert.ok(failed.text.includes('no edits were applied; fix these and send all the edits again:'), failed.text)
      assert.equal(readFileSync(atomicPath, 'utf8'), originalAtomic, 'atomic failure must preserve every byte')
    }
    writeFileSync(atomicPath, 'abcd')
    const adjacent = await callToolDirect('edit_file', { Path: atomicPath, Edits: [
      { Target: 'ab', Replacement: 'AB' }, { Target: 'cd', Replacement: 'CD' },
      { Target: 'ab', Replacement: 'AB' },
    ] })
    assert.ok(adjacent.text.includes('Applied 2 edits (2 replacements)'), adjacent.text)
    assert.equal(readFileSync(atomicPath, 'utf8'), 'ABCD')
    const swappedPath = join(tempWorkspace, 'large-swapped-lines.txt')
    const blockA = 'A\n'.repeat(2001)
    const blockB = 'B\n'.repeat(2001)
    writeFileSync(swappedPath, blockA + blockB)
    const swapped = await callToolDirect('edit_file', { Path: swappedPath, Target: blockA + blockB, Replacement: blockB + blockA })
    assert.ok(swapped.text.includes('(+2001/-2001 lines)'), swapped.text)
    const emptyReplacementConflict = await callToolDirect('edit_file', { Path: atomicPath, Replacement: '', Edits: [{ Target: 'AB', Replacement: 'X' }] })
    assert.ok(emptyReplacementConflict.text.includes('set either Edits or Target and Replacement, not both'), emptyReplacementConflict.text)
    assert.equal(readFileSync(atomicPath, 'utf8'), 'ABCD')
    assert.ok((await callToolDirect('edit_file', { Path: atomicPath, Edits: [{ Target: 'AB', Replacement: 'X' }], Target: 'AB', Replacement: 'X' })).text.includes('set either Edits or Target and Replacement, not both'))
    assert.ok((await callToolDirect('edit_file', { Path: atomicPath, Edits: [] })).text.includes('Target must not be empty'))

    // Reject truncated images without attaching them, and enforce inclusive 32768px bounds.
    const sharp = resolveHostSharp()
    const validPng = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#ff0000' } }).png().toBuffer()
    const truncatedPath = join(tempWorkspace, 'truncated.png')
    writeFileSync(truncatedPath, validPng.subarray(0, validPng.length - 12))
    const truncated = await callToolDirect('read_file', { Path: truncatedPath })
    assert.ok(truncated.text.includes('invalid or corrupt image/png: unexpected EOF'), truncated.text)
    assert.equal(truncated.content.some(b => b.type === 'image'), false)
    const truncatedIdatPath = join(tempWorkspace, 'trunc-idat.png')
    writeFileSync(truncatedIdatPath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAACElEQVR4nGNgGAWjYPU58ro=', 'base64'))
    const truncatedIdat = await callToolDirect('read_file', { Path: truncatedIdatPath })
    assert.ok(truncatedIdat.text.includes('invalid or corrupt image/png: png: invalid format: not enough pixel data'), truncatedIdat.text)
    assert.equal(truncatedIdat.content.some(b => b.type === 'image'), false)
    const invalidChecksumPath = join(tempWorkspace, 'invalid-checksum.png')
    writeFileSync(invalidChecksumPath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH3FzhVAAAAAElFTkSuQmCC', 'base64'))
    const invalidChecksum = await callToolDirect('read_file', { Path: invalidChecksumPath })
    assert.ok(invalidChecksum.text.includes('png: invalid format: invalid checksum'), invalidChecksum.text)
    assert.equal(invalidChecksum.content.some(b => b.type === 'image'), false)
    for (const [width, height] of [[32768, 1], [32769, 1], [1, 32769]]) {
      const boundaryPath = join(tempWorkspace, 'boundary-' + width + 'x' + height + '.png')
      writeFileSync(boundaryPath, await sharp({ create: { width, height, channels: 3, background: '#000000' } }).png().toBuffer())
      const result = await callToolDirect('read_file', { Path: boundaryPath })
      if (width === 32768) assert.equal(result.content.some(b => b.type === 'image'), true, result.text)
      else {
        assert.ok(result.text.includes('dimensions ' + width + 'x' + height + ' exceed 32768 dimension limit'), result.text)
        assert.equal(result.content.some(b => b.type === 'image'), false)
      }
    }

    // Full-frame validation has a process-wide four-slot semaphore, including failure release.
    const imageDefs = new Map()
    await registerAgyFilesystemTools({ tools: { register: def => imageDefs.set(def.name, def) }, get: () => undefined })
    const concurrentPng = join(tempWorkspace, 'decode-concurrency.png')
    writeFileSync(concurrentPng, validPng)
    const originalToBuffer = sharp.prototype.toBuffer
    let activeDecodes = 0
    let peakDecodes = 0
    let decodeCalls = 0
    sharp.prototype.toBuffer = async function (...args) {
      // Attachment persistence can encode images after validation; count validation raw decodes only.
      if (this.options.formatOut !== 'raw') return originalToBuffer.apply(this, args)
      activeDecodes++
      peakDecodes = Math.max(peakDecodes, activeDecodes)
      const callNumber = ++decodeCalls
      try {
        await new Promise(r => setTimeout(r, 15))
        if (callNumber === 1) throw new Error('injected decode failure')
        return await originalToBuffer.apply(this, args)
      } finally {
        activeDecodes--
      }
    }
    try {
      const decoded = await Promise.all(Array.from({ length: 12 }, () => imageDefs.get('read_file').execute({ Path: concurrentPng }, {})))
      assert.equal(decoded.filter(r => r.text === 'Showing binary file of type image/png').length, 11, 'failed decode must release its slot for queued reads')
      assert.equal(peakDecodes, 4, 'exactly four full-frame decodes may be active')
      assert.equal(activeDecodes, 0, 'all decode permits must be returned')
    } finally {
      sharp.prototype.toBuffer = originalToBuffer
    }

    const syncExit7 = await callToolDirect('run_command', {
      CommandLine: 'echo SYNC_HELLO && exit 7',
      toolSummary: 'Test exit code 7',
      WaitMsBeforeAsync: 5000,
    })
    assert.match(syncExit7.text, /Command exited with code 7\.\n\nCommand output:\nSYNC_HELLO\r?\n/)

    const syncEmpty = await callToolDirect('run_command', {
      CommandLine: 'true',
      toolSummary: 'Silent command',
      WaitMsBeforeAsync: 5000,
    })
    assert.ok(syncEmpty.text.includes('Command exited with code 0.\n\nNo output from the command.'))
    const largeNotificationValue = await callToolDirect('run_command', {
      CommandLine: 'true', toolSummary: 'Official uint64 timeout accepts values above Go duration range', WaitMsBeforeAsync: 5000,
      NotificationTimeoutSeconds: 10_000_000_000,
    })
    assert.ok(largeNotificationValue.text.includes('Command exited with code 0.'), largeNotificationValue.text)

    // Interactive background task (`WaitMsBeforeAsync=500`) + `manage_task` (`list` -> `send_input` -> `status` -> `kill`)
    const bgInteractive = await callToolDirect('run_command', {
      CommandLine: 'python3 -u -c "import sys, time; print(\'READY_PROMPT\'); line = sys.stdin.readline().strip(); print(\'GOT:\' + line); time.sleep(10)"',
      toolSummary: 'Interactive python task',
      WaitMsBeforeAsync: 600,
    })
    assert.match(bgInteractive.text, /^Tool is running as a background task with task id: ([^\n]+)\nTask logs are available at: file:\/\//)
    const interactiveTaskId = bgInteractive.text.match(/task id: ([^\n]+)/)[1]

    const listTasks = await callToolDirect('manage_task', { Action: 'list' })
    assert.ok(listTasks.text.includes('You have 1 background task(s) currently running:'))
    assert.ok(listTasks.text.includes(interactiveTaskId))

    const sendIn = await callToolDirect('manage_task', {
      Action: 'send_input',
      TaskId: interactiveTaskId,
      Input: 'secret_token_99\n',
    })
    assert.ok(sendIn.text.includes(`Input sent to task "${interactiveTaskId}".`))

    await new Promise((r) => setTimeout(r, 250))
    const statusOut = await callToolDirect('manage_task', {
      Action: 'status',
      TaskId: interactiveTaskId,
    })
    assert.ok(statusOut.text.includes('Status: RUNNING'))
    assert.ok(statusOut.text.includes('GOT:secret_token_99'))

    const killOut = await callToolDirect('manage_task', {
      Action: 'kill',
      TaskId: interactiveTaskId,
    })
    assert.ok(killOut.text.includes(`Task "${interactiveTaskId}" cancelled.`))

    // Test `update_steps`, `ask_question`, `swarm`, `define_subagent`, `run_workflow` before disposing `handle`
    console.log('=== [7/8] Verifying update_steps, ask_question, swarm, define_subagent, Reactive Wakeup Turn & run_workflow ===')
    const stepsRes = await callToolDirect('update_steps', {
      steps: [
        { title: 'Inspect codebase', status: 'done' },
        { title: 'Apply patch', status: 'in_progress' },
        { title: 'Run tests', status: 'pending' },
      ],
    })
    assert.equal(stepsRes.text, 'OK')
    const stepsSnap = ctx.sessionProjections.snapshot(handle.agent.session)
    assert.deepEqual(stepsSnap.values.agySteps, [
      { title: 'Inspect codebase', status: 'done' },
      { title: 'Apply patch', status: 'in_progress' },
      { title: 'Run tests', status: 'pending' },
    ])
    const stepsBad = await callToolDirect('update_steps', {
      steps: [{ title: 'Invalid', status: 'completed' }],
    })
    assert.ok(stepsBad.text.includes('Encountered error in tool validation'))

    const askRes = await callToolDirect('ask_question', {
      questions: [{ question: 'Pick one?', options: ['(Recommended) Option A', 'Option B'] }],
    })
    assert.equal(askRes.text, 'A1: ')

    // Verify byte-exact `agy 1.5.9` JSON Schema validation rejection when model passes `{label, description}` objects!
    const askBadObjOpts = await callToolDirect('ask_question', {
      questions: [
        {
          is_multi_select: false,
          question: '确认导入吗？',
          options: [
            { label: '(Recommended) 确认', description: '导入全部' },
            { label: '取消', description: '放弃' },
          ],
        },
      ],
    })
    assert.equal(
      askBadObjOpts.text,
      JSON.stringify({
        error:
          "Encountered error in tool validation: invalid arguments:\n- at '/questions/0/options/0': got object, want string\n- at '/questions/0/options/1': got object, want string",
      }),
      'Object options in ask_question MUST trigger verbatim agy 1.5.9 validation error instead of [object Object]!',
    )

    const swarmStatus = await callToolDirect('swarm', { action: 'status' })
    assert.ok(swarmStatus.text.includes('{"status":"no swarm yet; add a worker to start one"}'))

    const swarmModels = await callToolDirect('swarm', { action: 'models' })
    assert.ok(swarmModels.text.includes('"gemini-4-hydrogen-xhigh"'))

    const defSub = await callToolDirect('define_subagent', {
      Name: 'custom_checker',
      Description: 'Checks files',
      SystemPrompt: 'You check files carefully.',
      EnableWriteTools: false,
    })
    assert.ok(
      defSub.text.includes(
        'Subagent "custom_checker" defined successfully. It can now be invoked via invoke_subagent.',
      ),
    )

    // Python 3 `run_workflow` calling `log()`, `phase()`, and `call_tool("read_file", ...)`!
    const wfRes = await callToolDirect('run_workflow', {
      Description: 'Unit Python workflow test',
      WaitMsBeforeAsync: 8000,
      Args: { target_path: calcPath },
      Script: [
        'phase("Read file via call_tool")',
        'content = await call_tool("read_file", Path=args["target_path"], StartLine=1, EndLine=2)',
        'log("Read succeeded:", "def add" in content)',
        '"WF_RETURN_OK"',
      ].join('\n'),
    })
    assert.ok(
      wfRes.text.includes('Workflow "Unit Python workflow test" completed.'),
      `Unexpected workflow result: ${wfRes.text}`,
    )
    assert.ok(wfRes.text.includes('Read succeeded: True'))
    assert.ok(wfRes.text.includes("'WF_RETURN_OK'"))

    // Full Agent Loop Reactive Wakeup turn test:
    // Step 1: Model calls `schedule(DurationSeconds=1, Prompt="WAKE_SIGNAL_777")`
    // Step 2: Model stops calling tools ("Waiting...") -> `turn-stopping` holds turn for 1s until timer fires `<SYSTEM_MESSAGE>`!
    // Step 3: Model sees `WAKE_SIGNAL_777` in `<SYSTEM_MESSAGE>` and outputs final answer!
    capturedRequests.length = 0
    nextMockReplies = [
      () => ({
        toolCalls: [
          {
            id: 'call_sched_1',
            name: 'schedule',
            args: { DurationSeconds: 1, Prompt: 'WAKE_SIGNAL_777' },
          },
        ],
      }),
      () => ({ content: 'Timer scheduled; waiting reactively.' }),
      (reqBody) => {
        const allText = JSON.stringify(reqBody.messages)
        assert.ok(
          allText.includes('WAKE_SIGNAL_777') && allText.includes('<SYSTEM_MESSAGE>'),
          'Step 3 must receive <SYSTEM_MESSAGE> containing WAKE_SIGNAL_777!',
        )
        return { content: 'Received WAKE_SIGNAL_777 and finished!' }
      },
    ]

    agent.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'Set a 1s timer and wait for it.' }],
        source: { kind: 'user' },
      }),
    )
    await agent.whenIdle()
    assert.equal(capturedRequests.length, 3, 'Expected 3 LLM steps across reactive wakeup cycle')
    // Verify `<USER_REQUEST>` + `<ADDITIONAL_METADATA>` + `<USER_SETTINGS_CHANGE>` on Step 1
    const firstUserMsg = capturedRequests[0].messages.find((m) => m.role === 'user')
    assert.ok(firstUserMsg.content.includes('<USER_REQUEST>\nSet a 1s timer and wait for it.\n</USER_REQUEST>'))
    assert.ok(firstUserMsg.content.includes('Gemini 4 Hydrogen (XHigh)'))
    // Verify static XML `system` prompt contains `<user_rules>` (`RULE_UNIT_ALPHA`) and `unit-skill`
    const sysMsg = capturedRequests[0].messages[0]
    assert.ok(sysMsg.role === 'system' || sysMsg.role === 'developer')
    assert.ok(sysMsg.content.startsWith('<identity>\nYou are Antigravity'))
    assert.ok(sysMsg.content.includes('RULE_UNIT_ALPHA'))
    assert.ok(sysMsg.content.includes('unit-skill ('))
    // Verify 0-byte system prompt drift across all 3 steps!
    assert.equal(capturedRequests[0].messages[0].content, capturedRequests[1].messages[0].content)
    assert.equal(capturedRequests[1].messages[0].content, capturedRequests[2].messages[0].content)

    // --- [4c] Test `invoke_subagent(TypeName="research")` 6-tool sandbox + `send_message` Reactive Wakeup ---
    capturedRequests.length = 0
    let parentTurnStep = 0
    let childTurnStep = 0
    const concurrentRouter = (reqBody) => {
      const isResearchChild = String(reqBody.messages?.[0]?.content ?? '').startsWith(
        '<Identity>\nYou are a research subagent.',
      )
      if (isResearchChild) {
        childTurnStep += 1
        if (childTurnStep === 1) {
          const childTools = reqBody.tools.map((t) => t.function.name)
          assert.deepEqual(
            childTools,
            AGY_RESEARCH_6_TOOL_NAMES,
            `Research subagent must see exact 6 tools in native order, got: ${JSON.stringify(childTools)}`,
          )
          const senderMatch = JSON.stringify(reqBody.messages).match(/sender=([0-9a-f-]+)/)
          assert.ok(senderMatch, 'Child must receive parent sender id in <SYSTEM_MESSAGE>')
          return {
            toolCalls: [
              {
                id: 'call_child_send_1',
                name: 'send_message',
                args: {
                  Recipient: senderMatch[1],
                  Message: 'RESEARCH_FINDING_42_OK',
                },
              },
            ],
          }
        }
        return { content: 'Done reporting.' }
      }

      parentTurnStep += 1
      if (parentTurnStep === 1) {
        return {
          toolCalls: [
            {
              id: 'call_inv_res_1',
              name: 'invoke_subagent',
              args: {
                TypeName: 'research',
                Role: 'Codebase Researcher',
                Prompt: 'Inspect the repository and report findings.',
              },
            },
          ],
        }
      }
      if (JSON.stringify(reqBody.messages).includes('RESEARCH_FINDING_42_OK')) {
        return { content: 'Synthesized RESEARCH_FINDING_42_OK!' }
      }
      return { content: 'Subagent launched; awaiting its send_message.' }
    }
    nextMockReplies = Array.from({ length: 8 }, () => concurrentRouter)

    agent.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'Delegate research to subagent.' }],
        source: { kind: 'user' },
      }),
    )
    await agent.whenIdle()
    assert.equal(childTurnStep, 2, 'Research subagent must execute 2 steps (send_message -> stop)')
    assert.ok(
      capturedRequests.some(
        (r) =>
          !String(r.messages?.[0]?.content ?? '').startsWith('<Identity>') &&
          JSON.stringify(r.messages).includes('RESEARCH_FINDING_42_OK'),
      ),
      'Parent must receive child RESEARCH_FINDING_42_OK via <SYSTEM_MESSAGE>!',
    )

    // --- [4d] Test proactive >10 image FIFO offload (`enforcePromptImageCapOnSession`) ---
    const { enforcePromptImageCapOnSession } = await import('../src/envelopes.js')
    for (let i = 0; i < 12; i++) {
      const pRes = await callToolDirect('read_file', { Path: pngPath })
      agent.session.append(
        'tool/result',
        {
          turn: 99,
          step: i + 1,
          message: {
            id: `msg_img_${i}`,
            role: 'tool',
            toolCallId: `tc_img_${i}`,
            source: { kind: 'tool', callId: `tc_img_${i}` },
            content: pRes.content,
          },
        },
        { surfaceOp: 'append' },
      )
    }
    const offloadedCount = enforcePromptImageCapOnSession(agent.session, 10)
    assert.ok(offloadedCount >= 2, `Expected >=2 oldest images offloaded when >10 present, got ${offloadedCount}`)
    const remainingActiveImages = agent.session
      .deriveMessages()
      .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
      .filter((b) => b.type === 'image' && b.offloaded !== true).length
    assert.equal(remainingActiveImages, 10, 'Active un-offloaded prompt images MUST be capped at 10!')

    // Test `IsDaemon: true` survival vs `IsDaemon: false` cleanup upon session disposal!
    const daemonPidFile = join(tempWorkspace, 'daemon.pid')
    const nonDaemonPidFile = join(tempWorkspace, 'nondaemon.pid')

    const resDaemon = await callToolDirect('run_command', {
      CommandLine: `python3 -u -c "import os, time; open('${daemonPidFile}', 'w').write(str(os.getpid())); time.sleep(60)"`,
      toolSummary: 'Start daemon process',
      WaitMsBeforeAsync: 800,
      IsDaemon: true,
    })
    assert.ok(resDaemon.text.startsWith('Tool is running as a background task'), resDaemon.text)
    const resNonDaemon = await callToolDirect('run_command', {
      CommandLine: `python3 -u -c "import os, time; open('${nonDaemonPidFile}', 'w').write(str(os.getpid())); time.sleep(60)"`,
      toolSummary: 'Start non-daemon process',
      WaitMsBeforeAsync: 800,
      IsDaemon: false,
    })
    assert.ok(resNonDaemon.text.startsWith('Tool is running as a background task'), resNonDaemon.text)

    const daemonPid = Number(readFileSync(daemonPidFile, 'utf8').trim())
    const nonDaemonPid = Number(readFileSync(nonDaemonPidFile, 'utf8').trim())
    daemonPidsToReap.push(daemonPid)

    // Now dispose the session and verify:
    // - `nonDaemonPid` (`IsDaemon: false`) WAS REAPED cleanly!
    // - `daemonPid` (`IsDaemon: true`) SURVIVED disposal!
    await handle.dispose()
    await new Promise((r) => setTimeout(r, 300))

    let nonDaemonAlive = false
    try {
      process.kill(nonDaemonPid, 0)
      nonDaemonAlive = true
    } catch {
      nonDaemonAlive = false
    }
    assert.equal(nonDaemonAlive, false, 'Non-daemon background process MUST be reaped on session disposal!')

    let daemonAlive = false
    try {
      process.kill(daemonPid, 0)
      daemonAlive = true
    } catch {
      daemonAlive = false
    }
    assert.equal(daemonAlive, true, 'IsDaemon: true background process MUST survive session disposal!')

    console.log('  -> Non-daemon process group cleanup AND IsDaemon=true survival BOTH VERIFIED!')
  } finally {
    for (const pid of daemonPidsToReap) {
      try {
        process.kill(-pid, 'SIGKILL')
      } catch {
        try {
          process.kill(pid, 'SIGKILL')
        } catch {}
      }
    }
    if (booted !== undefined) {
      await booted.ctx.fiber.dispose()
    }
    await new Promise((r) => mockLlm.close(r))
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

console.log('=== [8/8] Verifying Web Client Bubble & Copy Envelope Stripping (LF, CRLF, Prefix & No-useProjection) ===')
{
  let capturedPlugin = null
  globalThis.window = {
    __ModuleLoader__: {
      load(mod) {
        capturedPlugin = mod
      },
    },
  }
  await import(new URL(`../client.js?t=${Date.now()}`, import.meta.url))
  delete globalThis.window
  assert.ok(capturedPlugin, 'client.js must register with window.__ModuleLoader__')

  let registeredStepsDock = null
  const fakeReact = {
    createElement: (type, props, ...children) =>
      typeof type === 'function' ? type(props) : { type, props, children },
    useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
    useRef: (init) => ({ current: init }),
    useEffect: () => {},
  }
  const pluginObj = capturedPlugin.factory((id) => (id === 'react' ? fakeReact : {}))

  let receivedBubbleProps = null
  const OriginalUserNode = (props) => {
    receivedBubbleProps = props
    return props
  }
  const chatNodeEntries = [{ options: { key: 'user' }, component: OriginalUserNode }]
  const registeredRules = []

  const fakeCtx = {
    effect(fn) {
      return fn()
    },
    locale: {
      register() {
        return () => {}
      },
      bind() {
        return (k) => k
      },
    },
    inject(_deps, cb) {
      cb()
    },
    get(name) {
      if (name === 'uiConversation') {
        return {
          userText: {
            register(rule) {
              registeredRules.push(rule)
              return () => {}
            },
          },
        }
      }
      return undefined
    },
    slots: {
      inject(_slot, cb) {
        cb()
      },
      register(opts, comp) {
        if (opts && opts.name === 'conversation.input.dock' && opts.id === 'agy-steps') {
          registeredStepsDock = comp
        }
        return () => {}
      },
      entries(slot) {
        return slot === 'conversation.chat.node' ? chatNodeEntries : []
      },
      subscribe() {
        return () => {}
      },
    },
  }

  pluginObj.apply(fakeCtx)
  assert.ok(registeredStepsDock, 'client.js must register AgyStepsDock in conversation.input.dock')
  // Verify AgyStepsDock isolation, 7-step windowing (`⋮ N earlier` / `⋮ N more`), and auto-hide when finished
  const renderDock = (preset, steps) =>
    registeredStepsDock({
      useProjection: (k) => (k === 'agentPreset' ? preset : k === 'agySteps' ? steps : undefined),
      useSession: (sel) => sel({ subagent: null }),
    })
  assert.equal(
    renderDock('standard', [{ title: 'Step 1', status: 'in_progress' }]),
    null,
    'AgyStepsDock must return null on non-agy presets!',
  )
  assert.equal(
    renderDock('agy', [
      { title: 'Step 1', status: 'done' },
      { title: 'Step 2', status: 'skipped' },
    ]),
    null,
    'AgyStepsDock must auto-hide once all steps finish!',
  )
  const tenSteps = Array.from({ length: 10 }, (_, idx) => ({
    title: `Step ${idx + 1}`,
    status: idx < 4 ? 'done' : idx === 4 ? 'in_progress' : idx === 5 ? 'skipped' : 'pending',
  }))
  const dockTree = renderDock('agy', tenSteps)
  const dockJson = JSON.stringify(dockTree)
  assert.ok(dockJson.includes('4/10 steps'), 'AgyStepsDock must show done/total count')
  assert.ok(dockJson.includes('1 skipped'), 'AgyStepsDock must show skipped count')
  assert.ok(dockJson.includes('⋮ 2 earlier'), 'AgyStepsDock must show earlier overflow marker on >7 steps')
  assert.ok(dockJson.includes('⋮ 1 more'), 'AgyStepsDock must show trailing overflow marker on >7 steps')
  assert.equal(registeredRules.length, 2, 'Must register prefix and suffix userText rules')
  assert.notEqual(
    chatNodeEntries[0].component,
    OriginalUserNode,
    'Channel B must wrap conversation.chat.node key="user"',
  )

  // 1) Channel B WITHOUT props.useProjection (real DSH conversation.chat.node contract!) + CRLF + inner tag mention
  const crlfWrapped =
    '<!-- prefix -->\r\n<USER_REQUEST>\r\nCheck </USER_REQUEST> edge case\r\n</USER_REQUEST>\r\n<ADDITIONAL_METADATA>\r\nThe current local time is: 2026-11-19T05:00:00Z.\r\n</ADDITIONAL_METADATA>\r\n<USER_SETTINGS_CHANGE>\r\nThe user changed setting `Model Selection` from None to Gemini 4 Hydrogen (XHigh).\r\n</USER_SETTINGS_CHANGE>'
  chatNodeEntries[0].component({
    node: { data: { content: [{ type: 'text', text: crlfWrapped }] } },
  })
  assert.equal(
    receivedBubbleProps.node.data.content[0].text,
    '<!-- prefix -->\r\nCheck </USER_REQUEST> edge case',
    'Channel B must unwrap CRLF + prefixed envelope cleanly even without props.useProjection!',
  )

  // 2) Channel A userText rules on queued/pending envelope
  const [prefixRule, suffixRule] = registeredRules
  const m1 = prefixRule.match(crlfWrapped, 0)
  assert.ok(m1 && m1.start > 0 && m1.end > m1.start)
  const m2 = suffixRule.match(crlfWrapped, m1.end)
  assert.ok(m2 && m2.start > m1.end && m2.end === crlfWrapped.length)
  assert.equal(
    crlfWrapped.slice(0, m1.start) + crlfWrapped.slice(m1.end, m2.start),
    '<!-- prefix -->\r\nCheck </USER_REQUEST> edge case',
  )
  console.log('  -> Both Channel A (userText) & Channel B (conversation.chat.node + Copy) verified across LF/CRLF/prefix!')
}

// Independent literal goldens, rather than comparing the formatter against itself.
for (const remaining of [3, 2, 1, 0]) {
  assert.equal(formatAgyMaxTokensContinuationPrompt(remaining),
    'Error: A response attempt was discarded because its combined reasoning and output exceeded the output token limit\nPlease keep your reasoning and response shorter\nRetries remaining: ' + remaining)
}
assert.equal(formatAgyMaxTokensExhaustedError(), 'A response attempt was discarded because its combined reasoning and output exceeded the output token limit\nOutput retries exhausted after 4 attempts')
for (const reason of ['SAFETY', 'PROHIBITED_CONTENT', 'RECITATION', 'BLOCKLIST', 'SPII', 'IMAGE_SAFETY', 'IMAGE_PROHIBITED_CONTENT', 'content_filter']) {
  assert.equal(classifyAgyFinishReason(reason)?.kind, 'safety_block')
}
assert.equal(classifyAgyFinishReason('STOP'), null)
assert.equal(formatAgySafetyBlockContinuationPrompt(3), 'Error: A response attempt was blocked by content safety filters\nPlease provide a response that complies with content policies, or briefly explain to the user why you cannot help with this request\nRetries remaining: 3')

// Advance a fake clock through multiple Node-sized slices: no early fire, exactly one callback, clean cancellation.
{
  let now = 0
  let nextId = 0
  const pending = new Map()
  const options = {
    maxSliceMs: 10,
    nowFn: () => now,
    setTimeoutFn: (fn, delay) => { const id = ++nextId; pending.set(id, { fn, delay }); return id },
    clearTimeoutFn: id => pending.delete(id),
  }
  let fired = 0
  scheduleLongTimeout(() => fired++, 25, options)
  for (const delay of [10, 10, 5]) {
    assert.equal(pending.size, 1)
    const [id, timer] = pending.entries().next().value
    assert.equal(timer.delay, delay)
    assert.equal(fired, 0)
    pending.delete(id)
    now += delay
    timer.fn()
  }
  assert.equal(fired, 1)
  assert.equal(pending.size, 0)
  const cancelled = scheduleLongTimeout(() => fired++, 25, options)
  const [cancelId, cancelTimer] = pending.entries().next().value
  pending.delete(cancelId)
  now += cancelTimer.delay
  cancelTimer.fn()
  assert.equal(pending.size, 1, 'long timer should re-arm after its first slice')
  cancelled.clear()
  assert.equal(pending.size, 0)
  assert.equal(fired, 1)
}

console.log('\nALL @local/dsh-agy-mode UNIT & WIRE-PARITY TESTS PASSED!')
process.exit(0)
