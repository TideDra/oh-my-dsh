import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createGeminiBridgeServer } from '../eval/gemini-bridge-proxy.mjs'
import { resolveDshCliEntry, resolveOptionalAgyBinary } from './resolve-dsh-root.mjs'
import { runProcess, startScriptedOpenAIServer } from './scripted-chat.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const binary = resolveOptionalAgyBinary(root)
const cli = resolveDshCliEntry()
export const hasNative = Boolean(binary)
if (binary) assert.equal(execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim(), '1.5.30')
else if (process.env.AGY_REQUIRE_NATIVE === '1' || process.env.AGY_BIN) assert.fail('Set AGY_BIN to agy 1.5.30')

export const call = (name, args, id = 'call_1') => ({
  toolCalls: [{ name, args, id }], reasoningOpaque: 'wire-test-' + id,
})

export async function capture(native, options) {
  const { model = 'gemini-4-hydrogen', effort = 'xhigh', prompt = 'Check the sample.', respond,
    prepare, schema, success = true, mode = 'auto', timeoutMs = 35000 } = options
  const dir = mkdtempSync(join(tmpdir(), native ? 'agy-src-' : 'agy-dsh-'))
  const cwd = join(dir, 'work')
  const app = join(dir, '.gemini', 'antigravity-cli')
  const xdg = join(dir, 'run')
  for (const path of [app, cwd, xdg]) mkdirSync(path, { recursive: true })
  // Isolated HOME: avoid launching the native binary's background
  // updater while a version-pinned differential suite is in progress.
  writeFileSync(join(app, 'last_check.timestamp'), '')
  writeFileSync(join(app, 'settings.json'), JSON.stringify({
    modelProvider: 'gemini', agentMode: 'auto', experimental: { skills: true },
  }))
  const env = {
    HOME: dir, PATH: process.env.PATH, LANG: 'C.UTF-8', DSH_HOME: join(dir, 'dsh'),
    XDG_CACHE_HOME: join(dir, 'cache'), XDG_CONFIG_HOME: join(dir, 'config'),
    XDG_STATE_HOME: join(dir, 'state'), XDG_RUNTIME_DIR: xdg, DSH_TELEMETRY_DISABLED: '1',
    DSH_RUNTIME_ROOT: process.env.DSH_RUNTIME_ROOT,
  }
  const errors = []
  const mock = await startScriptedOpenAIServer(async (body, step) => {
    try {
      if (step >= 24) throw new Error('Exceeded 24 scripted calls')
      return await respond(body, step, { cwd, app, dir, native })
    } catch (error) {
      errors.push(error)
      return { content: 'SCRIPT_FAILED' }
    }
  })
  let bridge
  try {
    await prepare?.({ dir, app, cwd, env })
    let command, args
    if (native) {
      bridge = createGeminiBridgeServer({
        upstreamBaseUrl: mock.baseUrl, quiet: true,
        ...(options.inspectGemini ? { captureDir: join(dir, 'wire') } : {}),
      })
      await new Promise(r => bridge.server.listen(0, '127.0.0.1', r))
      command = binary
      args = ['--model', model, '--effort', effort, '--dangerously-skip-permissions', '--prompt=' + prompt]
      if (mode === 'plan') args.push('--mode', mode)
      if (schema) args.push('--output-format', 'json', '--json-schema', JSON.stringify(schema))
      Object.assign(env, { GEMINI_API_KEY: 'test', GEMINI_CLI_TRUST_WORKSPACE: 'true',
        GOOGLE_GEMINI_BASE_URL: 'http://127.0.0.1:' + bridge.server.address().port })
    } else {
      command = process.execPath
      // Include the three native delegation tiers only in this test profile.
      const models = [model, 'gemini-3.8-flash', 'gemini-3.1-flash-lite', 'gemini-4-argon']
      const patch = join(dir, 'models.patch.yml')
      writeFileSync(patch, JSON.stringify([{
        id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai', config: { providers: {
          'agy-local-proxy': {
            displayName: 'Scripted', apiKeyEnv: 'OPENAI_API_KEY', api: 'openai-completions',
            baseURL: mock.baseUrl, models: [...new Set(models)].map(id => ({
              id, name: id, contextWindow: 1048576, maxTokens: 65536, input: ['text', 'image'],
              ...(id.endsWith('flash-lite') ? {} : {
                reasoningEfforts: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' },
              }),
            })),
          },
        } },
      }, { id: 'agent-default-model', name: '@deepseek-ai/dsh-agent-default-model',
        config: { provider: 'agy-local-proxy', model, reasoningEffort: effort } }]))
      args = [cli, '--profile', 'headless', '--patch', join(root, 'headless.patch.yml'),
        '--patch', patch, '--permission-mode', 'danger-full-access',
        '--approval-policy', 'never', prompt]
      Object.assign(env, { AGY_APP_DATA_DIR: app, AGY_AGENT_MODE: mode, OPENAI_API_KEY: 'test',
        OPENAI_BASE_URL: mock.baseUrl, DSH_EVAL_MODEL: model, DSH_REASONING_EFFORT: effort })
      if (schema) {
        // Mirror the native structured-output flag using DSH's NDJSON
        // event stream. The finish result belongs to the tool result event.
        args.splice(-1, 0, '--json')
        env.AGY_JSON_SCHEMA = JSON.stringify(schema)
      }
    }
    const result = await runProcess(command, args, { cwd, env, timeoutMs })
    if (errors.length) throw errors[0]
    if (success) assert.equal(result.code, 0, (result.stderr + result.stdout).slice(-500))
    if (native && options.inspectGemini) {
      const lines = readFileSync(join(dir, 'wire', 'bridge-captures.jsonl'), 'utf8').trim().split('\n')
      assert.equal(lines.length, mock.captured.length)
      for (const line of lines) await options.inspectGemini(JSON.parse(line).geminiRequest)
    }
    await options.inspect?.({ dir, app, cwd, native, result })
    return { dir, result, bodies: mock.captured.map(r => r.body) }
  } finally {
    if (bridge) await new Promise(r => bridge.server.close(r))
    await mock.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

export async function pair(options) {
  const native = hasNative ? await capture(true, options) : null
  const candidate = await capture(false, options)
  return { native, candidate }
}

// The model-facing text and declaration order are significant. Map dynamic
// identities consistently across steps. Do not collapse arbitrary UUID text.
const timestamp = /(The current local time is: |timestamp=|This summary was generated at )(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d))/g
// DSH intentionally advertises only implemented slash commands in <slash_commands>.
const slashCommandsSection = /<slash_commands>[\s\S]*?<\/slash_commands>/
export function normalized(trace) {
  const ids = new Map()
  for (const request of trace.bodies) {
    const sys = request.messages[0]
    assert.equal(sys.role, 'system')
    const id = sys.content.match(/\nConversation ID: ([\da-f-]{36})\n/)?.[1]
    assert.match(id ?? '', /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/)
    assert.ok(sys.content.includes('/brain/' + id))
    if (!ids.has(id)) ids.set(id, '<conv-' + ids.size + '>')
  }
  return trace.bodies.map(request => {
    let body = JSON.stringify(request).replaceAll(trace.dir, '<home>').replace(timestamp, (_all, prefix, value) => {
      assert.ok(Number.isFinite(Date.parse(value)), 'invalid AGY timestamp')
      return prefix + '<time>'
    })
    for (const [id, placeholder] of ids) body = body.replaceAll(id, placeholder)
    const parsed = JSON.parse(body)
    if (parsed.messages?.[0]?.role === 'system' && typeof parsed.messages[0].content === 'string') {
      parsed.messages[0].content = parsed.messages[0].content.replace(slashCommandsSection, '<slash_commands>…</slash_commands>')
    }
    if (Object.hasOwn(parsed, 'max_completion_tokens')) {
      assert.ok(!Object.hasOwn(parsed, 'max_tokens'))
      parsed.max_tokens = parsed.max_completion_tokens
      delete parsed.max_completion_tokens
    }
    if (Object.hasOwn(parsed, 'store')) {
      assert.equal(parsed.store, false)
      delete parsed.store
    }
    for (const msg of parsed.messages) {
      for (const tc of msg.tool_calls ?? []) tc.function.arguments = JSON.parse(tc.function.arguments)
    }
    return parsed
  })
}
