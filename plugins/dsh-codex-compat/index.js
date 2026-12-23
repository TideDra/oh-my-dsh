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

const DSH_SCHEDULE_GUIDANCE =
  "Only create or modify scheduled tasks at the user's explicit request; prior explicit user authorization for the running scheduled task remains valid."

export const name = 'codex-compat'
export const inject = ['agents', 'tools', 'systemPrompt']

export const Config = z.object({
  targetPreset: z.string().default('codex'),
  disableAgentTeams: z.boolean().default(true),
  enableDshSchedule: z.boolean().default(true),
})

/**
 * Resolve the current preset id of a live session (`'codex'`, `'agy'`, `'standard'`, etc.).
 */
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

function isRootAgent(agent) {
  const header = agent?.session?.header
  if (!header) return false
  return header.origin !== 'subagent' && (header.delegationDepth ?? 0) === 0
}

/**
 * External compatibility bridge for `@local/dsh-codex-mode`:
 * 1. Mounts DSH's built-in `@deepseek-ai/dsh-tool-schedule` (`schedule_create`, `schedule_list`,
 *    `schedule_view`, `schedule_edit`) on root `codex` sessions (`enableDshSchedule`).
 * 2. Forwards the DSH `tool:schedule` guidance into `codex`'s `complete: true` system prompt
 *    assembly without modifying `@local/dsh-codex-mode`.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Record<string, unknown>} [rawConfig]
 */
export async function apply(ctx, rawConfig = {}) {
  const config = {
    targetPreset:
      typeof rawConfig.targetPreset === 'string' && rawConfig.targetPreset
        ? rawConfig.targetPreset
        : 'codex',
    disableAgentTeams: rawConfig.disableAgentTeams !== false,
    enableDshSchedule: rawConfig.enableDshSchedule !== false,
  }

  // DSH 0.2.3-alpha.4 restrict() only masks inherited registrations. Teams
  // Enhance also installs agent-local shadows. Filter both at the shared
  // registry boundary used for declarations, nested lookups and dispatch.
  const disableTeams = config.disableAgentTeams && config.targetPreset === 'codex'
  if (disableTeams) {
    const blockTeams = agent => isTargetPresetAgent(ctx, agent, 'codex')
    const tools = ctx.tools
    const { registered, visible } = tools
    ctx.effect(() => overrideMethod(tools, 'registered', function (name, scope) {
      if (name.startsWith('agent_teams_') && blockTeams(scope)) return undefined
      return registered.call(this, name, scope)
    }), 'codex-compat.registered()')
    ctx.effect(() => overrideMethod(tools, 'visible', function (scope) {
      const entries = visible.call(this, scope)
      if (blockTeams(scope)) {
        for (const name of entries.keys()) if (name.startsWith('agent_teams_')) entries.delete(name)
      }
      return entries
    }), 'codex-compat.visible()')
  }

  const toolSchedulePlugin = config.enableDshSchedule
    ? await loadDshToolSchedulePlugin(ctx)
    : null

  const mountedScheduleForks = new Map()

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

  // Attach to already-live root agents (supporting hot-install without restart)
  try {
    const liveAgents =
      typeof ctx.agents?.list === 'function'
        ? ctx.agents.list()
        : typeof ctx.agents?.roots === 'function'
          ? ctx.agents.roots()
          : []
    for (const liveAgent of liveAgents) {
      syncAgentScheduleTools(liveAgent)
    }
  } catch {}

  const offCreated = ctx.on('agent/created', ({ agent }) => {
    syncAgentScheduleTools(agent)
  })

  const offDisposed = ctx.on('agent/disposed', ({ agent }) => {
    if (!agent) return
    const id = String(agent.id)
    return releaseSchedule(id)
  })

  const offPresetSelected = ctx.on('agent-preset/selected', (sessionId) => {
    const live = ctx.agents.get(sessionId)
    if (live) {
      syncAgentScheduleTools(live)
    }
  })

  ctx.effect(() => () => {
    offCreated?.()
    offDisposed?.()
    offScheduleLeave()
    offPresetSelected?.()
    return Promise.all([...mountedScheduleForks.keys()].map(releaseSchedule))
  }, 'codex-compat.dshSchedule()')

  // Forward DSH `tool:schedule` guidance into `codex`'s `complete: true` system prompt assembly.
  const service = ctx.systemPrompt
  if (typeof service.assemble === 'function') {
    const origAssemble = service.assemble
    let active = true

    const wrappedAssemble = async function codexCompatSystemPromptAssemble(assembleCtx = {}) {
      const res = await origAssemble.call(this, assembleCtx)
      if (!active) return res
      const agent = assembleCtx?.agent ?? assembleCtx?.scope
      if (!isTargetPresetAgent(ctx, agent, config.targetPreset)) {
        return res
      }
      if (!Array.isArray(res?.sections) || res.sections.length === 0) {
        return res
      }

      const sections = disableTeams
        ? res.sections.filter(section => !section.name?.startsWith('agent-teams:'))
        : res.sections
      const filtered = sections.length !== res.sections.length
      if (!sections.length) return rebuildAssemblyWithSections(service, assembleCtx, res, sections)
      const first = sections[0]
      const baseText = interpolateSectionText(first, res.variables ?? {})
      let nextText = baseText

      if (
        config.enableDshSchedule &&
        Array.isArray(res.tools) &&
        res.tools.some((t) => t?.name === 'schedule_create' || t?.name === 'schedule_edit') &&
        !nextText.includes(DSH_SCHEDULE_GUIDANCE)
      ) {
        nextText += `\n\n${DSH_SCHEDULE_GUIDANCE}`
      }

      if (!filtered && nextText === baseText) {
        return res
      }

      const nextSections = [{ ...first, text: nextText, interpolate: false }, ...sections.slice(1)]
      return rebuildAssemblyWithSections(service, assembleCtx, res, nextSections)
    }

    ctx.effect(() => {
      const restore = overrideMethod(service, 'assemble', wrappedAssemble)
      return () => {
        active = false
        restore()
      }
    }, 'codex-compat.systemPromptAssemble()')
  }
}
