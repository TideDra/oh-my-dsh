const NON_WS_RE = /\S/u

function omitKey(obj, key) {
  if (!obj || typeof obj !== 'object' || !Object.hasOwn(obj, key)) {
    return obj
  }
  const copy = {}
  for (const k of Object.keys(obj)) {
    if (k !== key) copy[k] = obj[k]
  }
  return copy
}

function isTokenDeltaChunk(chunk) {
  if (!chunk || typeof chunk !== 'object') return false
  if (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') {
    return typeof chunk.text === 'string' && chunk.text.length > 0
  }
  if (chunk.type === 'tool-call-delta') {
    return typeof chunk.argumentsDelta === 'string' && chunk.argumentsDelta.length > 0
  }
  return false
}

function firstNonEmptyMemberOffset(members, dt, predicate = (s) => s.length > 0) {
  if (!Array.isArray(members)) return undefined
  let elapsed = 0
  for (let i = 0; i < members.length; i += 1) {
    if (i > 0 && Array.isArray(dt) && typeof dt[i - 1] === 'number') {
      elapsed += dt[i - 1]
    }
    const val = members[i]
    if (typeof val === 'string' && predicate(val)) {
      return { offset: elapsed, sample: NON_WS_RE.test(val) ? 'x' : ' ' }
    }
  }
  return undefined
}

function compactSingleRunRecord(record, predicate) {
  if (!record || typeof record !== 'object') return undefined
  if (record.type === 'text-chunks' || record.type === 'reasoning-chunks') {
    const hit = firstNonEmptyMemberOffset(record.texts, record.dt, predicate)
    if (hit === undefined) return undefined
    return {
      type: record.type,
      time0: record.time0 + hit.offset,
      index: record.index,
      dt: [],
      texts: [hit.sample],
    }
  }
  if (record.type === 'tool-call-chunks') {
    const hit = firstNonEmptyMemberOffset(record.args, record.dt, predicate)
    if (hit === undefined) return undefined
    return {
      type: 'tool-call-chunks',
      time0: record.time0 + hit.offset,
      index: record.index,
      dt: [],
      id: record.id,
      ...(Object.hasOwn(record, 'name') && record.name !== undefined ? { name: record.name } : {}),
      args: [hit.sample],
    }
  }
  if (record.type === 'chunk' && isTokenDeltaChunk(record.chunk)) {
    const ch = record.chunk
    if (ch.type === 'text-delta' || ch.type === 'reasoning-delta') {
      if (!predicate(ch.text)) return undefined
      return {
        type: 'chunk',
        time: record.time,
        chunk: {
          type: ch.type,
          index: ch.index,
          text: NON_WS_RE.test(ch.text) ? 'x' : ' ',
        },
      }
    }
    if (ch.type === 'tool-call-delta') {
      if (!predicate(ch.argumentsDelta)) return undefined
      return {
        type: 'chunk',
        time: record.time,
        chunk: {
          type: 'tool-call-delta',
          index: ch.index,
          id: ch.id,
          ...(Object.hasOwn(ch, 'name') && ch.name !== undefined ? { name: ch.name } : {}),
          argumentsDelta: 'x',
        },
      }
    }
  }
  return undefined
}

/**
 * Pure, non-mutating slimming of an `AssistantStreamRecord[]` array.
 * - Never mutates frozen or live shared Host event graphs.
 * - When `compactSettled` is true (used ONLY for already-settled `assistant/message` events
 *   whose complete blocks live in `data.message.content`), retains only the exact timing/usage
 *   anchors read by DSH Client (`assistantStreamFirstTokenTime`, `assistantStreamHasVisibleContent`,
 *   `assistantStreamHasVisibleText`, `streamUsage`, and stripped `finish`).
 */
