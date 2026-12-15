import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { AGY_SWARM_MODELS_CATALOG } from './schemas.js'
import { resolveChildModelOptions, spawnAgyChildConversation } from './subagent-tools.js'
import { postBoard, swarmModel, swarmStatus } from './swarm-board.js'
import { notifySessionWakeup } from './session-state.js'
import swarmWire from './agy-swarm.json' with { type: 'json' }

function boardFor(state) {
  if (state.swarm) return state.swarm
  const dir = join(state.artifactDir, 'swarm')
  const boardPath = join(dir, 'board.jsonl')
  mkdirSync(dir, { recursive: true })
  if (!existsSync(boardPath)) writeFileSync(boardPath, '', 'utf8')
  return state.swarm = {
    owner: state, title: '', messages: [], seq: 0, boardPath, members: new Map(), reserved: new Set(),
  }
}

// manage_swarm.go:1870-1911 checks both the base and the generated names.
function validateName(name) {
  if (!name) throw new Error('name is required')
  if (name === 'all') throw new Error('"all" is the broadcast token: a worker named it would be woken by every post and could never be addressed alone')
  if (name === 'coordinator') throw new Error('"coordinator" is the root conversation\'s roster name and cannot be given to a worker')
  if (name.startsWith('coordinator-')) throw new Error('names starting with "coordinator-" are reserved for coordinators; name a worker after its job')
  const q = JSON.stringify(name)
  if (Buffer.byteLength(name) > 24) throw new Error(`name ${q} is longer than 24 characters; name a worker after its job`)
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(name)) {
    throw new Error(`name ${q} must be lowercase letters, digits, - or _, starting with a letter or digit, so that @${name} addresses it`)
  }
}

function validateModel(model) {
  if (model && !AGY_SWARM_MODELS_CATALOG.includes(model)) {
    throw new Error(`unknown model ${JSON.stringify(model)}: name one of ${AGY_SWARM_MODELS_CATALOG.join(', ')}`)
  }
}

function sep(text) {
  return /^(?: {0,3})(?:~{3,}|\x60{3,})/.test(text) ? '\n' : ' '
}

// One shared board entry. A sharded group sees the common brief plus
// precisely one assigned slice. Identical copies get the modulo rule.
export function addPlan(args, board) {
  const base = args.name ?? ''
  const brief = args.brief ?? ''
  const slices = args.tasks ?? []
  if (slices.length && args.n && args.n !== slices.length) {
    throw new Error(`n (${args.n}) must match len(tasks) (${slices.length}), or omit n`)
  }
  const count = slices.length || args.n || 1
  validateName(base)
  if (!slices.length && !brief.trim()) throw new Error('brief is required: a worker starts fresh and does nothing without one')
  const names = Array.from({ length: count }, (_, i) => count === 1 ? base : base + '-' + (i + 1))
  for (const name of names) {
    validateName(name)
    if (board?.members.has(name) || board?.reserved?.has(name)) throw new Error(`the swarm already has a member named "${name}"`)
  }
  const assignments = slices.map((text, i) => {
    if (!text.trim()) throw new Error(`tasks[${i}] is empty: every worker needs an assignment`)
    return 'Assigned slice:' + sep(text) + text + (brief ? '\n\n' + brief : '')
  })
  let message = count === 1 && slices.length ? assignments[0] : brief
  if (count > 1 && slices.length) {
    message += (brief ? '\n\n' : '') + 'Assigned slices:'
    for (let i = 0; i < count; i++) message += `\n- @${names[i]}:${sep(slices[i])}${slices[i]}`
  }
  validateModel(args.model)
  return {
    names,
    text: '@' + base + sep(message) + message,
    prompt(i, seq) {
      const rule = slices.length || count === 1 ? '' :
        ` You are @${names[i]} (copy ${i + 1} of ${count} in the @${base} group; when sharding a directory, list, or stream of @${base} posts without per-worker assignments, take items where 0-based index mod ${count} == ${i} unless directed otherwise).`
      return `You have just started.${rule} Your assignment (recorded on the board as #${seq} for @${names[i]}):\n\n${assignments[i] ?? brief}`
    },
  }
}

