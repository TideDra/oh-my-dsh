import { importDshPackage, overrideMethod } from './dsh-deps.js'
import { registerUnifiedExecTools } from './unified-exec.js'
import { registerApplyPatchTool } from './patch-tool.js'
import { registerUpdatePlanTool } from './plan-tool.js'
import { registerViewImageTool } from './view-image.js'
import { registerCodeModeTools } from './code-mode.js'
import {
  decorateCodexWireToolSchemas,
  getPendingEnvelopesSnapshot,
  registerClockCurrTimeTool,
  registerClockSleepTool,
  registerCollaborationTools,
  registerRequestUserInputTools,
  registerSendMessageToUserAsyncTool,
} from './collab-tools.js'
import { registerEnvironmentContext, registerEnvironmentInfoTool } from './env-context.js'
import { registerAsyncQuestions } from './async-questions.js'
import { registerCodexUltraControl } from './ultra-control.js'
import { installCodexCompactionPromptHook } from './compaction-hook.js'
import { installCodexResponsesWireAdapter } from './responses-wire-adapter.js'
import {
  CODEX_SYSTEM_PROMPT,
  modelSupportsClockTools,
  modelSupportsListAgentModels,
  modelSupportsMultiAgentInCodeMode,
  resolveAsyncUserMessageTool,
  resolveCodexToolMode,
  selectCodexBaseInstructions,
} from './prompts.js'

export const name = 'codex-mode'

export const inject = [
  'tools',
  'fs',
  'systemPrompt',
  'workingDirectory',
  'sessionProjections',
]

function resolveModelIdFromStepContext(ctx, stepCtx) {
  return (
    stepCtx?.modelSelection?.model ??
    stepCtx?.agent?.model?.current?.()?.model ??
    stepCtx?.agent?.session?.requestHeader()?.config?.model ??
    stepCtx?.agent?.options?.model ??
    ctx.get('agentDefaultModel')?.currentSelection?.()?.model ??
    'gpt-6.3-astra'
  )
}

/**
 * Mount the 100% verbatim OpenAI Codex CLI (`rust-v0.177.4`) Harness composition into either
 * a Web Agent Preset scope (`preset-codex`) or a Headless Host plane (`headless.patch.yml`).
 *
 * Mirrors Codex CLI's exact `spec_plan.rs` & `models.json` routing:
 * - `gpt-6*`: Verbatim sub-family `base_instructions` + `CodeModeOnly`
 *   (`exec`, `wait`, `sleep` [on GPT-6], plus `collaboration` tools `spawn_agent`,
 *   `send_message`, `followup_task`, `wait_agent`, `interrupt_agent`, `list_agents`).
 * - Non-CodeMode models : Generic `prompt.md`
 *   instructions + `Direct` tools (`exec_command`, `write_stdin`, `apply_patch`, `view_image`,
 *   optional `update_plan`, plus `collaboration` tools).
 * - `reasoningEffort === "ultra"` (and ONLY `"ultra"`, never `"max"`): Dynamically activates
 *   Codex's verbatim proactive `<multi_agent_mode>` developer instructions.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Record<string, any>} config
 */
