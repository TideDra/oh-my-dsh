import childWire from './agy-child.json' with { type: 'json' }
import { makeFinishTool } from './finish.js'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { importDshPackage } from './dsh-deps.js'
import { formatSystemMessageEnvelope } from './prompts.js'
import {
  AGY_RESEARCH_6_TOOL_NAMES,
  AGY_MAIN_15_TOOL_NAMES,
  stripRootSchemaKeyword,
  getAgyMainToolSpecMap,
} from './schemas.js'
import {
  cleanupAgySessionState,
  deliverAgySystemMessage,
  ensureAgySessionState,
  getAgySessionByConversationId,
  notifySessionWakeup,
} from './session-state.js'
import {
  formatAgyTimestamp,
  formatAgyToolErrorWire,
} from './truncation.js'

const GENERIC_TEXT_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['text'],
  properties: {
    text: { type: 'string' },
  },
}

function isToolAdmittedForSession(ctx, stepCtx, toolName, pluginConfig) {
  const state = stepCtx?.agent ? ensureAgySessionState(ctx, stepCtx.agent, pluginConfig) : null
  if (!state || !state.allowedToolsSet) return true
  return state.allowedToolsSet.has(toolName)
}

// agentname.Validate runs before the duplicate/built-in lookup. Names
// are byte-limited, ASCII and case-sensitive, including leading spaces.
function invalidAgentName(name, defined) {
  const q = JSON.stringify(name)
  const n = Buffer.byteLength(name)
  if (n > 64) return `agent name ${q} is too long: ${n} bytes, limit is 64`
  if (name === '.' || name === '..') return `agent name ${q} is reserved`
  if (/[/\\]/.test(name)) return `agent name ${q} must not contain a path separator`
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name)) {
    return `agent name ${q} is invalid: it must start with a letter or digit and contain only letters, digits, '_', '-', and '.'`
  }
  if (defined.has(name)) return `agent ${q} already exists, please use a different name`
  if (['self', 'research', 'image-generator'].includes(name)) {
    return `agent ${q} is a reserved or built-in name, please use a different name`
  }
}

function prepareChildWorkspace(parentState, childConvId, workspaceMode = 'inherit') {
  const mode = workspaceMode || 'inherit'
  if (mode === 'inherit') {
    return {
      cwd: parentState.cwd,
      workspaces: [...parentState.workspaces],
      cleanup: null,
    }
  }

  const wsBase = join(parentState.appDataDir, 'workspaces', childConvId)
  mkdirSync(wsBase, { recursive: true })
  const targetDir = join(wsBase, 'repo')
  const isGit = existsSync(join(parentState.cwd, '.git'))

  if (mode === 'share' && isGit) {
    try {
      execFileSync('git', ['worktree', 'add', '--detach', targetDir], {
        cwd: parentState.cwd,
        stdio: 'ignore',
      })
      return {
        cwd: targetDir,
        workspaces: [targetDir],
        cleanup: () => {
          try {
            execFileSync('git', ['worktree', 'remove', '--force', targetDir], {
              cwd: parentState.cwd,
              stdio: 'ignore',
            })
          } catch {}
          rmSync(wsBase, { recursive: true, force: true })
        },
      }
    } catch {
      // Fallback to directory copy below
    }
  }

  if (mode === 'branch' && isGit) {
    try {
      execFileSync('git', ['clone', '--local', parentState.cwd, targetDir], {
        stdio: 'ignore',
      })
      return {
        cwd: targetDir,
        workspaces: [targetDir],
        cleanup: () => {
          rmSync(wsBase, { recursive: true, force: true })
        },
      }
    } catch {
      // Fallback to directory copy below
    }
  }

  try {
    cpSync(parentState.cwd, targetDir, { recursive: true })
  } catch (error) {
    rmSync(wsBase, { recursive: true, force: true })
    throw error
  }
  return {
    cwd: targetDir,
    workspaces: [targetDir],
    cleanup: () => {
      rmSync(wsBase, { recursive: true, force: true })
    },
  }
}

