import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { importDshPackage } from './dsh-deps.js'
import { formatSystemMessageEnvelope } from './prompts.js'
import {
  AGY_RESEARCH_6_TOOL_NAMES,
  buildFinishToolSpec,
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

  cpSync(parentState.cwd, targetDir, { recursive: true })
  return {
    cwd: targetDir,
    workspaces: [targetDir],
    cleanup: () => {
      rmSync(wsBase, { recursive: true, force: true })
    },
  }
}

function resolveChildModelOptions(ctx, parentAgent, modelTier = 'inherit') {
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

  // Keep parent's routed provider/model unless an explicit distinct slug is passed (e.g. by `swarm`)
  if (
    typeof modelTier === 'string' &&
    modelTier.length > 0 &&
    !['inherit', 'flash_lite', 'flash', 'pro'].includes(modelTier)
  ) {
    return {
      provider,
      model: modelTier,
      ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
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
  const wsInfo = prepareChildWorkspace(parentState, childConvId, workspaceMode)

  let subagentKind = 'self'
  let customSystemPrompt = null
  let allowedTools = null

  if (customSystemPromptOverride !== null) {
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
    subagentKind = 'custom'
    customSystemPrompt =
      'You are an image-generator subagent. Generate or edit requested images, save them in the workspace or artifact directory, and report their absolute file paths back to the caller using send_message.'
    allowedTools = [
      'send_message',
      'read_file',
      'write_file',
      'run_command',
      'schedule',
      'manage_task',
    ]
  } else {
    const customDef = parentState.customSubagentDefs.get(typeName)
    if (!customDef) {
      wsInfo.cleanup?.()
      throw new Error(
        `unknown subagent TypeName "${typeName}". Available subagents: self, research, image-generator${parentState.customSubagentDefs.size > 0 ? `, ${[...parentState.customSubagentDefs.keys()].join(', ')}` : ''}`,
      )
    }
    subagentKind = 'custom'
    customSystemPrompt = customDef.systemPrompt
    const toolSet = new Set([
      'read_file',
      'search_web',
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

  const finishSpec = finishSchema ? buildFinishToolSpec(finishSchema) : null
  if (finishSpec && Array.isArray(allowedTools)) {
    allowedTools = [...allowedTools, 'finish']
  }

  const parentAgent = parentState.agent
  const parentPreset =
    ctx.get('agentPresets')?.presetForSession?.(parentAgent.session) ??
    parentAgent.session?.header?.agentPreset
  const childModelOpts = resolveChildModelOptions(ctx, parentAgent, modelTier)
  const nextDepth = (parentAgent.session?.header?.delegationDepth ?? 0) + 1

  let childStateRef = null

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

  const handle = await ctx.agents.create({
    sessionId: childSessionId,
    parentAgent,
    ...(seedEvents !== undefined ? { seed: seedEvents } : {}),
    ...(resolvedParentSource !== undefined ? { parentSource: resolvedParentSource } : {}),
    ...(inheritedEventCount !== undefined ? { inheritedEventCount } : {}),
    meta: {
      cwd: wsInfo.cwd,
      parentSession: parentAgent.id,
      origin: 'subagent',
      delegationDepth: nextDepth,
      ...(seedEvents !== undefined ? { isSeeded: true } : {}),
      ...(parentPreset ? { agentPreset: parentPreset } : {}),
    },
    agentOptions: childModelOpts,
    setup: async (childCtx, childAgent) => {
      installModelSelection(childCtx)
      if (parentPreset && ctx.get('agentPresets')) {
        await ctx.get('agentPresets').mount(childCtx, parentPreset)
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
      })
      if (typeof syncToolsForAgent === 'function') {
        try {
          syncToolsForAgent(childAgent)
        } catch {}
      }

      // Register scoped `finish` tool directly on `childCtx` when `finishSchema` is requested
      if (finishSpec) {
        childCtx.tools.register({
          name: 'finish',
          description: finishSpec.description,
          parameters: finishSpec.parameters,
          output: {
            schema: GENERIC_TEXT_OUTPUT_SCHEMA,
            render: (_args, val) => [{ type: 'text', text: val.text }],
          },
          async execute(rawArgs, exec) {
            const createdAt = Date.now()
            const val = finishSpec.wrappedScalarResult ? rawArgs?.result : rawArgs
            childStateRef.finishResult = val
            childStateRef.finishCalled = true
            exec.concludeTurn?.()
            return {
              text: JSON.stringify(val),
            }
          },
        })
      }
    },
  })

  const childAgent = handle.agent
  const childState =
    childStateRef ?? ensureAgySessionState(ctx, childAgent, pluginConfig, { conversationId: childConvId })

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
    workspaceCleanup: wsInfo.cleanup,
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
      try {
        await handle.dispose()
      } catch {}
      try {
        wsInfo.cleanup?.()
      } catch {}
      return killedRoles
    },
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
      childState.transcript.appendStep({
        source: 'SYSTEM',
        type: 'SYSTEM_MESSAGE',
        status: 'DONE',
        createdAt: ts,
        content: sysEnvelope,
      })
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
      isConcurrencySafe: () => true,
      async execute(rawArgs, exec) {
        const createdAt = Date.now()
        const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
        const recipient = args.Recipient
        const message = args.Message

        if (typeof recipient !== 'string' || recipient.trim().length === 0) {
          return { text: formatAgyToolErrorWire('Recipient must be a non-empty string') }
        }
        if (typeof message !== 'string' || message.length === 0) {
          return { text: formatAgyToolErrorWire('Message must be a non-empty string') }
        }

        const senderState = exec?.agent ? ensureAgySessionState(ctx, exec.agent, pluginConfig) : null
        const targetState = getAgySessionByConversationId(recipient.trim())
        if (!targetState || targetState.disposed) {
          return {
            text: formatAgyToolErrorWire(
              `recipient agent conversation "${recipient}" not found or no longer active`,
            ),
          }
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
          text: `Message sent to "${recipient}".`,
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
        const createdAt = Date.now()
        const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
        const name = args.Name
        const description = args.Description
        const systemPrompt = args.SystemPrompt

        if (typeof name !== 'string' || name.trim().length === 0) {
          return { text: formatAgyToolErrorWire('Name is required and must be non-empty') }
        }
        if (typeof description !== 'string' || description.trim().length === 0) {
          return { text: formatAgyToolErrorWire('Description is required and must be non-empty') }
        }
        if (typeof systemPrompt !== 'string' || systemPrompt.trim().length === 0) {
          return { text: formatAgyToolErrorWire('SystemPrompt is required and must be non-empty') }
        }
        if (['self', 'research', 'image-generator'].includes(name.trim())) {
          return {
            text: formatAgyToolErrorWire(
              `cannot redefine built-in subagent type "${name.trim()}"`,
            ),
          }
        }

        const state = exec?.agent ? ensureAgySessionState(ctx, exec.agent, pluginConfig) : null
        if (!state) {
          return { text: formatAgyToolErrorWire('no active conversation state') }
        }

        state.customSubagentDefs.set(name.trim(), {
          name: name.trim(),
          description: description.trim(),
          systemPrompt,
          enableWriteTools: args.EnableWriteTools === true,
          enableSubagentTools: args.EnableSubagentTools === true,
          enableMCPTools: args.EnableMCPTools === true,
        })

        return {
          text: `Subagent "${name.trim()}" defined successfully. It can now be invoked via invoke_subagent.`,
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
      isConcurrencySafe: () => true,
      async execute(rawArgs, exec) {
        const createdAt = Date.now()
        const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
        const typeName = args.TypeName
        const role = args.Role
        const prompt = args.Prompt

        if (typeof typeName !== 'string' || typeName.trim().length === 0) {
          return { text: formatAgyToolErrorWire('TypeName is required and must be non-empty') }
        }
        if (typeof role !== 'string' || role.trim().length === 0) {
          return { text: formatAgyToolErrorWire('Role is required and must be non-empty') }
        }
        if (typeof prompt !== 'string' || prompt.trim().length === 0) {
          return { text: formatAgyToolErrorWire('Prompt is required and must be non-empty') }
        }

        const workspaceMode = args.Workspace ?? 'inherit'
        if (!['inherit', 'branch', 'share'].includes(workspaceMode)) {
          return {
            text: formatAgyToolErrorWire(
              `invalid Workspace mode "${workspaceMode}": must be 'inherit', 'branch', or 'share'`,
            ),
          }
        }

        const parentState = exec?.agent ? ensureAgySessionState(ctx, exec.agent, pluginConfig) : null
        if (!parentState) {
          return { text: formatAgyToolErrorWire('no active parent conversation state') }
        }

        let childRecord
        try {
          childRecord = await spawnAgyChildConversation(ctx, parentState, pluginConfig, {
            typeName: typeName.trim(),
            role: role.trim(),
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
        )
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
      isConcurrencySafe: (args) => args?.Action === 'list',
      async execute(rawArgs, exec) {
        const createdAt = Date.now()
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
                text: formatAgyToolErrorWire('ConversationIds is required for Action="kill"'),
              }
            }
            for (const cid of ids) {
              const rec = parentState.directSubagents.get(String(cid))
              if (!rec) {
                return {
                  text: formatAgyToolErrorWire(`subagent "${cid}" not found`),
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
              : 'Successfully killed 0 subagent(s) and their descendants.'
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
