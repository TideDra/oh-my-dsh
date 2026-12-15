import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

let cachedHostRequire

function getHostRequire(ctx) {
  const ctxAnchor = ctx?.get?.('profileContext')?.installAnchor
  if (ctxAnchor !== undefined) {
    cachedHostRequire = createRequire(ctxAnchor)
    return cachedHostRequire
  }
  if (cachedHostRequire !== undefined) return cachedHostRequire
  const envRoot = process.env.DSH_RUNTIME_ROOT
  if (typeof envRoot === 'string' && envRoot.length > 0) {
    cachedHostRequire = createRequire(join(envRoot, 'package.json'))
    return cachedHostRequire
  }
  const anchor = process.argv[1] ? process.argv[1] : import.meta.url
  cachedHostRequire = createRequire(anchor)
  return cachedHostRequire
}

/**
 * Dynamically import a DSH runtime package across both bundle-installed and raw `--patch` modes.
 * @param {string} specifier
 * @param {import('@deepseek-ai/cordis').Context} [ctx]
 */
export async function importDshPackage(specifier, ctx) {
  try {
    return await import(specifier)
  } catch {
    const req = getHostRequire(ctx)
    try {
      const resolved = req.resolve(specifier)
      return await import(pathToFileURL(resolved).href)
    } catch {
      const dshPkgDir = req.resolve('@deepseek-ai/dsh-app-boot/package.json')
      const appBootReq = createRequire(dshPkgDir)
      return await import(pathToFileURL(appBootReq.resolve(specifier)).href)
    }
  }
}

// Standalone bundles recognize each other's retired hooks without a shared
// service. Only our own functions carry the marker.
const retired = Symbol.for('oh-my-dsh.retired-method.v1')

// A third party may keep this function bound after unload. Capture only the
// replaceable slot so it can release the original plugin's context.
function forward(slot) {
  return function (...args) {
    return Reflect.apply(slot.invoke, this, args)
  }
}

export function overrideMethod(service, key, wrapper) {
  // Cordis wraps each method read in a caller-specific proxy. Keep the raw
  // implementation for pass-through and the exact descriptor for restoration.
  const descriptor = Object.getOwnPropertyDescriptor(service, key)
  const method = descriptor?.value ?? Object.getPrototypeOf(service)?.[key] ?? service[key]
  const slot = { invoke: wrapper }
  const installed = forward(slot)
  service[key] = installed
  return () => {
    // DSH may collect older preset revisions before the outermost one.
    // Skip retired layers without overwriting a different plugin's method.
    let previous = { method, descriptor }
    while (previous.method[retired]) previous = previous.method[retired]
    slot.invoke = previous.method
    installed[retired] = previous
    if (Object.getOwnPropertyDescriptor(service, key)?.value !== installed) return
    if (previous.descriptor) Object.defineProperty(service, key, previous.descriptor)
    else delete service[key]
  }
}