// Swarm helpers are independent agents even when they use their
// creator's temporary checkout. Count the users of that checkout and
// clean it only after the last one exits. A Git share also depends on
// its source repository while a local clone is self-contained.
function workspaceLifetime(workspace, parent, mode) {
  const dependency = mode === 'branch' ? null : parent.workspaceLifetime
  if (!workspace.cleanup && !dependency) return null
  dependency?.retain()
  let users = 1
  return {
    retain() { users++ },
    release() {
      if (users === 0 || --users) return
      try { workspace.cleanup?.() } finally { dependency?.release() }
    },
  }
}

export function resolveChildModelOptions(ctx, parentAgent, modelTier = 'inherit') {
  const current =
    parentAgent?.model?.current?.() ??
    parentAgent?.session?.requestHeader()?.config ??
    parentAgent?.options ??
    ctx.get('agentDefaultModel')?.currentSelection?.() ??
    {}
  const provider = current.provider
  const model = current.model
  const reasoningEffort = current.reasoningEffort
  const maxTokens = current.maxTokens

  // Model tiers observed on 1.5.30's Gemini API route. Inherit the DSH
  // provider, keeping the parent model and effort intact.
  const tiers = {
    flash: { model: 'gemini-3.8-flash', reasoningEffort: 'medium' },
    flash_lite: { model: 'gemini-3.1-flash-lite' },
    pro: { model: 'gemini-4-argon', reasoningEffort: 'high' },
  }
  if (Object.hasOwn(tiers, modelTier)) return { provider, ...tiers[modelTier] }

  if (
    typeof modelTier === 'string' &&
    modelTier.length > 0 &&
    modelTier !== 'inherit'
  ) {
    const parts = modelTier.match(/^(gemini-4-(?:hydrogen|neon|argon|carbon)|gemini-3\.[678]-flash)-(xhigh|high|medium|low)$/)
    return {
      provider,
      model: parts?.[1] ?? modelTier,
      ...(reasoningEffort === undefined && !parts ? {} : { reasoningEffort: parts?.[2] ?? reasoningEffort }),
      ...(maxTokens === undefined ? {} : { maxTokens }),
    }
  }

  return {
    ...(provider === undefined ? {} : { provider }),
    ...(model === undefined ? {} : { model }),
    ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
    ...(maxTokens === undefined ? {} : { maxTokens }),
  }
}

/**
 * Shared factory that spawns an isolated Antigravity child conversation (`invoke_subagent`,
 * `run_workflow` `agent()`, or `swarm` worker) across both Web `preset-agy` and Headless CLI!
 */
