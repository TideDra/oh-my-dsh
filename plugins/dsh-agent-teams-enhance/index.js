import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { importDshPackage, overrideMethod } from './src/dsh-deps.js'

const [{ default: z }] = await Promise.all([
  importDshPackage('@deepseek-ai/schemastery'),
])

export const name = 'agent-teams-enhance'
export const inject = ['agents', 'tools', 'subagents', 'systemPrompt']

export const Config = z.object({
  stateDir: z.string().default('.agent-teams'),
})

const MEMBER_LABEL_PREFIX = 'agent-teams:'
const PRESETS_FILENAME = 'member-presets.json'

const MEMBER_TOOL_NAMES = [
  'agent_teams_claim_task',
  'agent_teams_update_task',
  'agent_teams_send_message',
  'agent_teams_status',
]

const CAPTAIN_TOOL_NAMES = [
  'agent_teams_create',
  'agent_teams_approve',
  'agent_teams_edit_plan',
  'agent_teams_add_member',
  'agent_teams_remove_member',
  'agent_teams_create_task',
  'agent_teams_reassign_task',
  'agent_teams_amend_task',
  'agent_teams_resume',
  'agent_teams_delete',
]

const FALLBACK_TEAM_MEMBER_PROMPT =
  'You are an AgentTeams member. Follow your assigned member persona and task contract. Use agent_teams_claim_task, agent_teams_update_task, agent_teams_send_message and agent_teams_status for your own work. Include the current attempt_id in updates; report completion or failure to the captain. Do not create, approve, edit or resume a team. If your durable membership is unavailable, report that to the parent instead of creating a replacement.'

const CAPTAIN_PRESET_TIP =
  'Member preset override: you may optionally pass `agentPreset` (e.g. "codex", "agy", "standard") on `agent_teams_create` (`plan.members[].agentPreset`) or `agent_teams_add_member` (`agentPreset`); omit it to inherit your current preset.'

const AGENT_PRESET_PARAM_DESC =
  'Optional agent preset id for this member (e.g. "codex", "agy", "standard"). Omit to inherit the captain\'s current preset.'

function workspaceOf(agent) {
  return agent?.session?.header?.cwd ?? process.cwd()
}

function stateRootOf(cwd, stateDir) {
  return join(cwd, stateDir)
}

function presetsFilePath(cwd, stateDir, teamId) {
  return join(stateRootOf(cwd, stateDir), teamId, PRESETS_FILENAME)
}

function readTeamPresetsFile(cwd, stateDir, teamId) {
  const filePath = presetsFilePath(cwd, stateDir, teamId)
  try {
    if (!existsSync(filePath)) return {}
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function writeTeamPresetsFile(cwd, stateDir, teamId, map) {
  const teamDir = join(stateRootOf(cwd, stateDir), teamId)
  mkdirSync(teamDir, { recursive: true })
  writeFileSync(join(teamDir, PRESETS_FILENAME), JSON.stringify(map, null, 2) + '\n', 'utf8')
}

function parseMemberLabel(label) {
  if (typeof label !== 'string' || !label.startsWith(MEMBER_LABEL_PREFIX)) return undefined
  const rest = label.slice(MEMBER_LABEL_PREFIX.length)
  const sep = rest.indexOf(':')
  if (sep <= 0 || sep >= rest.length - 1) return undefined
  return {
    teamId: rest.slice(0, sep),
    memberName: rest.slice(sep + 1),
  }
}

function readTeamJsonSync(teamFilePath) {
  try {
    if (!existsSync(teamFilePath)) return undefined
    return JSON.parse(readFileSync(teamFilePath, 'utf8'))
  } catch {
    return undefined
  }
}

function findActiveTeamForCaptainSync(cwd, stateDir, captain) {
  const root = stateRootOf(cwd, stateDir)
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return undefined
  }
  const captainId = captain?.id
  const parentId = captain?.session?.header?.parentSession
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === 'archive') continue
    const team = readTeamJsonSync(join(root, entry.name, 'team.json'))
    if (!team) continue
    if (team.captainSessionId === captainId || (parentId && team.captainSessionId === parentId)) {
      return team
    }
  }
  return undefined
}

