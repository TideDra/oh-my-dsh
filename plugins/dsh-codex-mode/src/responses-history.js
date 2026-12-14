// Preserve Responses fields that the DSH tool-call abstraction cannot represent.
// Scope captures to one stream and persist only metadata next to pi-ai replay state.
import { captureForkOutput } from './fork-history.js'
import { createHash } from 'node:crypto'

const messageTools = new Set(['spawn_agent', 'send_message', 'followup_task'])
const messageCalls = new Map()
export function clearSessionCalls(sessionId) {
  messageCalls.delete(String(sessionId))
}
const fingerprint = value => createHash('sha256').update(value).digest('hex')

export function rememberResponseEvent(event, calls, sessionId) {
  captureForkOutput(calls, event)
  const item = event?.item
  if (!item?.call_id || !['function_call', 'custom_tool_call'].includes(item.type)) return
  const meta = calls.get(item.call_id) ?? { call_id: item.call_id }
  if (item.name) meta.name = item.name
  for (const key of ['id', 'namespace', 'encrypted_function_args', 'encrypted_content',
    'internal_chat_message_metadata_passthrough']) {
    if (item[key] != null) meta[key] = item[key]
  }
  calls.set(item.call_id, meta)
  if (sessionId && messageTools.has(meta.name)) {
    let recent = messageCalls.get(sessionId)
    if (!recent) messageCalls.set(sessionId, recent = new Map())
    recent.set(meta.call_id, meta)
    if (recent.size > 256) recent.delete(recent.keys().next().value)
  }
}

export function captureCalls(response, calls, sessionId) {
  if (!response.body || !response.headers?.get?.('content-type')?.includes('text/event-stream')) return response
  const decoder = new TextDecoder()
  let pending = ''
  function record(frame) {
    const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trimStart()).join('\n')
    if (!data || data === '[DONE]') return
    let event
    try { event = JSON.parse(data) } catch { return }
    rememberResponseEvent(event, calls, sessionId)
  }
  const body = response.body.pipeThrough(new TransformStream({
    transform(bytes, controller) {
      pending += decoder.decode(bytes, { stream: true })
      const frames = pending.split(/\r?\n\r?\n/)
      pending = frames.pop()
      for (const frame of frames) record(frame)
      controller.enqueue(bytes)
    },
    flush() { record(pending + decoder.decode()) },
  }))
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers })
}

// Codex 0.177.4 ToolCall::direct_source: an explicit empty vector
// signals plaintext. A missing field on direct collaboration calls means
// encrypted. A nested CodeMode call has the enclosing exec's ID instead.
export function messagePayload(exec, message) {
  const session = exec.agent?.session
  const sessionId = String(session?.id ?? exec.agent?.id)
  const callId = String(exec.callId).split('|', 1)[0]
  let meta = messageCalls.get(sessionId)?.get(callId)
  if (!meta && session?.snapshotEvents) {
    // Calls resumed after a reload still have the original Responses fields.
    const last = session.snapshotEvents().findLast(ev => ev.type === 'assistant/message')
    meta = last?.data?.message?.source?.replayState?.codexCalls?.find(call => call.call_id === callId)
  }
  if (!messageTools.has(meta?.name)) return message
  // Some Copilot responses omit BOTH namespace and encrypted_function_args.
  // The call ID is already bound to the actual collaboration tool by DSH.
  const encrypted = meta.encrypted_function_args
  if (Array.isArray(encrypted) && encrypted.length === 0) return message
  // This tag survives DSH queueing, fork, persistence and cold resume.
  return '<codex-encrypted-message>' + message + '</codex-encrypted-message>'
}

const mail = /Message Type: (NEW_TASK|MESSAGE|FINAL_ANSWER)\nTask name: (\/root(?:\/[a-z0-9_-]+)*)\nSender: (\/root(?:\/[a-z0-9_-]+)*)\nPayload:\n<codex-encrypted-message>([\s\S]+?)<\/codex-encrypted-message>/gu

export function restoreMail(text, trusted) {
  if (!trusted?.size) return null
  if (!text.includes('<codex-encrypted-message>')) {
    // DSH prepends a relay label to the initial task and resumed messages.
    // Only convert envelopes whose originating block is in the session's agent mail.
    text = text.replace(/^Agent [^\n]+ sent a message: *\n*/u, '')
    if (!trusted.has(text)) return null
    const header = /^Message Type: (?:NEW_TASK|MESSAGE|FINAL_ANSWER)\nTask name: (\/root[^\n]*)\nSender: (\/root[^\n]*)\nPayload:\n/u.exec(text)
    if (!header) return null
    return [{ type: 'agent_message', id: trusted.get(text), author: header[2], recipient: header[1],
      content: [{ type: 'input_text', text }] }]
  }
  const items = []
  let offset = 0
  const append = str => {
    if (str.trim() && !/^Agent [^\n]+ sent a message:\s*$/u.test(str)) items.push({ type: 'message', role: 'user', content: [{ type: 'input_text', text: str }] })
  }
  for (const match of text.matchAll(mail)) {
    const [full, type, recipient, author, encrypted_content] = match
    if (!trusted.has(full)) continue
    append(text.slice(offset, match.index))
    items.push({ type: 'agent_message', id: trusted.get(full), author, recipient, content: [
      { type: 'input_text', text: 'Message Type: ' + type + '\nTask name: ' + recipient + '\nSender: ' + author + '\nPayload:\n' },
      { type: 'encrypted_content', encrypted_content },
    ] })
    offset = match.index + full.length
  }
  if (!items.length) return null
  append(text.slice(offset))
  return items
}