export async function apply(ctx, config = {}) {
  const [{ scopeOf, scopeChainOf, scopeParentOf }, { PERSONA_PREFIX_SECTION }, toolsPipeline] = await Promise.all([
    importDshPackage('@deepseek-ai/dsh-scope', ctx),
    importDshPackage('@deepseek-ai/dsh-system-prompt', ctx),
    importDshPackage('@deepseek-ai/dsh-tools/pipeline', ctx).catch(() => null),
  ])

  const configuredToolMode = config.toolMode ?? 'auto'
  const enableUnifiedExec = config.enableUnifiedExec ?? true
  const enableApplyPatch = config.enableApplyPatch ?? true
  // Matches `codex-rs/core/src/config/mod.rs:2857`: `update_plan` defaults to `false` unless explicitly enabled!
  const enableUpdatePlan = config.enableUpdatePlan ?? false
  const enableViewImage = config.enableViewImage ?? true
  const enableCodeMode = config.enableCodeMode ?? true
  const enableRequestUserInput = config.enableRequestUserInput ?? true
  const enableClockSleep = config.enableClockSleep ?? true
  const enableCollaboration = config.enableCollaboration ?? true
  const enableEnvironmentContext = config.enableEnvironmentContext ?? true
  const hideWorkingDirectoryTool = config.hideWorkingDirectoryTool ?? true
  const installCompleteSystemPrompt = config.installCompleteSystemPrompt ?? true
  const collaborationMode = config.collaborationMode === 'plan' ? 'plan' : 'default'
  const personality = config.personality
  const concurrencySlots = config.concurrencySlots ?? 4

  const isCodeModeStep = (stepCtx) =>
    resolveCodexToolMode(resolveModelIdFromStepContext(ctx, stepCtx), configuredToolMode) ===
    'code_mode_only'

  const isDirectModeStep = (stepCtx) =>
    resolveCodexToolMode(resolveModelIdFromStepContext(ctx, stepCtx), configuredToolMode) ===
    'direct'

  const isClockSupportedStep = (stepCtx) =>
    modelSupportsClockTools(resolveModelIdFromStepContext(ctx, stepCtx))

  const isRootStep = (stepCtx) => {
    const header = stepCtx?.agent?.session?.header
    if (!header) return true
    return header.origin !== 'subagent' && (header.delegationDepth ?? 0) === 0
  }

  // DSH 0.2.3+ `AgentToolRegistry` host + local Direct tool definitions map so `code-mode.js` and
  // `unified-exec.js` can invoke hidden Direct tools (`apply_patch`, `exec_command`, `write_stdin`)
  // even when they are not exposed on the agent's model-facing root registry.
  const AgentToolRegistryCtor = toolsPipeline?.AgentToolRegistry ?? null
  const useAgentToolRegistry =
    typeof AgentToolRegistryCtor === 'function' && typeof ctx.tools.include === 'function'
  const agentToolRegistry = useAgentToolRegistry ? new AgentToolRegistryCtor() : null
  const conditionalToolEntries = new Map()
  const localToolDefs = new Map()
  let registryIncluded = false
  const myScope = scopeOf(ctx)
  const ownedAgentIds = new Set()
  const disposedAgents = new WeakSet()
  const isOwnedCodexAssemble = (assembleCtx) => {
    if (myScope === undefined) return true
    const candidate = assembleCtx?.agent ?? assembleCtx?.scope
    if (!candidate) return false
    if (candidate === myScope) return true
    try {
      if (typeof candidate === 'object' && disposedAgents.has(candidate)) return false
      const currentScope = (candidate.ctx && scopeOf(candidate.ctx)) ?? scopeOf(candidate)
      if (currentScope !== undefined) {
        if (currentScope === myScope) return true
        if (typeof scopeChainOf === 'function') return scopeChainOf(currentScope).includes(myScope)
        if (typeof scopeParentOf === 'function') {
          for (let parent = scopeParentOf(currentScope); parent !== undefined; parent = scopeParentOf(parent)) {
            if (parent === myScope) return true
          }
          return false
        }
      }
      // Older hosts without scope ancestry must rely on their routed lifecycle events.
      return typeof candidate === 'object' && candidate.id !== undefined && ownedAgentIds.has(String(candidate.id))
    } catch {
      return false
    }
  }

  const syncToolsForAgent = (agent, stepCtxOverride) => {
    if (!agentToolRegistry || !agent || typeof agent !== 'object') return
    const stepCtx = stepCtxOverride ?? {
      agent,
      modelSelection: agent.model?.current?.(),
    }
    const allowed = []
    for (const [toolName, predicate] of conditionalToolEntries) {
      try {
        if (!predicate || predicate(stepCtx)) {
          allowed.push(toolName)
        }
      } catch {}
    }
    agentToolRegistry.set(agent, allowed)
  }

  const syncAllAgents = () => {
    if (!agentToolRegistry) return
    const agentsSvc = ctx.get('agents')
    if (!agentsSvc || typeof agentsSvc.list !== 'function') return
    for (const agent of agentsSvc.list()) {
      syncToolsForAgent(agent)
    }
  }

  const toolHost = {
    getLocalTool(toolName) {
      return localToolDefs.get(toolName)
    },
    syncToolsForAgent,
    syncAllAgents,
    register(def, predicate, targetCtx = ctx) {
      localToolDefs.set(def.name, def)
      if (predicate && agentToolRegistry) {
        targetCtx.effect(() => {
          const dispose = agentToolRegistry.register(def)
          conditionalToolEntries.set(def.name, predicate)
          if (registryIncluded) syncAllAgents()
          return () => {
            conditionalToolEntries.delete(def.name)
            dispose()
          }
        }, `codex-mode.tool.${def.name}`)
      } else if (predicate) {
        targetCtx.tools.register(def, { when: predicate })
      } else {
        targetCtx.tools.register(def)
      }
    },
  }

  // 1. CodeModeOnly top-level tools (`exec` + `wait`)
  if (enableCodeMode && configuredToolMode !== 'direct') {
    await registerCodeModeTools(ctx, {
      enableRequestUserInput,
      toolHost,
      isOwnedAssemble: isOwnedCodexAssemble,
      when: configuredToolMode === 'code_mode_only' ? undefined : isCodeModeStep,
      catalogFormat: config.catalogFormat,
      codeModeAllToolsSchema: config.codeModeAllToolsSchema,
      deferCurrentTimeTool: config.deferCurrentTimeTool,
      multiAgentToolsInCodeMode: config.multiAgentToolsInCodeMode ?? false,
      unifiedImageBudget: config.unifiedImageBudget ?? true,
      incrementalExecEnabled: config.incrementalExecEnabled,
    })
  }

  // 1b. `DirectModelOnly` interactive tools (`request_user_input`, GPT-6 root-only `request_user_input_async`,
  //     and GPT-6.3 root-only `send_message_to_user_async`)
  if (enableRequestUserInput) {
    if (config.interactive !== false && ctx.get('userQuestions')) await registerAsyncQuestions(ctx)
    const isAsyncUserInputSupportedStep = (stepCtx) =>
      isClockSupportedStep(stepCtx) && isRootStep(stepCtx)
    await registerRequestUserInputTools(ctx, {
      toolHost,
      collaborationMode,
      whenRequestUserInput: (stepCtx) => !isClockSupportedStep(stepCtx) && isRootStep(stepCtx),
      whenRequestUserInputAsync: isAsyncUserInputSupportedStep,
    })
    if (config.enableSendMessageToUserAsync ?? true) {
      await registerSendMessageToUserAsyncTool(ctx, {
        toolHost,
        when: (stepCtx) =>
          resolveAsyncUserMessageTool(resolveModelIdFromStepContext(ctx, stepCtx)) ===
            'functions.send_message_to_user_async' && isRootStep(stepCtx),
      })
    }
  }

  // 2. Top-level `sleep` (`clock.sleep`) — `DirectModelOnly` on GPT-6 models (`experimental_supported_tools` includes `"clock"`)
  //    Plus `curr_time` (`clock.curr_time`) — `Direct` on GPT-6 models when running in Direct mode.
  if (enableClockSleep) {
    await registerClockSleepTool(ctx, {
      toolHost,
      when: isClockSupportedStep,
    })
    await registerClockCurrTimeTool(ctx, {
      toolHost,
      when: (stepCtx) => isClockSupportedStep(stepCtx) && isDirectModeStep(stepCtx),
    })
  }

  // 3. Direct capabilities (`exec_command`, `write_stdin`, `apply_patch`, `update_plan`, `view_image`).
  //    Hidden from top-level model schemas in `code_mode_only` while remaining callable inside `exec`'s `tools.*`
  //    via `toolHost.getLocalTool(...)`!
  const directWhenOption =
    configuredToolMode === 'direct'
      ? { toolHost }
      : configuredToolMode === 'code_mode_only'
        ? { toolHost, when: () => false }
        : { toolHost, when: isDirectModeStep }

  if (enableUnifiedExec) {
    await registerUnifiedExecTools(ctx, directWhenOption)
  }

  let hasExistingApplyPatch = false
  try {
    hasExistingApplyPatch = ctx.tools.get('apply_patch', scopeOf(ctx)) !== undefined
  } catch {
    hasExistingApplyPatch = false
  }
  if (enableApplyPatch && !hasExistingApplyPatch) {
    await registerApplyPatchTool(ctx, directWhenOption)
  }

  if (enableUpdatePlan) {
    await registerUpdatePlanTool(ctx, {
      ...directWhenOption,
      collaborationMode,
    })
  }

  if (enableViewImage) {
    await registerViewImageTool(ctx, {
      ...directWhenOption,
      canRequestOriginalImageDetail: config.canRequestOriginalImageDetail,
      unifiedImageBudget: config.unifiedImageBudget,
    })
  }

  if (config.enableEnvironmentInfoTool === true) {
    await registerEnvironmentInfoTool(ctx, {
      environmentId: config.environmentId,
      networkAccess: config.networkAccess,
    })
  }

  // 4. Multi-Agent V2 `collaboration` tools (`spawn_agent`, `send_message`, `followup_task`,
  //    `wait_agent`, `interrupt_agent`, `list_agents`, plus optional `list_agent_models` and V3 `stop_agent`)
  if (enableCollaboration) {
    await registerCollaborationTools(ctx, {
      toolHost,
      concurrencySlots,
      enableListAgentModels: config.enableListAgentModels === true,
      whenListAgentModels:
        config.enableListAgentModels === false
          ? undefined
          : (stepCtx) =>
              config.enableListAgentModels === true ||
              modelSupportsListAgentModels(resolveModelIdFromStepContext(ctx, stepCtx)),
      exposeServiceTier: config.exposeServiceTier ?? false,
      exposeEnvironmentIds: config.exposeEnvironmentIds ?? false,
      hideModelCatalogInContext: config.hideModelCatalogInContext ?? false,
      multiAgentVersion: config.multiAgentVersion ?? 'v2',
      enableStopAgent: config.enableStopAgent ?? false,
      availableModels: config.availableModels,
    })
  }

  // Scope admission is also needed by CodeMode when the host lacks the
  // optional AgentToolRegistry or tools.include API.
  ctx.on('agent/created', ({ agent }) => {
    if (agent && typeof agent === 'object' && agent.id !== undefined) {
      disposedAgents.delete(agent)
      ownedAgentIds.add(String(agent.id))
    }
    syncToolsForAgent(agent)
  })
  ctx.on('agent/disposed', ({ agent }) => {
    if (agent && typeof agent === 'object' && agent.id !== undefined) {
      disposedAgents.add(agent)
      ownedAgentIds.delete(String(agent.id))
    }
  })

  if (agentToolRegistry) {
    ctx.effect(() => ctx.tools.include(agentToolRegistry), 'codex-mode.agentToolRegistry()')
    registryIncluded = true
    syncAllAgents()
    ctx.on('session/event', (session, event) => {
      if (
        event?.type !== 'model/selection' &&
        event?.type !== 'request/header' &&
        event?.type !== 'agent-preset/selected'
      ) {
        return
      }
      const agent = ctx.get('agents')?.get?.(session.id)
      if (agent) syncToolsForAgent(agent)
    })
    if (ctx.systemPrompt && typeof ctx.systemPrompt.assemble === 'function') {
      const service = ctx.systemPrompt
      let active = true
      ctx.effect(() => {
        const restore = overrideMethod(service, 'assemble', (origAssemble) => async function codexSyncBeforeAssemble(assembleCtx = {}) {
          if (!isOwnedCodexAssemble(assembleCtx)) {
            return origAssemble.call(this, assembleCtx)
          }
          const agent = assembleCtx?.agent ?? assembleCtx?.scope
          if (agent && typeof agent === 'object' && 'id' in agent) {
            try {
              syncToolsForAgent(agent, assembleCtx)
            } catch {}
          }
          const res = await origAssemble.call(this, assembleCtx)
          if (active && isOwnedCodexAssemble(assembleCtx) && res && Array.isArray(res.tools)) {
            return {
              ...res,
              tools: decorateCodexWireToolSchemas(res.tools),
            }
          }
          return res
        })
        return () => {
          active = false
          restore()
        }
      }, 'codex-mode.syncBeforeAssemble()')
    }
  }

  // 5. Session-local, mutually exclusive Ultra and Persistent controls.
  const enableUltraToggle = config.enableUltraToggle ?? (scopeOf(ctx) !== undefined)
  let ultraProjectionHandle
  if (enableUltraToggle) {
    ultraProjectionHandle = await registerCodexUltraControl(ctx, config)
  }

  // 5b. Incremental cache-preserving Codex `WorldState`
  if (enableEnvironmentContext) {
    await registerEnvironmentContext(ctx, {
      ...config,
      enableUpdatePlan,
      ultraProjectionHandle,
    })
  }

  // 5c. Verbatim Codex Context Compaction prompt hook (`SUMMARIZATION_PROMPT` + `SUMMARY_PREFIX` + `compact_pending_input`)
  if (config.enableCodexCompactionPrompt ?? true) {
    await installCodexCompactionPromptHook(ctx, {
      copilotPressure: config.enableResponsesWireAdapter !== false,
      nativePressure: config.enableResponsesWireAdapter !== false && !config.preserveMaxOutputTokens && !config.maxOutputTokens,
      getPendingMailboxItems: (agent) => {
        if (!agent?.id) return []
        return getPendingEnvelopesSnapshot(agent.id).map((env) => ({
          role: 'user',
          source: { kind: 'codex-subagent-mail' },
          content: [
            {
              type: 'text',
              text: `Message Type: ${env.messageType}\nTask name: ${env.recipientPath}\nSender: ${env.senderPath}\nPayload:\n${env.payload}`,
            },
          ],
        }))
      },
    })
  }

  // 5d. Scoped OpenAI Responses wire adapter (P0 custom exec Lark grammar & additional_tools,
  //     P1 top-level params / developer-role WorldState / lossless PNG, P2 immediate abort)
  if (config.enableResponsesWireAdapter ?? true) {
    await installCodexResponsesWireAdapter(ctx, { ...config, ultraProjectionHandle })
  }

  // 6. Hide legacy host-level `working_directory` in scoped preset contexts (no-op on DSH >=0.2.2-rc.3)
  if (hideWorkingDirectoryTool && scopeOf(ctx) !== undefined) {
    const hasWorkingDirTool = () => {
      try {
        return ctx.tools.get('working_directory') !== undefined
      } catch {
        return false
      }
    }
    const applyRestriction = () => {
      if (hasWorkingDirTool()) {
        try {
          return ctx.tools.restrict({ deny: ['working_directory'] })
        } catch {
          return undefined
        }
      }
      return undefined
    }
    let activeDispose = applyRestriction()
    const offChange =
      activeDispose !== undefined
        ? undefined
        : ctx.on('tools/change', () => {
            if (activeDispose === undefined && hasWorkingDirTool()) {
              activeDispose = applyRestriction()
              offChange?.()
            }
          })
    ctx.effect(() => () => {
      offChange?.()
      activeDispose?.()
    }, 'codex-mode.restrictWorkingDirectory()')
  }

  // 7. Dynamic model-aware verbatim Codex System Prompt (`complete: true`)
  if (installCompleteSystemPrompt) {
    const isScoped = scopeOf(ctx) !== undefined
    const sectionName = isScoped ? PERSONA_PREFIX_SECTION : 'codex:complete-system-prompt'
    ctx.effect(
      () =>
        ctx.systemPrompt.section({
          name: sectionName,
          order: 0,
          interpolate: false,
          complete: true,
          text: (promptCtx) => {
            if (
              typeof config.customSystemPrompt === 'string' &&
              config.customSystemPrompt.trim().length > 0
            ) {
              return config.customSystemPrompt
            }
            const modelId = resolveModelIdFromStepContext(ctx, promptCtx)
            const effectiveToolMode = resolveCodexToolMode(modelId, configuredToolMode)
            return selectCodexBaseInstructions(modelId, {
              includeUpdatePlan: enableUpdatePlan,
              personality,
              toolMode: effectiveToolMode,
            })
          },
        }),
      'codex-mode.completeSystemPrompt()',
    )
    ctx.systemPrompt.suppressRuntimeContext()
  }
}

export { CODEX_SYSTEM_PROMPT, modelSupportsMultiAgentInCodeMode, resolveCodexToolMode, selectCodexBaseInstructions }