function isPersistedTeamMemberSync(cwd, stateDir, agentId) {
  const root = stateRootOf(cwd, stateDir)
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return false
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === 'archive') continue
    const team = readTeamJsonSync(join(root, entry.name, 'team.json'))
    if (!team || !Array.isArray(team.members)) continue
    if (team.members.some((m) => m && m.id === agentId)) {
      return true
    }
  }
  return false
}

async function validatePresetId(ctx, presetId) {
  const trimmed = typeof presetId === 'string' ? presetId.trim() : ''
  if (!trimmed) return undefined
  const presetsSvc = ctx.get('agentPresets')
  if (!presetsSvc || typeof presetsSvc.resolve !== 'function') return trimmed
  let resolved
  try {
    resolved = await presetsSvc.resolve(trimmed)
  } catch (err) {
    throw new Error(`Unknown agentPreset "${trimmed}": ${err instanceof Error ? err.message : String(err)}`)
  }
  if (resolved?.broken) {
    throw new Error(`agentPreset "${trimmed}" is broken: ${resolved.broken}`)
  }
  return trimmed
}

function cloneJson(value) {
  if (value === undefined) return undefined
  return JSON.parse(JSON.stringify(value))
}

function addSchemaProperty(schemaObj, propName, propSchema) {
  if (!schemaObj || typeof schemaObj !== 'object') return schemaObj
  if (schemaObj.type === 'object' || schemaObj.properties) {
    return {
      ...schemaObj,
      properties: {
        ...(schemaObj.properties ?? {}),
        [propName]: propSchema,
      },
    }
  }
  return {
    ...schemaObj,
    [propName]: propSchema,
  }
}

function patchCreateParameters(parameters) {
  const next = cloneJson(parameters) ?? {}
  if (next.properties?.plan?.properties?.members?.items) {
    next.properties.plan.properties.members.items = addSchemaProperty(
      next.properties.plan.properties.members.items,
      'agentPreset',
      { type: 'string', description: AGENT_PRESET_PARAM_DESC },
    )
  } else if (next.plan?.properties?.members?.items) {
    next.plan.properties.members.items = addSchemaProperty(
      next.plan.properties.members.items,
      'agentPreset',
      { type: 'string', description: AGENT_PRESET_PARAM_DESC },
    )
  }
  return next
}

function patchAddMemberParameters(parameters) {
  const next = cloneJson(parameters) ?? {}
  return addSchemaProperty(next, 'agentPreset', {
    type: 'string',
    description: AGENT_PRESET_PARAM_DESC,
  })
}

function patchEditPlanParameters(parameters) {
  const next = cloneJson(parameters) ?? {}
  if (next.properties?.operations?.items) {
    next.properties.operations.items = addSchemaProperty(
      next.properties.operations.items,
      'agentPreset',
      {
        type: 'string',
        description:
          'Optional agent preset id for update_member (empty string clears it back to inheriting the captain\'s preset).',
      },
    )
  } else if (next.operations?.items) {
    next.operations.items = addSchemaProperty(next.operations.items, 'agentPreset', {
      type: 'string',
      description:
        'Optional agent preset id for update_member (empty string clears it back to inheriting the captain\'s preset).',
    })
  }
  return next
}

function buildShadowDefinition(origDef, patchedParameters, executeFn) {
  const def = {
    name: origDef.name,
    description: origDef.description,
    parameters: patchedParameters,
    output: origDef.output,
    execute: executeFn,
  }
  if (origDef.deferLoading !== undefined) def.deferLoading = origDef.deferLoading
  if (origDef.timeoutMs !== undefined) def.timeoutMs = origDef.timeoutMs
  if (origDef.environment !== undefined) def.environment = origDef.environment
  if (typeof origDef.isConcurrencySafe === 'function') def.isConcurrencySafe = origDef.isConcurrencySafe
  if (typeof origDef.presentCall === 'function') def.presentCall = origDef.presentCall
  if (typeof origDef.presentResult === 'function') def.presentResult = origDef.presentResult
  if (typeof origDef.projectContent === 'function') def.projectContent = origDef.projectContent
  if (typeof origDef.finalizeContent === 'function') def.finalizeContent = origDef.finalizeContent
  return def
}

