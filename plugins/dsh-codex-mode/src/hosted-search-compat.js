import { buildCodexAdditionalToolsItem, isResponsesEndpointUrl } from './responses-wire-adapter.js'

const FETCH_HOOK = Symbol.for('dsh.codexMode.responsesWireFetchHook')
const HOSTED_SEARCH_SAFE = Symbol.for('dsh.codexMode.hostedSearchSafe')

// DSH 0.2.3-alpha.4 retains preset instances for existing Agents during HMR.
// A pre-search instance also retains the old shared fetch closure. Upgrade
// that transport while keeping its ALS, cancellation, history and refcount.
// The imported namespace builder is unchanged across these generations.
export function upgradeHostedSearchTransport() {
  const state = globalThis[FETCH_HOOK]
  const previous = state?.wrappedFetch
  if (!state?.refCount || typeof previous !== 'function' || previous[HOSTED_SEARCH_SAFE]
    || globalThis.fetch !== previous || typeof state.als?.getStore !== 'function') return false

  const wrapped = async function codexHostedSearchFetch(input, init) {
    const store = state.als.getStore()
    const method = String(init?.method ?? input?.method ?? 'GET').toUpperCase()
    if (!store || method !== 'POST' || !isResponsesEndpointUrl(input)) return previous(input, init)
    let body
    try {
      const raw = init?.body == null && input instanceof Request ? await input.clone().text() : init?.body
      const text = raw instanceof ArrayBuffer ? Buffer.from(raw).toString('utf8')
        : raw instanceof Uint8Array ? Buffer.from(raw).toString('utf8') : raw
      if (typeof text !== 'string') return previous(input, init)
      body = JSON.parse(text)
    } catch { return previous(input, init) }
    if (!Array.isArray(body.input) || !Array.isArray(body.tools) || !body.tools.some(t => t?.type === 'web_search')) return previous(input, init)

    const group = store.options.useAdditionalTools ?? true
    if (group && !body.input.some(item => item?.type === 'additional_tools')) {
      const local = body.tools.filter(t => t?.type !== 'web_search')
      body = { ...body, tools: body.tools.filter(t => t?.type === 'web_search') }
      if (local.length) body.input = [buildCodexAdditionalToolsItem(local, { sessionKey: store.options.sessionKey }), ...body.input]
    }
    const headers = new Headers(init?.headers ?? input?.headers)
    headers.delete('content-length')
    // Keep all other preset transformations in the old closure. Grouping has
    // already run above, so it must not group hosted-only continuation calls.
    return state.als.run({ ...store, options: { ...store.options, useAdditionalTools: false } }, () =>
      previous(input, { ...init, headers, body: JSON.stringify(body) }))
  }
  Object.defineProperty(wrapped, HOSTED_SEARCH_SAFE, { value: true })
  // The existing preset owners still release the shared transport when its
  // refcount reaches zero. Updating both references preserves that cleanup.
  state.wrappedFetch = wrapped
  globalThis.fetch = wrapped
  return true
}
