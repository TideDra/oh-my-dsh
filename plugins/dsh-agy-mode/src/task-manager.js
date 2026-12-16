import { nativeTaskStatus } from './transcript.js'
import { parseCron } from './cron.js'
import { startSchedule } from './timers.js'
import { commandArgv } from './host-execution.js'
import { spawn } from 'node:child_process'
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
} from 'node:fs'
import { constants as osConstants } from 'node:os'
import { dirname, join } from 'node:path'
import {
  importDshPackage,
  resolveBundledRipgrepDir,
  resolveHostNodePty,
} from './dsh-deps.js'
import { getAgyMainToolSpecMap } from './schemas.js'
import {
  allocateTaskIndex,
  deliverAgySystemMessage,
  ensureAgySessionState,
  notifySessionWakeup,
} from './session-state.js'
import {
  formatAgyTimestamp,
  formatTaskDuration,
  taskLogPreview,
  formatAgyToolErrorWire,
  truncateAgyToolOutput,
} from './truncation.js'

const GENERIC_TEXT_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['text'],
  properties: {
    text: { type: 'string' },
  },
}

export const MAX_TIMEOUT_SLICE_MS = 2_147_483_647
const MAX_UINT64 = (1n << 64n) - 1n

/**
 * Schedule a one-shot callback after an arbitrary `delayMs` (number or BigInt, including
 * > 24.85 days and up to full uint64 seconds) by re-arming `setTimeout` in slices of at most
 * `MAX_TIMEOUT_SLICE_MS` until `deadlineMs` using exact BigInt millisecond arithmetic.
 * Returns a `{ clear() }` handle that cancels any pending slice and prevents future re-arming.
 */
export function scheduleLongTimeout(
  callback,
  delayMs,
  {
    maxSliceMs = MAX_TIMEOUT_SLICE_MS,
    nowFn = Date.now,
    unref = false,
    setTimeoutFn = setTimeout,
    clearTimeoutFn = clearTimeout,
  } = {},
) {
  const totalDelayMs =
    typeof delayMs === 'bigint'
      ? delayMs > 0n
        ? delayMs
        : 0n
      : BigInt(Math.max(0, Math.trunc(delayMs)))
  const maxSliceBig = BigInt(Math.max(1, Math.trunc(maxSliceMs)))
  const deadlineMs = BigInt(Math.trunc(nowFn())) + totalDelayMs
  let timer = null
  let cleared = false

  const arm = () => {
    if (cleared) return
    const remainingMs = deadlineMs - BigInt(Math.trunc(nowFn()))
    if (remainingMs <= 0n) {
      timer = null
      callback()
      return
    }
    const sliceMs = Number(remainingMs > maxSliceBig ? maxSliceBig : remainingMs)
    timer = setTimeoutFn(() => {
      timer = null
      if (cleared) return
      if (deadlineMs - BigInt(Math.trunc(nowFn())) <= 0n) {
        callback()
      } else {
        arm()
      }
    }, sliceMs)
    if (unref) timer?.unref?.()
  }

  arm()

  return {
    clear() {
      cleared = true
      if (timer !== null) {
        clearTimeoutFn(timer)
        timer = null
      }
    },
  }
}

// go_command.go:1363-1383,1501 distinguishes a real cancellation
// signal from a successful wait that yields a non-zero exit status.
function isCancellationSignal(signal) {
  const n = typeof signal === 'string' ? osConstants.signals[signal] : signal
  return n > 0 && [osConstants.signals.SIGHUP, osConstants.signals.SIGINT, osConstants.signals.SIGTERM].includes(n)
}