const PROMPT_VARIABLE_NAME_RE = /^[a-z][a-z0-9_]*$/
const PROMPT_GROUP_AT_RE = /^\{\{([^{}]*)\}\}/

function interpolateSectionText(section, variables = {}) {
  const text = String(section?.text ?? '')
  if (section?.interpolate === false) return text
  let result = ''
  let last = 0
  for (let open = text.indexOf('{{'); open >= 0; open = text.indexOf('{{', last)) {
    const group = PROMPT_GROUP_AT_RE.exec(text.slice(open))
    if (group === null) {
      if (text.indexOf('}}', open + 2) >= 0) {
        throw new Error(
          `malformed prompt variable reference at "${text.slice(open, open + 16)}…" in section "${section?.name ?? ''}" (references are complete simple {{name}} groups)`,
        )
      }
      result += text.slice(last, open + 2)
      last = open + 2
      continue
    }
    const varName = group[0].slice(2, -2)
    if (!PROMPT_VARIABLE_NAME_RE.test(varName)) {
      throw new Error(
        `malformed prompt variable reference "{{${varName}}}" in section "${section?.name ?? ''}" (variable names match ${String(PROMPT_VARIABLE_NAME_RE)})`,
      )
    }
    if (!Object.hasOwn(variables, varName)) {
      const known = Object.keys(variables)
      throw new Error(
        `unknown prompt variable "{{${varName}}}" in section "${section?.name ?? ''}"; registered variables: ${known.length > 0 ? known.join(', ') : '(none)'}`,
      )
    }
    const value = variables[varName]
    if (value === undefined) {
      throw new Error(
        `prompt variable "{{${varName}}}" has no value for this assembly (section "${section?.name ?? ''}")`,
      )
    }
    result += text.slice(last, open) + value
    last = open + group[0].length
  }
  return result + text.slice(last)
}

function renderSectionsForSystemUpdates(sections, variables = {}) {
  const rendered = sections.map((section) => {
    const text = interpolateSectionText(section, variables)
    if (section.retire) {
      return {
        kind: 'retired',
        name: section.name,
        order: section.order,
        notice: text.trim(),
        complete: section.complete === true,
      }
    }
    return {
      kind: 'active',
      name: section.name,
      order: section.order,
      text: text.trim(),
      replacement: section.replacement?.trim(),
      complete: section.complete === true,
    }
  })
  const names = new Set()
  for (const section of rendered) {
    if (!section.name) throw new Error('assembled prompt section name must be nonempty')
    if (names.has(section.name)) throw new Error(`duplicate assembled prompt section "${section.name}"`)
    names.add(section.name)
  }
  return rendered
}

function rebuildAssemblyWithSections(systemPrompt, assembleCtx, res, nextSections) {
  const nextRes = {
    ...res,
    sections: nextSections,
  }
  const session = assembleCtx?.session
  if (session === undefined || typeof systemPrompt?.systemUpdates !== 'function') {
    return nextRes
  }
  const renderedSections = renderSectionsForSystemUpdates(nextSections, nextRes.variables ?? {})
  return {
    ...nextRes,
    systemUpdates: (retry) => systemPrompt.systemUpdates(session, renderedSections, retry),
  }
}

function resolveEffectiveSectionDefinition(entry) {
  if (!entry) return undefined
  if (Array.isArray(entry)) {
    for (let i = entry.length - 1; i >= 0; i--) {
      const reg = entry[i]
      if (!reg || reg.disposedAt !== undefined) continue
      const def = reg.definition ?? reg
      if (def && def.text !== undefined) return def
    }
    return undefined
  }
  const def = entry.definition ?? entry
  return def && def.text !== undefined ? def : undefined
}