async function add(ctx, state, opts, args, createUserMessage) {
  const plan = addPlan(args, state.swarm)
  let seed
  if (args.fork) {
    const source = args.fork === 'coordinator' ? (state.swarm?.owner ?? state).agent.session
      : state.swarm?.members.get(args.fork)?.childRec.handle.agent.session
    if (!source) throw new Error(`cannot fork ${JSON.stringify(args.fork)}: no swarm member with that name`)
    const seedEvents = source.snapshotEvents()
    seed = { seedEvents, inheritedEventCount: source.seq,
      parentSource: { sessionId: source.id, endSeq: seedEvents.length } }
  }
  const model = args.model || swarmModel(state)
  const workspaceMode = args.workspace || 'inherit'
  if (args.model) {
    const target = resolveChildModelOptions(ctx, state.agent, model)
    await ctx.get('llm').resolveModelInfo(target.provider, target.model, state.agent.lifetimeSignal)
  }
  const board = boardFor(state)
  if (state.disposed || board.owner.disposed) throw new Error('parent session disposed')
  // A different worker may have claimed a name while we checked the
  // route. Reserve the complete group before publishing its only brief.
  for (const name of plan.names) {
    if (board.members.has(name) || board.reserved.has(name)) {
      throw new Error(`the swarm already has a member named "${name}"`)
    }
  }
  for (const name of plan.names) board.reserved.add(name)
  const ids = []
  let seq
  try {
    seq = postBoard(state, plan.text, createUserMessage, true)
    for (const [i, name] of plan.names.entries()) {
      const childRec = await spawnAgyChildConversation(ctx, state, opts.pluginConfig, {
        typeName: 'self', role: `Swarm worker ${name}`, initialPrompt: plan.prompt(i, seq),
        initialSenderId: state.conversationId,
        boardMember: { swarmName: name, swarm: board, briefSeq: seq },
        workspaceMode, modelTier: args.model || 'inherit', ...seed,
        syncToolsForAgent: opts.syncToolsForAgent,
      })
      // The coordinator owns every member. The worker which added a
      // helper manages it, but its own kill must not recurse into it.
      if (state.disposed || board.owner.disposed) {
        await childRec.killTree()
        throw new Error('parent session disposed')
      }
      board.owner.directSubagents.set(childRec.conversationId, childRec)
      board.members.set(name, { name, model, workspace: workspaceMode, childRec, manager: state, killed: false })
      ids.push(childRec.conversationId)
    }
  } catch (error) {
    // A later workspace or provider failure must not orphan earlier children.
    for (const name of plan.names.slice(0, ids.length)) {
      const entry = board.members.get(name)
      await entry.childRec.killTree()
      board.owner.directSubagents.delete(entry.childRec.conversationId)
      entry.killed = true
    }
    throw error
  } finally {
    for (const name of plan.names) board.reserved.delete(name)
  }
  let note = swarmWire.addedNote.replace('{seq}', String(seq))
  if (board.owner !== state) {
    note = `The brief is on the board as #${seq}, where every member of the swarm can read it. You added it, so its results are yours to integrate: a post that names @${state.swarmName} wakes you, so if the brief does not already say so, post to @${args.name} now telling it to report back to @${state.swarmName} by name (not @coordinator) when it is done, and swarm_wait for it. You may kill it or switch its model; killing you does not kill it, so kill it yourself once its work is done and integrated.`
  }
  return ids.length === 1 ? { status: 'added', name: plan.names[0], model, conversation_id: ids[0], note }
    : { status: 'added', names: plan.names, model, conversation_ids: ids, note }
}

function targets(state, name) {
  const board = state.swarm
  const exact = board?.members.get(name)
  if (exact) return [exact]
  const prefix = name + '-'
  const found = [...(board?.members.values() ?? [])].filter(m =>
    m.name.startsWith(prefix) && /^[1-9]\d*$/.test(m.name.slice(prefix.length)))
  if (!found.length) throw new Error(`no swarm member named ${JSON.stringify(name)}`)
  return found.sort((a, b) => Number(a.name.slice(prefix.length)) - Number(b.name.slice(prefix.length)))
}

