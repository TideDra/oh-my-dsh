// Optional online acceptance. Use the actual sibling adapter and the local
// evaluation service for catalog + inference. No access to a Web login.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { copyFileSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

export async function verifyLiveCopilot({ ctx, home, cwd, root, packages, page, send, shot }) {
  const modules = join(home, 'copilot-test')
  mkdirSync(modules)
  symlinkSync(resolve(packages, '..'), join(modules, 'node_modules'), 'dir')
  for (const file of ['adapter.js', 'catalog.js', 'pricing.js', 'auth.js', 'gemini-signatures.js', 'package.json']) {
    copyFileSync(resolve(root, '../dsh-copilot-live', file), join(modules, file))
  }
  const { CopilotLiveAdapter } = await import(join(modules, 'adapter.js'))
  const { parseCatalog, LIVE_PROVIDER } = await import(join(modules, 'catalog.js'))
  const key = process.env.AGY_LOCAL_TEST_KEY || 'sk-1234'
  const catalog = await fetch('http://127.0.0.1:4141/v1/models', { headers: { Authorization: 'Bearer ' + key } })
  assert.equal(catalog.status, 200)
  const calls = []
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return res.writeHead(404).end()
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    const item = { body: JSON.parse(body), completed: false }
    calls.push(item)
    const post = request({
      hostname: '127.0.0.1', port: 4141, method: 'POST', path: req.url,
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length,
        Authorization: 'Bearer ' + key, Accept: 'text/event-stream' },
    }, response => {
      item.status = response.statusCode
      res.writeHead(response.statusCode, response.headers)
      let pending = ''
      response.setEncoding('utf8')
      response.on('data', chunk => {
        const lines = (pending + chunk).split('\n')
        pending = lines.pop()
        for (const line of lines) {
          if (!line.startsWith('data: {')) continue
          const event = JSON.parse(line.slice(6))
          if (event.choices?.[0]?.finish_reason) item.completed = true
        }
      })
      response.on('error', () => res.destroy())
      response.pipe(res)
    })
    post.on('error', () => res.destroy())
    res.on('close', () => { if (!res.writableFinished) post.destroy() })
    post.end(body)
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  let agent
  try {
    const baseURL = 'http://127.0.0.1:' + server.address().port + '/v1'
    const snapshot = { ...parseCatalog(await catalog.json(), { baseURL }), baseURL }
    const model = 'gemini-4-hydrogen'
    assert.ok(snapshot.details.find(d => d.id === model)?.reasoning.efforts.includes('xhigh'))
    const auth = { injection: {
      credentials: { read: async () => ({ type: 'api_key', key }), list: async () => [] },
      authContext: { env: async () => undefined, fileExists: async () => false },
    } }
    const adapter = new CopilotLiveAdapter({
      config: { streamIdleTimeoutMs: 120000, apiVersion: '2026-06-01' }, auth,
      controller: { snapshot, refresh: async () => snapshot },
    })
    ctx.llm.registerAdapter([LIVE_PROVIDER], adapter)
    const { sessionId } = await ctx.sessionController.create({ cwd, agentPreset: 'agy' })
    agent = ctx.agents.get(sessionId)
    agent.model.select({ provider: LIVE_PROVIDER, model, reasoningEffort: 'xhigh' })
    const marker = randomBytes(5).toString('hex')
    const reply = randomBytes(5).toString('hex')
    const file = join(cwd, 'sample.txt')
    writeFileSync(file, marker + '\n')
    const lastText = () => agent.session.deriveMessages().findLast(m => m.role === 'assistant')
      ?.content.filter(b => b.type === 'text').map(b => b.text).join('') ?? ''
    const until = async (test, name) => {
      const end = Date.now() + 160000
      while (!test()) { assert.ok(Date.now() < end, name); await wait(100) }
    }
    await send('Live adapter acceptance. Reply with the word Ready only.', sessionId)
    await until(() => agent.status === 'idle', 'initial turn')
    assert.match(lastText(), /Ready/i)
    await page.getByText('Live adapter acceptance', { exact: false }).first().click()
    const toggle = page.locator('.agyMode_btn')
    await toggle.waitFor()
    await toggle.click()
    await page.locator('.agyMode_btn[aria-checked=true]:enabled').waitFor()
    await send('Use ask_question once. Ask "Which label?" with two options Red and Blue. Wait for my reply. Then repeat only the label I provide.', sessionId)
    const card = page.locator('[data-question-key]')
    await card.waitFor({ timeout: 120000 })
    await shot('live-question')
    await card.locator('textarea').fill(reply)
    await card.locator('textarea').press('Enter')
    await until(() => agent.status === 'idle', 'answered turn')
    assert.ok(lastText().includes(reply))
    assert.ok(calls.some(c => JSON.stringify(c.body.messages).includes('<PLAN>')))
    assert.ok(calls.some(c => c.body.messages.some(m => m.role === 'tool' && JSON.stringify(m.content).includes('A1: ' + reply))))
    await toggle.click()
    await page.locator('.agyMode_btn[aria-checked=false]:enabled').waitFor()
    await send('Delegate exactly one task using invoke_subagent with TypeName research. Have it use read_file to read ' +
      file + ' and report its contents via send_message. Do not read the file yourself. When its message arrives, repeat the file contents.', sessionId)
    await until(() => agent.status === 'idle' && lastText().includes(marker), 'delegated result')
    assert.ok(calls.some(c => c.body.messages[0].content.includes('<subagent_reminder>') &&
      c.body.tools.some(t => t.function.name === 'read_file')))
    assert.ok(calls.some(c => c.body.messages.some(m => m.role === 'user' &&
      JSON.stringify(m.content).includes('<SYSTEM_MESSAGE>') && JSON.stringify(m.content).includes(marker))))
    assert.ok(calls.some(c => c.body.messages.some(m => m.role === 'assistant' && m.tool_calls?.length &&
      typeof m.reasoning_opaque === 'string' && m.reasoning_opaque.length > 0)))
    const ids = new Set(calls.map(c => c.body.messages[0].content.match(/Conversation ID: (.*)/)?.[1]))
    assert.equal(ids.size, 2)
    assert.ok(!ids.has(undefined))
    assert.ok(calls.every(c => c.status === 200 && c.completed))
    console.log('Live adapter via localhost:4141, Plan/Auto, native questions and research delivery passed, requests', calls.length)
  } finally {
    if (agent?.status === 'running') agent.cancel({ kind: 'user' })
    server.closeAllConnections()
    await new Promise(r => server.close(r))
  }
}