function readGlobalMemberPrompt(ctx, agent) {
  try {
    const entry = ctx.systemPrompt?.layers?.global?.sections?.get('agent-teams:usage')
    const section = resolveEffectiveSectionDefinition(entry)
    if (section && section.text !== undefined) {
      const text = typeof section.text === 'function' ? section.text({ agent }) : section.text
      const trimmed = String(text ?? '').trim()
      if (trimmed && trimmed.includes('You are an AgentTeams member.')) return trimmed
    }
  } catch {}
  return FALLBACK_TEAM_MEMBER_PROMPT
}

/**
 * Enhances `@nanmicoder/dsh-agent-teams`:
 * 1. Allows members to specify `agentPreset` (default: inherit parent/captain preset).
 * 2. Automatically mounts missing AgentTeams member tools & prompt for subagents
 *    running in presets that do not include AgentTeams by default (e.g. `codex`).
 */
export function apply(ctx, rawConfig = {}) {
  const stateDir =
    typeof rawConfig.stateDir === 'string' && rawConfig.stateDir.trim()
      ? rawConfig.stateDir.trim()
      : '.agent-teams'

  // In-memory cache: `${cwd}\0${teamId}\0${memberName}` -> presetId
  const presetCache = new Map()
  const knownMembers = new WeakSet()
  const pendingMembers = new Map() // reserved child id -> parent id

  const setCachedMemberPreset = (cwd, teamId, memberName, presetId) => {
    const key = `${cwd}\0${teamId}\0${memberName}`
    if (presetId) presetCache.set(key, presetId)
    else presetCache.delete(key)
  }

  const getMemberPreset = (cwd, teamId, memberName) => {
    const key = `${cwd}\0${teamId}\0${memberName}`
    if (presetCache.has(key)) return presetCache.get(key)
    const disk = readTeamPresetsFile(cwd, stateDir, teamId)
    const preset = typeof disk[memberName] === 'string' && disk[memberName].trim() ? disk[memberName].trim() : undefined
    if (preset) presetCache.set(key, preset)
    return preset
  }

  const isMemberAgent = (agent) => {
    if (!agent) return false
    if (knownMembers.has(agent)) return true
    const header = agent.session?.header
    if (!header || header.origin !== 'subagent') return false
    const parentId = header.parentSession
    if (parentId && pendingMembers.get(agent.id) === parentId) return true
    const cwd = workspaceOf(agent)
    if (isPersistedTeamMemberSync(cwd, stateDir, agent.id)) {
      knownMembers.add(agent)
      return true
    }
    return false
  }

  // 1. Wrap `ctx.subagents.startActivation` to inject `agentPreset` for AgentTeams members
  const runtime = ctx.subagents
  const origStartActivation = runtime.startActivation
  if (typeof origStartActivation === 'function') {
    const desc = Object.getOwnPropertyDescriptor(runtime, 'startActivation')
    const wrappedStartActivation = async function agentTeamsEnhanceStartActivation(spec) {
      const label = spec?.label ?? spec?.request?.label
      const parsed = parseMemberLabel(label)
      if (!parsed) {
        return Reflect.apply(origStartActivation, runtime, [spec])
      }

      const parent = spec?.parent ?? spec?.request?.parent
      const parentId = parent?.id
      const cwd = workspaceOf(parent)
      const memberPreset = getMemberPreset(cwd, parsed.teamId, parsed.memberName)

      let nextSpec = spec
      if (memberPreset) {
        if (spec?.request && typeof spec.request === 'object') {
          nextSpec = {
            ...spec,
            request: {
              ...spec.request,
              agentPreset: spec.request.agentPreset ?? memberPreset,
            },
          }
        } else {
          nextSpec = {
            ...spec,
            agentPreset: spec.agentPreset ?? memberPreset,
          }
        }
      }

      // DSH 0.2.3-alpha.4 announces a local child before startActivation returns
      // and before AgentTeams records its id. Reserve just that child. Other
      // live children of the same parent may be ordinary Codex agents.
      if (spec.parent && spec.childId === undefined && runtime.getProvider?.(spec.provider)?.prepareContinuable) {
        nextSpec = { ...nextSpec, childId: randomUUID() }
      }
      const childId = nextSpec.childId ?? nextSpec.request?.childId
      const reserved = childId && parentId && !pendingMembers.has(childId) && !ctx.agents.get?.(childId)
      if (reserved) pendingMembers.set(childId, parentId)
      try {
        const activation = await Reflect.apply(origStartActivation, runtime, [nextSpec])
        const child = activation?.childId && ctx.agents.get?.(activation.childId)
        if (child) {
          knownMembers.add(child)
          // Older nested requests and external providers allocate their own ids.
          if (!reserved || child.id !== childId) syncAgent(child)
        }
        return activation
      } finally {
        if (reserved) pendingMembers.delete(childId)
      }
    }

    Object.defineProperty(runtime, 'startActivation', {
      value: wrappedStartActivation,
      writable: true,
      configurable: true,
    })
    ctx.effect(() => () => {
      if (Object.getOwnPropertyDescriptor(runtime, 'startActivation')?.value !== wrappedStartActivation) return
      if (desc === undefined) Reflect.deleteProperty(runtime, 'startActivation')
      else Object.defineProperty(runtime, 'startActivation', desc)
    }, 'agent-teams-enhance.startActivation()')
  }

  // 2. Per-agent setup:
  //    - For members: auto-mount missing MEMBER_TOOL_NAMES & restrict CAPTAIN_TOOL_NAMES
  //    - For non-members: shadow agent_teams_create / agent_teams_add_member / agent_teams_edit_plan
  //      with `agentPreset` parameter support.
  const memberDisposers = new Map() // agentId -> { restriction, tools }
  const captainDisposers = new Map() // agentId -> Map<toolName, { origDef, dispose }>

  const cleanupAgent = (agentId) => {
    const member = memberDisposers.get(agentId)
    if (member) {
      memberDisposers.delete(agentId)
      for (const fn of [member.restriction, ...member.tools.values()]) {
        try { fn?.() } catch {}
      }
    }
    const cMap = captainDisposers.get(agentId)
    if (cMap) {
      captainDisposers.delete(agentId)
      for (const entry of cMap.values()) {
        try { entry.dispose?.() } catch {}
      }
    }
  }

  const ensureMemberCapabilities = (agent) => {
    if (!agent?.ctx?.tools) return
    const id = String(agent.id)
    let member = memberDisposers.get(id)
    if (!member) {
      // DSH 0.2.3 restricts only inherited tools. Remove any scoped captain
      // wrappers first. One deny list also covers tools registered later.
      if (captainDisposers.has(id)) cleanupAgent(id)
      member = {
        restriction: agent.ctx.tools.restrict({ deny: CAPTAIN_TOOL_NAMES }),
        tools: new Map(),
      }
      memberDisposers.set(id, member)
    }

    for (const toolName of MEMBER_TOOL_NAMES) {
      if (member.tools.has(toolName) || agent.ctx.tools.get(toolName, agent) !== undefined) continue
      const globalDef = ctx.tools.get(toolName)
      if (globalDef) member.tools.set(toolName, agent.ctx.tools.register(globalDef))
    }
  }

  const syncCaptainWrappers = (agent) => {
    if (!agent?.ctx?.tools) return
    const id = String(agent.id)
    let cMap = captainDisposers.get(id)
    if (!cMap) {
      cMap = new Map()
      captainDisposers.set(id, cMap)
    }

    const targets = [
      {
        name: 'agent_teams_create',
        patchParams: patchCreateParameters,
        wrapExecute: (origDef) => async (args, exec) => {
          const cleanArgs = cloneJson(args) ?? {}
          const pendingPresets = new Map()
          if (Array.isArray(cleanArgs.plan?.members)) {
            for (const member of cleanArgs.plan.members) {
              if (!member || typeof member !== 'object') continue
              const rawPreset = member.agentPreset ?? member.preset
              delete member.agentPreset
              delete member.preset
              if (rawPreset !== undefined) {
                const validated = await validatePresetId(ctx, rawPreset)
                if (validated && typeof member.name === 'string' && member.name.trim()) {
                  pendingPresets.set(member.name.trim(), validated)
                }
              }
            }
          }

          const result = await origDef.execute(cleanArgs, exec)
          const teamId = result?.team_id
          if (typeof teamId === 'string' && teamId && pendingPresets.size > 0) {
            const cwd = workspaceOf(exec?.agent ?? agent)
            const existing = readTeamPresetsFile(cwd, stateDir, teamId)
            for (const [mName, presetId] of pendingPresets.entries()) {
              existing[mName] = presetId
              setCachedMemberPreset(cwd, teamId, mName, presetId)
            }
            writeTeamPresetsFile(cwd, stateDir, teamId, existing)
          }
          return result
        },
      },
      {
        name: 'agent_teams_add_member',
        patchParams: patchAddMemberParameters,
        wrapExecute: (origDef) => async (args, exec) => {
          const cleanArgs = cloneJson(args) ?? {}
          const rawPreset = cleanArgs.agentPreset ?? cleanArgs.preset
          delete cleanArgs.agentPreset
          delete cleanArgs.preset
          const validated = rawPreset !== undefined ? await validatePresetId(ctx, rawPreset) : undefined

          const result = await origDef.execute(cleanArgs, exec)
          if (validated) {
            const caller = exec?.agent ?? agent
            const cwd = workspaceOf(caller)
            const team = findActiveTeamForCaptainSync(cwd, stateDir, caller)
            const memberName = result?.member_name ?? cleanArgs.name?.trim()
            if (team?.id && memberName) {
              const existing = readTeamPresetsFile(cwd, stateDir, team.id)
              existing[memberName] = validated
              setCachedMemberPreset(cwd, stateDir, memberName, validated)
              writeTeamPresetsFile(cwd, stateDir, team.id, existing)
            }
          }
          return result
        },
      },
      {
        name: 'agent_teams_edit_plan',
        patchParams: patchEditPlanParameters,
        wrapExecute: (origDef) => async (args, exec) => {
          const cleanArgs = cloneJson(args) ?? {}
          const updates = new Map()
          if (Array.isArray(cleanArgs.operations)) {
            for (const op of cleanArgs.operations) {
              if (!op || typeof op !== 'object') continue
              const rawPreset = op.agentPreset ?? op.preset
              delete op.agentPreset
              delete op.preset
              if (op.action === 'update_member' && rawPreset !== undefined && typeof op.member_name === 'string') {
                const trimmed = String(rawPreset).trim()
                const validated = trimmed === '' ? '' : await validatePresetId(ctx, trimmed)
                updates.set(op.member_name.trim(), validated)
              }
            }
          }

          const result = await origDef.execute(cleanArgs, exec)
          if (updates.size > 0) {
            const caller = exec?.agent ?? agent
            const cwd = workspaceOf(caller)
            const team = findActiveTeamForCaptainSync(cwd, stateDir, caller)
            if (team?.id) {
              const existing = readTeamPresetsFile(cwd, stateDir, team.id)
              for (const [mName, presetId] of updates.entries()) {
                if (presetId === '') {
                  delete existing[mName]
                  setCachedMemberPreset(cwd, stateDir, mName, undefined)
                } else {
                  existing[mName] = presetId
                  setCachedMemberPreset(cwd, stateDir, mName, presetId)
                }
              }
              writeTeamPresetsFile(cwd, stateDir, team.id, existing)
            }
          }
          return result
        },
      },
    ]

    for (const target of targets) {
      const globalDef = ctx.tools.get(target.name)
      const prev = cMap.get(target.name)
      if (!globalDef) {
        if (prev) {
          cMap.delete(target.name)
          try { prev.dispose?.() } catch {}
        }
        continue
      }
      if (prev && prev.origDef === globalDef) continue
      if (prev) {
        cMap.delete(target.name)
        try { prev.dispose?.() } catch {}
      }
      try {
        const shadowDef = buildShadowDefinition(
          globalDef,
          target.patchParams(globalDef.parameters),
          target.wrapExecute(globalDef),
        )
        const dispose = agent.ctx.tools.register(shadowDef)
        const release = agent.ctx.effect(() => dispose, `agent-teams-enhance:shadow:${target.name}`)
        cMap.set(target.name, {
          origDef: globalDef,
          dispose: () => {
            try { dispose() } catch {}
            try { release() } catch {}
          },
        })
      } catch {}
    }
  }

  // ToolsService emits tools/change synchronously inside register, restrict
  // and their disposers, before the caller can store the returned handle.
  let synchronizing = false
  const syncAgent = (agent) => {
    if (!agent?.ctx) return
    const previous = synchronizing
    synchronizing = true
    try {
      if (isMemberAgent(agent)) {
        ensureMemberCapabilities(agent)
      } else {
        syncCaptainWrappers(agent)
      }
    } finally {
      synchronizing = previous
    }
  }

  try {
    for (const liveAgent of ctx.agents.list()) {
      syncAgent(liveAgent)
    }
  } catch {}

  const offCreated = ctx.on('agent/created', ({ agent }) => {
    syncAgent(agent)
  })

  const offDisposed = ctx.on('agent/disposed', ({ agent }) => {
    if (!agent) return
    cleanupAgent(String(agent.id))
  })

  const offToolsChange = ctx.on('tools/change', () => {
    if (synchronizing) return
    try {
      for (const liveAgent of ctx.agents.list()) {
        syncAgent(liveAgent)
      }
    } catch {}
  })

  ctx.effect(() => () => {
    offCreated?.()
    offDisposed?.()
    offToolsChange?.()
    for (const id of [...memberDisposers.keys()]) cleanupAgent(id)
    for (const id of [...captainDisposers.keys()]) cleanupAgent(id)
  }, 'agent-teams-enhance.agents()')

  // 3. Wrap `ctx.systemPrompt.assemble` so:
  //    - Member agents in `complete: true` presets (e.g. `codex`) still receive the AgentTeams member prompt.
  //    - Captain agents see the `agentPreset` parameter tip.
  const service = ctx.systemPrompt
  if (typeof service.assemble === 'function') {
    const origAssemble = service.assemble
    let active = true

    const wrappedAssemble = async function agentTeamsEnhanceSystemPromptAssemble(assembleCtx = {}) {
      const res = await origAssemble.call(this, assembleCtx)
      if (!active) return res
      const agent = assembleCtx?.agent ?? assembleCtx?.scope
      if (!agent || !Array.isArray(res?.sections)) return res

      // A preset may suppress Teams even for a previously assigned member.
      // Never append a protocol for tools the model cannot call.
      if (isMemberAgent(agent)) {
        if (!ctx.tools.get('agent_teams_claim_task', agent)) return res
        const hasMemberPrompt = res.sections.some((s) =>
          String(s?.text ?? '').includes('You are an AgentTeams member.'),
        )
        if (hasMemberPrompt) return res

        const memberPrompt = readGlobalMemberPrompt(ctx, agent)
        if (res.sections.length === 0) {
          const nextSections = [
            { name: 'agent-teams:member-auto', order: 117, text: memberPrompt, interpolate: false },
          ]
          return rebuildAssemblyWithSections(service, assembleCtx, res, nextSections)
        }
        const first = res.sections[0]
        const baseText = interpolateSectionText(first, res.variables ?? {})
        const nextSections = [
          { ...first, text: `${baseText}\n\n${memberPrompt}`, interpolate: false },
          ...res.sections.slice(1),
        ]
        return rebuildAssemblyWithSections(service, assembleCtx, res, nextSections)
      }

      // Captain prompt tip
      const idx = res.sections.findIndex((s) =>
        String(s?.text ?? '').includes('AgentTeams captain protocol:'),
      )
      if (idx >= 0) {
        const targetSection = res.sections[idx]
        const baseText = interpolateSectionText(targetSection, res.variables ?? {})
        if (!baseText.includes(CAPTAIN_PRESET_TIP)) {
          const nextSections = [...res.sections]
          nextSections[idx] = {
            ...targetSection,
            text: `${baseText}\n${CAPTAIN_PRESET_TIP}`,
            interpolate: false,
          }
          return rebuildAssemblyWithSections(service, assembleCtx, res, nextSections)
        }
      }
      return res
    }

    ctx.effect(() => {
      const restore = overrideMethod(service, 'assemble', wrappedAssemble)
      return () => {
        active = false
        restore()
      }
    }, 'agent-teams-enhance.systemPromptAssemble()')
  }
}
