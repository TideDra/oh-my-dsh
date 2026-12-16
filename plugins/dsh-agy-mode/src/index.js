import { withValidatedArguments } from './tool-validation.js'
import { importDshPackage } from './dsh-deps.js'
import { installAgyCompactionHook } from './compaction-hook.js'
import { registerAgyEnvelopesAndLifecycle } from './envelopes.js'
import { registerAgyFilesystemTools } from './fs-tools.js'
import {
  cleanupAgySessionState,
  ensureAgySessionState,
  getAgySessionByAgentId,
  listAllActiveAgySessions,
} from './session-state.js'
import { registerAgySubagentTools } from './subagent-tools.js'
import { registerAgyStepsTool } from './steps-tool.js'
import { registerAgyTaskAndCommandTools } from './task-manager.js'
import { installAgyWireBridge, installEnvelopeProjection } from './wire-bridge.js'
import { registerAgyWorkflowSwarmSearchAskTools } from './workflow-swarm-tools.js'

export const name = 'agy-mode'

export const inject = [
  'agents',
  'tools',
  'fs',
  'systemPrompt',
  'workingDirectory',
]

/**
 * Mount the Google Antigravity CLI (`agy 1.5.30`, internal engine `jetski/cortex`)
 * Harness composition into either:
 * 1) A strictly isolated Web Agent Preset scope (`preset-agy` in `cordis.patch.yml`), OR
 * 2) A Headless CLI / Harbor benchmark plane (`headless.patch.yml`).
 *
 * Guarantees:
 * - Zero custom prompt additions or benchmark hacks: `systemInstruction` matches `agy 1.5.30`
 *   XML blocks byte-for-byte;
 * - Exact 15 native `agy 1.5.30` tools (and optional `finish` ONLY when `jsonSchema` is set),
 *   preserving every parameter name's exact PascalCase / camelCase / snake_case;
 * - Zero cross-preset leakage: other presets (`standard`, `cordis`, `codex`) and global UI
 *   dropdowns remain 100% untouched.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Record<string, any>} config
 */
