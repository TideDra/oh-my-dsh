import { randomUUID } from 'node:crypto'
import { MULTI_AGENT_CHILD_FORK_HANDOFF_TEXT } from './prompts.js'

// DSH seeds a child only up to the last completed turn. Codex forks the
// model-facing context through the spawn call, without running tools again.
const exchanges = new WeakMap()
const current = new WeakMap()
const reserved = new Map()
const snapshots = new WeakMap()
const recordType = 'plugin:codex-mode/fork-context'

export function captureForkInput(store, body) {
  if (!store.session || body.previous_response_id || !Array.isArray(body.input)) return
  const exchange = { input: body.input, cacheKey: body.prompt_cache_key, output: [], session: store.session }
  exchanges.set(store.calls, exchange)
  current.delete(store.session)
}

export function captureForkOutput(calls, event) {
  if (event?.type !== 'response.output_item.done' || !event.item) return
  const exchange = exchanges.get(calls)
  if (!exchange) return
  const { encrypted_function_args, ...item } = event.item
  exchange.output.push(prepareResponseItem(item))
  if (item.name === 'spawn_agent') current.set(exchange.session, exchange)
}

// Matches ModelClient::prepare_response_items_for_request and the protocol's
// conditional serialization of empty reasoning content.
export function prepareResponseItem(source) {
  const item = { ...source }
  if (item.id && !/^[^_]+_.+/u.test(item.id)) delete item.id
  if (item.type === 'reasoning') {
    if (item.content === undefined) item.content = null
    else if (Array.isArray(item.content) && !item.content.some(c => c.type === 'reasoning_text')) delete item.content
  }
  return item
}

export function reserveFork(parent, childId, callId) {
  const exchange = current.get(parent.session)
  if (!exchange) return
  const id = String(callId).split('|', 1)[0]
  const end = exchange.output.findIndex(item => item.name === 'spawn_agent' && item.call_id === id)
  if (end < 0) return
  // Native fork reloads previously serialized reasoning with the optional
  // content field set to null. Do not mutate the parent's retained request.
  const input = exchange.input.map(item => item.type === 'reasoning' && item.content === undefined
    ? { ...item, content: null } : item)
  input.push(...exchange.output.slice(0, end + 1))
  for (const item of exchange.output.slice(0, end + 1)) {
    if (item.type !== 'function_call' && item.type !== 'custom_tool_call') continue
    const custom = item.type === 'custom_tool_call'
    input.push({
      type: item.type + '_output', id: (custom ? 'ctco_' : 'fco_') + randomUUID(),
      call_id: item.call_id, output: 'aborted',
    })
  }
  reserved.set(String(childId), {
    childId: String(childId), input, ...(exchange.cacheKey ? { cacheKey: exchange.cacheKey } : {}),
  })
}

export function forgetReservation(childId) {
  reserved.delete(String(childId))
}

export function attachFork(session, appendPluginRecord) {
  const snapshot = reserved.get(String(session.id))
  if (!snapshot) return
  appendPluginRecord(session, recordType, snapshot)
  snapshots.set(session, snapshot)
  forgetReservation(session.id)
}

export function forkOf(session) {
  if (session?.header?.origin !== 'subagent') return null
  if (!snapshots.has(session)) {
    const record = session.snapshotEvents().findLast(e =>
      e.type === recordType && e.ignorable && e.data?.childId === session.id)
    snapshots.set(session, Array.isArray(record?.data?.input) ? record.data : null)
  }
  return snapshots.get(session)
}

function toolNames(input) {
  const tools = input.find(item => item.type === 'additional_tools')?.tools ?? []
  return new Set(tools.flatMap(group => (group.tools ?? []).map(tool => group.name + '.' + tool.name)))
}

export function applyFork(snapshot, body) {
  if (!snapshot || body.previous_response_id) return
  const input = body.input
  // Once a compaction has removed the original handoff, the checkpoint owns
  // this window. Never resurrect an old prefix after that boundary.
  const handoff = input.findLastIndex(item => item.role === 'user' &&
    item.content?.some?.(p => p.text?.includes(MULTI_AGENT_CHILD_FORK_HANDOFF_TEXT)))
  if (handoff < 0 || input[handoff + 1]?.type !== 'agent_message') return
  const context = input.slice(0, handoff)
  const section = tag => context.findLast(i =>
    i.role === 'developer' && i.content?.[0]?.text?.startsWith(tag))
  const role = section('<multi_agent_role>')
  const mode = section('<multi_agent_mode>')
  if (!role || !mode) return
  const available = toolNames(input)
  const removed = [...toolNames(snapshot.input)].filter(name => !available.has(name)).sort()
  const developer = text => ({ type: 'message', role: 'developer', content: [{ type: 'input_text', text }] })
  const updates = [developer(MULTI_AGENT_CHILD_FORK_HANDOFF_TEXT), role]
  // Child processes start with an empty command pool. Retire the parent's
  // snapshot even if the last command finished before the fork.
  if (snapshot.input.some(i => i.role === 'developer' &&
      i.content?.some(p => p.text?.startsWith('<command_sessions>')))) {
    updates.push(developer('<command_sessions>none</command_sessions>'))
  }
  if (removed.length) updates.push(developer(
    'The following tools are no longer available. Do not call them:\n- ' + removed.join('\n- ')))
  body.input = [...snapshot.input, ...updates, mode, ...input.slice(handoff + 1)]
  if (snapshot.cacheKey) body.prompt_cache_key = snapshot.cacheKey
}
