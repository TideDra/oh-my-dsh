import { createServer } from 'node:http'

/**
 * Start a mock OpenAI Responses SSE server that captures every incoming `/v1/responses` HTTP JSON payload
 * and returns a minimal valid SSE assistant response (or custom scripted tool call).
 */
export async function startMockResponsesServer(scriptedResponder) {
  const capturedRequests = []
  const server = createServer((req, res) => {
    let rawBody = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      rawBody += chunk
    })
    req.on('end', async () => {
      let body = null
      try {
        body = JSON.parse(rawBody)
      } catch {
        body = { rawBody }
      }
      capturedRequests.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body,
      })

      const responseIndex = capturedRequests.length
      const scripted = scriptedResponder
        ? await scriptedResponder(body, responseIndex - 1, res)
        : { kind: 'final_text', text: 'Done.' }

      if (res.destroyed || res.writableEnded) return
      if (scripted.kind === 'failure') {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { type: 'invalid_request_error', message: scripted.text } }))
        return
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      })

      const respId = `resp_mock_${responseIndex}`
      const sendEvent = (event, data) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      }

      sendEvent('response.created', {
        type: 'response.created',
        response: {
          id: respId,
          object: 'response',
          status: 'in_progress',
          model: body?.model ?? 'gpt-6.1-sol',
          output: [],
        },
      })

      if (scripted.kind === 'tool_calls') {
        const outputItems = []
        if (scripted.extra) {
          outputItems.push(scripted.extra)
          for (const type of ['response.output_item.added', 'response.output_item.done']) {
            sendEvent(type, { type, output_index: 0, item: scripted.extra })
          }
        }
        scripted.calls.forEach(c => {
          const idx = outputItems.length
          const itemId = `fc_mock_${capturedRequests.length}_${idx}`
          const callId = `call_mock_${capturedRequests.length}_${idx}`
          if (c.input !== undefined) {
            const item = { type: 'custom_tool_call', id: 'ctc_123', call_id: callId, name: 'exec',
              namespace: 'functions', status: 'completed', input: c.input }
            outputItems.push(item)
            const frame = (type, fields) => sendEvent(type, { type, output_index: idx, ...fields })
            frame('response.output_item.added', { item: { ...item, status: 'in_progress', input: '' } })
            frame('response.custom_tool_call_input.delta', { item_id: item.id, delta: item.input })
            frame('response.custom_tool_call_input.done', { item_id: item.id, input: item.input })
            frame('response.output_item.done', { item })
            return
          }
          const argsStr = JSON.stringify(c.args)
          const item = {
            id: itemId,
            type: 'function_call',
            status: 'completed',
            call_id: callId,
            name: c.name,
            ...(c.namespace && { namespace: c.namespace }),
            ...(c.encrypted !== undefined && { encrypted_function_args: c.encrypted ? ['message'] : [] }),
            arguments: argsStr,
          }
          outputItems.push(item)
          sendEvent('response.output_item.added', {
            type: 'response.output_item.added',
            output_index: idx,
            item: { ...item, status: 'in_progress', arguments: '' },
          })
          sendEvent('response.function_call_arguments.delta', {
            type: 'response.function_call_arguments.delta',
            item_id: itemId,
            output_index: idx,
            delta: argsStr,
          })
          sendEvent('response.function_call_arguments.done', {
            type: 'response.function_call_arguments.done',
            item_id: itemId,
            output_index: idx,
            arguments: argsStr,
          })
          sendEvent('response.output_item.done', {
            type: 'response.output_item.done',
            output_index: idx,
            item,
          })
        })
        sendEvent('response.completed', {
          type: 'response.completed',
          response: {
            id: respId,
            object: 'response',
            status: 'completed',
            model: body?.model ?? 'gpt-6.1-sol',
            output: outputItems,
            usage: {
              input_tokens: 100,
              input_tokens_details: { cached_tokens: 0 },
              output_tokens: 20,
              output_tokens_details: { reasoning_tokens: 0 },
              total_tokens: 120,
            },
          },
        })
      } else {
        const msgId = `msg_mock_${capturedRequests.length}`
        const text = scripted.text ?? 'Done.'
        const msgItem = {
          id: msgId,
          type: 'message',
          role: 'assistant',
          status: 'completed',
          phase: 'final_answer',
          content: [{ type: 'output_text', text, annotations: [] }],
        }
        sendEvent('response.output_item.added', {
          type: 'response.output_item.added',
          output_index: 0,
          item: { ...msgItem, status: 'in_progress', content: [] },
        })
        sendEvent('response.content_part.added', {
          type: 'response.content_part.added',
          item_id: msgId,
          output_index: 0,
          content_index: 0,
          part: { type: 'output_text', text: '', annotations: [] },
        })
        sendEvent('response.output_text.delta', {
          type: 'response.output_text.delta',
          item_id: msgId,
          output_index: 0,
          content_index: 0,
          delta: text,
        })
        sendEvent('response.output_text.done', {
          type: 'response.output_text.done',
          item_id: msgId,
          output_index: 0,
          content_index: 0,
          text,
        })
        sendEvent('response.output_item.done', {
          type: 'response.output_item.done',
          output_index: 0,
          item: msgItem,
        })
        sendEvent('response.completed', {
          type: 'response.completed',
          response: {
            id: respId,
            object: 'response',
            status: 'completed',
            model: body?.model ?? 'gpt-6.1-sol',
            output: [msgItem],
            usage: {
              input_tokens: 100,
              input_tokens_details: { cached_tokens: 0 },
              output_tokens: 10,
              output_tokens_details: { reasoning_tokens: 0 },
              total_tokens: 110,
            },
          },
        })
      }
      res.end()
    })
  })

  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    capturedRequests,
    close: () => new Promise((r) => server.close(r)),
  }
}
