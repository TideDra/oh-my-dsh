import { spawn } from 'node:child_process'
import { createServer } from 'node:http'

/**
 * Start a mock OpenAI `/v1/chat/completions` SSE server that records every inbound JSON wire request
 * and streams deterministic `reasoning_text` + `reasoning_opaque` + `tool_calls` / `content`.
 */
export async function startScriptedOpenAIServer(responderFn) {
  const captured = []
  const server = createServer((req, res) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (c) => {
      raw += c
    })
    req.on('end', async () => {
      if (req.method !== 'POST' || !req.url?.includes('/chat/completions')) {
        res.writeHead(404)
        res.end('not found')
        return
      }
      const parsed = JSON.parse(raw)
      captured.push({
        headers: { ...req.headers },
        body: parsed,
      })

      const plan = await responderFn(parsed, captured.length - 1)
      if (plan.httpError) {
        res.writeHead(plan.httpError, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'Expected scripted request failure', type: 'invalid_request_error' } }))
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })

      if (plan.emptyStreamDrop) {
        // Simulate Copilot / Gemini safety gate returning `choices: []` with 0 tokens and closing stream without finish_reason!
        res.write(
          `data: ${JSON.stringify({
            id: `chatcmpl-empty-${captured.length}`,
            object: 'chat.completion.chunk',
            choices: [],
            usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
          })}\n\ndata: [DONE]\n\n`,
        )
        res.end()
        return
      }

      const opaqueFull = typeof plan.reasoningOpaque === 'string' ? plan.reasoningOpaque : ''
      const opaqueMid = Math.floor(opaqueFull.length / 2)
      const opaqueHalf1 = opaqueFull.slice(0, opaqueMid)
      const opaqueHalf2 = opaqueFull.slice(opaqueMid)

      if (plan.reasoningText) {
        res.write(
          `data: ${JSON.stringify({
            id: `chatcmpl-wire-${captured.length}`,
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  reasoning_text: plan.reasoningText,
                  ...(opaqueHalf1 ? { reasoning_opaque: opaqueHalf1 } : {}),
                },
                finish_reason: null,
              },
            ],
          })}\n\n`,
        )
      }

      if (Array.isArray(plan.toolCalls) && plan.toolCalls.length > 0) {
        const tcDeltas = plan.toolCalls.map((tc, idx) => ({
          index: idx,
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.args),
          },
        }))
        res.write(
          `data: ${JSON.stringify({
            id: `chatcmpl-wire-${captured.length}`,
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: tcDeltas,
                  ...((plan.reasoningText ? opaqueHalf2 : opaqueFull)
                    ? { reasoning_opaque: plan.reasoningText ? opaqueHalf2 : opaqueFull }
                    : {}),
                },
                finish_reason: plan.finishReason ?? 'tool_calls',
                finish_reason_message: plan.detail,
              },
            ],
            usage: plan.usage ?? {
              prompt_tokens: 1200,
              completion_tokens: 80,
              total_tokens: 1280,
              prompt_tokens_details: { cached_tokens: 900 },
              completion_tokens_details: { reasoning_tokens: 30 },
            },
          })}\n\ndata: [DONE]\n\n`,
        )
      } else {
        res.write(
          `data: ${JSON.stringify({
            id: `chatcmpl-wire-${captured.length}`,
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: {
                  content: plan.content ?? 'OK',
                  ...((plan.reasoningText ? opaqueHalf2 : opaqueFull)
                    ? { reasoning_opaque: plan.reasoningText ? opaqueHalf2 : opaqueFull }
                    : {}),
                },
                finish_reason: plan.finishReason ?? 'stop',
                finish_reason_message: plan.detail,
              },
            ],
            usage: plan.usage ?? {
              prompt_tokens: 1400,
              completion_tokens: 40,
              total_tokens: 1440,
              prompt_tokens_details: { cached_tokens: 1100 },
              completion_tokens_details: { reasoning_tokens: 15 },
            },
          })}\n\ndata: [DONE]\n\n`,
        )
      }
      res.end()
    })
  })

  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return {
    server,
    port: server.address().port,
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    captured,
    close: () => new Promise((r) => server.close(r)),
  }
}

export function runProcess(cmd, args, { cwd, env, timeoutMs = 120_000 }) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(cmd, args, {
      cwd,
      env,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
      rejectPromise(new Error(`${cmd} timed out after ${timeoutMs}ms.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`))
    }, timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (c) => {
      stdout += c
    })
    child.stderr.on('data', (c) => {
      stderr += c
    })
    child.on('error', (err) => {
      clearTimeout(timer)
      rejectPromise(err)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolvePromise({ code, stdout, stderr })
    })
  })
}
