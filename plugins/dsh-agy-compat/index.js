import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { importDshPackage } from './src/dsh-deps.js'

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
  preferExaMcp: z.boolean().default(true),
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

function hasMountedExaMcpTools(ctx) {
  try {
    return ctx.tools.schemas(undefined).some((s) => String(s?.name ?? '').startsWith('mcp__exa__'))
  } catch {
    return false
  }
}

function hasMountedAgentTeamsTools(ctx) {
  try {
    return ctx.tools.schemas(undefined).some((s) => String(s?.name ?? '').startsWith('agent_teams_'))
  } catch {
    return false
  }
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

function readForwardedHostSections(ctx, promptCtx, config, currentText) {
  let suffix = ''
  try {
    const globalMap = ctx.systemPrompt?.layers?.global?.sections
    const entries =
      typeof globalMap?.entries === 'function' ? [...globalMap.entries()] : []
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
      if (String(key).startsWith('mcp:') && !(key === 'mcp:exa' && !config.preferExaMcp)) {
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
    preferExaMcp: rawConfig.preferExaMcp !== false,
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

  const computeDesiredDenyList = () => {
    const deny = []
    if (config.preferExaMcp && hasMountedExaMcpTools(ctx)) deny.push('search_web')
    if (config.preferAgentTeams && hasMountedAgentTeamsTools(ctx)) deny.push('swarm')
    return deny
  }

  const syncAgentScheduleTools = (agent) => {
    if (!agent?.ctx || !agent?.session) return
    const id = String(agent.id)
    const shouldMount =
      Boolean(toolSchedulePlugin) &&
      config.enableDshSchedule &&
      ctx.get('schedule') !== undefined &&
      isRootAgent(agent) &&
      isTargetPresetAgent(ctx, agent, config.targetPreset)

    if (!shouldMount) {
      const prev = mountedScheduleForks.get(id)
      if (prev) {
        mountedScheduleForks.delete(id)
        try { prev.dispose?.() } catch {}
      }
      return
    }
    if (mountedScheduleForks.has(id)) return
    try {
      mountedScheduleForks.set(id, agent.ctx.plugin(toolSchedulePlugin))
    } catch {}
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
    const deny = computeDesiredDenyList()
    const denyKey = deny.join(',')
    const existing = trackedAgents.get(id)
    if (existing && existing.denyKey === denyKey) return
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
    for (const liveAgent of ctx.agents.roots()) syncAgent(liveAgent)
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
    const schedFork = mountedScheduleForks.get(id)
    if (schedFork) {
      mountedScheduleForks.delete(id)
      try { schedFork.dispose?.() } catch {}
    }
    const skillFork = mountedSkillFsForks.get(id)
    if (skillFork) {
      mountedSkillFsForks.delete(id)
      try { skillFork.dispose?.() } catch {}
    }
    sessionDshSkillSnapshot.delete(id)
  })
  const offPresetSelected = ctx.on('agent-preset/selected', (sessionId) => {
    const live = ctx.agents.get(sessionId)
    if (live) syncAgent(live)
  })
  const offToolsChange = ctx.on('tools/change', () => refreshAllTrackedAgents())

  ctx.effect(() => () => {
    offCreated?.()
    offDisposed?.()
    offPresetSelected?.()
    offToolsChange?.()
    for (const entry of [...trackedAgents.values()]) { try { entry.dispose?.() } catch {} }
    trackedAgents.clear()
    for (const fork of [...mountedScheduleForks.values()]) { try { fork.dispose?.() } catch {} }
    mountedScheduleForks.clear()
    for (const fork of [...mountedSkillFsForks.values()]) { try { fork.dispose?.() } catch {} }
    mountedSkillFsForks.clear()
    sessionDshSkillSnapshot.clear()
  }, 'agy-compat.toolRestrictionsScheduleAndSkills()')

  if (typeof ctx.systemPrompt.assemble === 'function') {
    const origAssemble = ctx.systemPrompt.assemble.bind(ctx.systemPrompt)

    const wrappedAssemble = async function agyCompatSystemPromptAssemble(assembleCtx = {}) {
      const res = await origAssemble(assembleCtx)
      const agent = assembleCtx?.agent ?? assembleCtx?.scope
      if (!isTargetPresetAgent(ctx, agent, config.targetPreset)) return res
      if (!Array.isArray(res?.sections) || res.sections.length === 0) return res

      const first = res.sections[0]
      let nextText = String(first?.text ?? '')
      const agentTeamsActive = config.preferAgentTeams && hasMountedAgentTeamsTools(ctx)

      if (agentTeamsActive) {
        nextText = stripBuiltinSwarmSkills(nextText)
      }

      const skillsSvc = ctx.get('skills')
      if (config.enableDshSkills && isRootAgent(agent) && skillsSvc !== undefined) {
        const skillFork = syncAgentSkillFilesystem(agent)
        if (skillFork?.ready) {
          try { await skillFork.ready } catch {}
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

      if (nextText === first?.text) return res
      return {
        ...res,
        sections: [{ ...first, text: nextText }, ...res.sections.slice(1)],
      }
    }

    ctx.systemPrompt.assemble = wrappedAssemble
    ctx.effect(() => () => {
      if (ctx.systemPrompt.assemble === wrappedAssemble) {
        ctx.systemPrompt.assemble = origAssemble
      }
    }, 'agy-compat.systemPromptAssemble()')
  }
}
