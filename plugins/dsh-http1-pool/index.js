export const name = 'http1-pool'

const GLOBAL_DISPATCHER_V2 = Symbol.for('undici.globalDispatcher.2')
const GLOBAL_DISPATCHER_V1 = Symbol.for('undici.globalDispatcher.1')
const PATCH_META = Symbol('dsh-http1-pool.patch')

function normalizeHosts(hosts) {
  if (!Array.isArray(hosts)) return []
  return hosts
    .map((h) => String(h ?? '').trim().toLowerCase())
    .filter(Boolean)
}

function shouldForceHttp1(origin, hosts) {
  if (hosts.length === 0) return true
  if (!origin) return false
  try {
    const hostname = (origin instanceof URL ? origin : new URL(String(origin))).hostname.toLowerCase()
    return hosts.some((pattern) =>
      pattern.startsWith('*.')
        ? hostname === pattern.slice(2) || hostname.endsWith(pattern.slice(1))
        : hostname === pattern,
    )
  } catch {
    return false
  }
}

function wrapDispatcher(dispatcher, hosts, stats) {
  if (!dispatcher || typeof dispatcher.dispatch !== 'function') return dispatcher
  if (dispatcher[PATCH_META]) {
    dispatcher[PATCH_META].hosts = hosts
    return dispatcher
  }

  const originalDispatch = dispatcher.dispatch
  const state = { originalDispatch, hosts }

  const wrappedDispatch = function dispatchWithHttp1(opts, handler) {
    if (opts && typeof opts === 'object' && opts.allowH2 !== false && shouldForceHttp1(opts.origin, state.hosts)) {
      stats.forced += 1
      return originalDispatch.call(this, { ...opts, allowH2: false }, handler)
    }
    return originalDispatch.call(this, opts, handler)
  }

  dispatcher.dispatch = wrappedDispatch
  Object.defineProperty(dispatcher, PATCH_META, {
    value: state,
    configurable: true,
    enumerable: false,
    writable: true,
  })
  return dispatcher
}

function unwrapDispatcher(dispatcher) {
  if (!dispatcher || !dispatcher[PATCH_META]) return
  const { originalDispatch } = dispatcher[PATCH_META]
  dispatcher.dispatch = originalDispatch
  delete dispatcher[PATCH_META]
}

/**
 * Intercept Node/undici's global dispatcher symbol so every matching outbound
 * request sets `allowH2: false`, preserving any existing proxy dispatcher and
 * automatically wrapping dispatchers installed later (e.g. dsh-http-proxy).
 */
export function installHttp1Pool(options = {}) {
  const hosts = normalizeHosts(options.hosts)
  const target = options.target ?? globalThis
  const stats = { forced: 0 }
  const wrappedDispatchers = new Set()

  const trackAndWrap = (value) => {
    if (value && typeof value.dispatch === 'function') {
      wrapDispatcher(value, hosts, stats)
      wrappedDispatchers.add(value)
    }
    return value
  }

  // Pick v2 (undici 8 / Node 26+) if present or neither is present yet;
  // also hook v1 if it holds a standalone non-wrapper dispatcher.
  const symbols = [GLOBAL_DISPATCHER_V2, GLOBAL_DISPATCHER_V1]
  const cleanups = []

  for (const sym of symbols) {
    const prevDesc = Object.getOwnPropertyDescriptor(target, sym)
    if (prevDesc && prevDesc.configurable === false) {
      trackAndWrap(target[sym])
      continue
    }

    let current = trackAndWrap(target[sym])

    Object.defineProperty(target, sym, {
      configurable: true,
      enumerable: prevDesc ? prevDesc.enumerable : false,
      get() {
        return current
      },
      set(next) {
        current = trackAndWrap(next)
      },
    })

    cleanups.push(() => {
      if (prevDesc) {
        if ('value' in prevDesc) {
          Object.defineProperty(target, sym, { ...prevDesc, value: current })
        } else {
          Object.defineProperty(target, sym, prevDesc)
        }
      } else {
        delete target[sym]
        if (current !== undefined) {
          target[sym] = current
        }
      }
    })
  }

  return {
    stats,
    dispose() {
      for (const d of wrappedDispatchers) {
        unwrapDispatcher(d)
      }
      wrappedDispatchers.clear()
      for (const fn of cleanups.reverse()) {
        fn()
      }
    },
  }
}

export function apply(ctx, config = {}) {
  const hosts = normalizeHosts(config?.hosts)
  const handle = installHttp1Pool({ hosts })
  const scopeLabel = hosts.length === 0 ? 'all origins' : hosts.join(', ')
  console.log(`[dsh-http1-pool] active: forcing HTTP/1.1 keep-alive pool (allowH2: false) for ${scopeLabel}`)

  ctx.effect(() => () => {
    handle.dispose()
    console.log(`[dsh-http1-pool] disposed (forced ${handle.stats.forced} requests onto HTTP/1.1)`)
  })
}
