import { validateToolArgs } from './tool-validation.js'
import { spawn } from 'node:child_process'
import { addedWorker, postBoard, registerBoardTools, swarmModel, swarmStatus } from './swarm-board.js'
import { randomUUID } from 'node:crypto'
import { commandArgv } from './host-execution.js'
import { PYTHON_WORKFLOW_HARNESS } from './workflow-python.js'
import { loadWorkflowFiles } from './workflow-files.js'
import { createServer } from 'node:http'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { importDshPackage } from './dsh-deps.js'
import { AGY_SWARM_MODELS_CATALOG, getAgyMainToolSpecMap } from './schemas.js'
import {
  allocateTaskIndex,
  deliverAgySystemMessage,
  ensureAgySessionState,
  notifySessionWakeup,
} from './session-state.js'
import { spawnAgyChildConversation } from './subagent-tools.js'
import { killProcessGroupGracefully } from './task-manager.js'
import {
  formatAgyTimestamp,
  formatTaskDuration,
  formatAgyToolErrorWire,
  truncateAgyToolOutput,
} from './truncation.js'

export const AGY_SWARM_WAKEUP_SENDER = 'system'

export function deliverSwarmBoardWakeup(targetState, content, createUserMessageFn) {
  return deliverAgySystemMessage(
    targetState,
    {
      sender: AGY_SWARM_WAKEUP_SENDER,
      content,
    },
    createUserMessageFn,
  )
}

export function validateAskQuestionArgs(rawArgs) {
  return validateToolArgs(getAgyMainToolSpecMap().get('ask_question').parameters, rawArgs)
}

// run_workflow_agents.go:360-384 adds uncached inputs, outputs (including
// reasoning) and cache reads once per completed child generation. Advance
// the cursor per child, including across schema changes on a reused handle.
function takeTurnUsage(child) {
  const session = child.handle.agent.session
  const usage = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0 }
  const from = child.usageCursor ?? 0
  child.usageCursor = session.seq
  for (let at = from; at < child.usageCursor; at++) {
    const event = session.eventAt(at)
    if (event?.type !== 'assistant/message') continue
    const count = event.data?.usage
    if (!count) continue
    usage.input_tokens += count.inputTokens ?? 0
    usage.output_tokens += count.outputTokens ?? count.reasoningTokens ?? 0
    usage.cache_read_tokens += count.cacheReadTokens ?? 0
  }
  usage.total_tokens = usage.input_tokens + usage.output_tokens + usage.cache_read_tokens
  return usage
}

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

/**
 * Register the remaining 4 Antigravity 1.5.9 tools:
 * - `search_web(query, domain?)`
 * - `run_workflow(Script?, ScriptPath?, Args?, Cwd?, Description?, WaitMsBeforeAsync?)`
 * - `swarm(action: "status"|"models"|"add"|"model"|"kill"|"title", ...)`
 * - `ask_question(questions: [{question, options, is_multi_select?}])`
 */
