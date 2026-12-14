#!/usr/bin/env node
// A per-job Docker gateway for Chat Completions. Capture only the request
// body, usage and current tool metadata. No headers or model output text.
import { appendFileSync, mkdirSync } from 'node:fs'
import { createServer, request, Agent } from 'node:http'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'

const host = process.env.BRIDGE_LISTEN_HOST ?? '172.17.0.1'
const port = Number(process.env.BRIDGE_LISTEN_PORT ?? 4141)
const capture = process.env.BRIDGE_CAPTURE_DIR
if (capture) mkdirSync(capture, { recursive: true, mode: 0o700 })
const agent = new Agent({ keepAlive: true, maxSockets: Number(process.env.BRIDGE_MAX_SOCKETS ?? 6) })
let serial = 0

const server = createServer(async (req, res) => {
  const pathName = new URL(req.url, 'http://localhost').pathname
  const match = pathName.match(/^\/trial\/([\w.-]+)(\/v1\/(?:chat\/completions|responses))$/)
  if (req.method !== 'POST' || !match) {
    console.error('Unexpected evaluation route', req.method, pathName)
    return res.writeHead(404).end()
  }
  const [, trialId, path] = match
  const reqId = ++serial
  const ts = new Date().toISOString()
  const chunks = []
  try {
    for await (const chunk of req) chunks.push(chunk)
  } catch { return }
  const data = Buffer.concat(chunks)
  const toolCalls = new Map()
  let finishReason = null, usage = null, streamError = false, saved = false
  let done = false, closedAfterFinish = false
  const save = (status, error = false) => {
    if (saved || !capture) return
    saved = true
    const row = { trialId, reqId, ts, path, openAIRequest: JSON.parse(data.toString()),
      finishReason, done, closedAfterFinish, streamError: streamError || error, usage, toolCalls: [...toolCalls.values()],
      ...(status >= 400 ? { errorStatus: status } : {}) }
    appendFileSync(join(capture, 'bridge-captures.jsonl'), JSON.stringify(row) + '\n', { mode: 0o600 })
  }
  const upstream = request({
    agent, hostname: '127.0.0.1', port: 4141, path, method: 'POST',
    headers: { 'content-type': 'application/json', 'content-length': data.length,
      authorization: req.headers.authorization ?? '', accept: 'text/event-stream' },
  }, response => {
    res.writeHead(response.statusCode, response.headers)
    const utf8 = new StringDecoder('utf8')
    let pending = ''
    const consume = line => {
      if (!line.startsWith('data:')) return
      const text = line.slice(5).trim()
      if (text === '[DONE]') done = true
      if (!text || done) return
      try {
        const event = JSON.parse(text)
        usage = event.usage ?? event.response?.usage ?? usage
        if (event.error) streamError = true
        const choice = event.choices?.[0]
        finishReason = choice?.finish_reason ?? event.response?.status ?? finishReason
        for (const tc of choice?.delta?.tool_calls ?? []) {
          const index = tc.index ?? 0
          const current = toolCalls.get(index) ?? {}
          if (tc.id) current.id = tc.id
          if (tc.function?.name) current.name = tc.function.name
          toolCalls.set(index, current)
        }
      } catch { streamError = true }
    }
    response.on('data', chunk => {
      if (!capture) return
      const lines = (pending + utf8.write(chunk)).split('\n')
      pending = lines.pop()
      for (const line of lines) consume(line)
    })
    response.on('end', () => {
      consume(pending + utf8.end())
      save(response.statusCode)
    })
    response.on('error', () => {
      // pi-ai can close the downstream socket after a terminal SSE frame
      // but before the proxy receives the HTTP end event. Keep both facts.
      closedAfterFinish = Boolean(finishReason)
      save(response.statusCode, !closedAfterFinish)
      res.destroy()
    })
    response.pipe(res)
  })
  upstream.on('error', () => {
    save(502, true)
    if (!res.headersSent) res.writeHead(502)
    res.end()
  })
  res.on('close', () => {
    if (res.writableFinished) return
    if (finishReason) {
      closedAfterFinish = true
      save(res.statusCode)
    }
    upstream.destroy()
  })
  upstream.end(data)
})
server.listen(port, host)
