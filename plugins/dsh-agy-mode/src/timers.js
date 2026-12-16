import { cronDescription, cronJitterMs, parseCron } from './cron.js'
import { allocateTaskIndex, deliverAgySystemMessage, notifySessionWakeup } from './session-state.js'
import { formatAgyTimestamp, formatTaskDuration } from './truncation.js'
import { join } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'

export function timerLabel(seconds) {
  const parts = []
  for (const [unit, suffix] of [[3600, 'h'], [60, 'm'], [1, 's']]) {
    if (seconds >= unit) parts.push(Math.floor(seconds / unit) + suffix)
    seconds %= unit
  }
  return parts.join('') || '0s'
}

// schedule.go:49-95. Zero is the unset value in the decoded Go struct.
export function validateSchedule(args) {
  const { DurationSeconds: seconds = 0, CronExpression: expr = '', MaxIterations: max = 0 } = args
  if (seconds < 0) throw new Error('DurationSeconds must be a positive integer, got ' + seconds)
  if (max < 0) throw new Error('MaxIterations must be a positive integer, got ' + max)
  if (!seconds && !expr) throw new Error('exactly one of DurationSeconds (a positive integer) or CronExpression is required')
  if (seconds && expr) throw new Error('DurationSeconds and CronExpression are mutually exclusive')
  if (seconds) {
    for (const key of ['MaxIterations', 'IsDaemon', 'ExactTiming']) {
      if (args[key]) throw new Error(key + ' cannot be used with DurationSeconds')
    }
    return null
  }
  if (args.TimerCondition) throw new Error('TimerCondition cannot be used with CronExpression')
  try { return parseCron(expr) }
  catch (error) { throw new Error(`invalid CronExpression ${JSON.stringify(expr)}: ${error.message}`) }
}

function cancelBeforeStart(state, condition) {
  if (!condition || condition === 'never') return
  const task = state.tasks.get(condition)
  if (task && task.status !== 'RUNNING') {
    return `Wait cancelled (task ${condition} has already finished).`
  }
  if (condition !== 'any' && !task && !state.directSubagents.has(condition)) {
    throw new Error(`invalid TimerCondition ${JSON.stringify(condition)}: must be "never", "any", or the sender ID of a running background task or a subagent of this conversation`)
  }
  for (const current of state.tasks.values()) {
    if (current.status !== 'RUNNING' || current.kind !== 'schedule_timer') continue
    const prev = current.timerCondition
    if (prev && prev !== 'never' && (prev === 'any' || condition === 'any' || prev === condition)) {
      throw new Error(`another active schedule task "${current.taskId}" has a conflicting early termination condition "${prev}"`)
    }
  }
  if (state.pendingSystemMessages.some(m => condition === 'any' || m.sender === condition)) {
    const from = condition === 'any' ? '' : ' from ' + condition
    return `Wait cancelled (agent already has undelivered messages${from}).`
  }
}

export function startSchedule(state, args, callId, createUserMessage, scheduleLongTimeout) {
  const spec = validateSchedule(args)
  const condition = args.TimerCondition || 'never'
  const canceled = !spec && cancelBeforeStart(state, condition)
  if (canceled) return canceled
  const seq = allocateTaskIndex(state, callId)
  const taskId = `${state.conversationId}/task-${seq}`
  const dir = join(state.artifactDir, '.system_generated', 'tasks')
  const path = join(dir, `task-${seq}.log`)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path, '')
  const cron = args.CronExpression
  const duration = timerLabel(args.DurationSeconds ?? 0)
  const emit = content => deliverAgySystemMessage(state, { sender: taskId, content }, createUserMessage)
  let handle
  const started = Date.now()
  const complete = () => {
    task.status = 'COMPLETED'
    task.trajectoryOutput = 'Duration: ' + formatTaskDuration(Date.now() - started)
  }
  const stop = () => {
    handle?.clear()
    if (task.status === 'RUNNING') {
      complete()
      notifySessionWakeup(state)
    }
  }
  const task = {
    taskId, stepIndex: seq, kind: spec ? 'schedule_cron' : 'schedule_timer', toolName: 'schedule',
    toolSummary: spec ? `cron (${cronDescription(cron)})` : duration + ' timer',
    description: spec ? `Cron: ${cron}, Prompt: ${args.Prompt}` : `Timer: ${duration}, Prompt: ${args.Prompt}`,
    startTime: formatAgyTimestamp(), checkpointStart: new Date().toISOString(), logPath: path, logUri: 'file://' + path,
    isDaemon: Boolean(args.IsDaemon), timerCondition: condition, status: 'RUNNING',
    detachForExit: stop, cancelEarly: stop, terminate: stop,
  }
  state.tasks.set(taskId, task)
  if (!spec) {
    handle = scheduleLongTimeout(() => {
      if (task.status !== 'RUNNING' || state.disposed) return
      complete()
      emit(args.Prompt)
    }, BigInt(args.DurationSeconds) * 1000n)
  } else {
    let iterations = 0
    const jitter = cronJitterMs(spec, state.conversationId, seq, args)
    const arm = () => {
      const now = Date.now()
      const deadline = spec.next(now - jitter) + jitter
      if (!Number.isFinite(deadline)) {
        task.status = 'FAILED'
        notifySessionWakeup(state)
        return
      }
      handle = scheduleLongTimeout(() => {
        if (task.status !== 'RUNNING' || state.disposed) return
        iterations++
        emit(`${args.Prompt} (iteration ${iterations})`)
        if (args.MaxIterations > 0 && iterations >= args.MaxIterations) {
          complete()
          emit(`Cron schedule completed after reaching its maximum of ${iterations} iterations.`)
        } else arm()
      }, deadline > now ? Math.ceil(deadline - now) : 1000, { unref: task.isDaemon })
    }
    arm()
  }
  return `Tool is running as a background task with task id: ${taskId}\nTask logs are available at: ${task.logUri}`
}
