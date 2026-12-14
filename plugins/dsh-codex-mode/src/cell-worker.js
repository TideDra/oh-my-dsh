import { parentPort, workerData } from 'node:worker_threads'
import { createContext, SourceTextModule } from 'node:vm'

// One V8 isolate per cell. Only the host owns tool handlers and session state.
const { source, names, allTools, store } = workerData
const send = (event) => parentPort.postMessage(event)
const emitItem = item => send({ type: 'item', item })
function storeValue(key, value) {
  store.set(key, value)
  send({ type: 'store', key, value })
}
const calls = new Map()
let sequence = 0
const nestedTools = Object.create(null)
for (const name of names) {
  nestedTools[name] = (...args) => new Promise((resolve, reject) => {
    const id = sequence++
    calls.set(id, { resolve, reject })
    send({ type: 'call', name, args, id })
  })
}
parentPort.on('message', ({ id, value, error }) => {
  const pending = calls.get(id)
  calls.delete(id)
  if (error !== undefined) pending?.reject(new Error(error))
  else pending?.resolve(value)
})

function stringifyTextValue(value) {
  if (typeof value === 'string') return value
  if (value === undefined) return 'undefined'
  try {
    const encoded = JSON.stringify(value)
    return encoded === undefined ? String(value) : encoded
  } catch {
    return String(value)
  }
}

class EarlyExitSignal {}
function createGlobals() {
  const sandboxGlobal = Object.create(null)
  const textFn = (value) => {
    emitItem({ kind: 'text', text: stringifyTextValue(value) })
  }

  const notifyFn = (value) => {
    const s = stringifyTextValue(value)
    if (s.length === 0) throw new Error('notify expects non-empty text')
    emitItem({ kind: 'text', text: s })
  }

  const imageFn = (imageUrlOrItem, detailOverride) => {
    let imageUrl
    let detail = null
    if (typeof imageUrlOrItem === 'string') {
      imageUrl = imageUrlOrItem
    } else if (typeof imageUrlOrItem === 'object' && imageUrlOrItem !== null) {
      if (typeof imageUrlOrItem.image_url === 'string') {
        imageUrl = imageUrlOrItem.image_url
        if (typeof imageUrlOrItem.detail === 'string') detail = imageUrlOrItem.detail
      } else if (imageUrlOrItem.type === 'image' && typeof imageUrlOrItem.data === 'string') {
        const mime = imageUrlOrItem.mimeType || 'image/png'
        imageUrl = imageUrlOrItem.data.startsWith('data:')
          ? imageUrlOrItem.data
          : `data:${mime};base64,${imageUrlOrItem.data}`
        if (typeof imageUrlOrItem._meta?.['codex/imageDetail'] === 'string') {
          detail = imageUrlOrItem._meta['codex/imageDetail']
        }
      }
    }
    if (typeof detailOverride === 'string') {
      detail = detailOverride
    }
    if (typeof imageUrl !== 'string' || !imageUrl.startsWith('data:')) {
      throw new Error('image() expects a base64-encoded `data:` URL or ImageContent item')
    }
    emitItem({ kind: 'image_url', imageUrl, detail })
  }

  const generatedImageFn = (result) => {
    if (typeof result !== 'object' || result === null || typeof result.image_url !== 'string') {
      throw new Error('generatedImage expects an image generation result object')
    }
    if (/^https?:/iu.test(result.image_url)) {
      throw new Error('HTTP(S) URLs are not supported in generatedImage')
    }
    if (result.output_hint !== undefined && typeof result.output_hint !== 'string') {
      throw new Error('generatedImage output_hint must be a string when provided')
    }
    imageFn(result.image_url, 'auto')
    if (result.output_hint) textFn(result.output_hint)
  }

  const audioFn = () => {
    throw new Error('audio output is not supported by this model endpoint')
  }

  const storeFn = (key, value) => {
    if (typeof key !== 'string') throw new TypeError('store key must be a string')
    const serialized = JSON.stringify(value)
    if (serialized === undefined) {
      storeValue(key, undefined)
    } else {
      storeValue(key, JSON.parse(serialized))
    }
  }

  const loadFn = (key) => {
    if (typeof key !== 'string') throw new TypeError('load key must be a string')
    if (!store.has(key)) return undefined
    const raw = store.get(key)
    return raw === undefined ? undefined : structuredClone(raw)
  }

  const exitFn = () => {
    throw new EarlyExitSignal()
  }

  const yieldControlFn = () => {
    send({ type: 'yield' })
  }

  // Verbatim promise combinators from `codex-code-mode-host`
  function as_settled(promises) {
    let ready = []
    let pending = 0
    let wake
    let closed = false

    function settle(result) {
      pending--
      if (closed) return
      ready.push(result)
      if (wake) {
        const resolve = wake
        wake = undefined
        resolve()
      }
    }

    const keyed = Object.prototype.toString.call(promises) === "[object Map]"
    let position = 0
    try {
      for (const entry of promises) {
        const [index, promise] = keyed ? entry : [position++, entry]
        pending++
        Promise.resolve(promise).then(
          (value) => settle({ index, status: 'fulfilled', value }),
          (reason) => settle({ index, status: 'rejected', reason }),
        )
      }
    } catch (error) {
      closed = true
      throw error
    }

    return (async function* () {
      try {
        while (pending > 0 || ready.length > 0) {
          if (ready.length === 0) {
            await new Promise((resolve) => {
              wake = resolve
            })
          }
          const batch = ready
          ready = []
          yield* batch
        }
      } finally {
        closed = true
        ready = []
      }
    })()
  }

  async function stream_settled(promises, emit) {
    if (typeof emit !== 'function') {
      throw new TypeError('stream_settled requires a callback')
    }
    for await (const result of as_settled(promises)) {
      await emit(result)
    }
  }

  let timerId = 0
  const timers = new Map()
  function schedule(callback, delayMs = 0) {
    if (typeof callback !== 'function') throw new TypeError('setTimeout requires a callback function')
    const id = ++timerId
    timers.set(id, setTimeout(() => {
      timers.delete(id)
      callback()
    }, delayMs))
    return id
  }

  Object.assign(sandboxGlobal, {
    tools: nestedTools,
    ALL_TOOLS: allTools,
    text: textFn,
    image: imageFn,
    audio: audioFn,
    generatedImage: generatedImageFn,
    store: storeFn,
    load: loadFn,
    notify: notifyFn,
    exit: exitFn,
    yield_control: yieldControlFn,
    setTimeout: schedule,
    clearTimeout(id) {
      clearTimeout(timers.get(id))
      timers.delete(id)
    },
    as_settled,
    stream_settled,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    atob,
    btoa,
    structuredClone,
  })

  return sandboxGlobal
}

try {
  const module = new SourceTextModule(source, {
    context: createContext(createGlobals()),
    identifier: 'exec_main.mjs',
  })
  await module.link(specifier => { throw new Error('Unsupported module: ' + specifier) })
  await module.evaluate()
  send({ type: 'done' })
} catch (err) {
  const frames = String(err?.stack ?? '').split('\n').filter(line => line.includes('exec_main.mjs:'))
  if (err instanceof EarlyExitSignal) send({ type: 'done' })
  else send({ type: 'failed', error: [String(err), ...frames].join('\n') })
}
