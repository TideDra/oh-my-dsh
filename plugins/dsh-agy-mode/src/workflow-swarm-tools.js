import { spawn } from 'node:child_process'
import { addedWorker, postBoard, registerBoardTools, swarmModel, swarmStatus } from './swarm-board.js'
import { randomUUID } from 'node:crypto'
import { commandArgv } from './host-execution.js'
import { loadWorkflowFiles } from './workflow-files.js'
import { createServer } from 'node:http'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { importDshPackage } from './dsh-deps.js'
import { AGY_SWARM_MODELS_CATALOG, getAgyMainToolSpecMap } from './schemas.js'
import {
  deliverAgySystemMessage,
  ensureAgySessionState,
  notifySessionWakeup,
} from './session-state.js'
import { spawnAgyChildConversation } from './subagent-tools.js'
import { killProcessGroupGracefully } from './task-manager.js'
import {
  formatAgyTimestamp,
  formatAgyToolErrorWire,
  formatAgyToolValidationErrorWire,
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

function jsonSchemaTypeLabel(val) {
  if (val === null) return 'null'
  if (Array.isArray(val)) return 'array'
  const t = typeof val
  if (t === 'number') return Number.isInteger(val) ? 'integer' : 'number'
  return t
}

/**
 * Validate `ask_question` arguments against `agy 1.5.9`'s exact JSON Schema (`santhosh-tekuri/jsonschema`
 * error format verified byte-for-byte via live MITM on `.re-artifacts/agy-cli/agy`).
 */
export function validateAskQuestionArgs(rawArgs) {
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    return [`at '': got ${jsonSchemaTypeLabel(rawArgs)}, want object`]
  }
  const issues = []
  for (const k of Object.keys(rawArgs)) {
    if (k !== 'questions') {
      issues.push(`at '': additional properties '${k}' not allowed`)
    }
  }
  if (!('questions' in rawArgs)) {
    issues.push("at '': missing properties: 'questions'")
    return issues
  }
  const questions = rawArgs.questions
  if (!Array.isArray(questions)) {
    issues.push(`at '/questions': got ${jsonSchemaTypeLabel(questions)}, want array`)
    return issues
  }
  if (questions.length < 1) {
    issues.push("at '/questions': minItems: got 0, want 1")
    return issues
  }

  const ALLOWED_Q_KEYS = new Set(['question', 'options', 'is_multi_select'])
  for (const [i, q] of questions.entries()) {
    const qPtr = `/questions/${i}`
    if (!q || typeof q !== 'object' || Array.isArray(q)) {
      issues.push(`at '${qPtr}': got ${jsonSchemaTypeLabel(q)}, want object`)
      continue
    }
    const extraKeys = Object.keys(q).filter((k) => !ALLOWED_Q_KEYS.has(k))
    if (extraKeys.length > 0) {
      issues.push(
        `at '${qPtr}': additional properties ${extraKeys.map((k) => `'${k}'`).join(', ')} not allowed`,
      )
    }
    const missing = ['question', 'options'].filter((reqKey) => !(reqKey in q))
    if (missing.length > 0) {
      issues.push(`at '${qPtr}': missing properties: ${missing.map((k) => `'${k}'`).join(', ')}`)
    }
    if ('is_multi_select' in q && typeof q.is_multi_select !== 'boolean') {
      issues.push(
        `at '${qPtr}/is_multi_select': got ${jsonSchemaTypeLabel(q.is_multi_select)}, want boolean`,
      )
    }
    if ('question' in q) {
      if (typeof q.question !== 'string') {
        issues.push(`at '${qPtr}/question': got ${jsonSchemaTypeLabel(q.question)}, want string`)
      } else if ([...q.question].length < 1) {
        issues.push(`at '${qPtr}/question': minLength: got 0, want 1`)
      }
    }
    if ('options' in q) {
      if (!Array.isArray(q.options)) {
        issues.push(`at '${qPtr}/options': got ${jsonSchemaTypeLabel(q.options)}, want array`)
      } else {
        if (q.options.length < 2) {
          issues.push(`at '${qPtr}/options': minItems: got ${q.options.length}, want 2`)
        }
        for (const [oi, opt] of q.options.entries()) {
          if (typeof opt !== 'string') {
            issues.push(
              `at '${qPtr}/options/${oi}': got ${jsonSchemaTypeLabel(opt)}, want string`,
            )
          }
        }
      }
    }
  }
  return issues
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
 * Python 3 async harness script matching `builtin/skills/run-workflow/SKILL.md`:
 * Exposes `log`, `phase`, `agent`, `parallel`, `pipeline`, `call_tool`, `trajectory`,
 * `ToolError`, `args`, `CONVERSATION_ID`, `STEP_INDEX`, `WORKSPACES`, plus top-level `await`
 * and trailing expression `repr` capture!
 */
const PYTHON_WORKFLOW_HARNESS = String.raw`
import ast
import asyncio
import json
import os
import sys
import traceback
import urllib.request

_IPC_URL = os.environ["AGY_WF_IPC_URL"]
CONVERSATION_ID = os.environ["AGY_WF_CONV_ID"]
STEP_INDEX = int(os.environ.get("AGY_WF_STEP_INDEX", "0"))
WORKSPACES = tuple(json.loads(os.environ.get("AGY_WF_WORKSPACES", "[]")))
_input = json.load(sys.stdin)
args = _input["args"]
_SCRIPT_SOURCE = _input["source"]
_token = _input["token"]
_SCRIPT_FILENAME = os.environ.get("AGY_WF_SCRIPT_NAME", "<workflow>")

class ToolError(Exception):
    def __init__(self, tool, message, denied=False):
        super().__init__(message)
        self.tool = tool
        self.message = message
        self.denied = bool(denied)

class AttrDict(dict):
    def __getattr__(self, key):
        return self.get(key, None)

def _ipc_post_sync(endpoint, payload):
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        f"{_IPC_URL}{endpoint}",
        data=data,
        headers={"Content-Type": "application/json", "X-Workflow": _token},
        method="POST",
    )
    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(req, timeout=3600) as resp:
        return json.loads(resp.read().decode("utf-8"))

async def _ipc_post(endpoint, payload):
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(None, _ipc_post_sync, endpoint, payload)

def log(*values):
    line = " ".join(str(v) for v in values)
    _ipc_post_sync("/log", {"line": line})

def phase(name):
    _ipc_post_sync("/phase", {"name": str(name)})

class _WorkflowAgentHandle:
    def __init__(self, prompt=None, schema=None, role=None, type_name="self", workspace="inherit", model=None):
        if workspace not in ("inherit", "branch", "share"):
            raise ValueError(f"agent: workspace must be 'inherit', 'branch', or 'share', got {workspace!r}")
        if model is not None and model not in ("inherit", "flash_lite", "flash", "pro"):
            raise ValueError(f"agent: unknown model tier {model!r}")
        self._standing_prompt = prompt
        self._default_schema = schema
        self._role = role
        self._type_name = type_name or "self"
        self._workspace = workspace or "inherit"
        self._model = model or "inherit"
        self._mode = None  # "awaited" | "called"
        self._once_task = None
        self._agent_id = None
        self._turn_lock = asyncio.Lock()

    @property
    def conversation_id(self):
        return None if self._turn_lock.locked() else self._agent_id

    async def _run_single(self):
        if self._default_schema is None:
            raise ValueError("agent() requires schema when awaited directly")
        res = await _ipc_post("/agent_once", {
            "prompt": self._standing_prompt or "",
            "schema": self._default_schema,
            "role": self._role,
            "type_name": self._type_name,
            "workspace": self._workspace,
            "model": self._model,
        })
        self._agent_id = res.get("agent_id")
        if not res.get("ok"):
            raise RuntimeError(res.get("error") or "workflow agent failed")
        return res.get("result")

    def __await__(self):
        if self._mode == "called":
            raise RuntimeError("An agent cannot be both called and awaited")
        self._mode = "awaited"
        if self._once_task is None:
            self._once_task = asyncio.ensure_future(self._run_single())
        return self._once_task.__await__()

    def __call__(self, prompt, schema=None):
        if self._mode == "awaited":
            raise RuntimeError("An agent cannot be both awaited and called")
        self._mode = "called"
        eff_schema = schema if schema is not None else self._default_schema
        if eff_schema is None:
            raise ValueError("agent call requires a schema")
        async def _turn():
            async with self._turn_lock:
                previous_id, self._agent_id = self._agent_id, None
                res = await _ipc_post("/agent_turn", {
                    "agent_id": previous_id,
                    "standing_prompt": self._standing_prompt,
                    "prompt": prompt,
                    "schema": eff_schema,
                    "role": self._role,
                    "type_name": self._type_name,
                    "workspace": self._workspace,
                    "model": self._model,
                })
                if res.get("agent_id"):
                    self._agent_id = res["agent_id"]
                if not res.get("ok"):
                    raise RuntimeError(res.get("error") or "workflow agent turn failed")
                return res.get("result")
        return _turn()

def agent(prompt=None, schema=None, role=None, type_name="self", workspace="inherit", model=None):
    return _WorkflowAgentHandle(prompt=prompt, schema=schema, role=role, type_name=type_name, workspace=workspace, model=model)

async def parallel(items, fn):
    coros = [asyncio.ensure_future(fn(item)) for item in items]
    try:
        return await asyncio.gather(*coros)
    except Exception:
        for c in coros:
            if not c.done():
                c.cancel()
        raise

async def pipeline(items, fn):
    results = []
    for item in items:
        results.append(await fn(item))
    return results

async def call_tool(name, **tool_args):
    res = await _ipc_post("/call_tool", {"name": name, "args": tool_args})
    if not res.get("ok"):
        raise ToolError(name, res.get("error") or "tool call failed", denied=res.get("denied", False))
    return res.get("output", "")

async def trajectory(last=None, types=None, tools=None, min_index=None, max_index=None):
    res = await _ipc_post("/trajectory", {
        "last": last,
        "types": types,
        "tools": tools,
        "min_index": min_index,
        "max_index": max_index,
    })
    return [AttrDict(s) for s in res.get("steps", [])]

async def _execute_user_workflow():
    tree = ast.parse(_SCRIPT_SOURCE, filename=_SCRIPT_FILENAME, mode="exec")
    trailing_expr = None
    if tree.body and isinstance(tree.body[-1], ast.Expr):
        trailing_expr = tree.body.pop().value

    fn_def = ast.AsyncFunctionDef(
        name="__agy_wf_body__",
        args=ast.arguments(posonlyargs=[], args=[], kwonlyargs=[], kw_defaults=[], defaults=[]),
        body=tree.body or [ast.Pass()],
        decorator_list=[],
    )
    if trailing_expr is not None:
        fn_def.body.append(ast.Return(value=trailing_expr))
    mod = ast.Module(body=[fn_def], type_ignores=[])
    ast.fix_missing_locations(mod)

    ns = {
        "__name__": "__workflow__",
        "log": log,
        "phase": phase,
        "agent": agent,
        "parallel": parallel,
        "pipeline": pipeline,
        "call_tool": call_tool,
        "trajectory": trajectory,
        "ToolError": ToolError,
        "args": args,
        "CONVERSATION_ID": CONVERSATION_ID,
        "STEP_INDEX": STEP_INDEX,
        "WORKSPACES": WORKSPACES,
    }
    exec(compile(mod, _SCRIPT_FILENAME, "exec"), ns, ns)
    val = await ns["__agy_wf_body__"]()
    if val is not None:
        print(repr(val))

if __name__ == "__main__":
    try:
        asyncio.run(_execute_user_workflow())
    except Exception as e:
        frames = [f for f in traceback.extract_tb(e.__traceback__) if f.filename == _SCRIPT_FILENAME]
        line = getattr(e, "lineno", None) or (frames[-1].lineno if frames else 1)
        print(f"workflow execution failed (line {line}): {type(e).__name__}: {e}", file=sys.stderr)
        if frames:
            print("Traceback (most recent call last):", file=sys.stderr)
            lines = _SCRIPT_SOURCE.splitlines()
            for frame in frames:
                name = "<module>" if frame.name == "__agy_wf_body__" else frame.name
                print(f'  File "{_SCRIPT_FILENAME}", line {frame.lineno}, in {name}', file=sys.stderr)
                if 1 <= frame.lineno <= len(lines):
                    print("    " + lines[frame.lineno-1].strip(), file=sys.stderr)
        sys.exit(1)
`.trim()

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
        const createdAt = Date.now()
        const validationIssues = validateAskQuestionArgs(rawArgs)
        if (validationIssues.length > 0) {
          return { text: formatAgyToolValidationErrorWire(validationIssues) }
        }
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
      isConcurrencySafe: () => true,
      async execute(rawArgs, exec) {
        const createdAt = Date.now()
        const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
        const hasScript = typeof args.Script === 'string' && args.Script.length > 0
        const hasScriptPath = typeof args.ScriptPath === 'string' && args.ScriptPath.length > 0

        if ((hasScript && hasScriptPath) || (!hasScript && !hasScriptPath)) {
          return {
            text: formatAgyToolErrorWire('Set exactly one of Script and ScriptPath'),
          }
        }
        if (hasScriptPath && !isAbsolute(args.ScriptPath)) {
          return {
            text: formatAgyToolErrorWire(
              `declaring permissions: failed to parse path: ${args.ScriptPath} must be an absolute path: path is not absolute`,
            ),
          }
        }
        if (typeof args.Cwd === 'string' && args.Cwd.length > 0 && !isAbsolute(args.Cwd)) {
          return {
            text: formatAgyToolErrorWire(
              `declaring permissions: failed to parse path: ${args.Cwd} must be an absolute path: path is not absolute`,
            ),
          }
        }

        let scriptSource = args.Script
        let scriptName = '<workflow>'
        if (hasScriptPath) {
          if (!existsSync(args.ScriptPath)) {
            return { text: formatAgyToolErrorWire(`ScriptPath "${args.ScriptPath}" does not exist`) }
          }
          try {
            const file = loadWorkflowFiles(args.ScriptPath)
            scriptSource = file.text
            scriptName = file.path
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
        const capturedBeforeStep = state.transcript.peekNextStepIndex()
        const taskSeq = state.nextTaskSeq++
        const taskId = `${state.conversationId}/task-${taskSeq}`
        const taskLogPath = join(
          state.artifactDir,
          '.system_generated',
          'tasks',
          `task-${taskSeq}.log`,
        )
        mkdirSync(dirname(taskLogPath), { recursive: true })

        const [program, ...programArgs] = await commandArgv(ctx, exec, state,
          ['python3', '-I', '-c', PYTHON_WORKFLOW_HARNESS])
        exec.signal?.throwIfAborted()
        const ipcToken = randomUUID()
        const lifecycle = new AbortController()
        const wfLogs = []
        const childLogs = new Map()
        const persistentAgents = new Map()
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
            if (req.url === '/agent_once' || req.url === '/agent_turn') {
              const once = req.url === '/agent_once'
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
                if (lifecycle.signal.aborted) {
                  await childRec.killTree()
                  return
                }
                spawnedRecords.push(childRec)
                if (!once) persistentAgents.set(childRec.conversationId, childRec)
                childLogs.set(childRec.conversationId, '')
              } else {
                await childRec.replaceFinish(payload.schema)
                childRec.childState.finishCalled = false
                childRec.childState.finishResult = undefined
                childRec.handle.agent.followup(createUserMessage({
                  content: [{ type: 'text', text: prompt + finishInstruction }],
                  source: { kind: 'user' },
                }))
              }
              const id = childRec.conversationId
              childRec.turns = (childRec.turns ?? 0) + 1
              try {
                await childRec.handle.agent.whenIdle()
                const { finishCalled, finishResult } = childRec.childState
                const error = finishCalled ? undefined : `agent "${id}": the agent ended without calling finish`
                const turn = childRec.turns > 1 ? `, turn ${childRec.turns}` : ''
                childLogs.set(id, `[agent:${childRec.type}] ${childRec.role}: ${error ? 'error' : 'done'}${turn} (${id}): ${error ?? JSON.stringify(finishResult)}`)
                if (once) await childRec.killTree()
                sendJson({ ok: finishCalled, agent_id: id, result: finishResult, error })
              } catch (err) {
                if (once) await childRec.killTree()
                sendJson({ ok: false, agent_id: id, error: err.message })
              }
              return
            }
            sendJson({ ok: false, error: `Unknown IPC endpoint ${req.url}` })
          } catch (err) {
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
              AGY_WF_SCRIPT_NAME: scriptName,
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
          if (exitCode !== 0 && printed.startsWith('workflow execution failed')) return printed
          const sections = [`Workflow "${wfDescription}" ${exitCode === 0 ? 'completed' : 'failed'}.`]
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
          logPath: taskLogPath,
          logUri: `file://${taskLogPath}`,
          isDaemon: false,
          status: 'RUNNING',
          getLastProgressSeconds: () => 0,
          getOutput: () => Buffer.concat(pyChunks).toString('utf8'),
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
                content: `Task id "${taskId}" finished with result:\n${truncated.text}\nLog: file://${taskLogPath}`,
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
      isConcurrencySafe: (args) => args?.action === 'status' || args?.action === 'models',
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
