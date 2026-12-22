import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { importDshPackage, overrideMethod } from './src/dsh-deps.js'

const [{ default: z }] = await Promise.all([
  importDshPackage('@deepseek-ai/schemastery'),
])

let cachedToolSchedulePlugin
async function loadDshToolSchedulePlugin(ctx) {
  if (cachedToolSchedulePlugin !== undefined) return cachedToolSchedulePlugin
  try {
    cachedToolSchedulePlugin = await importDshPackage('@deepseek-ai/dsh-tool-schedule', ctx)
    return cachedToolSchedulePlugin
  } catch {
    cachedToolSchedulePlugin = null
    return null
  }
}

let cachedSkillFilesystemPlugin
async function loadDshSkillFilesystemPlugin(ctx) {
  if (cachedSkillFilesystemPlugin !== undefined) return cachedSkillFilesystemPlugin
  try {
    cachedSkillFilesystemPlugin = await importDshPackage('@deepseek-ai/dsh-skill-filesystem', ctx)
    return cachedSkillFilesystemPlugin
  } catch {
    cachedSkillFilesystemPlugin = null
    return null
  }
}

const DSH_SCHEDULE_GUIDANCE =
  "Only create or modify scheduled tasks at the user's explicit request; prior explicit user authorization for the running scheduled task remains valid."

const BUILTIN_SWARM_SKILL_RE = /\/(?:native_swarm|swarm_monitor|swarm_pane)\/SKILL\.md$/
const SKILL_LINE_RE = /^- ([^\s(]+) \(([^)]+)\): (.*)$/

export const name = 'agy-compat'
export const inject = ['agents', 'tools', 'systemPrompt']

export const Config = z.object({
  targetPreset: z.string().default('agy'),
  preferAgentTeams: z.boolean().default(true),
  enableDshSchedule: z.boolean().default(true),
  enableDshSkills: z.boolean().default(true),
})

function resolveSessionPreset(ctx, session) {
  if (!session) return undefined
  const presetSvc = ctx.get('agentPresets')
  if (presetSvc && typeof presetSvc.presetForSession === 'function') {
    const resolved = presetSvc.presetForSession(session)
    if (typeof resolved === 'string' && resolved.length > 0) return resolved
  }
  return session.header?.agentPreset
}

function isTargetPresetAgent(ctx, agent, targetPreset) {
  if (!agent?.session) return false
  return resolveSessionPreset(ctx, agent.session) === targetPreset
}

function isRootAgent(agent) {
  const header = agent?.session?.header
  if (!header) return false
  return header.origin !== 'subagent' && (header.delegationDepth ?? 0) === 0
}

function listMountedToolNames(ctx, scope) {
  const toolsSvc = ctx?.tools
  if (!toolsSvc) return []
  if (typeof toolsSvc.getAll === 'function') {
    try {
      const list = toolsSvc.getAll(scope)
      if (Array.isArray(list)) {
        return list.map((t) => String(t?.name ?? '')).filter(Boolean)
      }
    } catch {}
  }
  if (typeof toolsSvc.names === 'function') {
    try {
      const res = toolsSvc.names(scope)
      if (res?.known && typeof res.known[Symbol.iterator] === 'function') {
        return [...res.known].map((n) => String(n ?? '')).filter(Boolean)
      }
    } catch {}
  }
  if (typeof toolsSvc.schemas === 'function') {
    try {
      const list = toolsSvc.schemas(scope)
      if (Array.isArray(list)) {
        return list.map((s) => String(s?.name ?? '')).filter(Boolean)
      }
    } catch {}
  }
  return []
}

function hasAgentTeamsTools(names) {
  return names.some((name) => name.startsWith('agent_teams_'))
}

function safeRealpath(filePath) {
  try {
    return realpathSync(filePath)
  } catch {
    return resolve(String(filePath))
  }
}

/**
 * Strip `agy` builtin `native_swarm`, `swarm_monitor`, and `swarm_pane` skill lines from `<skills>`
 * when AgentTeams is active so the model does not see conflicting swarm instructions.
 */