export function slimStreamRecords(stream, options = {}) {
  if (!Array.isArray(stream) || stream.length === 0) return stream
  const stripReplayState = options.stripReplayState !== false
  const compactSettled = options.compactSettled === true

  if (!compactSettled) {
    if (!stripReplayState) return stream
    let mutated = false
    const next = stream.map((item) => {
      if (
        item &&
        item.type === 'chunk' &&
        item.chunk &&
        typeof item.chunk === 'object' &&
        Object.hasOwn(item.chunk, 'replayState')
      ) {
        mutated = true
        return {
          ...item,
          chunk: omitKey(item.chunk, 'replayState'),
        }
      }
      return item
    })
    return mutated ? next : stream
  }

  let firstTokenAnchor
  let firstVisibleTextAnchor
  let lastUsageRecord
  let lastFinishRecord

  for (const record of stream) {
    if (!record || typeof record !== 'object') continue
    if (firstTokenAnchor === undefined) {
      firstTokenAnchor = compactSingleRunRecord(record, (s) => s.length > 0)
    }
    if (
      firstVisibleTextAnchor === undefined &&
      (record.type === 'text-chunks' ||
        (record.type === 'chunk' && record.chunk?.type === 'text-delta'))
    ) {
      firstVisibleTextAnchor = compactSingleRunRecord(record, (s) => NON_WS_RE.test(s))
    }
    if (record.type === 'chunk' && record.chunk && typeof record.chunk === 'object') {
      if (record.chunk.type === 'usage') {
        lastUsageRecord = record
      } else if (record.chunk.type === 'finish') {
        lastFinishRecord =
          stripReplayState && Object.hasOwn(record.chunk, 'replayState')
            ? { ...record, chunk: omitKey(record.chunk, 'replayState') }
            : record
      }
    }
  }

  const out = []
  if (firstTokenAnchor !== undefined) {
    out.push(firstTokenAnchor)
  }
  if (
    firstVisibleTextAnchor !== undefined &&
    (firstTokenAnchor === undefined || firstTokenAnchor.type !== 'text-chunks')
  ) {
    out.push(firstVisibleTextAnchor)
  }
  if (lastUsageRecord !== undefined) {
    out.push(lastUsageRecord)
  }
  if (lastFinishRecord !== undefined) {
    out.push(lastFinishRecord)
  }
  return out
}

/**
 * Pure, non-mutating slimming of a single `SessionWireEvent` before sending over Web RPC/WebSocket.
 */
export function slimWireEvent(event, options = {}) {
  if (!event || typeof event !== 'object') return event
  const stripReplayState = options.stripReplayState !== false
  const compactSettledStreams = options.compactSettledStreams !== false

  if (event.type === 'assistant/message') {
    const data = event.data
    if (!data || typeof data !== 'object') return event
    const msg = data.message
    const source = msg?.source
    const hasReplayOnSource =
      stripReplayState &&
      source &&
      typeof source === 'object' &&
      Object.hasOwn(source, 'replayState')

    const origStream = data.stream
    const nextStream = Array.isArray(origStream)
      ? slimStreamRecords(origStream, {
          stripReplayState,
          compactSettled: compactSettledStreams,
        })
      : origStream

    if (!hasReplayOnSource && nextStream === origStream) {
      return event
    }

    const nextMessage = hasReplayOnSource
      ? {
          ...msg,
          source: omitKey(source, 'replayState'),
        }
      : msg

    return {
      ...event,
      data: {
        ...data,
        ...(nextMessage !== msg ? { message: nextMessage } : {}),
        ...(nextStream !== origStream ? { stream: nextStream } : {}),
      },
    }
  }

  if (event.type === 'assistant/attempt') {
    const data = event.data
    if (!data || typeof data !== 'object' || !Array.isArray(data.stream)) return event
    // Keep partial attempt text intact for Trajectory inspection; only strip replayState!
    const nextStream = slimStreamRecords(data.stream, {
      stripReplayState,
      compactSettled: false,
    })
    if (nextStream === data.stream) return event
    return {
      ...event,
      data: {
        ...data,
        stream: nextStream,
      },
    }
  }

  return event
}

export function slimHistoryRecord(record, options = {}) {
  if (!record || record.type !== 'event' || !record.event) return record
  const nextEvent = slimWireEvent(record.event, options)
  return nextEvent === record.event ? record : { ...record, event: nextEvent }
}

export function slimEventsPage(page, options = {}) {
  if (!page || typeof page !== 'object' || !Array.isArray(page.records)) return page
  let changed = false
  const nextRecords = page.records.map((rec) => {
    const next = slimHistoryRecord(rec, options)
    if (next !== rec) changed = true
    return next
  })
  return changed ? { ...page, records: nextRecords } : page
}

export function slimWaitResult(waitVal, options = {}) {
  if (!waitVal || typeof waitVal !== 'object' || !waitVal.output) return waitVal
  const nextOutput = slimEventsPage(waitVal.output, options)
  return nextOutput === waitVal.output ? waitVal : { ...waitVal, output: nextOutput }
}