// cortex_backgrounder.go:190-240 and 270-279. Construct the tool result
// first. The notification and log URI sit outside its preview budget.
export function deliverTaskCompletion(state, task, body, createdAt, createUserMessage) {
  if (state.disposed || task.isDaemon) return
  let verb, output
  if (task.status === 'CANCELLED') {
    verb = 'was canceled'
    output = 'Tool execution was canceled'
  } else if (task.status === 'FAILED') {
    verb = 'failed'
    output = 'Encountered error in tool execution: ' + body
  } else {
    verb = 'finished'
    const result = `Duration: ${formatTaskDuration(Date.now() - createdAt)}\n${body}`
    output = truncateAgyToolOutput(result, { artifactDir: state.artifactDir, stepIndex: task.stepIndex }).text
    task.trajectoryOutput = output
  }
  return deliverAgySystemMessage(state, {
    sender: task.taskId,
    priority: task.status === 'CANCELLED' ? 'MESSAGE_PRIORITY_LOW' : 'MESSAGE_PRIORITY_HIGH',
    content: `Task id "${task.taskId}" ${verb} with result:\n${output}\nLog: ${task.logUri}`,
  }, createUserMessage)
}

function commandResult(code, output) {
  const result = output ? `Command output:\n${output}` : 'No output from the command.'
  return `Command exited with code ${code}.\n\n${result}`
}

// manage_task.go:445-477. Parse the final slash-delimited component,
// then verify ownership before reading the local trajectory.
function resolveTask(state, raw, callId) {
  if (!raw) throw new Error('TaskId is required for this action; run the "list" action to get the ids of the running tasks')
  const slash = raw.lastIndexOf('/')
  const local = raw.slice(slash + 1)
  const value = local.slice(5)
  const signed = /^[+-]?\d+$/.test(value)
  const num = signed && value.replace(/^[+-]?0*/, '').length <= 19 ? BigInt(value) : null
  if (!local.startsWith('task-') || num == null || BigInt.asIntN(64, num) !== num) {
    if (slash < 0) throw new Error('invalid task ID format: ' + JSON.stringify(raw))
    if (!local.startsWith('task-')) throw new Error('invalid local task ID format: ' + JSON.stringify(local))
    const error = signed ? 'value out of range' : 'invalid syntax'
    throw new Error(`invalid step index in local task ID ${JSON.stringify(local)}: strconv.Atoi: parsing ${JSON.stringify(value)}: ${error}`)
  }
  if (slash >= 0 && raw.slice(0, slash) !== state.conversationId) {
    throw new Error(`task ${JSON.stringify(raw)} belongs to a different conversation`)
  }
  const taskId = `${state.conversationId}/task-${num}`
  const task = state.tasks.get(taskId)
  if (task) return task

  const index = Number(num)
  const current = state.activeStepIndexes?.get(callId)
  let count = state.transcript.peekNextStepIndex()
  for (const slot of state.activeStepIndexes?.values() ?? []) count = Math.max(count, slot + 1)
  if (num < 0 || num >= count) {
    throw new Error(`task "${taskId}" refers to a non-existent step index ${num} (total steps: ${count})`)
  }
  // A normal step has a status, but no writable process or task log.
  const status = index === current ? 'RUNNING' : index > current ? 'PENDING'
    : state.transcript.readTrajectory({ minIndex: index, maxIndex: index })[0]?.status ?? 'DONE'
  return { taskId, status, stepOnly: true }
}

function clampWaitMs(rawWaitMs) {
  if (typeof rawWaitMs !== 'number' || !Number.isFinite(rawWaitMs)) return 5000
  return Math.min(Math.max(Math.trunc(rawWaitMs), 500), 10_000)
}

/**
 * Resolve Unix shell-compatible exit status matching official `agy 1.5.9` PTY behavior
 * (`128 + signum`, e.g., `SIGKILL(9) -> 137`, `SIGSEGV(11) -> 139`, `SIGTERM(15) -> 143`).
 * Note: `node-pty` passes `{ exitCode: 0, signal: <signum> }` when `WIFSIGNALED(status)` is true!
 */
export function resolveAgyCommandExitCode(code, sig) {
  if (typeof sig === 'number' && Number.isFinite(sig) && sig > 0) {
    return 128 + Math.trunc(sig)
  }
  if (typeof sig === 'string' && sig.length > 0) {
    const sigNum = osConstants?.signals?.[sig]
    return 128 + (typeof sigNum === 'number' && sigNum > 0 ? sigNum : 0)
  }
  if (typeof code === 'number' && Number.isFinite(code)) {
    return Math.trunc(code)
  }
  return 0
}

