// Run after build. Set DSH_DIR to the @deepseek-ai/dsh package directory,
// CHROMIUM_PATH to the browser and optionally PLAYWRIGHT_CORE_PATH to its index.mjs.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const { DSH_DIR, CHROMIUM_PATH, PLAYWRIGHT_CORE_PATH, CODEX_BUNDLE } = process.env
assert(DSH_DIR && CHROMIUM_PATH, 'Set DSH_DIR and CHROMIUM_PATH')
const { chromium } = await import(PLAYWRIGHT_CORE_PATH ? pathToFileURL(resolve(PLAYWRIGHT_CORE_PATH)) : 'playwright-core')
const dsh = resolve(DSH_DIR)
const codex = CODEX_BUNDLE && resolve(CODEX_BUNDLE)
const agentPreset = codex ? 'codex' : 'standard'
const bundle = fileURLToPath(new URL('../../', import.meta.url))
const home = mkdtempSync(join(tmpdir(), 'dsham-web-'))
const original = process.cwd()
const source = join(home, 'Move-Origin')
const target = join(home, 'Move-Target')
const requests = []
const errors = []
const model = 'test-model'
const provider = 'test-local'
const server = createServer(async (req, res) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  const turn = requests.push(raw)
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const event = {
    id: 'chatcmpl-' + turn, object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: { role: 'assistant', content: 'Received-' + turn }, finish_reason: 'stop' }],
  }
  res.end('data: ' + JSON.stringify(event) + '\n\ndata: [DONE]\n\n')
})