export function slimFollowFrame(frame, options = {}) {
  if (!frame || typeof frame !== 'object') return frame
  const stripReplayState = options.stripReplayState !== false

  if (frame.type === 'snapshot') {
    let changed = false
    let nextRecords = frame.records
    if (Array.isArray(frame.records)) {
      const mapped = frame.records.map((rec) => {
        const next = slimHistoryRecord(rec, options)
        if (next !== rec) changed = true
        return next
      })
      if (changed) nextRecords = mapped
    }

    let nextAssistantStream = frame.assistantStream
    const activeAttempt = frame.assistantStream?.activeAttempt
    if (activeAttempt && Array.isArray(activeAttempt.stream) && stripReplayState) {
      const slimActiveStream = slimStreamRecords(activeAttempt.stream, {
        stripReplayState: true,
        compactSettled: false,
      })
      if (slimActiveStream !== activeAttempt.stream) {
        changed = true
        nextAssistantStream = {
          ...frame.assistantStream,
          activeAttempt: {
            ...activeAttempt,
            stream: slimActiveStream,
          },
        }
      }
    }

    if (!changed) return frame
    return {
      ...frame,
      ...(nextRecords !== frame.records ? { records: nextRecords } : {}),
      ...(nextAssistantStream !== frame.assistantStream
        ? { assistantStream: nextAssistantStream }
        : {}),
    }
  }

  if (frame.type === 'event') {
    return slimHistoryRecord(frame, options)
  }

  if (frame.type === 'assistant-stream' && stripReplayState) {
    const inner = frame.frame
    if (
      inner &&
      inner.type === 'chunk' &&
      inner.chunk &&
      typeof inner.chunk === 'object' &&
      Object.hasOwn(inner.chunk, 'replayState')
    ) {
      return {
        ...frame,
        frame: {
          ...inner,
          chunk: omitKey(inner.chunk, 'replayState'),
        },
      }
    }
  }

  return frame
}

/**
 * Clamp `SessionFollowRequest` / `SessionPageRequest` window budgets so a single
 * 300+-step turn does not mount 1,800+ events / 1,000+ DOM cards synchronously in React
 * on initial open (`hasMore: true` preserves seamless upward scroll & outline jump paging).
 */
export function clampHistoryWindowRequest(request, kind, options = {}) {
  if (!request || typeof request !== 'object') return request
  const isInitialFollow = kind === 'follow'
  const capMax = isInitialFollow
    ? (options.initialMaxMessages ?? 60)
    : (options.olderPageMaxMessages ?? 80)
  const capMinMsg = isInitialFollow
    ? (options.initialMinMessages ?? 20)
    : (options.olderPageMinMessages ?? 25)
  const capMinTurns = isInitialFollow
    ? (options.initialMinTurns ?? 1)
    : (options.olderPageMinTurns ?? 1)

  if (typeof capMax !== 'number' || capMax <= 0) return request

  let changed = false
  let nextMax = request.maxMessages
  if (typeof nextMax !== 'number' || nextMax > capMax) {
    nextMax = capMax
    changed = true
  }

  let nextTurnWindow = request.turnWindow
  if (nextTurnWindow && typeof nextTurnWindow === 'object') {
    const curMinMsg = nextTurnWindow.minMessages
    const curMinTurns = nextTurnWindow.minTurns
    const clampedMinMsg =
      typeof curMinMsg === 'number' ? Math.min(curMinMsg, capMinMsg, nextMax) : curMinMsg
    const clampedMinTurns =
      typeof curMinTurns === 'number' ? Math.min(curMinTurns, capMinTurns) : curMinTurns
    if (clampedMinMsg !== curMinMsg || clampedMinTurns !== curMinTurns) {
      nextTurnWindow = {
        ...nextTurnWindow,
        ...(clampedMinMsg !== undefined ? { minMessages: clampedMinMsg } : {}),
        ...(clampedMinTurns !== undefined ? { minTurns: clampedMinTurns } : {}),
      }
      changed = true
    }
  }

  if (!changed) return request
  return {
    ...request,
    maxMessages: nextMax,
    ...(nextTurnWindow !== request.turnWindow ? { turnWindow: nextTurnWindow } : {}),
  }
}