function isToolAdmittedForSession(ctx, stepCtx, toolName, pluginConfig) {
  const state = stepCtx?.agent ? ensureAgySessionState(ctx, stepCtx.agent, pluginConfig) : null
  if (!state || !state.allowedToolsSet) return true
  return state.allowedToolsSet.has(toolName)
}

function isProcessGroupOrLeaderAlive(pid) {
  try {
    process.kill(-pid, 0)
    return true
  } catch (err) {
    if (err && err.code === 'EPERM') return true
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    if (err && err.code === 'EPERM') return true
    return false
  }
}

/**
 * Gracefully terminate an entire non-daemon process group (`-pid`) with `SIGTERM` -> 500ms -> `SIGKILL`.
 *
 * CRITICAL (`FG-01`): Do NOT `.unref()` the timers inside this awaited Promise! In Headless CLI
 * mode (`stdin` at EOF), unref'ing timers inside an `await`ed `manage_task(kill)` or `run_command`
 * cleanup lets Node.js libuv see 0 active handles the moment the last `ChildProcess` closes and
 * silently terminate the CLI process with `exit code 0` mid-turn!
 */
export function killProcessGroupGracefully(pid) {
  if (typeof pid !== 'number' || pid <= 0) return Promise.resolve()
  return new Promise((resolve) => {
    let killed = false
    try {
      process.kill(-pid, 'SIGTERM')
    } catch {
      try {
        process.kill(pid, 'SIGTERM')
      } catch {
        resolve()
        return
      }
    }
    if (!isProcessGroupOrLeaderAlive(pid)) {
      killed = true
      resolve()
      return
    }
    const timer = setTimeout(() => {
      if (killed) return
      killed = true
      clearInterval(checkAlive)
      try {
        process.kill(-pid, 'SIGKILL')
      } catch {
        try {
          process.kill(pid, 'SIGKILL')
        } catch {}
      }
      // Wait briefly (up to 200ms) for the OS kernel to finish tearing down SIGKILLed group members
      let attempts = 0
      const waitReaped = setInterval(() => {
        attempts += 1
        if (!isProcessGroupOrLeaderAlive(pid) || attempts >= 20) {
          clearInterval(waitReaped)
          resolve()
        }
      }, 10)
    }, 500)

    const checkAlive = setInterval(() => {
      if (!isProcessGroupOrLeaderAlive(pid)) {
        killed = true
        clearTimeout(timer)
        clearInterval(checkAlive)
        resolve()
      }
    }, 50)
  })
}

export function matchesFiveFieldCron(cronExpr, date = new Date()) {
  try { return parseCron(cronExpr).matches?.(date) ?? null } catch { return null }
}

export function validateFiveFieldCron(cronExpr) {
  return matchesFiveFieldCron(cronExpr) !== null
}

/**
 * Register Antigravity's terminal & background task tools:
 * - `run_command(CommandLine, toolSummary, WaitMsBeforeAsync, IsDaemon?, NotificationTimeoutSeconds?)`
 * - `manage_task(Action: "list"|"kill"|"status"|"send_input", TaskId?, Input?)`
 * - `schedule(Prompt, DurationSeconds?, CronExpression?, TimerCondition?, IsDaemon?, ExactTiming?, MaxIterations?)`
 */