function stripBuiltinSwarmSkills(text) {
  return String(text ?? '').replace(
    /^- [^\n]*\/(?:native_swarm|swarm_monitor|swarm_pane)\/SKILL\.md\):[^\n]*(?:\r?\n)?/gm,
    '',
  )
}

/**
 * Merge deduplicated filesystem-backed DSH `ctx.skills` entries (e.g. `~/.dsh/skills/*`,
 * `.dsh/skills/*`, OpenViking plugin skills) into Antigravity's static `<skills>` section
 * using Antigravity's exact `- name (path): description` format (zero `skill` tool added,
 * zero duplicate entries by `name` or resolved `realpath`).
 */
export function mergeDshSkillsIntoAgySkillsSection(
  systemText,
  dshSkills = [],
  { omitBuiltinSwarm = false } = {},
) {
  if (!Array.isArray(dshSkills) || dshSkills.length === 0) return systemText
  const text = String(systemText ?? '')
  const openIdx = text.indexOf('<skills>')
  const closeIdx = text.indexOf('</skills>', openIdx)
  if (openIdx === -1 || closeIdx === -1) return text

  const section = text.slice(openIdx, closeIdx + '</skills>'.length)
  const existingEntries = []
  const seenNames = new Set()
  const seenRealPaths = new Set()

  const availMarker = 'Available skills:\n'
  const availIdx = section.indexOf(availMarker)

  if (availIdx !== -1) {
    const listStart = availIdx + availMarker.length
    const listEnd = section.lastIndexOf('</skills>')
    const rawList = section.slice(listStart, listEnd)
    for (const line of rawList.split(/\r?\n/)) {
      const m = line.match(SKILL_LINE_RE)
      if (!m) continue
      const [, skillName, skillPath, skillDesc] = m
      if (seenNames.has(skillName)) continue
      seenNames.add(skillName)
      seenRealPaths.add(safeRealpath(skillPath))
      existingEntries.push({ name: skillName, path: skillPath, description: skillDesc })
    }
  }

  let addedAny = false
  for (const skill of dshSkills) {
    if (!skill || typeof skill.name !== 'string' || !skill.name) continue
    if (skill.invocation?.modelInvocable === false) continue
    if (typeof skill.path !== 'string' || !skill.path) continue
    if (omitBuiltinSwarm && BUILTIN_SWARM_SKILL_RE.test(skill.path)) continue
    if (seenNames.has(skill.name)) continue
    const real = safeRealpath(skill.path)
    if (seenRealPaths.has(real)) continue
    const desc = String(skill.description ?? '').replace(/\s*\r?\n\s*/g, ' ').trim()
    if (!desc) continue
    seenNames.add(skill.name)
    seenRealPaths.add(real)
    existingEntries.push({
      name: skill.name,
      path: skill.path,
      description: desc,
    })
    addedAny = true
  }

  if (!addedAny) return text

  existingEntries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  const renderedItems = existingEntries
    .map((s) => `- ${s.name} (${s.path}): ${s.description}`)
    .join('\n')

  let nextSection
  if (availIdx !== -1) {
    const head = section.slice(0, availIdx + availMarker.length)
    nextSection = `${head}${renderedItems}\n\n\n</skills>`
  } else {
    const beforeClose = section.slice(0, section.lastIndexOf('</skills>')).trimEnd()
    nextSection =
      `${beforeClose}\n\n\n` +
      'If a skill seems relevant to your current task, you MUST read its `SKILL.md` instructions before proceeding. You may skip this step only if you are delegating the skill-related task to a subagent that will read and follow the instructions itself.\n\n' +
      'When viewing these skill files, always use the exact path provided in the "Available skills" list below.\n\n' +
      `Available skills:\n${renderedItems}\n\n\n</skills>`
  }

  return text.slice(0, openIdx) + nextSection + text.slice(closeIdx + '</skills>'.length)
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

function collectVisibleHostSections(ctx, scope) {
  const effective = new Map()
  const layers = ctx.systemPrompt?.layers
  if (!layers) return effective
  const visibleLayers = []
  if (layers.global) visibleLayers.push(layers.global)
  if (scope !== undefined && typeof layers.chainLayers === 'function') {
    try {
      visibleLayers.push(...layers.chainLayers(scope))
    } catch {}
  }
  for (const layer of visibleLayers) {
    const sectionsMap = layer?.sections
    if (typeof sectionsMap?.entries !== 'function') continue
    for (const [key, entry] of sectionsMap.entries()) {
      const def = resolveEffectiveSectionDefinition(entry)
      if (def) effective.set(key, def)
    }
  }
  return effective
}

function readForwardedHostSections(ctx, promptCtx, config, currentText) {
  let suffix = ''
  try {
    const scope = promptCtx?.scope ?? promptCtx?.agent
    const entries = [...collectVisibleHostSections(ctx, scope).entries()]
    for (const [key, section] of entries) {
      if (!section) continue
      if (key === 'agent-teams:usage' && config.preferAgentTeams) {
        const raw = typeof section.text === 'function' ? section.text(promptCtx ?? {}) : section.text
        const trimmed = String(raw ?? '').trim()
        if (trimmed && !currentText.includes(trimmed)) {
          suffix += `\n\n${trimmed}`
        }
        continue
      }
      if (String(key).startsWith('mcp:')) {
        const serverName = String(key).slice(4)
        const raw = typeof section.text === 'function' ? section.text(promptCtx ?? {}) : section.text
        const trimmed = String(raw ?? '').trim()
        if (trimmed) {
          const formatted = trimmed.startsWith('### MCP server:')
            ? trimmed
            : `### MCP server: ${serverName}\n\n${trimmed}`
          if (!currentText.includes(formatted)) {
            suffix += `\n\n${formatted}`
          }
        }
      }
    }
  } catch {}
  return suffix
}

export async function apply(ctx, rawConfig = {}) {
  const config = {
    targetPreset:
      typeof rawConfig.targetPreset === 'string' && rawConfig.targetPreset
        ? rawConfig.targetPreset
        : 'agy',
    preferAgentTeams: rawConfig.preferAgentTeams !== false,
    enableDshSchedule: rawConfig.enableDshSchedule !== false,
    enableDshSkills: rawConfig.enableDshSkills !== false,
  }

  const [toolSchedulePlugin, skillFilesystemPlugin] = await Promise.all([
    config.enableDshSchedule ? loadDshToolSchedulePlugin(ctx) : Promise.resolve(null),
    config.enableDshSkills ? loadDshSkillFilesystemPlugin(ctx) : Promise.resolve(null),
  ])

  const trackedAgents = new Map()
  const mountedScheduleForks = new Map()
  const mountedSkillFsForks = new Map()
  const sessionDshSkillSnapshot = new Map()

  const computeDesiredDenyList = (agent) => {
    const deny = []
    // DSH 0.2.3 scopes tool visibility per agent. Restricted agents may only have AGY search.
    const names = listMountedToolNames(ctx, agent)
    if (names.includes('web_search')) deny.push('search_web')
    if (config.preferAgentTeams && hasAgentTeamsTools(names)) deny.push('swarm')
    return deny
  }

  const releaseSchedule = (id) => {
    const fork = mountedScheduleForks.get(id)
    if (!fork) return
    mountedScheduleForks.delete(id)
    return fork.dispose()
  }

  // Both Compat bundles mount the same native tools on the same agent scope.
  // Release on the prepended pass, acquire on the ordinary pass. Otherwise
  // the incoming registration can collide with the outgoing one.
  const offScheduleLeave = ctx.on('agent-preset/selected', (sessionId, preset) => {
    if (preset !== config.targetPreset) return releaseSchedule(String(sessionId))
  }, { prepend: true })

  const syncAgentScheduleTools = (agent) => {
    if (!toolSchedulePlugin || !agent?.ctx || !isRootAgent(agent)) return
    const id = String(agent.id)
    if (mountedScheduleForks.has(id) || !isTargetPresetAgent(ctx, agent, config.targetPreset)) return
    if (ctx.get('schedule') === undefined) return
    try {
      mountedScheduleForks.set(id, agent.ctx.plugin(toolSchedulePlugin))
    } catch (error) {
      ctx.logger.warn('Failed to mount Schedule tools: ' + error.message)
    }
  }

  const syncAgentSkillFilesystem = (agent) => {
    if (!agent?.ctx || !agent?.session) return
    const id = String(agent.id)
    const shouldMount =
      Boolean(skillFilesystemPlugin) &&
      config.enableDshSkills &&
      ctx.get('skills') !== undefined &&
      isRootAgent(agent) &&
      isTargetPresetAgent(ctx, agent, config.targetPreset)

    if (!shouldMount) {
      const prev = mountedSkillFsForks.get(id)
      if (prev) {
        mountedSkillFsForks.delete(id)
        sessionDshSkillSnapshot.delete(id)
        try { prev.dispose?.() } catch {}
      }
      return
    }
    if (mountedSkillFsForks.has(id)) return mountedSkillFsForks.get(id)
    try {
      const fork = agent.ctx.plugin(skillFilesystemPlugin, {
        providerName: 'agy-compat-filesystem',
        includeDefaultRoots: true,
        watch: false,
      })
      mountedSkillFsForks.set(id, fork)
      return fork
    } catch {
      return undefined
    }
  }

  const syncAgentRestriction = (agent) => {
    if (!agent?.ctx?.tools || !agent?.session) return
    const id = String(agent.id)
    if (!isTargetPresetAgent(ctx, agent, config.targetPreset)) {
      const prev = trackedAgents.get(id)
      if (prev) {
        trackedAgents.delete(id)
        try { prev.dispose?.() } catch {}
      }
      return
    }
    const deny = computeDesiredDenyList(agent)
    const denyKey = deny.join(',')
    const existing = trackedAgents.get(id)
    if (existing && existing.denyKey === denyKey) return
    // DSH 0.2.3 emits tools/change synchronously on restriction disposal and registration.
    // Skip this agent during both notifications so it cannot install the same rule twice.
    trackedAgents.delete(id)
    if (existing?.dispose) {
      try { existing.dispose() } catch {}
    }
    let dispose = null
    if (deny.length > 0) {
      try { dispose = agent.ctx.tools.restrict({ deny }) } catch { dispose = null }
    }
    trackedAgents.set(id, { agent, denyKey, dispose })
  }

  const syncAgent = (agent) => {
    syncAgentRestriction(agent)
    syncAgentScheduleTools(agent)
    syncAgentSkillFilesystem(agent)
  }

  const refreshAllTrackedAgents = () => {
    for (const entry of [...trackedAgents.values()]) syncAgentRestriction(entry.agent)
  }

  try {
    const liveAgents =
      typeof ctx.agents?.list === 'function'
        ? ctx.agents.list()
        : typeof ctx.agents?.roots === 'function'
          ? ctx.agents.roots()
          : []
    for (const liveAgent of liveAgents) syncAgent(liveAgent)
  } catch {}

  const offCreated = ctx.on('agent/created', ({ agent }) => syncAgent(agent))
  const offDisposed = ctx.on('agent/disposed', ({ agent }) => {
    if (!agent) return
    const id = String(agent.id)
    const entry = trackedAgents.get(id)
    if (entry) {
      trackedAgents.delete(id)
      try { entry.dispose?.() } catch {}
    }
    const skillFork = mountedSkillFsForks.get(id)
    if (skillFork) {
      mountedSkillFsForks.delete(id)
      try { skillFork.dispose?.() } catch {}
    }
    sessionDshSkillSnapshot.delete(id)
    return releaseSchedule(id)
  })
  const offPresetSelected = ctx.on('agent-preset/selected', (sessionId) => {
    const live = ctx.agents.get(sessionId)
    if (live) syncAgent(live)
  })
  const offToolsChange = ctx.on('tools/change', () => refreshAllTrackedAgents())

  ctx.effect(() => () => {
    offCreated?.()
    offDisposed?.()
    offScheduleLeave()
    offPresetSelected?.()
    offToolsChange?.()
    for (const entry of [...trackedAgents.values()]) { try { entry.dispose?.() } catch {} }
    trackedAgents.clear()
    for (const fork of [...mountedSkillFsForks.values()]) { try { fork.dispose?.() } catch {} }
    mountedSkillFsForks.clear()
    sessionDshSkillSnapshot.clear()
    return Promise.all([...mountedScheduleForks.keys()].map(releaseSchedule))
  }, 'agy-compat.toolRestrictionsScheduleAndSkills()')

  const service = ctx.systemPrompt
  if (typeof service.assemble === 'function') {
    const origAssemble = service.assemble
    let active = true

    const wrappedAssemble = async function agyCompatSystemPromptAssemble(assembleCtx = {}) {
      const res = await origAssemble.call(this, assembleCtx)
      if (!active) return res
      const agent = assembleCtx?.agent ?? assembleCtx?.scope
      if (!isTargetPresetAgent(ctx, agent, config.targetPreset)) return res
      if (!Array.isArray(res?.sections) || res.sections.length === 0) return res

      const first = res.sections[0]
      const baseText = interpolateSectionText(first, res.variables ?? {})
      let nextText = baseText
      const agentTeamsActive = config.preferAgentTeams && hasAgentTeamsTools(listMountedToolNames(ctx, agent))

      if (agentTeamsActive) {
        nextText = stripBuiltinSwarmSkills(nextText)
      }

      const skillsSvc = ctx.get('skills')
      if (config.enableDshSkills && isRootAgent(agent) && skillsSvc !== undefined) {
        const skillFork = syncAgentSkillFilesystem(agent)
        if (skillFork?.ready) {
          try { await skillFork.ready } catch {}
          if (!active) return res
        }
        const id = String(agent.id)
        let snapshot = sessionDshSkillSnapshot.get(id)
        if (snapshot === undefined) {
          try {
            const wdSvc = ctx.get('workingDirectory')
            const cwd =
              (wdSvc && typeof wdSvc.get === 'function' ? wdSvc.get(agent.session) : undefined) ??
              agent.session?.header?.cwd ??
              process.cwd()
            const listed = await skillsSvc.list({ cwd, scope: agent })
            snapshot = Array.isArray(listed) ? listed : []
          } catch {
            snapshot = []
          }
          if (!active) return res
          sessionDshSkillSnapshot.set(id, snapshot)
        }
        nextText = mergeDshSkillsIntoAgySkillsSection(nextText, snapshot, {
          omitBuiltinSwarm: agentTeamsActive,
        })
      }

      const hostSuffix = readForwardedHostSections(ctx, assembleCtx, config, nextText)
      if (hostSuffix) nextText += hostSuffix

      if (
        config.enableDshSchedule &&
        Array.isArray(res.tools) &&
        res.tools.some((t) => t?.name === 'schedule_create' || t?.name === 'schedule_edit') &&
        !nextText.includes(DSH_SCHEDULE_GUIDANCE)
      ) {
        nextText += `\n\n${DSH_SCHEDULE_GUIDANCE}`
      }

      if (nextText === baseText) return res
      const nextSections = [{ ...first, text: nextText, interpolate: false }, ...res.sections.slice(1)]
      return rebuildAssemblyWithSections(service, assembleCtx, res, nextSections)
    }

    ctx.effect(() => {
      const restore = overrideMethod(service, 'assemble', wrappedAssemble)
      return () => {
        active = false
        restore()
      }
    }, 'agy-compat.systemPromptAssemble()')
  }
}