let host, browser, url
const log = console.log
try {
  // Keep user profiles, provider credentials and runtime caches outside this run.
  for (const key of Object.keys(process.env)) {
    if (!['PATH', 'USER', 'SYSTEMROOT', 'LANG'].includes(key)) delete process.env[key]
  }
  Object.assign(process.env, {
    HOME: home, TMPDIR: home, DSH_HOME: join(home, '.dsh'), DSH_PROFILE: 'web', DSH_RUNTIME_ROOT: dsh,
    DSH_TELEMETRY_DISABLED: '1', XDG_RUNTIME_DIR: home, OPENAI_API_KEY: 'mock',
    NPM_CONFIG_STORE_DIR: join(home, 'pnpm-store'),
  })
  mkdirSync(source)
  mkdirSync(target)
  process.chdir(source)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { runProfile } = await import(pathToFileURL(join(dsh, 'lib/profile-boot.js')))
  const { loadLayeredEnv } = await import(pathToFileURL(join(dsh, 'node_modules/@deepseek-ai/dsh-app-boot/lib/index.js')))
  const patch = join(home, 'local.patch.yml')
  writeFileSync(patch, JSON.stringify([
    { id: 'session-title-llm', disabled: true },
    { id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai', config: { providers: {
      [provider]: {
        displayName: 'Local', apiKeyEnv: 'OPENAI_API_KEY', api: 'openai-completions',
        baseURL: 'http://127.0.0.1:' + server.address().port + '/v1',
        models: [{ id: model, name: 'Test Model', contextWindow: 272000, maxTokens: 128000, input: ['text'] }],
      },
    } } },
    { id: 'agent-default-model', name: '@deepseek-ai/dsh-agent-default-model', config: { provider, model } },
  ]))
  // Capture the ephemeral Web login URL without printing it.
  console.log = line => { if (String(line).startsWith('dsh web: http')) url = line.slice(9).trim() }
  host = await runProfile({
    environment: loadLayeredEnv('dsh'), profile: 'web', patchFiles: [patch],
    args: ['--port', '0', '--no-open'],
  })
  const { ctx } = host
  assert.equal((await ctx.get('pluginManager').installBundle(bundle)).application, 'applied')
  if (codex) assert.equal((await ctx.get('pluginManager').installBundle(codex)).application, 'applied')
  assert(url, 'DSH Web URL missing')
  const a = await ctx.workspaceRegistry.create(source, 'Move-Origin')
  const b = await ctx.workspaceRegistry.create(target, 'Move-Target')
  const { sessionId } = await ctx.sessionController.create({ cwd: source, agentPreset })
  const removed = []
  ctx.on('api-session/removed', id => { if (id === sessionId) removed.push(id) })
  await a.attachSession(sessionId)
  ctx.agents.get(sessionId).model.select({ provider, model })
  ctx.sessionTitle.rename(ctx.agents.get(sessionId).session, 'Move-test-session')
  await ctx.sessionController.prompt({
    sessionId, mode: 'queue', requestId: randomUUID(), content: [{ type: 'text', text: 'Move-test-session' }],
  }, new AbortController().signal)
  await ctx.agents.get(sessionId).whenIdle()

  browser = await chromium.launch({ executablePath: CHROMIUM_PATH })
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1390, height: 900 } })
  context.setDefaultTimeout(10000)
  context.on('page', page => page.on('pageerror', error => errors.push(error.message)))
  const page = await context.newPage()
  await page.goto(url)
  await page.getByText('Continue', { exact: true }).click()
  await page.getByText('Move-Origin', { exact: true }).first().waitFor()
  const sessionRow = id => page.locator('[data-row-key="session:' + id + '"]')
  const row = sessionRow(sessionId)
  if (!await row.isVisible()) await page.getByText('Move-Origin', { exact: true }).first().click()
  await row.click()
  await page.getByText('Received-1', { exact: true }).waitFor()
  const other = await context.newPage()
  await other.goto(page.url())
  await other.getByText('Received-1', { exact: true }).waitFor()
  const tabs = [page, other]
  const starts = () => Promise.all(tabs.map(tab => tab.evaluate(() => performance.timeOrigin)))
  const initial = await starts()
  const editor = tab => tab.locator('[data-input-scroll] [data-placeholder]')

  async function checkWorkspace(id, workspace, views) {
    for (const tab of views) {
      await tab.locator('[data-session-panel-project]').getByText(workspace.title, { exact: true }).waitFor()
      assert(await editor(tab).isEditable())
    }
    const session = ctx.agents.get(id).session
    assert.equal(session.header.agentPreset, agentPreset)
    assert.equal(session.header.cwd, workspace.path)
    assert.equal(ctx.workingDirectory.get(session), workspace.path)
    const accounts = ctx.workspaceRegistry.list().filter(item => item.sessionIds.includes(id))
    assert.deepEqual(accounts.map(item => item.id), [workspace.id])
  }

  async function move(workspace, id = sessionId, views = tabs) {
    await sessionRow(id).click({ button: 'right' })
    await page.getByText('Move to workspace', { exact: true }).hover()
    await page.locator('[data-dsham-move-submenu]').getByText(workspace.title, { exact: true }).click()
    await checkWorkspace(id, workspace, views)
    assert.deepEqual(await starts(), initial, 'the move must not reload either page')
  }

  async function reply(tab, turn, workspace, id = sessionId, views = tabs) {
    await editor(tab).click()
    await tab.keyboard.insertText('Reply-' + turn)
    await editor(tab).press('Enter')
    for (const view of views) {
      await view.getByText('Received-' + turn, { exact: true }).waitFor()
      assert.equal(await view.getByText('Received-1', { exact: true }).count(), 1)
    }
    await ctx.agents.get(id).whenIdle()
    assert.equal(requests.length, turn)
    assert(requests.at(-1).includes('Reply-' + turn))
    assert.equal(requests.at(-1).match(/Move-(Origin|Target|New)/g)?.at(-1), workspace.title)
  }

  // No intervening turn to advance projection sequences between the first moves.
  await editor(other).click()
  await other.keyboard.insertText('Unsent draft')
  await move(b)
  await move(a)
  await move(b)
  assert.equal((await editor(other).innerText()).trim(), 'Unsent draft')
  await editor(other).fill('')
  await reply(page, 2, b)
  await move(a)
  await reply(other, 3, a)

  // The last inherited workspace-root/change points back to A. A sidebar
  // fork into B must also change the effective directory of the new agent.
  const parent = ctx.agents.get(sessionId).session
  const events = await parent.readEvents()
  const forkDialog = tab => tab.getByRole('dialog').filter({ hasText: 'Fork session to workspace' })
  async function fork(tab, throughTurn, workspace) {
    const previous = new Set(workspace.sessionIds)
    const dialog = forkDialog(tab)
    await dialog.getByRole('option', { name: workspace.title, selected: true }).waitFor()
    await dialog.getByRole('button', { name: 'Fork & open' }).click()
    await tab.getByText('Inherited history above', { exact: true }).waitFor()
    const added = workspace.sessionIds.filter(id => !previous.has(id))
    assert.equal(added.length, 1)
    const [id] = added
    assert.notEqual(id, sessionId)
    await checkWorkspace(id, workspace, [tab])
    const child = ctx.agents.get(id).session
    assert.equal(ctx.sessionTitle.get(child).title, 'Move-test-session (1)')
    const boundary = events.find(event => event.type === 'turn/end' && event.data.turn === throughTurn)
    assert.equal(child.inheritedEventCount, boundary.seq + 1)
    assert.deepEqual(await child.readEvents(0, child.inheritedEventCount), events.slice(0, boundary.seq + 1))
    await tab.getByText('Received-' + throughTurn, { exact: true }).waitFor()
    assert.equal(await tab.getByText('Received-' + (throughTurn + 1), { exact: true }).count(), 0)
    return id
  }

  await row.click({ button: 'right' })
  await page.getByText('Fork to workspace…', { exact: true }).click()
  await forkDialog(page).getByRole('option', { name: b.title }).click()
  const latest = await fork(page, 3, b)
  await reply(page, 4, b, latest, [page])
  await move(a, latest, [page])
  await reply(page, 5, a, latest, [page])
  await checkWorkspace(sessionId, a, [other])
  assert.deepEqual(await parent.readEvents(), events)
  assert.equal(await other.getByText('Received-4', { exact: true }).count(), 0)

  await other.getByRole('button', { name: 'Branch to workspace', exact: true }).first().click()
  await forkDialog(other).getByText(/\(Turn 1\)/).waitFor()
  // A native OS picker cannot be driven by Chromium. Cover the in-app
  // directory browser when DSH selects that backend (including Linux CI).
  let destination = b
  if (await other.evaluate(() => window.__DSH_DIRECTORY_PICKER_BACKEND__?.kind === 'browse')) {
    const folder = join(home, 'Move-New')
    mkdirSync(folder)
    await forkDialog(other).getByRole('button', { name: 'Choose another folder…' }).click()
    const picker = other.getByRole('dialog').filter({ hasText: 'Select Workspace Directory' })
    await picker.getByRole('button', { name: 'Move-New', exact: true }).click()
    await picker.getByRole('button', { name: 'Open', exact: true }).click()
    await forkDialog(other).getByRole('option', { name: /Move-New/ }).waitFor()
    destination = ctx.workspaceRegistry.list().find(item => item.path === folder)
    assert(destination, 'the chosen folder should be registered as a workspace')
  }
  const earlier = await fork(other, 1, destination)
  assert.notEqual(earlier, latest)
  await reply(other, 6, destination, earlier, [other])
  assert(!requests.at(-1).includes('Reply-2'), 'historical fork leaked a later turn')
  await other.reload()
  await other.getByText('Received-6', { exact: true }).waitFor()
  await other.getByText('Received-1', { exact: true }).waitFor()
  assert.equal(await other.getByText('Received-2', { exact: true }).count(), 0)
  assert(await editor(other).isEditable())

  await row.click()
  await page.getByText('Received-5', { exact: true }).waitFor({ state: 'detached' })
  await page.getByText('Received-3', { exact: true }).waitFor()
  await reply(page, 7, a, sessionId, [page])
  assert.deepEqual(removed, [])
  await page.reload()
  await page.getByText('Received-7', { exact: true }).waitFor()
  assert(await editor(page).isEditable())
  await ctx.workspaceRegistry.deleteSession(sessionId)
  assert(removed.length > 0, 'deleting a test session must still notify clients')
  await row.waitFor({ state: 'detached' })
  assert.deepEqual(errors, [])
  log('PASS (' + agentPreset + ') moves, draft, sidebar and turn forks, replies, reload and deletion')
} catch (error) {
  console.error(String(error.stack).replaceAll(url ?? 'unused', '[login URL]').replace(/token=[^\s]+/g, '[redacted]'))
  process.exitCode = 1
} finally {
  console.log = log
  await browser?.close()
  await host?.ctx.fiber.dispose()
  server.close()
  process.chdir(original)
  rmSync(home, { recursive: true, force: true })
}