function checkManager(state, member, action) {
  if (state !== state.swarm.owner && state !== member.manager) {
    throw new Error(`you may ${action} only the workers you added, not @${member.name}; ask @coordinator on the board`)
  }
}

async function kill(state, name) {
  if (state.swarm && name === 'coordinator') throw new Error('the coordinator is this conversation and cannot be killed')
  const matched = targets(state, name)
  for (const member of matched) checkManager(state, member, 'kill')
  for (const member of matched) {
    if (member.killed) continue
    member.killed = true
    await member.childRec.killTree()
    state.swarm.owner.directSubagents.delete(member.childRec.conversationId)
    notifySessionWakeup(state.swarm.owner)
  }
  return matched.length === 1 ? { status: 'killed', name: matched[0].name }
    : { status: 'killed', names: matched.map(m => m.name) }
}

async function switchModel(ctx, state, args, createUserMessage, syncTools) {
  const board = state.swarm
  const name = args.name || (board ? state.swarmName : '')
  const self = board && name === state.swarmName
  const member = board?.members.get(name)
  if (!self && !member) throw new Error(`no swarm member named ${JSON.stringify(name)}`)
  if (!self) checkManager(state, member, 'switch the model of')
  if (member?.killed) throw new Error(`"${name}" was killed and cannot be revived; add a new worker instead`)
  const model = args.model ?? ''
  if (!model) throw new Error(self ? 'model is required when switching your own model' : 'model is required')
  validateModel(model)
  const target = self ? state : member.childRec.childState
  const agent = target.agent
  const route = resolveChildModelOptions(ctx, agent, model)
  await ctx.get('llm').resolveModelInfo(route.provider, route.model, agent.lifetimeSignal)
  if (!self && agent.status !== 'idle') {
    throw new Error(`worker "${name}" is mid-turn; switch its model once status shows it waiting`)
  }
  if (target.disposed || member?.killed) throw new Error(`no swarm member named "${name}"`)
  const { provider, model: modelId, reasoningEffort } = route
  agent.model.select({ provider, model: modelId, ...(reasoningEffort ? { reasoningEffort } : {}) })
  if (member) member.model = model
  target.boardTools = true
  syncTools?.(agent)
  const changed = self ? 'You switched to' :
    (board.owner === state ? 'The coordinator' : '@' + state.swarmName) + ' switched you to'
  const instruction = target === board.owner ? 'Continue coordinating the swarm from where you left off.'
    : 'If your assignment is unfinished, carry on with it where you left off; otherwise call swarm_wait.'
  const envelopeText = `The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\n${changed} the model ${model}. ${instruction}\n</SYSTEM_MESSAGE>`
  target.transcript.appendStep({ source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: envelopeText })
  if (self) {
    target.pendingSystemMessages.push({ sender: 'system', priority: 'MESSAGE_PRIORITY_HIGH', envelopeText, agyModelSwitch: true })
  } else {
    target.boardWait = null
    agent.followup(createUserMessage({ content: [{ type: 'text', text: envelopeText }],
      source: { kind: 'agy-system-message', sender: 'system', agyModelSwitch: true } }))
  }
  return { status: 'switched', name, model }
}

export async function manageSwarm(ctx, state, args, options) {
  const { createUserMessage, syncToolsForAgent } = options
  switch (args.action) {
    case 'models': return { models: [...AGY_SWARM_MODELS_CATALOG] }
    case 'status': return state.swarm ? swarmStatus(state.swarm) : { status: 'no swarm yet; add a worker to start one' }
    case 'title': {
      const title = (args.title || '').trim()
      if (!title) throw new Error('title is required')
      if (state.swarm && state.swarm.owner !== state) {
        throw new Error(`failed to set the swarm title: only the coordinator may do this: "${state.swarmName}" is not the coordinator`)
      }
      boardFor(state).title = title
      return { status: 'titled', title }
    }
    case 'add': return add(ctx, state, options, args, createUserMessage)
    case 'model': return switchModel(ctx, state, args, createUserMessage, syncToolsForAgent)
    case 'kill': return kill(state, args.name ?? '')
    default: throw new Error(`unknown swarm action ${JSON.stringify(args.action)}`)
  }
}