export async function registerAgyTaskAndCommandTools(ctx, pluginConfig = {}, toolHost = null) {
  const { createUserMessage } = await importDshPackage('@deepseek-ai/dsh-llm', ctx)
  const specMap = getAgyMainToolSpecMap()
  const { scrubbedParentEnv } = await importDshPackage('@deepseek-ai/dsh-subprocess', ctx)
  const bundledRgDir = resolveBundledRipgrepDir(ctx)
  const hostNodePty = resolveHostNodePty(ctx)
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

  function buildChildEnv() {
    const env = scrubbedParentEnv()
    if (bundledRgDir && typeof env.PATH === 'string' && !env.PATH.includes(bundledRgDir)) {
      env.PATH = `${env.PATH}:${bundledRgDir}`
    } else if (bundledRgDir && !env.PATH) {
      env.PATH = `/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${bundledRgDir}`
    }
    env.PAGER = env.PAGER || 'cat'
    env.GIT_PAGER = env.GIT_PAGER || 'cat'
    return env
  }

  // 1. `run_command`
  const runCmdSpec = specMap.get('run_command')
  registerTool(
    {
      name: 'run_command',
      description: runCmdSpec.description,
      parameters: runCmdSpec.parameters,
      output: {
        schema: GENERIC_TEXT_OUTPUT_SCHEMA,
        render: (_args, val) => [{ type: 'text', text: val.text }],
      },
      // Protect `run_command`'s exact 10,240-byte truncated envelope from Host `spill-policy`
      finalizeContent(_exec, result) {
        if (result.isError || !result.value) return result.content
        return [{ type: 'text', text: result.value.text }]
      },
      isConcurrencySafe: () => false,
      async execute(rawArgs, exec) {
        const createdAt = Date.now()
        const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
        const commandLine = args.CommandLine
        const toolSummary = typeof args.toolSummary === 'string' ? args.toolSummary : 'Command execution'
        const isDaemon = args.IsDaemon === true
        const waitMs = clampWaitMs(args.WaitMsBeforeAsync)

        for (const key of ['WaitMsBeforeAsync', 'NotificationTimeoutSeconds']) {
          const raw = args[key]
          if (raw !== undefined && (raw < 0 || BigInt(raw) > MAX_UINT64)) {
            return { text: formatAgyToolErrorWire(
              `run_command: invalid arguments: json: cannot unmarshal number ${BigInt(raw)} into Go struct field asyncRunCommandWithSandboxArgs.${key} of type uint64`,
            ) }
          }
        }
        if (!commandLine) return { text: formatAgyToolErrorWire('run_command: CommandLine is required') }
        const notificationTimeoutSeconds = args.NotificationTimeoutSeconds ?? 0

        const state = exec?.agent
          ? ensureAgySessionState(ctx, exec.agent, pluginConfig)
          : ensureAgySessionState(ctx, { id: 'ephemeral', session: {} }, pluginConfig)

        const taskSeq = allocateTaskIndex(state, exec.callId)
        const taskId = `${state.conversationId}/task-${taskSeq}`
        const taskLogPath = join(
          state.artifactDir,
          '.system_generated',
          'tasks',
          `task-${taskSeq}.log`,
        )
        const stepIndex = taskSeq

        try {
          mkdirSync(dirname(taskLogPath), { recursive: true })
        } catch {}

        const cwd = existsSync(state.cwd) ? state.cwd : process.cwd()
        const env = buildChildEnv()
        const [program, ...programArgs] = await commandArgv(ctx, exec, state, ['bash', '-c', commandLine])
        exec.signal?.throwIfAborted()

        // Execution strategy (`FG-04` parity with native `agy 1.5.9` `jetski/terminal/local_terminal.go`):
        // 1. `IsDaemon: true`: Spawn detached in its own process group with stdout/stderr bound directly
        //    to a kernel disk FD (`taskLogPath`), so after `dsh --profile headless` exits, the background
        //    server NEVER receives `SIGPIPE` / `BrokenPipeError` when writing logs during verification!
        // 2. `IsDaemon: false`:
        //    - Prefer a real PTY via DSH's bundled `node-pty` (`isatty(1) === true` -> real-time line-buffered
        //      stdout for Python/C/R/PyStan/PyTorch + immediate `onExit` when the shell exits, immune to
        //      grandchild processes like `httpstan` holding inherited pipe FDs open!);
        //    - Automatically fall back to `detached: true` pipes when `/dev/ptmx` is restricted (e.g. `bwrap`
        //      `workspace-write` sandbox), setting `PYTHONUNBUFFERED=1` and keying completion off `child.on('exit')`
        //      + a brief 80ms pipe-drain window so inherited grandchild FDs can NEVER deadlock `turn-stopping`!
        let child = null
        let ptyProc = null
        let procPid = null
        let daemonLogFd = null
        const chunks = []
        let lastProgressMs = Date.now()
        let exitCode = null
        let exited = false
        let backgrounded = false
        let cancelled = false

        const appendChunk = (data) => {
          const buf = Buffer.isBuffer(data) ? Buffer.from(data) : Buffer.from(String(data), 'utf8')
          if (buf.length === 0) return
          chunks.push(buf)
          lastProgressMs = Date.now()
          try {
            appendFileSync(taskLogPath, buf)
          } catch {}
        }

        let resolveSyncWait
        const syncPromise = new Promise((r) => {
          resolveSyncWait = r
        })

        let ptyDataDisposable = null
        let ptyExitDisposable = null
        let notificationTimerHandle = null

        const clearNotificationTimer = () => {
          if (notificationTimerHandle !== null) {
            notificationTimerHandle.clear()
            notificationTimerHandle = null
          }
        }

        const finalizeProcessExit = (code, sig) => {
          if (exited) return
          exited = true
          clearNotificationTimer()
          exitCode = resolveAgyCommandExitCode(code, sig)
          taskRecord.status = cancelled || isCancellationSignal(sig) ? 'CANCELLED' : 'COMPLETED'

          if (ptyProc) {
            try {
              ptyDataDisposable?.dispose?.()
              ptyExitDisposable?.dispose?.()
            } catch {}
            try {
              ptyProc.destroy?.()
            } catch {}
          } else if (child && !isDaemon) {
            try {
              child.stdout?.destroy?.()
              child.stderr?.destroy?.()
              child.stdin?.destroy?.()
            } catch {}
          }

          if (!backgrounded) {
            resolveSyncWait({ kind: 'exited' })
            return
          }

          // Backgrounded task finished after `WaitMsBeforeAsync`!
          if (!isDaemon && procPid && !cancelled) {
            taskRecord.closing = killProcessGroupGracefully(procPid).finally(() => {
              taskRecord.closing = null
              notifySessionWakeup(state)
            })
          }
          if (!isDaemon && !cancelled && !state.disposed) {
            deliverTaskCompletion(state, taskRecord, commandResult(exitCode, readCurrentOutput()),
              createdAt, createUserMessage)
          } else {
            notifySessionWakeup(state)
          }
        }

        try {
          if (isDaemon) {
            daemonLogFd = openSync(taskLogPath, 'a')
            child = spawn(program, programArgs, {
              cwd,
              env,
              detached: true,
              stdio: ['pipe', daemonLogFd, daemonLogFd],
            })
            procPid = child.pid
            try {
              closeSync(daemonLogFd)
              daemonLogFd = null
            } catch {}
          } else {
            const usePty =
              hostNodePty !== null &&
              process.platform !== 'win32' &&
              process.env.AGY_DISABLE_PTY !== '1'
            if (usePty) {
              try {
                ptyProc = hostNodePty.spawn(program, programArgs, {
                  name: env.TERM || 'xterm-256color',
                  cols: 200,
                  rows: 50,
                  cwd,
                  env: {
                    ...env,
                    TERM: env.TERM || 'xterm-256color',
                  },
                })
                procPid = ptyProc.pid
              } catch {
                ptyProc = null
              }
            }
            if (!ptyProc) {
              child = spawn(program, programArgs, {
                cwd,
                env: {
                  ...env,
                  PYTHONUNBUFFERED: env.PYTHONUNBUFFERED ?? '1',
                },
                detached: true,
                stdio: ['pipe', 'pipe', 'pipe'],
              })
              procPid = child.pid
            }
          }
        } catch (spawnErr) {
          if (daemonLogFd !== null) {
            try {
              closeSync(daemonLogFd)
            } catch {}
          }
          const failOut = `Command failed to run: ${spawnErr.message || String(spawnErr)}`
          return { text: failOut }
        }

        const readCurrentOutput = () => {
          if (isDaemon) {
            try {
              return existsSync(taskLogPath) ? readFileSync(taskLogPath, 'utf8') : ''
            } catch {
              return ''
            }
          }
          return Buffer.concat(chunks).toString('utf8')
        }

        const taskRecord = {
          taskId,
          kind: 'run_command',
          stepIndex,
          toolName: 'run_command',
          toolSummary,
          description: commandLine,
          startTime: formatAgyTimestamp(createdAt),
          checkpointStart: new Date(createdAt).toISOString(),
          logPath: taskLogPath,
          logUri: `file://${taskLogPath}`,
          isDaemon,
          pid: procPid,
          status: 'RUNNING',
          getLastProgressSeconds() {
            if (isDaemon && existsSync(taskLogPath)) {
              try {
                const mtime = statSync(taskLogPath).mtimeMs
                return Math.max(0, Math.floor((Date.now() - mtime) / 1000))
              } catch {}
            }
            return Math.max(0, Math.floor((Date.now() - lastProgressMs) / 1000))
          },
          getOutput() {
            return readCurrentOutput()
          },
          sendInput(inputStr) {
            if (exited) return false
            if (ptyProc) {
              try {
                ptyProc.write(inputStr)
                lastProgressMs = Date.now()
                return true
              } catch {
                return false
              }
            }
            if (!child || !child.stdin || child.stdin.destroyed || !child.stdin.writable) {
              return false
            }
            child.stdin.write(inputStr)
            lastProgressMs = Date.now()
            return true
          },
          detachForExit() {
            clearNotificationTimer()
            if (child) {
              try {
                child.stdin?.end?.()
                child.stdin?.unref?.()
              } catch {}
              try {
                child.unref?.()
              } catch {}
            }
          },
          async terminate(nextStatus = 'CANCELLED') {
            clearNotificationTimer()
            if (exited) return
            cancelled = true
            taskRecord.status = nextStatus
            await killProcessGroupGracefully(procPid)
            if (!exited) {
              finalizeProcessExit(137, 'SIGKILL')
            }
          },
        }

        // Register before the synchronous wait too, so session teardown and
        // signal handlers can reap a command that never went asynchronous.
        state.tasks.set(taskId, taskRecord)
        if (ptyProc) {
          ptyDataDisposable = ptyProc.onData((data) => {
            appendChunk(data)
          })
          ptyExitDisposable = ptyProc.onExit(({ exitCode: ptyCode, signal: ptySig }) => {
            // DSH's node-pty emits onExit after its terminal has closed.
            // Settle here so an already exited foreground command cannot
            // cross the asynchronous wait boundary during a second delay.
            finalizeProcessExit(ptyCode, ptySig)
          })
        } else if (child) {
          if (!isDaemon) {
            child.stdout?.on('data', appendChunk)
            child.stderr?.on('data', appendChunk)
          }

          child.on('error', (err) => {
            if (!isDaemon) {
              appendChunk(`${err.message || String(err)}\n`)
            }
            finalizeProcessExit(1, null)
          })

          let exitDrainTimer = null
          child.on('exit', (code, sig) => {
            if (isDaemon) {
              finalizeProcessExit(code, sig)
              return
            }
            // Key off `exit` (NOT solely `close`!) so grandchild processes inheriting pipe FDs
            // (e.g. PyStan `httpstan` or background workers) can NEVER deadlock completion,
            // while giving normal stdout/stderr pipes up to 80ms to finish flushing if `close` hasn't fired yet!
            exitDrainTimer = setTimeout(() => {
              exitDrainTimer = null
              finalizeProcessExit(code, sig)
            }, 80)
          })

          child.on('close', (code, sig) => {
            if (exitDrainTimer !== null) {
              clearTimeout(exitDrainTimer)
              exitDrainTimer = null
            }
            finalizeProcessExit(code, sig)
          })
        }

        const waitTimer = setTimeout(() => {
          resolveSyncWait({ kind: 'timeout' })
        }, waitMs)

        const onAbort = () => {
          if (!backgrounded && !exited) {
            cancelled = true
            killProcessGroupGracefully(procPid).finally(() => resolveSyncWait({ kind: 'aborted' }))
          }
        }
        exec?.signal?.addEventListener?.('abort', onAbort, { once: true })

        const outcome = await syncPromise
        clearTimeout(waitTimer)
        exec?.signal?.removeEventListener?.('abort', onAbort)

        if (outcome.kind === 'aborted' || exec?.signal?.aborted) {
          await taskRecord.terminate()
          state.tasks.delete(taskId)
          exec?.signal?.throwIfAborted()
          return { text: formatAgyToolErrorWire('Tool execution was canceled') }
        }
        if (outcome.kind === 'exited' || exited) {
          state.tasks.delete(taskId)
          // Synchronous completion branch (`agy 1.5.26`: no `Created At`/`Completed At` wire header; 10,240B middle truncation)
          // Ensure non-daemon child descendants in process group are reaped if main shell exited
          if (!isDaemon && procPid) {
            await killProcessGroupGracefully(procPid)
          }
          if (taskRecord.status === 'CANCELLED') return { text: JSON.stringify({ error: 'Tool execution was canceled' }) }
          const syncBody = commandResult(exitCode ?? 0, readCurrentOutput())
          const truncated = truncateAgyToolOutput(syncBody, {
            artifactDir: state.artifactDir,
            stepIndex,
          })
          return { text: truncated.text }
        }

        // Background async branch (`WaitMsBeforeAsync` elapsed while process is still running!)
        backgrounded = true

        if (notificationTimeoutSeconds > 0 && !exited && !cancelled && !state.disposed) {
          notificationTimerHandle = scheduleLongTimeout(() => {
            notificationTimerHandle = null
            if (exited || cancelled || state.disposed || taskRecord.status !== 'RUNNING') return
            deliverAgySystemMessage(
              state,
              {
                sender: taskId,
                priority: 'MESSAGE_PRIORITY_HIGH',
                content: `Background command is still running after ${notificationTimeoutSeconds}s: ${commandLine}`,
              },
              createUserMessage,
            )
          }, BigInt(notificationTimeoutSeconds) * 1000n)
        }

        if (isDaemon && child) {
          // Unref daemon child & stdin handle immediately so Node event loop can exit cleanly
          // once the turn completes, leaving the daemon server running in the container!
          try {
            child.stdin?.unref?.()
            child.unref?.()
          } catch {}
        }

        const initialOutput = readCurrentOutput()
        let asyncMsg =
          `Tool is running as a background task with task id: ${taskId}\n` +
          `Task logs are available at: file://${taskLogPath}`
        if (initialOutput.length > 0) {
          asyncMsg += `\nLog output:\n${taskLogPreview(initialOutput)}`
        }
        const truncatedAsync = truncateAgyToolOutput(asyncMsg, {
          artifactDir: state.artifactDir,
          stepIndex,
        })
        return { text: truncatedAsync.text }
      },
      presentCall(args) {
        return {
          card: 'terminal',
          title: args?.CommandLine ?? 'run_command',
          description: args?.toolSummary,
        }
      },
    },
    allowIfAdmitted('run_command'),
  )

  // 2. `manage_task`
  const manageTaskSpec = specMap.get('manage_task')
  registerTool(
    {
      name: 'manage_task',
      description: manageTaskSpec.description,
      parameters: manageTaskSpec.parameters,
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
        const action = args.Action
        const state = exec?.agent ? ensureAgySessionState(ctx, exec.agent, pluginConfig) : null
        if (!state) {
          return { text: formatAgyToolErrorWire('no active conversation state') }
        }

        if (action === 'list') {
          const running = []
          for (const t of state.tasks.values()) {
            if (t.status === 'RUNNING') {
              running.push({
                taskId: t.taskId,
                toolName: t.toolName,
                toolSummary: t.toolSummary,
                description: t.description,
                startTime: t.startTime,
                logUri: t.logUri,
              })
            }
          }
          if (running.length === 0) {
            return {
              text: 'No background tasks are currently running.',
            }
          }
          const body = `You have ${running.length} background task(s) currently running:\n${JSON.stringify(running)}`
          return { text: body }
        }

        if (action === 'send_input' && !args.Input) {
          return { text: formatAgyToolErrorWire('Input is required for the "send_input" action') }
        }
        let task
        try {
          task = resolveTask(state, args.TaskId, exec.callId)
        } catch (error) {
          return { text: formatAgyToolErrorWire(error.message) }
        }
        const { taskId } = task
        if (action !== 'status' && (task.stepOnly || (action !== 'kill' && task.status !== 'RUNNING'))) {
          return { text: formatAgyToolErrorWire(
            `cannot ${action} task "${taskId}": task is not running (status: ${nativeTaskStatus(task.status)})`,
          ) }
        }

        if (action === 'status') {
          const rawLog = task.getOutput ? task.getOutput() : ''
          const progressSec = task.getLastProgressSeconds ? task.getLastProgressSeconds() : 0
          const body =
            `Task: ${task.taskId}\n` +
            `Status: ${nativeTaskStatus(task.status)}\n` +
            (task.logUri ? `Log: ${task.logUri}\n` : '') +
            (rawLog ? `Log output:\n${taskLogPreview(rawLog)}\nLast progress: ${progressSec}s ago\n` : '')
          const truncated = truncateAgyToolOutput(body, {
            artifactDir: state.artifactDir,
            stepIndex: state.activeStepIndexes?.get(exec.callId) ?? state.transcript.peekNextStepIndex(),
          })
          return { text: truncated.text }
        }

        if (action === 'send_input') {
          if (task.status !== 'RUNNING' || typeof task.sendInput !== 'function') {
            return {
              text: formatAgyToolErrorWire(`task "${taskId}" is not running or does not accept input`),
            }
          }
          const ok = task.sendInput(args.Input)
          if (!ok) {
            return {
              text: formatAgyToolErrorWire(`failed to send input to task "${taskId}"`),
            }
          }
          return {
            text: `Input sent to task "${taskId}".`,
          }
        }

        if (action === 'kill') {
          // "Skipped killing" is the UI label. The model receives this text.
          if (task.status !== 'RUNNING') {
            const status = nativeTaskStatus(task.status)
            return { text: `Task "${taskId}" is not running (status: ${status}); nothing to kill.` }
          }
          // manage_task.go:310-322 acknowledges the cancellation request.
          // cortex_backgrounder.go:165-216 emits a separate, passive event
          // on completion. Track cleanup through teardown and turn stopping.
          const active = (task.kind === 'run_command' || task.kind === 'run_workflow') &&
            !task.isDaemon && exec.agent.status === 'running'
          if (active) {
            task.closing = task.terminate('CANCELLED').then(() => {
              deliverTaskCompletion(state, task, null, null, createUserMessage)
            }).finally(() => {
              task.closing = null
              notifySessionWakeup(state)
            })
          } else {
            if (task.terminate) await task.terminate('CANCELLED')
            else task.status = 'CANCELLED'
            notifySessionWakeup(state)
          }
          return {
            text: `Task "${taskId}" cancelled.`,
          }
        }

        return {
          text: formatAgyToolErrorWire(`unsupported manage_task Action "${String(action)}"`),
        }
      },
    },
    allowIfAdmitted('manage_task'),
  )

  // 3. `schedule`
  const scheduleSpec = specMap.get('schedule')
  registerTool(
    {
      name: 'schedule',
      description: scheduleSpec.description,
      parameters: scheduleSpec.parameters,
      output: {
        schema: GENERIC_TEXT_OUTPUT_SCHEMA,
        render: (_args, val) => [{ type: 'text', text: val.text }],
      },
      isConcurrencySafe: () => false,
      async execute(rawArgs, exec) {
        const state = exec?.agent && ensureAgySessionState(ctx, exec.agent, pluginConfig)
        if (!state) return { text: formatAgyToolErrorWire('no active conversation state') }
        try {
          return { text: startSchedule(state, rawArgs, exec.callId, createUserMessage, scheduleLongTimeout) }
        } catch (error) {
          return { text: formatAgyToolErrorWire(error.message) }
        }
      },
    },
    allowIfAdmitted('schedule'),
  )
}
