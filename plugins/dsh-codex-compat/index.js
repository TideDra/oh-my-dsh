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

const DSH_SCHEDULE_GUIDANCE =
  "Only create or modify scheduled tasks at the user's explicit request; prior explicit user authorization for the running scheduled task remains valid."

export const name = 'codex-compat'
export const inject = ['agents', 'tools', 'systemPrompt']

export const Config = z.object({
  targetPreset: z.string().default('codex'),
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
    enableDshSchedule: rawConfig.enableDshSchedule !== false,
  }

  const toolSchedulePlugin = config.enableDshSchedule
    ? await loadDshToolSchedulePlugin(ctx)
    : null

  const mountedScheduleForks = new Map() // agentId -> forkDispose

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
        try {
          prev.dispose?.()
        } catch {}
      }
      return
    }

    if (mountedScheduleForks.has(id)) return
    try {
      const fork = agent.ctx.plugin(toolSchedulePlugin)
      mountedScheduleForks.set(id, fork)
    } catch {}
  }

  // Attach to already-live root agents (supporting hot-install without restart)
  try {
    for (const liveAgent of ctx.agents.roots()) {
      syncAgentScheduleTools(liveAgent)
    }
  } catch {}

  const offCreated = ctx.on('agent/created', ({ agent }) => {
    syncAgentScheduleTools(agent)
  })

  const offDisposed = ctx.on('agent/disposed', ({ agent }) => {
    if (!agent) return
    const id = String(agent.id)
    const schedFork = mountedScheduleForks.get(id)
    if (schedFork) {
      mountedScheduleForks.delete(id)
      try {
        schedFork.dispose?.()
      } catch {}
    }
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
    offPresetSelected?.()
    for (const fork of [...mountedScheduleForks.values()]) {
      try {
        fork.dispose?.()
      } catch {}
    }
    mountedScheduleForks.clear()
  }, 'codex-compat.dshSchedule()')

  // Forward DSH `tool:schedule` guidance into `codex`'s `complete: true` system prompt assembly.
  if (typeof ctx.systemPrompt.assemble === 'function') {
    const origAssemble = ctx.systemPrompt.assemble.bind(ctx.systemPrompt)

    const wrappedAssemble = async function codexCompatSystemPromptAssemble(assembleCtx = {}) {
      const res = await origAssemble(assembleCtx)
      const agent = assembleCtx?.agent ?? assembleCtx?.scope
      if (!isTargetPresetAgent(ctx, agent, config.targetPreset)) {
        return res
      }
      if (!Array.isArray(res?.sections) || res.sections.length === 0) {
        return res
      }

      const first = res.sections[0]
      let nextText = String(first?.text ?? '')

      if (
        config.enableDshSchedule &&
        Array.isArray(res.tools) &&
        res.tools.some((t) => t?.name === 'schedule_create' || t?.name === 'schedule_edit') &&
        !nextText.includes(DSH_SCHEDULE_GUIDANCE)
      ) {
        nextText += `\n\n${DSH_SCHEDULE_GUIDANCE}`
      }

      if (nextText === first?.text) {
        return res
      }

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
    }, 'codex-compat.systemPromptAssemble()')
  }
}