export async function spawnAgyChildConversation(
  ctx,
  parentState,
  pluginConfig,
  {
    typeName = 'self',
    role = 'Subagent',
    initialPrompt = null,
    initialSenderId = null,
    useUserRequestEnvelope = false,
    workspaceMode = 'inherit',
    modelTier = 'inherit',
    finishSchema = null,
    boardMember = null,
    customSystemPromptOverride = null,
    allowedToolsOverride = null,
    seedEvents = undefined,
    inheritedEventCount = undefined,
    parentSource = undefined,
    syncToolsForAgent = null,
  } = {},
) {
  const [{ SessionId, SessionLogOffset }, { installModelSelection }, { createUserMessage }] = await Promise.all([
    importDshPackage('@deepseek-ai/dsh-session', ctx),
    importDshPackage('@deepseek-ai/dsh-agent', ctx),
    importDshPackage('@deepseek-ai/dsh-llm', ctx),
  ])

  const childConvId = randomUUID()
  const childSessionId = SessionId(`session-${childConvId}`)
  if (!['inherit', 'branch', 'share'].includes(workspaceMode)) {
    throw new Error(`invalid workspace mode "${workspaceMode}"`)
  }
  if (parentState.disposed) throw new Error('parent session disposed')

  let subagentKind = 'self'
  let customSystemPrompt = null
  let allowedTools = null

  if (boardMember) {
    subagentKind = 'swarm'
    allowedTools = AGY_MAIN_15_TOOL_NAMES.filter(name =>
      !['send_message', 'invoke_subagent', 'define_subagent', 'manage_subagents'].includes(name))
    allowedTools.push('post_message', 'read_board', 'swarm_wait')
  } else if (customSystemPromptOverride !== null) {
    subagentKind = 'custom'
    customSystemPrompt = customSystemPromptOverride
    allowedTools = allowedToolsOverride
  } else if (typeName === 'self') {
    subagentKind = 'self'
    allowedTools = parentState.allowedToolsSet ? [...parentState.allowedToolsSet] : null
  } else if (typeName === 'research') {
    subagentKind = 'research'
    allowedTools = [...AGY_RESEARCH_6_TOOL_NAMES]
  } else if (typeName === 'image-generator') {
    subagentKind = 'image-generator'
    allowedTools = [...childWire.imageOrder]
  } else {
    const customDef = parentState.customSubagentDefs.get(typeName)
    if (!customDef) {
      throw new Error(`subagent ${JSON.stringify(typeName)} not found or not allowed to be invoked`)
    }
    subagentKind = 'custom'
    customSystemPrompt = customDef.systemPrompt
    const toolSet = new Set([
      'read_file',
      'search_web',
      'generate_image',
      'send_message',
      'schedule',
      'manage_task',
    ])
    if (customDef.enableWriteTools) {
      toolSet.add('write_file')
      toolSet.add('edit_file')
      toolSet.add('run_command')
    }
    if (customDef.enableSubagentTools) {
      toolSet.add('invoke_subagent')
      toolSet.add('define_subagent')
      toolSet.add('manage_subagents')
    }
    allowedTools = [...toolSet]
  }

  let childStateRef = null
  const makeChildFinish = schema => makeFinishTool(ctx, schema, { workflow: true })
  const finishSpec = finishSchema != null ? await makeChildFinish(finishSchema) : null
  if (finishSpec && subagentKind === 'self') subagentKind = 'workflow'
  let replaceFinish = null
  if (finishSpec && Array.isArray(allowedTools)) {
    allowedTools = [...allowedTools, 'finish']
  }

  const parentAgent = parentState.agent
  const parentPreset =
    ctx.get('agentPresets')?.presetForSession?.(parentAgent.session) ??
    parentAgent.session?.header?.agentPreset
  const effectiveTier = typeName === 'image-generator' && modelTier === 'inherit' ? 'flash' : modelTier
  const childModelOpts = resolveChildModelOptions(ctx, parentAgent, effectiveTier)
  if (modelTier !== 'inherit' || typeName === 'image-generator') {
    await ctx.get('llm').resolveModelInfo(childModelOpts.provider, childModelOpts.model, parentAgent.lifetimeSignal)
  }
  const nextDepth = (parentAgent.session?.header?.delegationDepth ?? 0) + 1

  const resolvedParentSource =
    parentSource && parentSource.sessionId !== undefined && typeof parentSource.endSeq === 'number'
      ? {
          sessionId: parentSource.sessionId,
          endSeq:
            typeof SessionLogOffset === 'function'
              ? SessionLogOffset(parentSource.endSeq)
              : parentSource.endSeq,
        }
      : undefined

  // Validate agent type, schema and model before creating an ephemeral
  // workspace. Unwind both the DSH scope and the workspace on setup failure.
  if (parentState.disposed || boardMember?.swarm.owner.disposed) throw new Error('parent session disposed')
  const wsInfo = prepareChildWorkspace(parentState, childConvId, workspaceMode)
  const lifetime = workspaceLifetime(wsInfo, parentState, workspaceMode)
  const owner = boardMember?.swarm.owner?.agent ?? parentAgent
  let handle
  let childScopeClosing = false
  try {
    // DSH drains a child when the caller's scope closes. Making a retained
    // preset own its own last child would make each wait for the other's
    // teardown. Keep this lifetime on the parent agent instead.
    const agents = owner.ctx?.agents ?? ctx.agents
    handle = await agents.create({
      sessionId: childSessionId,
      parentAgent: owner,
      ...(seedEvents !== undefined ? { seed: seedEvents } : {}),
      ...(resolvedParentSource !== undefined ? { parentSource: resolvedParentSource } : {}),
      ...(inheritedEventCount !== undefined ? { inheritedEventCount } : {}),
      meta: {
        cwd: wsInfo.cwd,
        parentSession: owner.id,
        origin: 'subagent',
        delegationDepth: nextDepth,
        ...(seedEvents !== undefined ? { isSeeded: true } : {}),
        ...(parentPreset ? { agentPreset: parentPreset } : {}),
      },
      agentOptions: childModelOpts,
      setup: async (childCtx, childAgent) => {
        childCtx.effect(() => () => { childScopeClosing = true }, 'agy-mode.childScope()')
        installModelSelection(childCtx)
        // A parent may still be running a retired preset revision.
        const presets = parentPreset && ctx.get('agentPresets')
        if (presets && (!owner.ctx || presets.composeFrom?.(childCtx, owner.ctx) === undefined)) {
          await presets.mount(childCtx, parentPreset)
        }
        childStateRef = ensureAgySessionState(ctx, childAgent, pluginConfig, {
          conversationId: childConvId,
          cwd: wsInfo.cwd,
          workspaces: wsInfo.workspaces,
          appDataDir: parentState.appDataDir,
          enableSkills: parentState.enableSkills,
          subagentKind,
          customSystemPrompt,
          callerId: initialSenderId ?? parentState.conversationId,
          callerName: 'parent',
          allowedTools,
          finishToolSpec: finishSpec,
          ...boardMember,
        })
        if (typeof syncToolsForAgent === 'function') {
          try {
            syncToolsForAgent(childAgent)
          } catch {}
        }

        // Leave an existing image backend in charge. Bare DSH exposes
        // the native contract on these children and reports unavailability.
        if (allowedTools?.includes('generate_image') && !ctx.tools.get('generate_image', childAgent)) {
          childCtx.tools.register({
            name: childWire.tool.name,
            description: childWire.tool.description,
            parameters: stripRootSchemaKeyword(childWire.tool.parametersJsonSchema),
            output: { schema: GENERIC_TEXT_OUTPUT_SCHEMA, render: (_args, value) => [{ type: 'text', text: value.text }] },
            execute: async () => ({ text: formatAgyToolErrorWire('Image generation is unavailable on this DSH provider.') }),
          })
        }

        if (finishSpec) {
          let remove = childCtx.tools.register(finishSpec)
          replaceFinish = async schema => {
            const next = await makeChildFinish(schema)
            if (JSON.stringify(next.parameters) !== JSON.stringify(childStateRef.finishToolSpec.parameters)) {
              remove()
              remove = childCtx.tools.register(next)
              childStateRef.finishToolSpec = next
            }
          }
        }
      },
    })
  } catch (error) {
    try {
      if (childStateRef) await cleanupAgySessionState(childStateRef)
    } finally {
      lifetime?.release()
    }
    throw error
  }

  const childAgent = handle.agent
  const childState =
    childStateRef ?? ensureAgySessionState(ctx, childAgent, pluginConfig, { conversationId: childConvId })

  childState.workspaceLifetime = lifetime
  const childRecord = {
    role,
    type: typeName,
    conversationId: childConvId,
    sessionId: childSessionId,
    transcriptUri: `file://${childState.transcript.compactPath}`,
    workspaceUris: wsInfo.workspaces.map((w) => `file://${w}`),
    state: 'running',
    killed: false,
    handle,
    childState,
    workspaceCleanup: lifetime?.release,
    replaceFinish,
    async killTree() {
      if (childRecord.killed) return [role]
      childRecord.killed = true
      childRecord.state = 'killed'
      const killedRoles = [role]
      for (const grandChild of childState.directSubagents.values()) {
        const subRoles = await grandChild.killTree()
        killedRoles.push(...subRoles)
      }
      await cleanupAgySessionState(childState, { killNonDaemonTasks: true })
      // Closing the last child scope can itself trigger preset collection.
      // Its owner already awaits that handle, so never join it from teardown.
      if (!childScopeClosing) {
        try {
          await handle.dispose()
        } catch {}
      }
      try {
        lifetime?.release()
      } catch {}
      return killedRoles
    },
  }

  if (parentState.disposed || boardMember?.swarm.owner.disposed) {
    await childRecord.killTree()
    throw new Error('parent session disposed')
  }
  if (typeof initialPrompt === 'string' && initialPrompt.length > 0) {
    if (useUserRequestEnvelope) {
      childAgent.followup(
        createUserMessage({
          content: [{ type: 'text', text: initialPrompt }],
          source: { kind: 'user' },
        }),
      )
    } else {
      const ts = formatAgyTimestamp()
      const sysEnvelope = formatSystemMessageEnvelope({
        timestampIso: ts,
        sender: initialSenderId ?? parentState.conversationId,
        priority: 'MESSAGE_PRIORITY_HIGH',
        content: initialPrompt,
      })
      if (boardMember) {
        const boardEnvelope = formatSystemMessageEnvelope({
          timestampIso: ts, sender: 'system', priority: 'MESSAGE_PRIORITY_HIGH',
          content: `[swarm] new board message #${boardMember.briefSeq}`,
        })
        childState.pendingSystemMessages.push({
          sender: initialSenderId, priority: 'MESSAGE_PRIORITY_HIGH', envelopeText: sysEnvelope,
        })
        childAgent.followup(createUserMessage({
          content: [{ type: 'text', text: boardEnvelope }], source: { kind: 'agy-system-message', sender: 'system' },
        }))
        return childRecord
      }
      childAgent.followup(
        createUserMessage({
          content: [{ type: 'text', text: sysEnvelope }],
          source: {
            kind: 'agy-system-message',
            sender: initialSenderId ?? parentState.conversationId,
          },
        }),
      )
    }
  }

  return childRecord
}