// DSH's checkpoint retains a reference to the exact replaced occurrences.
// Reconstruct the Codex text-only user budget on the request copy, leaving the
// host surface, attachment references, and original event ordering intact.
function checkpointInputs(messages, session) {
  const checkpoints = messages.filter(m => m.source?.kind === 'compact-checkpoint')
  const result = new Map()
  if (!checkpoints.length || !session?.snapshotEvents) return result
  const events = session.snapshotEvents()
  const bySeq = new Map(events.map(e => [e.seq, e]))
  const summaries = new Map(events.filter(e => e.type === 'compaction/summary')
    .map(e => [e.data.compactionId, e.data]))
  const seen = new Set(messages.map(m => m.id).filter(Boolean))
  let remaining = 20_000
  for (const checkpoint of checkpoints.reverse()) {
    const root = summaries.get(checkpoint.source.compactionId)
    if (!root?.summary?.length) continue
    const stack = [...root.shadowedSeqs]
    const visited = new Set()
    const retained = []
    while (stack.length && remaining > 0) {
      const seq = stack.pop()
      if (visited.has(seq)) continue
      visited.add(seq)
      const event = bySeq.get(seq)
      if (event?.type !== 'user/message') continue
      const message = event.data
      if (message.source?.kind === 'compact-checkpoint') {
        const previous = summaries.get(message.source.compactionId)
        if (previous) stack.push(...previous.shadowedSeqs)
        continue
      }
      if (message.source?.kind !== 'user' || seen.has(message.id)) continue
      seen.add(message.id)
      const text = message.content.filter(b => b.type === 'text').map(b => b.text).join('\n')
      if (!text) continue
      const bytes = Buffer.from(text)
      let end = Math.min(bytes.length, remaining * 4)
      while (end && (bytes[end] & 0xc0) === 0x80) end--
      retained.push(bytes.toString('utf8', 0, end))
      remaining = Math.max(0, remaining - Math.ceil(bytes.length / 4))
    }
    const texts = checkpoint.content.filter(b => b.type === 'text').map(b => b.text)
    const replacement = [...retained.reverse(), root.summary.map(b => b.text).join('\n')]
    for (const sep of ['', '\n', '\n\n']) result.set(texts.join(sep), replacement)
  }
  return result
}

export function historyOf(messages = [], session) {
  const calls = new Map()
  const outputs = new Map()
  const textIds = new Map()
  const envelopes = new Map()
  const worldState = new Map()
  for (const message of messages) {
    if (message.role === 'assistant') {
      const replay = message.source?.replayState
      for (const [index, block] of (message.content ?? []).entries()) {
        const signature = replay?.blocks?.[index]?.textSignature
        if (block.type === 'text' && typeof signature === 'string') {
          let originalId = signature
          if (signature.startsWith('{')) {
            try { originalId = JSON.parse(signature).id } catch { continue }
          }
          if (originalId) textIds.set(block.text, originalId)
        }
        if (block.type !== 'tool-call') continue
        const [call_id, id] = String(block.id).split('|')
        const namespace = replay?.blocks?.[index]?.namespace
        calls.set(call_id, { call_id, name: block.name,
          ...(id && /^(fc|ctc)_/.test(id) ? { id } : {}),
          ...(namespace ? { namespace } : {}) })
      }
      for (const meta of replay?.codexCalls ?? []) {
        calls.set(meta.call_id, { ...calls.get(meta.call_id), ...meta })
      }
    } else if (message.role === 'tool' && Array.isArray(message.content)) {
      outputs.set(String(message.toolCallId).split('|')[0], message.content)
    } else if (['codex-time-reminder', 'codex-command-sessions'].includes(message.source?.kind)) {
      const text = message.content[0].text
      worldState.set(text, [text])
    } else if (message.role === 'user' && message.source?.kind === 'codex-world-state') {
      const text = message.content[0]?.text
      if (typeof text !== 'string') continue
      let offset = 0
      const parts = message.source.parts?.map(length => {
        const part = text.slice(offset, offset + length)
        offset += length + 1
        return part
      })
      worldState.set(text, parts)
    } else if (message.role === 'user' && ['agent-message', 'codex-collab-message', 'codex-collab-followup',
      'codex-collab-final-answer', 'codex-subagent-mail'].includes(message.source?.kind)) {
      for (const block of message.content ?? []) {
        if (block.type !== 'text') continue
        const digest = fingerprint(String(message.id) + ':' + block.text)
        const id = 'amsg_' + [digest.slice(0, 8), digest.slice(8, 12), digest.slice(12, 16),
          digest.slice(16, 20), digest.slice(20, 32)].join('-')
        if (block.text.startsWith('Message Type: ')) envelopes.set(block.text, id)
        for (const match of block.text.matchAll(mail)) envelopes.set(match[0], id)
      }
    }
  }
  return { calls, outputs, textIds, envelopes, worldState, checkpoints: checkpointInputs(messages, session) }
}