export async function registerAgyWorkflowSwarmSearchAskTools(ctx, pluginConfig = {}, toolHost = null) {
  const { createUserMessage } = await importDshPackage('@deepseek-ai/dsh-llm', ctx)
  const { scrubbedParentEnv } = await importDshPackage('@deepseek-ai/dsh-subprocess', ctx)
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

  // 1. `search_web`
  const searchSpec = specMap.get('search_web')
  registerTool(
    {
      name: 'search_web',
      description: searchSpec.description,
      parameters: searchSpec.parameters,
      output: {
        schema: GENERIC_TEXT_OUTPUT_SCHEMA,
        render: (_args, val) => [{ type: 'text', text: val.text }],
      },
      isConcurrencySafe: () => true,
      async execute(rawArgs, exec) {
        const createdAt = Date.now()
        const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
        const query = args.query
        if (typeof query !== 'string' || query.trim().length === 0) {
          return { text: formatAgyToolErrorWire('query is required and must be a non-empty string') }
        }
        const effectiveQuery =
          typeof args.domain === 'string' && args.domain.trim().length > 0
            ? `site:${args.domain.trim()} ${query.trim()}`
            : query.trim()

        const webSvc = ctx.get('web')
        if (!webSvc) {
          return {
            text: formatAgyToolErrorWire(
              'web search service is unavailable in this environment',
            ),
          }
        }

        try {
          const res = await webSvc.search({ query: effectiveQuery }, exec?.signal)
          const lines = []
          if (typeof res?.answer === 'string' && res.answer.trim()) {
            lines.push(res.answer.trim())
          }
          if (Array.isArray(res?.sources) && res.sources.length > 0) {
            if (lines.length > 0) lines.push('')
            lines.push('Sources:')
            for (const src of res.sources) {
              const title = src.title || src.url
              const snippet = src.snippet ? ` — ${src.snippet}` : ''
              lines.push(`- [${title}](${src.url})${snippet}`)
            }
          }
          const body = lines.length > 0 ? lines.join('\n') : 'No relevant web search results found.'
          return { text: body }
        } catch (err) {
          return {
            text: formatAgyToolErrorWire(err.message || 'web search failed'),
          }
        }
      },
    },
    allowIfAdmitted('search_web'),
  )

  // 2. `ask_question`
  const askSpec = specMap.get('ask_question')
  registerTool(
    {
      name: 'ask_question',
      description: askSpec.description,
      parameters: askSpec.parameters,
      output: {
        schema: GENERIC_TEXT_OUTPUT_SCHEMA,
        render: (_args, val) => [{ type: 'text', text: val.text }],
      },
      isConcurrencySafe: () => false,
      async execute(rawArgs, exec) {
        const questions = rawArgs.questions

        // In Web UI with a live connected browser client, bridge through `ctx.userQuestions`;
        // in non-interactive Headless `-p` / Harbor eval mode (or when no client is connected),
        // return empty `A1: ` immediately without hanging (verified in MITM capture `p19/req_0002.json`!).
        const userQuestionsSvc = ctx.get('userQuestions')
        const gatewaySvc = ctx.get('typertGateway')
        const hasLiveInteractiveClient =
          Boolean(userQuestionsSvc && exec?.agent && gatewaySvc?.hasLiveClient?.())

        if (!hasLiveInteractiveClient) {
          const emptyAnswers = questions.map((_q, idx) => `A${idx + 1}: `).join('\n')
          return { text: emptyAnswers }
        }

        try {
          const dshQuestions = questions.map((q, idx) => ({
            id: `q${idx + 1}`,
            question: q.question,
            ...(q.is_multi_select === true ? { multiSelect: true } : {}),
            options: q.options.map((optStr) => ({ label: optStr })),
          }))
          const answer = await userQuestionsSvc.ask({
            agent: exec.agent,
            callId: exec.callId,
            questions: dshQuestions,
            signal: exec.signal,
          })
          const formatted = questions
            .map((_q, idx) => {
              const id = `q${idx + 1}`
              const item = Array.isArray(answer?.answers)
                ? answer.answers.find((a) => a.id === id)
                : answer?.[id]
              const selected = Array.isArray(item?.selected) ? item.selected : []
              const custom = typeof item?.custom === 'string' && item.custom ? [item.custom] : []
              const joined = [...selected, ...custom].join(', ')
              return `A${idx + 1}: ${joined}`
            })
            .join('\n')
          return { text: formatted }
        } catch {
          const emptyAnswers = questions.map((_q, idx) => `A${idx + 1}: `).join('\n')
          return { text: emptyAnswers }
        }
      },
    },
    allowIfAdmitted('ask_question'),
  )

  // 3. `run_workflow`
  const workflowSpec = specMap.get('run_workflow')
  registerTool(
    {
      name: 'run_workflow',
      description: workflowSpec.description,
      parameters: workflowSpec.parameters,
      output: {
        schema: GENERIC_TEXT_OUTPUT_SCHEMA,
        render: (_args, val) => [{ type: 'text', text: val.text }],
      },
      finalizeContent(_exec, result) {
        if (result.isError || !result.value) return result.content
        return [{ type: 'text', text: result.value.text }]
      },
      isConcurrencySafe: () => false,
      async execute(rawArgs, exec) {
        const createdAt = Date.now()
        const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
        const hasScript = typeof args.Script === 'string' && args.Script.length > 0
        const hasScriptPath = typeof args.ScriptPath === 'string' && args.ScriptPath.length > 0

        if (args.WaitMsBeforeAsync < 0) {
          return { text: formatAgyToolErrorWire(
            `declaring permissions: failed to unmarshal args: json: cannot unmarshal number ${args.WaitMsBeforeAsync} into Go struct field runWorkflowArgs.WaitMsBeforeAsync of type uint64`,
          ) }
        }
        if (hasScript === hasScriptPath) {
          return { text: formatAgyToolErrorWire(hasScript
            ? 'set only one of Script and ScriptPath' : 'one of Script or ScriptPath is required') }
        }
        if (hasScriptPath && !isAbsolute(args.ScriptPath)) {
          return { text: formatAgyToolErrorWire(
            `permission check failed for read_file ${JSON.stringify(args.ScriptPath)}: Permission denied for read_file(${args.ScriptPath}). ${args.ScriptPath} must be an absolute path: path is not absolute`,
          ) }
        }
        if (args.Cwd) {
          if (!isAbsolute(args.Cwd)) {
            return { text: formatAgyToolErrorWire(`invalid Cwd ${JSON.stringify(args.Cwd)}: must be an absolute path`) }
          }
          try {
            if (!statSync(args.Cwd).isDirectory()) {
              return { text: formatAgyToolErrorWire(`invalid Cwd ${JSON.stringify(args.Cwd)}: not a directory`) }
            }
          } catch (error) {
            const reason = error.code === 'ENOENT' ? 'no such file or directory' : error.message
            return { text: formatAgyToolErrorWire(`invalid Cwd: stat ${args.Cwd}: ${reason}`) }
          }
        }

        let scriptSource = args.Script
        if (hasScriptPath) {
          if (!existsSync(args.ScriptPath)) {
            return { text: formatAgyToolErrorWire(
              `failed to read workflow script ${JSON.stringify(args.ScriptPath)}: lstat ${args.ScriptPath}: no such file or directory`,
            ) }
          }
          try {
            const file = loadWorkflowFiles(args.ScriptPath)
            scriptSource = file.text
          } catch (err) {
            return { text: formatAgyToolErrorWire(err.message || 'failed to read ScriptPath') }
          }
        }

        const state = exec?.agent ? ensureAgySessionState(ctx, exec.agent, pluginConfig) : null
        if (!state) {
          return { text: formatAgyToolErrorWire('no active conversation state') }
        }

        const wfDescription =
          typeof args.Description === 'string' && args.Description.trim()
            ? args.Description.trim()
            : 'workflow'
        const wfCwd =
          typeof args.Cwd === 'string' && args.Cwd.length > 0 ? args.Cwd : state.workspaces[0] ?? state.cwd
        const waitMs =
          typeof args.WaitMsBeforeAsync === 'number' && Number.isFinite(args.WaitMsBeforeAsync)
            ? Math.min(Math.max(Math.trunc(args.WaitMsBeforeAsync), 0), 10_000)
            : 0
        const taskSeq = allocateTaskIndex(state, exec.callId)
        const capturedBeforeStep = state.activeStepIndexes?.get(exec.callId) ?? state.transcript.peekNextStepIndex()
        const taskId = `${state.conversationId}/task-${taskSeq}`
        const taskLogPath = join(
          state.artifactDir,
          '.system_generated',
          'tasks',
          `task-${taskSeq}.log`,
        )
        mkdirSync(dirname(taskLogPath), { recursive: true })

        const [program, ...programArgs] = await commandArgv(ctx, exec, state,
          ['python3', '-I', '-X', 'utf8', '-c', PYTHON_WORKFLOW_HARNESS])
        exec.signal?.throwIfAborted()
        const ipcToken = randomUUID()
        const lifecycle = new AbortController()
        let scriptError = ''
        const wfLogs = []
        const childLogs = new Map()
        const persistentAgents = new Map()
        const invocations = new Map()
        const cancelledRuns = new Set()
        const spawnedRecords = []

        // Local loopback IPC bridge for the Python workflow process
        const ipcServer = createServer(async (req, res) => {
          if (req.method !== 'POST' || req.headers['x-workflow'] !== ipcToken || lifecycle.signal.aborted) {
            res.writeHead(403).end()
            return
          }
          let bodyStr = ''
          req.setEncoding('utf8')
          try {
            for await (const chunk of req) bodyStr += chunk
          } catch { return }
          let payload = {}
          try {
            payload = bodyStr ? JSON.parse(bodyStr) : {}
          } catch {}

          const sendJson = (obj) => {
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify(obj))
          }

          try {
            if (req.url === '/failure') {
              scriptError = String(payload.error ?? '')
              sendJson({ ok: true })
              return
            }
            if (req.url === '/log') {
              const line = String(payload.line ?? '')
              wfLogs.push(line)
              try {
                appendFileSync(taskLogPath, `[log] ${line}\n`, 'utf8')
              } catch {}
              sendJson({ ok: true })
              return
            }
            if (req.url === '/phase') {
              const ph = String(payload.name ?? '')
              if (ph.trim()) wfLogs.push('[phase] ' + ph)
              try {
                appendFileSync(taskLogPath, `[phase] ${ph}\n`, 'utf8')
              } catch {}
              sendJson({ ok: true })
              return
            }
            if (req.url === '/trajectory') {
              const steps = state.transcript.readTrajectory({
                beforeStepIndex: capturedBeforeStep,
                last: payload.last,
                types: payload.types,
                tools: payload.tools,
                minIndex: payload.min_index,
                maxIndex: payload.max_index,
              })
              sendJson({ ok: true, steps })
              return
            }
            if (req.url === '/call_tool') {
              const toolName = String(payload.name ?? '')
              const isAllowed = !state.allowedToolsSet || state.allowedToolsSet.has(toolName)
              const toolDef = isAllowed ? ctx.tools.get(toolName, state.agent) : undefined
              if (!toolDef) {
                sendJson({ ok: false, denied: !isAllowed, error: `Unknown tool "${toolName}"` })
                return
              }
              // Keep DSH pre/post hooks and the currently admitted tool set
              // in the invocation path. Workflows cannot prompt a browser.
              if (['ask_question', 'ask_user_question', 'finish', 'run_workflow'].includes(toolName)) {
                sendJson({ ok: false, denied: true, error: `Tool "${toolName}" unavailable in workflows` })
                return
              }
              const batch = await ctx.tools.execute({
                agent: state.agent,
                signal: lifecycle.signal,
                calls: [{
                  type: 'tool-call', id: `wf_${randomUUID()}`, name: toolName,
                  arguments: JSON.stringify(payload.args ?? {}),
                }],
              })
              const result = batch.results[0].result
              const outStr = result.content.filter(b => b.type === 'text').map(b => b.text).join('\n')
              if (result.isError) {
                sendJson({ ok: false, denied: Boolean(result.error?.info?.code?.includes('DENIED')), error: outStr })
                return
              }
              if (outStr.startsWith('{"error":"')) {
                const parsedErr = JSON.parse(outStr)
                sendJson({ ok: false, denied: false, error: parsedErr.error })
              } else {
                sendJson({ ok: true, output: outStr })
              }
              return
            }
            if (req.url === '/agent_close') {
              const child = persistentAgents.get(payload.agent_id)
              if (child) {
                persistentAgents.delete(payload.agent_id)
                await child.killTree()
              }
              sendJson({ ok: true })
              return
            }
            if (req.url === '/agent_cancel') {
              const child = invocations.get(payload.invocation)
              if (child) {
                persistentAgents.delete(child.conversationId)
                await child.killTree()
              } else cancelledRuns.add(payload.invocation)
              sendJson({ ok: true })
              return
            }
            if (req.url === '/agent_once' || req.url === '/agent_turn') {
              if (cancelledRuns.delete(payload.invocation)) {
                sendJson({ ok: false, error: 'workflow agent cancelled' })
                return
              }
              const once = req.url === '/agent_once'
              if (payload.model && !['inherit', 'flash_lite', 'flash', 'pro'].includes(payload.model)) {
                throw new Error(`agent: invalid model ${JSON.stringify(payload.model)} (valid choices: inherit, flash_lite, flash, pro)`)
              }
              if (typeof payload.schema === 'string') {
                try { payload.schema = JSON.parse(payload.schema) }
                catch { throw new Error(`agent: schema must be a JSON schema, got ${JSON.stringify(payload.schema)}`) }
              }
              const type = payload.type_name
              if (!['research', 'self', 'image-generator'].includes(type) && !state.customSubagentDefs.has(type)) {
                const quoted = JSON.stringify(type)
                throw new Error(`failed to resolve agent ${quoted}: subagent ${quoted} not found or not allowed to be invoked`)
              }
              const prompt = String(payload.prompt ?? '')
              const initial = payload.standing_prompt ? `${payload.standing_prompt}\n\n${prompt}` : prompt
              const finishInstruction = '\n\nWhen you are done, call the finish tool with your result.'
              let childRec = !once && payload.agent_id ? persistentAgents.get(payload.agent_id) : null
              if (payload.agent_id && !childRec) throw new Error('unknown workflow agent')
              if (!childRec) {
                const role = payload.role || initial.split('\n')[0] || 'Workflow agent'
                childRec = await spawnAgyChildConversation(ctx, state, pluginConfig, {
                  typeName: payload.type_name || 'self',
                  role,
                  initialPrompt: initial + finishInstruction,
                  useUserRequestEnvelope: true,
                  workspaceMode: payload.workspace || 'inherit',
                  syncToolsForAgent: toolHost?.syncToolsForAgent ?? null,
                  modelTier: payload.model || 'inherit',
                  finishSchema: payload.schema,
                })
                if (lifecycle.signal.aborted || cancelledRuns.delete(payload.invocation)) {
                  await childRec.killTree()
                  if (!lifecycle.signal.aborted) sendJson({ ok: false, error: 'workflow agent cancelled' })
                  return
                }
                spawnedRecords.push(childRec)
                if (!once) persistentAgents.set(childRec.conversationId, childRec)
                childLogs.set(childRec.conversationId, '')
              } else {
                invocations.set(payload.invocation, childRec)
                await childRec.replaceFinish(payload.schema)
                if (childRec.killed) throw new Error('workflow agent cancelled')
                childRec.childState.finishCalled = false
                childRec.childState.finishResult = undefined
                childRec.handle.agent.followup(createUserMessage({
                  content: [{ type: 'text', text: prompt + finishInstruction }],
                  source: { kind: 'user' },
                }))
              }
              const id = childRec.conversationId
              invocations.set(payload.invocation, childRec)
              childRec.turns = (childRec.turns ?? 0) + 1
              try {
                await childRec.handle.agent.whenIdle()
                const { finishCalled, finishResult } = childRec.childState
                const error = finishCalled ? undefined : `agent "${id}": the agent ended without calling finish`
                const turn = childRec.turns > 1 ? `, turn ${childRec.turns}` : ''
                childLogs.set(id, `[agent:${childRec.type}] ${childRec.role}: ${error ? 'error' : 'done'}${turn} (${id}): ${error ?? JSON.stringify(finishResult)}`)
                // Advance on failures too. Counting these generations in a
                // later success would corrupt the native result budget.
                const turnUsage = takeTurnUsage(childRec)
                const usage = finishCalled ? turnUsage : undefined
                if (once) await childRec.killTree()
                sendJson({ ok: finishCalled, agent_id: id, result: finishResult, usage, error })
              } catch (err) {
                if (once) await childRec.killTree()
                sendJson({ ok: false, agent_id: id, error: err.message })
              } finally {
                invocations.delete(payload.invocation)
              }
              return
            }
            sendJson({ ok: false, error: `Unknown IPC endpoint ${req.url}` })
          } catch (err) {
            invocations.delete(payload.invocation)
            sendJson({ ok: false, error: err.message || String(err) })
          }
        })

        await new Promise((resolve, reject) => {
          ipcServer.once('error', reject)
          ipcServer.listen(0, '127.0.0.1', resolve)
        })
        const ipcPort = ipcServer.address().port
        ipcServer.unref?.()

        const pyChunks = []
        let exited = false
        let exitCode = null
        let backgrounded = false
        let cancelled = false

        let pyChild
        try {
          exec.signal?.throwIfAborted()
          pyChild = spawn(program, programArgs, {
            cwd: wfCwd,
            detached: true,
            env: {
              ...scrubbedParentEnv(),
              AGY_WF_IPC_URL: `http://127.0.0.1:${ipcPort}`,
              AGY_WF_CONV_ID: state.conversationId,
              AGY_WF_STEP_INDEX: String(capturedBeforeStep),
              AGY_WF_WORKSPACES: JSON.stringify(state.workspaces),
            },
            stdio: ['pipe', 'pipe', 'pipe'],
          })
        } catch (err) {
          ipcServer.close()
          throw err
        }
        // The per-environment-string limit on Linux is below the 1 MiB
        // workflow limit. Send the exact validated source through stdin.
        pyChild.stdin.on('error', () => {})
        pyChild.stdin.end(JSON.stringify({ token: ipcToken, args: args.Args ?? {}, source: scriptSource }))

        const onPyData = (buf) => {
          pyChunks.push(Buffer.from(buf))
          try {
            appendFileSync(taskLogPath, buf)
          } catch {}
        }
        pyChild.stdout?.on('data', onPyData)
        pyChild.stderr?.on('data', onPyData)

        const formatWorkflowOutcomeBody = () => {
          const printed = Buffer.concat(pyChunks).toString('utf8').trim()
          if (exitCode !== 0 && scriptError) return scriptError + (printed ? '\nOutput:\n' + printed : '')
          const label = args.Description ? ' ' + JSON.stringify(args.Description) : ''
          const sections = [`Workflow${label} ${exitCode === 0 ? 'completed' : 'failed'}.`]
          const logs = [...wfLogs, ...childLogs.values()].filter(Boolean)
          if (logs.length > 0) {
            sections.push(`Logs:\n${logs.map((l) => `- ${l}`).join('\n')}`)
          }
          if (printed.length > 0) {
            sections.push(`Output:\n${printed}`)
          }
          return sections.join('\n')
        }

        let cleanup
        const cleanupWorkflowResources = () => cleanup ??= (async () => {
          lifecycle.abort()
          ipcServer.close()
          ipcServer.closeAllConnections?.()
          for (const rec of spawnedRecords) {
            if (!rec.killed) {
              try {
                await rec.killTree()
              } catch {}
            }
          }
        })()

        let resolveWait
        const waitPromise = new Promise((r) => {
          resolveWait = r
        })

        const taskRecord = {
          taskId,
          kind: 'run_workflow',
          toolName: 'run_workflow',
          pid: pyChild.pid,
          toolSummary: wfDescription,
          description: wfDescription,
          startTime: formatAgyTimestamp(createdAt),
          checkpointStart: new Date(createdAt).toISOString(),
          logPath: taskLogPath,
          logUri: `file://${taskLogPath}`,
          isDaemon: false,
          status: 'RUNNING',
          getLastProgressSeconds: () => 0,
          getOutput() {
            const output = Buffer.concat(pyChunks).toString('utf8').trim()
            if (exitCode && output.startsWith('workflow execution failed')) return ''
            return (wfLogs.length ? wfLogs.join('\n') + '\n' : '') + (output ? `Output:\n${output}\n` : '')
          },
          async terminate(nextStatus = 'CANCELLED') {
            if (exited) return
            cancelled = true
            taskRecord.status = nextStatus
            if (pyChild.pid) {
              await killProcessGroupGracefully(pyChild.pid)
            }
            await cleanupWorkflowResources()
          },
        }

        state.tasks.set(taskId, taskRecord)
        const onAbort = () => { void taskRecord.terminate() }
        exec.signal?.addEventListener('abort', onAbort, { once: true })
        const complete = async (code) => {
          if (exited) return
          exited = true
          exitCode = typeof code === 'number' ? code : 1
          taskRecord.status = cancelled ? 'CANCELLED' : exitCode === 0 ? 'COMPLETED' : 'FAILED'
          if (pyChild.pid && !cancelled) await killProcessGroupGracefully(pyChild.pid)
          await cleanupWorkflowResources()
          pyChild.stdout?.destroy()
          pyChild.stderr?.destroy()
          exec.signal?.removeEventListener('abort', onAbort)
          if (!backgrounded) {
            state.tasks.delete(taskId)
            resolveWait({ kind: 'exited' })
            return
          }
          if (!cancelled && !state.disposed) {
            const body = formatWorkflowOutcomeBody()
            const truncated = truncateAgyToolOutput(body, {
              artifactDir: state.artifactDir,
              stepIndex: state.transcript.peekNextStepIndex() + 1,
            })
            deliverAgySystemMessage(
              state,
              {
                sender: taskId,
                content: `Task id "${taskId}" finished with result:\nDuration: ${formatTaskDuration(Date.now() - createdAt)}\n${truncated.text}\nLog: file://${taskLogPath}`,
              },
              createUserMessage,
            )
          } else {
            notifySessionWakeup(state)
          }
        }
        pyChild.once('error', error => {
          onPyData(error.message)
          void complete(1)
        })
        pyChild.once('exit', code => setTimeout(() => void complete(code), 80))
        pyChild.once('close', code => void complete(code))

        if (waitMs > 0) {
          const timer = setTimeout(() => { if (!exited) resolveWait({ kind: 'timeout' }) }, waitMs)
          const outcome = await waitPromise
          clearTimeout(timer)
          if (outcome.kind === 'exited' || exited) {
            if (exitCode !== 0) {
              return { text: formatAgyToolErrorWire(formatWorkflowOutcomeBody()) }
            }
            const fullSync = formatWorkflowOutcomeBody()
            const tr = truncateAgyToolOutput(fullSync, {
              artifactDir: state.artifactDir,
              stepIndex: capturedBeforeStep + 1,
            })
            return { text: tr.text }
          }
        }

        backgrounded = true
        return {
          text:
            `Tool is running as a background task with task id: ${taskId}\n` +
            `Task logs are available at: file://${taskLogPath}`,
        }
      },
    },
    allowIfAdmitted('run_workflow'),
  )

  registerBoardTools(ctx, pluginConfig, registerTool, createUserMessage)

  // 4. `swarm`
  const swarmSpec = specMap.get('swarm')
  registerTool(
    {
      name: 'swarm',
      description: swarmSpec.description,
      parameters: swarmSpec.parameters,
      output: {
        schema: GENERIC_TEXT_OUTPUT_SCHEMA,
        render: (_args, val) => [{ type: 'text', text: val.text }],
      },
      isConcurrencySafe: () => false,
      async execute(rawArgs, exec) {
        const createdAt = Date.now()
        const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
        const action = args.action
        const state = exec?.agent ? ensureAgySessionState(ctx, exec.agent, pluginConfig) : null
        if (!state) {
          return { text: formatAgyToolErrorWire('no active conversation state') }
        }

        if (action === 'models') {
          const body = JSON.stringify({ models: [...AGY_SWARM_MODELS_CATALOG] })
          return { text: body }
        }

        if (action === 'status') {
          if (!state.swarm || state.swarm.members.size === 0) {
            return {
              text: JSON.stringify({ status: 'no swarm yet; add a worker to start one' }),
            }
          }
          return { text: JSON.stringify(swarmStatus(state.swarm)) }
        }

        const ensureSwarm = () => {
          if (!state.swarm) {
            const swarmDir = join(state.artifactDir, 'swarm')
            mkdirSync(swarmDir, { recursive: true })
            const boardPath = join(swarmDir, 'board.jsonl')
            if (!existsSync(boardPath)) writeFileSync(boardPath, '', 'utf8')
            state.swarm = {
              title: '',
              owner: state,
              messages: [],
              boardPath,
              seq: 0,
              members: new Map(), // name -> { name, model, workspace, childRec, killed }
            }
          }
          return state.swarm
        }

        if (action === 'title') {
          const sw = ensureSwarm()
          sw.title = String(args.title ?? '').trim()
          return {
            text: JSON.stringify({ title: sw.title }),
          }
        }

        if (action === 'add') {
          const baseName = String(args.name ?? '').trim().toLowerCase()
          const brief = String(args.brief ?? '').trim()
          if (!baseName || /\s/.test(baseName) || ['all', 'coordinator'].includes(baseName)) {
            return {
              text: formatAgyToolErrorWire(
                `invalid worker name "${baseName}": must be short, lowercase, no spaces, and not reserved`,
              ),
            }
          }
          if (!brief) {
            return { text: formatAgyToolErrorWire('brief is required: a worker starts fresh and does nothing without one') }
          }

          const sw = ensureSwarm()
          const tasksArr = Array.isArray(args.tasks) && args.tasks.length > 0 ? args.tasks : null
          const count = tasksArr ? tasksArr.length : typeof args.n === 'number' && args.n > 1 ? Math.trunc(args.n) : 1
          const workspaceMode = args.workspace ?? 'inherit'
          const requestedModel = args.model || swarmModel(state)

          const added = []
          for (let i = 0; i < count; i++) {
            const memberName = count > 1 || tasksArr ? `${baseName}-${i + 1}` : baseName
            if (sw.members.has(memberName)) {
              return {
                text: formatAgyToolErrorWire(
                  `swarm worker "${memberName}" already exists (killed names cannot be reused)`,
                ),
              }
            }
            const effectiveBrief = tasksArr ? `${brief}\n\nAssigned slice: ${tasksArr[i]}` : brief
            const postSeq = postBoard(state, `@${memberName} ${effectiveBrief}`, createUserMessage, true)

            let seedEvents
            let inheritedEventCount
            let parentSource
            if (typeof args.fork === 'string' && args.fork.trim()) {
              const forkSource =
                args.fork.trim() === 'coordinator'
                  ? state.agent.session
                  : sw.members.get(args.fork.trim())?.childRec?.handle?.agent?.session
              if (forkSource) {
                seedEvents = forkSource.snapshotEvents()
                inheritedEventCount = forkSource.seq
                if (forkSource.id !== undefined && Array.isArray(seedEvents) && seedEvents.length > 0) {
                  parentSource = {
                    sessionId: forkSource.id,
                    endSeq: seedEvents.length,
                  }
                }
              }
            }

            const workerInitialPrompt =
              `You have just started. Your assignment (recorded on the board as #${postSeq} for @${memberName}):\n\n${effectiveBrief}`

            const childRec = await spawnAgyChildConversation(ctx, state, pluginConfig, {
              typeName: 'self',
              role: `Swarm worker ${memberName}`,
              initialPrompt: workerInitialPrompt,
              initialSenderId: state.conversationId,
              boardMember: { swarmName: memberName, swarm: sw, briefSeq: postSeq },
              workspaceMode,
              modelTier: args.model ?? 'inherit',
              seedEvents,
              inheritedEventCount,
              parentSource,
              syncToolsForAgent: toolHost?.syncToolsForAgent ?? null,
            })
            state.directSubagents.set(childRec.conversationId, childRec)
            sw.members.set(memberName, {
              name: memberName,
              model: requestedModel,
              workspace: workspaceMode,
              childRec,
              killed: false,
            })
            added.push(addedWorker(sw.members.get(memberName), postSeq))
          }
          return { text: JSON.stringify(added.length === 1 ? added[0] : { added }) }
        }

        if (action === 'model') {
          const sw = ensureSwarm()
          const targetName = String(args.name ?? '').trim()
          const nextModel = String(args.model ?? '').trim()
          if (!nextModel) {
            return { text: formatAgyToolErrorWire('model is required for swarm action="model"') }
          }
          if (!targetName || targetName === 'coordinator') {
            return {
              text: JSON.stringify({ updated: 'coordinator', model: nextModel }),
            }
          }
          const member = sw.members.get(targetName)
          if (!member || member.killed) {
            return { text: formatAgyToolErrorWire(`swarm worker "${targetName}" not found`) }
          }
          member.model = nextModel
          return {
            text: JSON.stringify({ updated: targetName, model: nextModel }),
          }
        }

        if (action === 'kill') {
          if (!state.swarm) {
            return { text: formatAgyToolErrorWire('no active swarm') }
          }
          const targetName = String(args.name ?? '').trim()
          if (!targetName) {
            return { text: formatAgyToolErrorWire('name is required for swarm action="kill"') }
          }
          const matching = [...state.swarm.members.values()].filter(
            (m) => !m.killed && (m.name === targetName || m.name.startsWith(`${targetName}-`)),
          )
          if (matching.length === 0) {
            return { text: formatAgyToolErrorWire(`no active swarm worker matching "${targetName}"`) }
          }
          const killedNames = []
          for (const m of matching) {
            m.killed = true
            await m.childRec.killTree()
            state.directSubagents.delete(m.childRec.conversationId)
            killedNames.push(m.name)
          }
          notifySessionWakeup(state)
          return {
            text: JSON.stringify({ killed: killedNames }),
          }
        }

        return {
          text: formatAgyToolErrorWire(`unsupported swarm action "${String(action)}"`),
        }
      },
    },
    allowIfAdmitted('swarm'),
  )
}
