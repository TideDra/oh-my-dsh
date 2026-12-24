// Real Web and tools, local scripted model endpoints only.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { startScriptedOpenAIServer } from '../../dsh-agy-mode/test/scripted-chat.mjs'
import { startMockResponsesServer } from '../../dsh-codex-mode/test/mock-responses.mjs'
import { resolveDshNodeModules } from '../../dsh-codex-mode/test/resolve-dsh-root.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const packages = resolveDshNodeModules() + '/@deepseek-ai'
const { chromium } = await import(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core')
const home = mkdtempSync(join(tmpdir(), 'steering-test-'))
const cwd = join(home, 'workspace')
const original = process.cwd()
mkdirSync(cwd)
process.chdir(cwd)
for (const key of ['DSH_SESSION_ID', 'DSH_PROFILE_DIR', 'DSH_WEB_URL', 'DSH_REASONING_EFFORT']) delete process.env[key]
Object.assign(process.env, {
  HOME: home, DSH_HOME: home, DSH_PROFILE: 'web', DSH_TELEMETRY_DISABLED: '1', OPENAI_API_KEY: 'test',
  XDG_RUNTIME_DIR: home, XDG_STATE_HOME: join(home, 'state'), XDG_CACHE_HOME: join(home, 'cache'),
  NPM_CONFIG_STORE_DIR: join(home, 'pnpm-store'),
})

let action, host, browser, page, url
const requests = []
const chat = await startScriptedOpenAIServer(body => {
  requests.push(body.messages)
  const task = action
  action = undefined
  return task ? { toolCalls: [{ ...task, id: 'call_' + randomUUID() }] } : { content: 'Done' }
})
const responses = await startMockResponsesServer(body => {
  requests.push(body.input)
  if (typeof action === 'function') return action(body.input)
  const task = action
  action = undefined
  return task ? { kind: 'tool_calls', calls: [task] } : { kind: 'final_text', text: 'Done' }
})
const errors = []
const log = console.log
console.log = (...args) => {
  const line = args.join(' ')
  if (line.startsWith('dsh web: http')) url = line.slice(9).trim()
  else if (!line.includes('token=')) log(...args)
}
async function until(check, message) {
  const deadline = Date.now() + 8000
  while (!check()) {
    assert.ok(Date.now() < deadline, message)
    await delay(30)
  }
}
try {
  const { runProfile } = await import(packages + '/dsh/lib/profile-boot.js')
  const { loadLayeredEnv } = await import(packages + '/dsh-app-boot/lib/index.js')
  const patch = join(home, 'local.patch.yml')
  const route = (model, api, baseURL) => ({
    displayName: 'Local', apiKeyEnv: 'OPENAI_API_KEY', api, baseURL,
    models: [{ id: model, name: model, contextWindow: 272000, maxTokens: 128000,
      input: ['text'], reasoningEfforts: { low: 'low' } }],
  })
  const providers = {
    'agy-local-proxy': route('gemini-4-hydrogen', 'openai-completions', chat.baseUrl),
    'codex-local-proxy': route('gpt-6.1-sol', 'openai-responses', responses.baseUrl),
  }
  writeFileSync(patch, JSON.stringify([
    { id: 'session-title-llm', disabled: true },
    { id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai', config: { providers } },
  ]))
  host = await runProfile({
    environment: loadLayeredEnv('dsh'), profile: 'web', patchFiles: [patch],
    args: ['--port', String(20000 + Math.floor(Math.random() * 10000)), '--no-open'],
  })
  const { ctx } = host
  for (const bundle of [root, resolve(root, '../dsh-agy-mode'), resolve(root, '../dsh-codex-mode')]) {
    const res = await ctx.get('pluginManager').installBundle(bundle)
    assert.equal(res.application, 'applied', JSON.stringify(res))
  }
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  page = await browser.newPage({ locale: 'en-US' })
  page.setDefaultTimeout(7000)
  page.on('pageerror', e => errors.push(e.message))
  await page.goto(url)
  await page.getByText('Continue', { exact: true }).click()
  for (const agentPreset of ['standard', 'agy', 'codex']) {
    const { sessionId } = await ctx.sessionController.create({ cwd, agentPreset })
    const agent = ctx.agents.get(sessionId)
    const provider = agentPreset === 'codex' ? 'codex-local-proxy' : 'agy-local-proxy'
    agent.model.select({ provider, model: providers[provider].models[0].id, reasoningEffort: 'low' })
    const send = text => ctx.sessionController.prompt({
      sessionId, mode: 'queue', requestId: randomUUID(), content: [{ type: 'text', text }],
    }, new AbortController().signal)
    const title = 'Test ' + agentPreset + ' interruption'
    await send(title)
    await agent.whenIdle()
    if (agentPreset === 'standard') await page.getByText('Ungrouped', { exact: true }).click()
    await page.getByText(title, { exact: false }).first().click()
    const editor = page.locator('[contenteditable=true]').last()
    await editor.waitFor()
    const pidFile = join(cwd, agentPreset + '.pid')
    const command = 'echo $$ > ' + pidFile + '; exec sleep 20'
    action = {
      standard: { name: 'bash', args: { command, description: 'Test interrupting the current shell' } },
      agy: { name: 'run_command', args: { CommandLine: command, toolSummary: 'Wait', WaitMsBeforeAsync: 10000 } },
      codex: { input: 'text(await tools.exec_command(' + JSON.stringify({ cmd: command, yield_time_ms: 30000 }) + '))' },
    }[agentPreset]
    await send('Run shell')
    await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim(), 'shell did not start')
    const pid = Number(readFileSync(pidFile, 'utf8'))
    const text = 'Please reply now ' + agentPreset
    await editor.fill(text)
    await editor.press('Control+Enter')
    const bubble = page.locator('[data-pending-steering]').filter({ hasText: text })
    const button = bubble.getByRole('button', { name: 'Interrupt command' })
    await button.waitFor()
    assert.equal(await page.locator('[data-composer-seat] [data-steering-interrupt]').count(), 0)
    process.kill(pid, 0)
    await button.click()
    await until(() => agent.status === 'idle', 'turn did not complete')
    await until(() => !existsSync('/proc/' + pid), 'shell not reaped')
    await button.waitFor({ state: 'detached' })
    const wire = requests.at(-1)
    assert.equal(wire.filter(item => item.role === 'user' && JSON.stringify(item).includes(text)).length, 1)
    assert.ok(JSON.stringify(wire).includes('User requested interruption'))
    assert.deepEqual(errors, [])
    log('Verified', agentPreset)
    if (agentPreset === 'codex') {
      action = { name: 'sleep', namespace: 'clock', args: { duration_ms: 30000 } }
      await send('Wait for my decision')
      await until(() => ctx.sessionProjections.snapshot(agent.session).values.steeringCalls
        .some(call => call.name === 'sleep'), 'sleep started')
      await editor.fill('Wake the model')
      await editor.press('Control+Enter')
      const wake = page.locator('[data-pending-steering] [data-steering-interrupt="sleep"]')
      await wake.waitFor()
      await page.reload()
      await wake.click()
      await until(() => agent.status === 'idle', 'sleep did not stop')
      assert.equal(requests.at(-1).filter(item => item.role === 'user' &&
        JSON.stringify(item).includes('Wake the model')).length, 1)
      assert.ok(JSON.stringify(requests.at(-1)).includes('User requested interruption'))
      assert.deepEqual(errors, [])
      log('Verified sleep after reconnect')

      const waitPid = join(cwd, 'background.pid')
      const cmd = 'echo $$ > ' + waitPid + '; exec sleep 25'
      action = () => {
        action = input => {
          action = undefined
          const output = input.findLast(i => i.type === 'custom_tool_call_output')
          const id = /Script running with cell ID (\d+)/.exec(JSON.stringify(output))?.[1]
          assert.ok(id)
          return { kind: 'tool_calls', calls: [{
            name: 'wait', namespace: 'functions', args: { cell_id: id, yield_time_ms: 30000 },
          }] }
        }
        return { kind: 'tool_calls', calls: [{
          input: '// @exec: {"yield_time_ms": 150}\ntext(await tools.exec_command(' +
            JSON.stringify({ cmd, yield_time_ms: 30000 }) + '))',
        }] }
      }
      await send('Run a background cell and wait')
      await until(() => existsSync(waitPid) && readFileSync(waitPid, 'utf8').trim() &&
        ctx.sessionProjections.snapshot(agent.session).values.steeringCalls.some(c => c.name === 'wait'),
        'cell yielded to wait')
      const background = Number(readFileSync(waitPid, 'utf8'))
      await editor.fill('Interrupt this wait')
      await editor.press('Control+Enter')
      await page.locator('[data-pending-steering] [data-steering-interrupt="wait"]').click()
      await until(() => agent.status === 'idle', 'wait did not stop')
      await until(() => !existsSync('/proc/' + background), 'cell process not reaped')
      assert.equal(requests.at(-1).filter(item => item.role === 'user' &&
        JSON.stringify(item).includes('Interrupt this wait')).length, 1)
      assert.deepEqual(errors, [])
      log('Verified native wait cancellation and cell cleanup')
    }
  }
} catch (error) {
  console.error(String(error.stack).replace(/token=[^\s]+/g, '[redacted]'), errors)
  console.error((await page?.locator('body').innerText())?.slice(-850))
  process.exitCode = 1
} finally {
  await browser?.close()
  await host?.ctx.fiber.dispose()
  await Promise.all([chat.close(), responses.close()])
  process.chdir(original)
  rmSync(home, { recursive: true, force: true })
}
process.exit(process.exitCode ?? 0)
