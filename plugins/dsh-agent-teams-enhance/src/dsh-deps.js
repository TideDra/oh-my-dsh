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

// Shared with the other standalone bundles so retired layers can be skipped.
const retired = Symbol.for('oh-my-dsh.retired-method.v1')

function forward(slot) {
  return function (...args) {
    return Reflect.apply(slot.invoke, this, args)
  }
}

export function overrideMethod(service, key, wrapper) {
  const descriptor = Object.getOwnPropertyDescriptor(service, key)
  const method = descriptor?.value ?? Object.getPrototypeOf(service)?.[key] ?? service[key]
  const slot = { invoke: wrapper }
  const installed = forward(slot)
  service[key] = installed
  return () => {
    let previous = { method, descriptor }
    while (previous.method[retired]) previous = previous.method[retired]
    slot.invoke = previous.method
    installed[retired] = previous
    if (Object.getOwnPropertyDescriptor(service, key)?.value !== installed) return
    if (previous.descriptor) Object.defineProperty(service, key, previous.descriptor)
    else delete service[key]
  }
}