/**
 * Register Antigravity's 4 multi-agent communication & delegation tools:
 * - `send_message(Recipient, Message)`
 * - `invoke_subagent(TypeName, Role, Prompt, Model?, Workspace?)`
 * - `define_subagent(Name, Description, SystemPrompt, EnableWriteTools?, EnableSubagentTools?, EnableMCPTools?)`
 * - `manage_subagents(Action: "list"|"kill"|"kill_all", ConversationIds?)`
 */
export async function registerAgySubagentTools(ctx, pluginConfig = {}, toolHost = null) {
  const { createUserMessage } = await importDshPackage('@deepseek-ai/dsh-llm', ctx)
  const specMap = getAgyMainToolSpecMap()
  const registerTool = (def, predicate) => {
    if (toolHost?.register) {
      toolHost.register(def, predicate)
    } else {
      ctx.tools.register(def)
    }
  }
  const allowIfAdmitted = (toolName) => (agent, state) => {
    const st = state ?? (agent ? ensureAgySessionState(ctx, agent, pluginConfig) : null)
    if (!st || !st.allowedToolsSet) return true
    return st.allowedToolsSet.has(toolName)
  }

  // 1. `send_message`
  const sendMsgSpec = specMap.get('send_message')
  registerTool(
    {
      name: 'send_message',
      description: sendMsgSpec.description,
      parameters: sendMsgSpec.parameters,
      output: {
        schema: GENERIC_TEXT_OUTPUT_SCHEMA,
        render: (_args, val) => [{ type: 'text', text: val.text }],
      },
      isConcurrencySafe: () => false,
      async execute(rawArgs, exec) {
        const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
        const recipient = args.Recipient
        const message = args.Message

        if (recipient.includes('/task-')) {
          return { text: formatAgyToolErrorWire(
            "send_message does not deliver input to tasks; use the manage_task tool with action 'send_input' instead",
          ) }
        }

        const senderState = exec?.agent ? ensureAgySessionState(ctx, exec.agent, pluginConfig) : null
        const targetState = getAgySessionByConversationId(recipient)
        if (!targetState || targetState.disposed) {
          return { text: formatAgyToolErrorWire(`recipient ${JSON.stringify(recipient)} not found`) }
        }

        if (senderState) {
          senderState.sentMessagesThisTurn += 1
        }

        deliverAgySystemMessage(
          targetState,
          {
            sender: senderState?.conversationId ?? 'unknown',
            content: message,
          },
          createUserMessage,
        )

        return {
          text: `Message sent to ${JSON.stringify(recipient)}.`,
        }
      },
    },
    allowIfAdmitted('send_message'),
  )

  // 2. `define_subagent`
  const defineSpec = specMap.get('define_subagent')
  registerTool(
    {
      name: 'define_subagent',
      description: defineSpec.description,
      parameters: defineSpec.parameters,
      output: {
        schema: GENERIC_TEXT_OUTPUT_SCHEMA,
        render: (_args, val) => [{ type: 'text', text: val.text }],
      },
      isConcurrencySafe: () => false,
      async execute(rawArgs, exec) {
        const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
        const name = args.Name
        const description = args.Description
        const systemPrompt = args.SystemPrompt

        const state = exec?.agent ? ensureAgySessionState(ctx, exec.agent, pluginConfig) : null
        if (!state) {
          return { text: formatAgyToolErrorWire('no active conversation state') }
        }

        const invalid = invalidAgentName(name, state.customSubagentDefs)
        if (invalid) return { text: formatAgyToolErrorWire(invalid) }
        state.customSubagentDefs.set(name, {
          name,
          description,
          systemPrompt,
          enableWriteTools: args.EnableWriteTools === true,
          enableSubagentTools: args.EnableSubagentTools === true,
          enableMCPTools: args.EnableMCPTools === true,
        })

        return {
          text: `Subagent "${name}" defined successfully. It can now be invoked via invoke_subagent.`,
        }
      },
    },
    allowIfAdmitted('define_subagent'),
  )

  // 3. `invoke_subagent`
  const invokeSpec = specMap.get('invoke_subagent')
  registerTool(
    {
      name: 'invoke_subagent',
      description: invokeSpec.description,
      parameters: invokeSpec.parameters,
      output: {
        schema: GENERIC_TEXT_OUTPUT_SCHEMA,
        render: (_args, val) => [{ type: 'text', text: val.text }],
      },
      isConcurrencySafe: () => false,
      async execute(rawArgs, exec) {
        const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
        const typeName = args.TypeName
        const role = args.Role
        const prompt = args.Prompt

        if (!typeName) return { text: formatAgyToolErrorWire('TypeName is required') }
        if (!prompt) return { text: formatAgyToolErrorWire('Prompt is required') }
        const workspaceMode = ['branch', 'share'].includes(args.Workspace) ? args.Workspace : 'inherit'

        const parentState = exec?.agent ? ensureAgySessionState(ctx, exec.agent, pluginConfig) : null
        if (!parentState) {
          return { text: formatAgyToolErrorWire('no active parent conversation state') }
        }

        let childRecord
        try {
          childRecord = await spawnAgyChildConversation(ctx, parentState, pluginConfig, {
            typeName,
            role: role || typeName,
            initialPrompt: prompt,
            workspaceMode,
            modelTier: args.Model ?? 'inherit',
            syncToolsForAgent: toolHost?.syncToolsForAgent ?? null,
          })
        } catch (err) {
          return {
            text: formatAgyToolErrorWire(err.message || String(err)),
          }
        }

        parentState.directSubagents.set(childRecord.conversationId, childRecord)

        const payloadJson = JSON.stringify(
          {
            conversationId: childRecord.conversationId,
            logAbsoluteUri: childRecord.transcriptUri,
            workspaceUris: childRecord.workspaceUris,
          },
          null,
          2,
        ).replace(/^(  "[A-Za-z]+":) /gm, '$1  ')
        const body =
          `Created the following subagent:\n${payloadJson}\n` +
          `The subagent will send you a message when it has completed its task or requires guidance. There is no need to poll for its response.`

        return {
          text: body,
        }
      },
    },
    allowIfAdmitted('invoke_subagent'),
  )

  // 4. `manage_subagents`
  const manageSubSpec = specMap.get('manage_subagents')
  registerTool(
    {
      name: 'manage_subagents',
      description: manageSubSpec.description,
      parameters: manageSubSpec.parameters,
      output: {
        schema: GENERIC_TEXT_OUTPUT_SCHEMA,
        render: (_args, val) => [{ type: 'text', text: val.text }],
      },
      isConcurrencySafe: () => false,
      async execute(rawArgs, exec) {
        const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
        const action = args.Action
        const parentState = exec?.agent ? ensureAgySessionState(ctx, exec.agent, pluginConfig) : null
        if (!parentState) {
          return { text: formatAgyToolErrorWire('no active conversation state') }
        }

        if (action === 'list') {
          const active = []
          for (const rec of parentState.directSubagents.values()) {
            if (!rec.killed) {
              active.push({
                role: rec.role,
                type: rec.type,
                conversationId: rec.conversationId,
                transcript: rec.transcriptUri,
                state: rec.state,
                ...(rec.lastStepTime ? { lastStepTime: rec.lastStepTime } : {}),
              })
            }
          }
          const body = `You have ${active.length} active subagent(s):\n${JSON.stringify(active)}`
          return { text: body }
        }

        if (action === 'kill' || action === 'kill_all') {
          let targets = []
          if (action === 'kill_all') {
            targets = [...parentState.directSubagents.values()].filter((r) => !r.killed)
          } else {
            const ids = Array.isArray(args.ConversationIds) ? args.ConversationIds : null
            if (!ids || ids.length === 0) {
              return {
                text: formatAgyToolErrorWire('the "kill" action requires ConversationIds; run "list" to get the ids of the active subagents, or use "kill_all" to kill all of them'),
              }
            }
            for (const cid of ids) {
              const rec = parentState.directSubagents.get(String(cid))
              if (!rec) {
                return {
                  text: formatAgyToolErrorWire(`conversation ${JSON.stringify(cid)} is not an active subagent of this conversation, so nothing was killed; run the "list" action to see the active subagents and their ids`),
                }
              }
              if (!rec.killed) targets.push(rec)
            }
          }

          const allKilledRoles = []
          for (const rec of targets) {
            const roles = await rec.killTree()
            allKilledRoles.push(...roles)
            parentState.directSubagents.delete(rec.conversationId)
          }
          notifySessionWakeup(parentState)

          const body =
            allKilledRoles.length > 0
              ? `Successfully killed ${allKilledRoles.length} subagent(s) and their descendants.\nKilled roles: ${allKilledRoles.join(', ')}`
              : 'No active subagents to kill.'
          return { text: body }
        }

        return {
          text: formatAgyToolErrorWire(`unsupported manage_subagents Action "${String(action)}"`),
        }
      },
    },
    allowIfAdmitted('manage_subagents'),
  )
}
