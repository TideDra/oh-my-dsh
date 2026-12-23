// Exercise the installed Web bundle, DSH gateway, native composer and
// Responses wire together. The only simulated component is the model.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { startMockResponsesServer } from './mock-responses.mjs'
import { resolveDshNodeModules } from './resolve-dsh-root.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const packages = resolveDshNodeModules() + '/@deepseek-ai'
const { chromium } = await import(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core')
const screenshots = process.env.SCREENSHOT_DIR
const home = mkdtempSync(join(tmpdir(), 'dsh-codex-questions-'))
const cwd = join(home, 'workspace')
const original = process.cwd()
mkdirSync(cwd)
process.chdir(cwd)
for (const name of ['DSH_SESSION_ID', 'DSH_PROFILE_DIR', 'DSH_WEB_URL', 'DSH_REASONING_EFFORT', 'DSH_EVAL_REASONING_EFFORT']) {
  delete process.env[name]
}
Object.assign(process.env, {
  HOME: home, DSH_HOME: home, DSH_PROFILE: 'web', DSH_TELEMETRY_DISABLED: '1', OPENAI_API_KEY: 'test',
  XDG_RUNTIME_DIR: home, XDG_STATE_HOME: join(home, 'state'), XDG_CACHE_HOME: join(home, 'cache'),
  NPM_CONFIG_STORE_DIR: join(home, 'pnpm-store'),
})

const tool = (name, args) => ({ name, namespace: 'functions', args })
const ask = (...questions) => tool('request_user_input_async', { questions })
const tasks = []
const requests = []
const release = Promise.withResolvers()
const server = await startMockResponsesServer(async body => {
  if (!body.input?.some(item => item.type === 'additional_tools')) return { kind: 'final_text', text: 'Test' }
  requests.push(body)
  const action = tasks.shift()
  if (action === 'hold') await release.promise
  if (Array.isArray(action)) return { kind: 'tool_calls', calls: action }
  return { kind: 'final_text', text: 'Ready ' + requests.length }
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
  const end = Date.now() + 10000
  while (!check()) {
    assert.ok(Date.now() < end, description)
    await delay(30)
  }
}

try {
  const { runProfile } = await import(packages + '/dsh/lib/profile-boot.js')
  const { loadLayeredEnv } = await import(packages + '/dsh-app-boot/lib/index.js')
  const provider = 'codex-local-proxy'
  const model = 'gpt-6.3-astra'
  const patch = join(home, 'local.patch.yml')
  writeFileSync(patch, JSON.stringify([
    { id: 'session-title-llm', disabled: true },
    { id: 'agent-default-model', config: { provider, model } },
    { id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai', config: { providers: {
      [provider]: {
        displayName: 'Local', apiKeyEnv: 'OPENAI_API_KEY', api: 'openai-responses', baseURL: server.baseUrl,
        models: [{ id: model, name: 'GPT-6.3 Astra', contextWindow: 272000, maxTokens: 128000,
          input: ['text'], reasoningEfforts: { low: 'low' } },
          { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', contextWindow: 272000, maxTokens: 128000, input: ['text'] }],
      },
    } } },
  ]))
  host = await runProfile({
    environment: loadLayeredEnv('dsh'), profile: 'web', patchFiles: [patch],
    args: ['--port', String(20000 + Math.floor(Math.random() * 10000)), '--no-open'],
  })
  const { ctx } = host
  assert.equal((await ctx.get('pluginManager').installBundle(root)).application, 'applied')
  const { sessionId } = await ctx.sessionController.create({ cwd, agentPreset: 'codex' })
  agent = ctx.agents.get(sessionId)
  agent.model.select({ provider, model, reasoningEffort: 'low' })
  const send = text => ctx.sessionController.prompt({
    sessionId, mode: 'queue', requestId: randomUUID(), content: [{ type: 'text', text }],
  }, new AbortController().signal)
  const pending = () => ctx.typertGateway.getPendingRemoteEvents().filter(event =>
    event.agentId === sessionId && event.event === 'user-questions/request')
  const replies = () => agent.session.snapshotEvents().filter(event =>
    event.type === 'user/message' && event.data.source.codexQuestionReply)
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  const context = await browser.newContext({ viewport: { width: 1390, height: 900 }, locale: 'en-US' })
  page = await context.newPage()
  page.setDefaultTimeout(10000)
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(url)
  await page.getByText('Continue', { exact: true }).click()
  await page.getByText('Choose workspace', { exact: true }).click()
  await page.getByText('workspace', { exact: true }).first().click()
  await page.getByText('Open', { exact: true }).click()
  const astra = page.getByText('GPT-6.3 Astra', { exact: true }).first()
  await astra.waitFor()
  await page.getByText('Standard mode', { exact: true }).first().click()
  await page.getByText('Codex', { exact: true }).first().click()
  const switches = page.locator('.codexUltra_wrap [role=switch]')
  await switches.nth(1).waitFor()
  assert.deepEqual(await switches.allTextContents(), ['Ultra', 'Persistent'])
  await switches.nth(1).click()
  await page.locator('.codexUltra_wrap [aria-checked=true]').waitFor()
  assert.equal(await switches.nth(1).getAttribute('aria-checked'), 'true')
  async function selectModel(from, to) {
    const current = page.getByText(from, { exact: true })
    await current.first().click()
    await current.nth(1).click()
    await page.getByText(to, { exact: true }).first().click()
    await page.keyboard.press('Escape')
  }
  await selectModel('GPT-6.3 Astra', 'GPT-6.1 Sol')
  await switches.nth(1).waitFor({ state: 'detached' })
  await selectModel('GPT-6.1 Sol', 'GPT-6.3 Astra')
  await switches.nth(1).waitFor()
  assert.equal(await switches.nth(1).getAttribute('aria-checked'), 'false')
  log('Default Astra, Persistent activation and model switching verified')
  await send('Native questions test')
  await agent.whenIdle()
  await page.getByText('Ungrouped', { exact: true }).click()
  await page.getByText('Native questions test', { exact: false }).first().click()
  await switches.first().waitFor()
  assert.deepEqual(await switches.allTextContents(), ['Ultra', 'Persistent'])
  const card = page.locator('[data-question-key]')
  const first = { title: 'Choose a colour', options: ['Blue', 'Green'] }
  const second = { title: 'Enter the label' }
  const notification = 'Processing the remaining files'
  tasks.push([ask(first, second)], [tool('send_message_to_user_async', { message: notification })])
  await send('Ask a batch')
  await until(() => requests.length === 4 && agent.status === 'idle', 'agent continued before the answer')
  assert.deepEqual(requests.at(-1).input.filter(i => i.type === 'function_call_output').map(i => i.output),
    ['{"accepted":true}', '{"accepted":true}'])
  assert.equal(pending().length, 1)
  await card.getByText(first.title).waitFor()
  assert.equal(await page.locator('.codexNotice').count(), 0)
  assert.equal(await card.getByLabel('Blue', { exact: true }).getAttribute('aria-checked'), 'true')
  await page.getByText(notification, { exact: true }).first().waitFor()
  if (screenshots) await card.screenshot({ path: join(screenshots, 'questions.png') })
  log('Native composer, preselection, independent notification and nonblocking tool results verified')
  await page.reload()
  await card.getByText(first.title).waitFor()
  const otherTab = await context.newPage()
  otherTab.setDefaultTimeout(10000)
  otherTab.on('pageerror', error => errors.push(error.message))
  await otherTab.goto(page.url())
  const otherCard = otherTab.locator('[data-question-key]')
  await otherCard.getByText(first.title).waitFor()
  assert.equal(pending().length, 1)
  await card.getByLabel('Green', { exact: true }).click()
  await card.getByText(second.title).waitFor()
  await card.locator('textarea').fill('Verdant 42')
  await card.locator('textarea').press('Enter')
  await until(() => requests.length === 5 && agent.status === 'idle', 'late reply wakes the idle session')
  assert.deepEqual(requests.at(-1).input.filter(item => item.type === 'function_call').map(item => item.name),
    ['request_user_input_async', 'send_message_to_user_async'])
  assert.ok(!JSON.stringify(requests.at(-1).input).includes('codexQuestionReply'))
  const expected = 'Choose a colour\nGreen\n\nEnter the label\nVerdant 42'
  assert.equal(replies().length, 1)
  assert.equal(requests.at(-1).input.filter(i => i.role === 'user' && i.content[0].text === expected).length, 1)
  assert.equal(pending().length, 0)
  const bubble = page.locator('[data-question-reply]')
  await bubble.getByText('Verdant 42').waitFor()
  await otherCard.waitFor({ state: 'detached' })
  await otherTab.locator('[data-question-reply]').getByText('Verdant 42').waitFor()
  await otherTab.close()
  await switches.first().waitFor()
  if (screenshots) await bubble.screenshot({ path: join(screenshots, 'answers.png') })
  log('Reconnect, late single delivery, native answer bubble and plain user wire text verified')

  tasks.push([ask({ title: 'Ignore this' }), ask({ title: 'While running', options: ['Continue'] })], 'hold')
  await send('Ask while running')
  await until(() => requests.length === 7, 'second request while waiting for reply')
  await card.getByText('Ignore this').waitFor()
  await card.getByLabel('Dismiss all questions').click()
  await card.getByText('While running').waitFor()
  assert.equal(agent.status, 'running')
  await card.locator('textarea').fill('Custom override')
  await card.locator('textarea').press('Enter')
  await until(() => agent.inbox.nextStep.some(message => message.source.codexQuestionReply), 'steer queued')
  release.resolve()
  await until(() => requests.length === 8 && agent.status === 'idle', 'steer admitted')
  assert.equal(replies().length, 2)
  assert.equal(requests.at(-1).input.filter(i => i.role === 'user' && i.content[0].text === 'While running\nCustom override').length, 1)
  await page.reload()
  await switches.first().waitFor()
  assert.equal(await card.count(), 0)
  assert.equal(pending().length, 0)
  await bubble.nth(1).waitFor()
  assert.equal(await bubble.count(), 2)
  log('Queued batches, dismissal, in-turn steering, custom override and settled reload verified')

  tasks.push([ask({ title: 'Skip me' }), ask({ title: 'Select a format', options: ['Text', 'JSON'] })])
  await send('Use default')
  await until(() => requests.length === 10 && agent.status === 'idle', 'default answer starts after idle')
  await card.getByText('Skip me').waitFor()
  await card.getByText('Skip', { exact: true }).click()
  await card.getByText('Select a format').waitFor()
  await card.getByLabel('Text', { exact: true }).press('Enter')
  await until(() => requests.length === 11 && agent.status === 'idle', 'only the selected answer wakes the agent')
  assert.equal(replies().length, 3)
  assert.equal(requests.at(-1).input.filter(i => i.role === 'user' && i.content[0].text === 'Select a format\nText').length, 1)
  assert.equal(pending().length, 0)
  assert.deepEqual(errors, [])
  log('Multi-tab settlement, skip without a synthetic reply and recommendation without a suffix verified')
} catch (error) {
  console.error(String(error.stack).replace(/token=[^\s]+/g, '[redacted]'), errors)
  console.error('Requests', requests.length, agent?.status, host?.ctx.typertGateway.getPendingRemoteEvents())
  console.error((await page?.locator('body').innerText())?.slice(-1050))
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
