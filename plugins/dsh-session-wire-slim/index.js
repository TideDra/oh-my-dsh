import { importDshPackage } from './src/dsh-deps.js'
import {
  clampHistoryWindowRequest,
  slimEventsPage,
  slimFollowFrame,
  slimHistoryRecord,
  slimWaitResult,
} from './src/slim.js'

const [{ symbols }, { default: z }] = await Promise.all([
  importDshPackage('@deepseek-ai/cordis'),
  importDshPackage('@deepseek-ai/schemastery'),
])

export const name = 'session-wire-slim'
export const inject = ['sessionController']

export const Config = z.object({
  stripReplayState: z.boolean().default(true),
  compactSettledStreams: z.boolean().default(true),
  initialMaxMessages: z.number().step(1).min(0).default(60),
  initialMinMessages: z.number().step(1).min(1).default(20),
  initialMinTurns: z.number().step(1).min(1).default(1),
  olderPageMaxMessages: z.number().step(1).min(0).default(80),
  olderPageMinMessages: z.number().step(1).min(1).default(25),
  olderPageMinTurns: z.number().step(1).min(1).default(1),
})

function patchMethod(target, methodName, createWrapper) {
  if (!target || typeof target[methodName] !== 'function') {
    return () => {}
  }
  const hadOwn = Object.prototype.hasOwnProperty.call(target, methodName)
  const prevDesc = hadOwn ? Object.getOwnPropertyDescriptor(target, methodName) : undefined
  const origFn = target[methodName].bind(target)
  const wrapped = createWrapper(origFn)
  Object.defineProperty(target, methodName, {
    value: wrapped,
    configurable: true,
    writable: true,
  })
  return () => {
    if (hadOwn && prevDesc !== undefined) {
      Object.defineProperty(target, methodName, prevDesc)
    } else {
      delete target[methodName]
    }
  }
}

export function apply(ctx, config = {}) {
  const opts = {
    stripReplayState: config.stripReplayState !== false,
    compactSettledStreams: config.compactSettledStreams !== false,
    initialMaxMessages: config.initialMaxMessages ?? 60,
    initialMinMessages: config.initialMinMessages ?? 20,
    initialMinTurns: config.initialMinTurns ?? 1,
    olderPageMaxMessages: config.olderPageMaxMessages ?? 80,
    olderPageMinMessages: config.olderPageMinMessages ?? 25,
    olderPageMinTurns: config.olderPageMinTurns ?? 1,
  }

  const rawController =
    Reflect.get(ctx.sessionController, symbols.original) ?? ctx.sessionController

  ctx.effect(() => {
    const disposers = []

    if (rawController?.webController) {
      disposers.push(
        patchMethod(rawController.webController, 'follow', (origFollow) =>
          async function* slimmedFollow(request, signal) {
            const boundedReq = clampHistoryWindowRequest(request, 'follow', opts)
            for await (const frame of origFollow(boundedReq, signal)) {
              yield slimFollowFrame(frame, opts)
            }
          },
        ),
      )
    }

    if (rawController?.historyController) {
      disposers.push(
        patchMethod(rawController.historyController, 'events', (origEvents) =>
          async function slimmedEvents(request, signal) {
            const boundedReq = clampHistoryWindowRequest(request, 'events', opts)
            const page = await origEvents(boundedReq, signal)
            return slimEventsPage(page, opts)
          },
        ),
      )
      disposers.push(
        patchMethod(rawController.historyController, 'observeEvent', (origObserveEvent) =>
          async function* slimmedObserveEvent(request, signal) {
            for await (const frame of origObserveEvent(request, signal)) {
              yield frame?.type === 'event' ? slimHistoryRecord(frame, opts) : frame
            }
          },
        ),
      )
    }

    if (rawController?.stateController) {
      disposers.push(
        patchMethod(rawController.stateController, 'wait', (origWait) =>
          async function slimmedWait(request, signal) {
            const res = await origWait(request, signal)
            return slimWaitResult(res, opts)
          },
        ),
      )
    }

    return () => {
      for (const dispose of disposers.reverse()) {
        try {
          dispose()
        } catch {}
      }
    }
  }, 'session-wire-slim.patch()')
}