export async function apply(ctx, config = {}) {
  const [{ scopeChainOf, scopeOf }, { PERSONA_PREFIX_SECTION }, toolsPipeline] = await Promise.all([
    importDshPackage('@deepseek-ai/dsh-scope', ctx),
    importDshPackage('@deepseek-ai/dsh-system-prompt', ctx),
    importDshPackage('@deepseek-ai/dsh-tools/pipeline', ctx).catch(() => null),
  ])

  const mountScope = scopeOf(ctx)
  const isScopedPreset = mountScope !== undefined

  /**
   * Determine whether `agent` belongs to this mounted `agy-mode` instance:
   * - In Headless CLI (`mountScope === undefined`), every agent in the process runs in `agy-mode`.
   * - In Web / Desktop (`mountScope !== undefined`), ONLY agents whose scope chain contains
   *   `mountScope` (or were spawned as a child of a registered `preset-agy` session) match!
   */
  const isOwnedAgyAgent = (agent) => {
    if (!agent) return false
    if (!isScopedPreset) return true
    // A retained revision and its replacement have the same preset name.
    // A bound scope is authoritative, including after a blank session moves.
    const chain = scopeChainOf?.(agent) ?? []
    if (chain.includes(mountScope)) return true
    if (chain.length > 1) return false
    const state = getAgySessionByAgentId(agent.id)
    if (state?.agent === agent) return state.owner === ctx
    const presetSvc = ctx.get('agentPresets')
    if (presetSvc && agent.session && presetSvc.presetForSession(agent.session) === 'agy') {
      return true
    }
    return false
  }

  // 1. Register all 15 verbatim `agy 1.5.30` tools (+ conditional `finish` when `jsonSchema` is set)
  //    using DSH 0.2.3+ `AgentToolRegistry` (with fallback to legacy `ctx.tools.register` if absent)
  const AgentToolRegistryCtor = toolsPipeline?.AgentToolRegistry ?? null
  const useAgentToolRegistry =
    typeof AgentToolRegistryCtor === 'function' && typeof ctx.tools.include === 'function'
  const agentToolRegistry = useAgentToolRegistry ? new AgentToolRegistryCtor() : null
  const conditionalToolEntries = []

  const syncToolsForAgent = (agent) => {
    if (!agentToolRegistry || !agent || typeof agent !== 'object') return
    if (!isOwnedAgyAgent(agent)) {
      agentToolRegistry.set(agent, [])
      return
    }
    const state = ensureAgySessionState(ctx, agent, config)
    const allowed = []
    for (const entry of conditionalToolEntries) {
      try {
        if (!entry.predicate || entry.predicate(agent, state)) {
          allowed.push(entry.name)
        }
      } catch {}
    }
    agentToolRegistry.set(agent, allowed)
  }

  const toolHost = {
    syncToolsForAgent,
    register(definition, predicate) {
      const def = withValidatedArguments(definition)
      if (agentToolRegistry) {
        ctx.effect(() => agentToolRegistry.register(def), `agy-mode.tool.${def.name}`)
        conditionalToolEntries.push({ name: def.name, predicate })
      } else {
        ctx.tools.register(
          def,
          predicate
            ? {
                when: (stepCtx) => {
                  const agent = stepCtx?.agent
                  const state = agent ? ensureAgySessionState(ctx, agent, config) : null
                  return predicate(agent, state)
                },
              }
            : undefined,
        )
      }
    },
  }

  await registerAgyFilesystemTools(ctx, config, toolHost)
  await registerAgyTaskAndCommandTools(ctx, config, toolHost)
  await registerAgyStepsTool(ctx, config, toolHost)
  await registerAgySubagentTools(ctx, config, toolHost)
  await registerAgyWorkflowSwarmSearchAskTools(ctx, config, toolHost)

  if (agentToolRegistry) {
    ctx.effect(() => ctx.tools.include(agentToolRegistry), 'agy-mode.agentToolRegistry()')
    for (const agent of ctx.agents.list()) {
      if (isOwnedAgyAgent(agent)) syncToolsForAgent(agent)
    }
    ctx.on('agent/created', ({ agent }) => {
      if (isOwnedAgyAgent(agent)) syncToolsForAgent(agent)
    })
  }

  // session/event is already routed to the new preset. The registry's
  // unscoped selection notification reaches the outgoing preset as well,
  // so its adapter stops projecting AGY tool order onto the next request.
  ctx.on('agent-preset/selected', (sessionId) => {
    const agent = ctx.agents.get(sessionId)
    if (!agent) return
    if (isOwnedAgyAgent(agent)) return syncToolsForAgent(agent)
    const state = getAgySessionByAgentId(agent.id)
    if (state?.owner !== ctx || state.agent !== agent) return
    agentToolRegistry?.set(agent, [])
    return cleanupAgySessionState(state)
  })

  // 2. Only when `config.restrictGlobalTools === true`, mask inherited Host global tools;
  //    in Web `preset-agy` (`restrictGlobalTools: false`), all Host-mounted global tools remain visible!
  if (Boolean(config.restrictGlobalTools) && isScopedPreset) {
    let activeRestrictionDispose = null

    const refreshGlobalToolMask = () => {
      activeRestrictionDispose?.()
      activeRestrictionDispose = null
      let restrictable = []
      try {
        // Compute restrictable global names visible above this preset scope
        const globalSchemas =
          typeof ctx.tools.getAll === 'function'
            ? ctx.tools.getAll(undefined)
            : ctx.tools.schemas(undefined)
        restrictable = globalSchemas
          .map((s) => s.name)
          .filter((n) => n !== 'run_code')
      } catch {
        restrictable = []
      }
      if (restrictable.length > 0) {
        try {
          activeRestrictionDispose = ctx.tools.restrict({ deny: restrictable })
        } catch {
          activeRestrictionDispose = null
        }
      }
    }

    refreshGlobalToolMask()
    const offToolsChange = ctx.on('tools/change', () => {
      refreshGlobalToolMask()
    })
    ctx.effect(() => () => {
      offToolsChange?.()
      activeRestrictionDispose?.()
    }, 'agy-mode.restrictInheritedGlobalTools()')
  }

  // 3. Install `<USER_REQUEST>` / `<ADDITIONAL_METADATA>` / `<USER_SETTINGS_CHANGE>` / `<SYSTEM_MESSAGE>`
  //    envelopes, Reactive Wakeup `turn-stopping` bridge, 10-image FIFO protection, and transcript logging
  const projectEnvelopes = (config.enableWireBridge ?? true) && installEnvelopeProjection(ctx)
  await registerAgyEnvelopesAndLifecycle(ctx, { ...config, projectEnvelopes, syncToolsForAgent }, isOwnedAgyAgent)

  // 4. Install verbatim Checkpointer / `/compact` 7-section `<summary>` -> `<CONTEXT_SUMMARY>` hook
  if (config.enableCompactionHook ?? true) {
    await installAgyCompactionHook(ctx)
  }

  // 4b. Install zero-fetch-patching Wire Bridge (native 15-tool order at `systemPrompt.assemble` +
  //     public `pi-ai` `onPayload`/`onProviderStreamEvent` CAPI hooks ONLY for raw `PiAiAdapter`,
  //     leaving `globalThis.fetch` and `dsh-copilot-live` 100% untouched!)
  if (config.enableWireBridge ?? true) {
    installAgyWireBridge(ctx, isOwnedAgyAgent, syncToolsForAgent)
  }

  // 5. Install byte-exact static XML `systemInstruction` (`complete: true` + `suppressRuntimeContext()`).
  const sectionName = isScopedPreset ? PERSONA_PREFIX_SECTION : 'agy:complete-system-prompt'
  ctx.effect(
    () =>
      ctx.systemPrompt.section({
        name: sectionName,
        order: 0,
        interpolate: false,
        complete: true,
        text: (promptCtx) => {
          const agent = promptCtx?.agent ?? promptCtx?.scope
          if (agent && typeof agent === 'object' && 'id' in agent && 'session' in agent) {
            const state = ensureAgySessionState(ctx, agent, config)
            return state.staticSystemInstruction
          }
          // Fallback for static inspection without a live Agent instance
          const previewState = ensureAgySessionState(
            ctx,
            { id: '00000000-0000-4000-8000-000000000000', session: {} },
            config,
          )
          const text = previewState.staticSystemInstruction
          void cleanupAgySessionState(previewState, { killNonDaemonTasks: false })
          return text
        },
      }),
    'agy-mode.completeSystemPrompt()',
  )
  ctx.systemPrompt.suppressRuntimeContext()

  // 6. Clean up non-daemon background process groups when an owned session is disposed or process exits,
  //    while keeping `IsDaemon: true` background servers detached and alive!
  ctx.on('agent/disposed', ({ agent }) => {
    const state = agent ? getAgySessionByAgentId(agent.id) : undefined
    if (state?.owner === ctx && state.agent === agent) {
      void cleanupAgySessionState(state, { killNonDaemonTasks: true })
    }
  })

  const signalActiveNonDaemonTasks = (sig = 'SIGTERM') => {
    for (const state of listAllActiveAgySessions(ctx)) {
      for (const task of state.tasks.values()) {
        if (task.status !== 'RUNNING' && !task.closing) continue
        if (task.isDaemon) {
          try {
            task.detachForExit?.()
          } catch {}
        } else if (typeof task.pid === 'number' && task.pid > 0) {
          try {
            process.kill(-task.pid, sig)
          } catch {
            try {
              process.kill(task.pid, sig)
            } catch {}
          }
        }
      }
    }
  }
  const onProcessExit = () => {
    // At Node's final synchronous `exit` tick (after graceful async `fiber.dispose()` has completed
    // or was bypassed by abrupt `SIGHUP` / `process.exit`), ensure ZERO non-daemon survivors remain!
    signalActiveNonDaemonTasks('SIGTERM')
    signalActiveNonDaemonTasks('SIGKILL')
  }
  const onSigterm = () => {
    signalActiveNonDaemonTasks('SIGTERM')
    if (process.listenerCount('SIGTERM') <= 1) {
      process.exit(143)
    }
  }
  const onSigint = () => {
    signalActiveNonDaemonTasks('SIGTERM')
    if (process.listenerCount('SIGINT') <= 1) {
      process.exit(130)
    }
  }
  const onSighup = () => {
    signalActiveNonDaemonTasks('SIGTERM')
    if (process.listenerCount('SIGHUP') <= 1) {
      process.exit(129)
    }
  }
  process.on('exit', onProcessExit)
  process.on('SIGTERM', onSigterm)
  process.on('SIGINT', onSigint)
  process.on('SIGHUP', onSighup)
  ctx.effect(
    () => async () => {
      signalActiveNonDaemonTasks('SIGTERM')
      process.off('exit', onProcessExit)
      process.off('SIGTERM', onSigterm)
      process.off('SIGINT', onSigint)
      process.off('SIGHUP', onSighup)
      for (const state of listAllActiveAgySessions(ctx)) {
        await cleanupAgySessionState(state, { killNonDaemonTasks: true })
      }
    },
    'agy-mode.teardownSessionTasks()',
  )
}

export * from './prompts.js'
export * from './schemas.js'
export * from './customization.js'
export * from './truncation.js'
export * from './steps-tool.js'
