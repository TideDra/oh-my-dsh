// Real isolated Web app, AGY, host integrations, and Chromium. Only the
// language model is simulated. Keep login URLs out of stdout and artifacts.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { startScriptedOpenAIServer } from './scripted-chat.mjs'
import { resolveDshNodeModules, resolveDshPackageDir } from './resolve-dsh-root.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const packages = resolveDshNodeModules() + '/@deepseek-ai'
const dsh = resolveDshPackageDir()
const { chromium } = await import(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core')
const screenshots = process.env.SCREENSHOT_DIR
const home = mkdtempSync(join(tmpdir(), 'agy-accept-'))
const cwd = join(home, 'workspace')
const original = process.cwd()
mkdirSync(cwd)
if (screenshots) mkdirSync(screenshots, { recursive: true })
process.chdir(cwd)
for (const name of ['DSH_SESSION_ID', 'DSH_PROFILE_DIR', 'DSH_WEB_URL', 'DSH_REASONING_EFFORT', 'DSH_EVAL_REASONING_EFFORT']) {
  delete process.env[name]
}
Object.assign(process.env, {
  HOME: home, DSH_HOME: join(home, 'dsh'), DSH_PROFILE: 'web', DSH_TELEMETRY_DISABLED: '1',
  OPENAI_API_KEY: 'test', XDG_RUNTIME_DIR: home,
  XDG_STATE_HOME: join(home, 'state'), XDG_CACHE_HOME: join(home, 'cache'),
  NPM_CONFIG_STORE_DIR: join(home, 'pnpm-store'),
})
const tasks = []
const requests = []
const release = Promise.withResolvers()
const server = await startScriptedOpenAIServer(async body => {
  if (!body.tools?.length) return { content: 'Test' }
  requests.push(body)
  const task = tasks.shift()
  if (task === 'hold') await release.promise
  if (typeof task === 'function') return task(body)
  return typeof task === 'object' ? task : { content: 'Ready ' + requests.length }
})

let host, browser, page, url, agent
const errors = []
const log = console.log
console.log = (...args) => {
  const line = args.join(' ')
  if (line.startsWith('dsh web: http')) url = line.slice(9).trim()
  else if (!line.includes('token=')) log(...args)
}
async function until(check, description) {
  const end = Date.now() + 15000
  while (!check()) {
    assert.ok(Date.now() < end, description)
    await delay(30)
  }
}
const shot = async name => {
  if (screenshots) await page.screenshot({ path: join(screenshots, 'agy-' + name + '.png') })
}
const tool = (name, args) => ({ toolCalls: [{ id: 'call_' + randomUUID(), name, args }] })
const ask = (...questions) => tool('ask_question', { questions })

try {
  const { runProfile } = await import(dsh + '/lib/profile-boot.js')
  const { loadLayeredEnv } = await import(packages + '/dsh-app-boot/lib/index.js')
  const provider = 'agy-local-proxy'
  const model = 'gemini-4-hydrogen'
  const patch = join(home, 'local.patch.yml')
  writeFileSync(patch, JSON.stringify([
    { id: 'session-title-llm', disabled: true },
    { id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai', config: { providers: {
      [provider]: {
        displayName: 'Local', apiKeyEnv: 'OPENAI_API_KEY', api: 'openai-completions', baseURL: server.baseUrl,
        models: [model, 'gemini-4-neon'].map(id => ({ id, name: id, contextWindow: 1048576, maxTokens: 65536,
          input: ['text', 'image'], reasoningEfforts: { low: 'low', xhigh: 'xhigh' } })),
      },
    } } },
  ]))
  host = await runProfile({
    environment: loadLayeredEnv('dsh'), profile: 'web', patchFiles: [patch],
    args: ['--port', String(20000 + Math.floor(Math.random() * 10000)), '--no-open'],
  })
  const { ctx } = host
  const svc = ctx.get('pluginManager')
  for (const bundle of [process.env.AGY_BUNDLE_DIR || root, resolve(root, '../dsh-agy-compat'), resolve(root, '../dsh-agy-progress')]) {
    assert.equal((await svc.installBundle(bundle)).application, 'applied')
  }
  const { sessionId } = await ctx.sessionController.create({ cwd, agentPreset: 'agy' })
  agent = ctx.agents.get(sessionId)
  agent.model.select({ provider, model, reasoningEffort: 'xhigh' })
  const send = (text, id = sessionId) => ctx.sessionController.prompt({
    sessionId: id, mode: 'queue', requestId: randomUUID(), content: [{ type: 'text', text }],
  }, new AbortController().signal)
  const pending = () => ctx.typertGateway.getPendingRemoteEvents().filter(event =>
    event.agentId === sessionId && event.event === 'user-questions/request')
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  const context = await browser.newContext({ viewport: { width: 1390, height: 900 }, locale: 'en-US' })
  page = await context.newPage()
  page.setDefaultTimeout(12000)
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(url)
  await page.getByText('Continue', { exact: true }).click()
  await send('Antigravity acceptance')
  await agent.whenIdle()
  await page.getByText('Ungrouped', { exact: true }).click()
  await page.getByText('Antigravity acceptance', { exact: false }).first().click()
  const toggle = page.locator('.agyMode_btn')
  const card = page.locator('[data-question-key]')
  await toggle.waitFor()
  assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  assert.equal(requests.length, 1)
  const profile = ctx.get('profileContext')
  assert.ok(requests[0].messages[0].content.includes('App Data Directory: ' + join(profile.dir, 'agy')))
  assert.ok(!requests[0].messages.at(-1).content.includes('<PLAN>'))
  assert.ok(requests[0].tools.some(t => t.function.name === 'ask_question'))
  assert.ok(!requests[0].tools.some(t => t.function.name === 'ask_user_question'))
  await toggle.click()
  await page.locator('.agyMode_btn[aria-checked=true]:enabled').waitFor()
  await page.reload()
  await page.locator('.agyMode_btn[aria-checked=true]').waitFor()

  tasks.push(tool('update_steps', { steps: [
    { title: 'Inspect the options', status: 'done' },
    { title: 'Select a colour', status: 'in_progress' },
    { title: 'Save the result', status: 'pending' },
  ] }), 'hold')
  await send('Plan a new palette')
  await until(() => requests.length >= 3, 'update_steps did not lead to the next request')
  assert.match(requests[1].messages.at(-1).content, /<PLAN>/)
  await page.locator('[data-testid=agy-steps-dock]').waitFor()
  assert.doesNotMatch(await page.locator('body').innerText(), /<USER_REQUEST>|<ADDITIONAL_METADATA>/)
  const style = await toggle.evaluate(el => {
    const s = getComputedStyle(el)
    return { height: s.height, background: s.backgroundColor, brand: s.getPropertyValue('--dsw-alias-brand-primary') }
  })
  assert.equal(style.height, '28px')
  assert.ok(style.brand && style.background !== 'rgba(0, 0, 0, 0)')
  await shot('plan')
  release.resolve()
  await agent.whenIdle()
  await toggle.click()
  await page.locator('.agyMode_btn[aria-checked=false]:enabled').waitFor()
  log('Auto → Plan → reload → live checklist → Auto passed')

  const q1 = { question: 'Select a colour', options: ['Blue', 'Green'] }
  const q2 = { question: 'Give the palette a name', options: ['Forest', 'Sea'] }
  tasks.push(ask(q1, q2))
  await send('Ask before saving')
  await card.getByText(q1.question).waitFor()
  const requestCount = requests.length
  assert.doesNotMatch(requests.at(-1).messages.at(-1).content, /<PLAN>/)
  assert.equal(pending().length, 1)
  await page.reload()
  await card.getByText(q1.question).waitFor()
  const other = await context.newPage()
  other.setDefaultTimeout(10000)
  await other.goto(page.url())
  await other.locator('[data-question-key]').getByText(q1.question).waitFor()
  assert.equal(pending().length, 1)
  await shot('question')
  await card.getByLabel('Green', { exact: true }).click()
  await card.getByText(q2.question).waitFor()
  await card.locator('textarea').fill('Verdant 42')
  await card.locator('textarea').press('Enter')
  await until(() => agent.status === 'idle' && requests.length > requestCount, 'question not answered')
  assert.equal(requests.length, requestCount + 1)
  assert.equal(pending().length, 0)
  assert.equal(requests.at(-1).messages.at(-1).content, 'A1: Green\nA2: Verdant 42')
  await other.locator('[data-question-key]').waitFor({ state: 'hidden' })
  await other.close()
  log('Native ask_question two-part answer delivered exactly once across two tabs')
  tasks.push(ask({ question: 'Choose a pair', options: ['Cyan', 'Orange', 'Pink'], is_multi_select: true }))
  await send('Select multiple colours')
  await card.getByText('Choose a pair').waitFor()
  await card.getByLabel('Cyan', { exact: true }).click()
  await card.getByLabel('Pink', { exact: true }).click()
  await card.locator('textarea').press('Enter')
  await until(() => agent.status === 'idle', 'multi-select did not settle')
  assert.equal(requests.at(-1).messages.at(-1).content, 'A1: Cyan, Pink')
  assert.equal(pending().length, 0)

  tasks.push(ask(q1))
  await send('Skip this batch')
  await card.getByText(q1.question).waitFor()
  await card.getByLabel('Dismiss all questions').click()
  await until(() => agent.status === 'idle', 'dismiss did not settle')
  assert.equal(pending().length, 0)
  assert.equal(requests.at(-1).messages.at(-1).content, 'A1: ')

  // Preserve an already queued follow-up when an active request is
  // cancelled while a workflow remains alive. No dummy user message.
  const stop = Promise.withResolvers()
  let taskId
  tasks.push(tool('run_workflow', {
    Script: 'import asyncio\nawait asyncio.sleep(60)', WaitMsBeforeAsync: 10, Description: 'Pause',
  }), async body => {
    taskId = body.messages.at(-1).content.match(/task id: (.*)/)?.[1]
    await stop.promise
    return { content: 'Old answer' }
  }, () => tool('manage_task', { Action: 'kill', TaskId: taskId }))
  await send('Pause to accept input')
  await until(() => taskId, 'workflow did not yield')
  await send('Retained follow-up')
  await until(() => agent.inbox.nextTurn.length > 0, 'follow-up was never queued')
  const beforeCancel = requests.length
  agent.cancel({ kind: 'user' }, { keepInbox: true })
  stop.resolve()
  await until(() => requests.length > beforeCancel && agent.status === 'idle', 'queued follow-up was stranded')
  const active = requests.at(-1).messages
  assert.equal(active.filter(m => m.role === 'user' && String(m.content).includes('Retained follow-up')).length, 1)
  assert.doesNotMatch(JSON.stringify(active), /Old answer/)
  assert.equal(agent.inbox.nextTurn.length, 0)
  log('Queued follow-up after cancellation consumed once with a workflow running')

  const fail = Promise.withResolvers()
  const beforeFailure = requests.length
  tasks.push(async () => { await fail.promise; return { httpError: 400 } })
  await send('Exercise a provider failure')
  await until(() => requests.length === beforeFailure + 1, 'request did not start')
  await send('Continue after the error')
  await until(() => agent.inbox.nextTurn.length > 0, 'follow-up before error was never queued')
  fail.resolve()
  await until(() => requests.length > beforeFailure + 1 && agent.status === 'idle', 'follow-up after failure was stranded')
  assert.equal(requests.length, beforeFailure + 2)
  assert.match(requests.at(-1).messages.at(-1).content, /Continue after the error/)
  assert.equal(agent.inbox.nextTurn.length, 0)
  log('Queued follow-up after failed request consumed exactly once')

  const standard = await ctx.sessionController.create({ cwd, agentPreset: 'standard' })
  const second = ctx.agents.get(standard.sessionId)
  second.model.select({ provider, model, reasoningEffort: 'low' })
  await send('Standard preset check', standard.sessionId)
  await second.whenIdle()
  await page.getByText('Standard preset check', { exact: false }).first().click()
  await toggle.waitFor({ state: 'detached' })
  assert.doesNotMatch(JSON.stringify(requests.at(-1)), /<USER_REQUEST>|You are Antigravity/)
  const { verifyCopilotRecovery } = await import('./copilot-recovery.mjs')
  await verifyCopilotRecovery({ ctx, home, cwd, root, packages })
  if (process.env.AGY_LIVE_WEB === '1') {
    const { verifyLiveCopilot } = await import('./copilot-web.mjs')
    await verifyLiveCopilot({ ctx, home, cwd, root, packages, page, send, shot })
  }
  assert.deepEqual(errors, [])
  log('Dismissal, native answer format, Standard session isolation and browser errors checked')
} catch (error) {
  console.error(String(error.stack).replace(/token=[^\s]+/g, '[redacted]'), errors)
  console.error('Requests', requests.length, agent?.status, requests.at(-1)?.tools?.map(t => t.function.name))
  if (page) {
    await shot('failure').catch(() => {})
    console.error((await page.locator('body').innerText().catch(() => ''))?.slice(-640))
  }
  process.exitCode = 1
} finally {
  release.resolve()
  await browser?.close()
  await host?.ctx.fiber.dispose()
  await server.close()
  process.chdir(original)
  rmSync(home, { recursive: true, force: true })
}
process.exit(process.exitCode ?? 0)
