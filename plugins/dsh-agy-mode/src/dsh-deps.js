import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * Resolve any DSH-shipped package from either:
 * 1) Normal Node / DSH runtime interception when installed as a profile bundle (`pnpm add`), OR
 * 2) The active running DSH installation (`ctx.get('profileContext')?.installAnchor` or `process.argv[1]`),
 *    so `dsh --profile headless --patch ./headless.patch.yml` works zero-install in any clean container!
 */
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
      try {
        const dshPkgDir = req.resolve('@deepseek-ai/dsh-app-boot/package.json')
        const appBootReq = createRequire(dshPkgDir)
        return await import(pathToFileURL(appBootReq.resolve(specifier)).href)
      } catch {
        let basePkgDir
        try {
          basePkgDir = req.resolve('@deepseek-ai/dsh-base/package.json')
        } catch {
          const dshPkgDir = req.resolve('@deepseek-ai/dsh-app-boot/package.json')
          basePkgDir = createRequire(dshPkgDir).resolve('@deepseek-ai/dsh-base/package.json')
        }
        const baseReq = createRequire(basePkgDir)
        return await import(pathToFileURL(baseReq.resolve(specifier)).href)
      }
    }
  }
}

/**
 * Resolve `node-pty` from DSH's `dsh-subprocess-local` dependency tree across both modes.
 * @param {import('@deepseek-ai/cordis').Context} [ctx]
 */
export function resolveHostNodePty(ctx) {
  try {
    const subprocPkg = createRequire(import.meta.url).resolve(
      '@deepseek-ai/dsh-subprocess-local/package.json',
    )
    return createRequire(subprocPkg)('node-pty')
  } catch {
    try {
      const req = getHostRequire(ctx)
      let subprocPkg
      try {
        subprocPkg = req.resolve('@deepseek-ai/dsh-subprocess-local/package.json')
      } catch {
        const basePkg = req.resolve('@deepseek-ai/dsh-base/package.json')
        subprocPkg = createRequire(basePkg).resolve('@deepseek-ai/dsh-subprocess-local/package.json')
      }
      return createRequire(subprocPkg)('node-pty')
    } catch {
      return null
    }
  }
}

/**
 * Resolve `sharp` from DSH's `@deepseek-ai/dsh-attachment-local` dependency tree across both modes
 * so `read_file` can transcode oversized raster images to JPEG matching `agy 1.5.9` with zero extra deps.
 * @param {import('@deepseek-ai/cordis').Context} [ctx]
 */
export function resolveHostSharp(ctx) {
  try {
    const attachPkg = createRequire(import.meta.url).resolve(
      '@deepseek-ai/dsh-attachment-local/package.json',
    )
    return createRequire(attachPkg)('sharp')
  } catch {
    try {
      const req = getHostRequire(ctx)
      let attachPkg
      try {
        attachPkg = req.resolve('@deepseek-ai/dsh-attachment-local/package.json')
      } catch {
        const basePkg = req.resolve('@deepseek-ai/dsh-base/package.json')
        attachPkg = createRequire(basePkg).resolve('@deepseek-ai/dsh-attachment-local/package.json')
      }
      return createRequire(attachPkg)('sharp')
    } catch {
      return null
    }
  }
}

/**
 * Resolve the directory containing DSH's bundled `@vscode/ripgrep` (`rg`) binary so `run_command`
 * always has `rg` on PATH as a fallback when the container/host lacks a system `rg`.
 * @param {import('@deepseek-ai/cordis').Context} [ctx]
 * @returns {string | null}
 */
export function resolveBundledRipgrepDir(ctx) {
  const tryLoad = (reqFn) => {
    const rgMod = reqFn('@vscode/ripgrep')
    const rgPath = rgMod?.rgPath
    if (typeof rgPath === 'string' && rgPath.length > 0) {
      const idx = rgPath.lastIndexOf('/')
      return idx > 0 ? rgPath.slice(0, idx) : null
    }
    return null
  }
  try {
    return tryLoad(createRequire(import.meta.url))
  } catch {
    try {
      const req = getHostRequire(ctx)
      try {
        return tryLoad(req)
      } catch {
        const basePkg = req.resolve('@deepseek-ai/dsh-base/package.json')
        const searchPkg = createRequire(basePkg).resolve('@deepseek-ai/dsh-tool-fs-search/package.json')
        return tryLoad(createRequire(searchPkg))
      }
    } catch {
      return null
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
