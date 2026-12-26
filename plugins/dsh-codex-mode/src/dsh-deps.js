import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// Standalone bundles use the same marker to unlink wrappers unloaded out of order.
const retiredMethod = Symbol.for('oh-my-dsh.retired-method.v1')

export function overrideMethod(service, key, createWrapper) {
  const target = service[Symbol.for('cordis.original')] ?? service
  const descriptor = Object.getOwnPropertyDescriptor(target, key)
  const method = descriptor?.value ?? Object.getPrototypeOf(target)?.[key] ?? target[key]
  const slot = { invoke: createWrapper(method) }
  const installed = function (...args) { return Reflect.apply(slot.invoke, this, args) }
  target[key] = installed
  return () => {
    let previous = { method, descriptor }
    while (previous.method[retiredMethod]) previous = previous.method[retiredMethod]
    slot.invoke = previous.method
    installed[retiredMethod] = previous
    if (Object.getOwnPropertyDescriptor(target, key)?.value !== installed) return
    if (previous.descriptor) Object.defineProperty(target, key, previous.descriptor)
    else delete target[key]
  }
}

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
    const baseReq = createRequire(join(envRoot, 'package.json'))
    try {
      const dshMainPkg = baseReq.resolve('@deepseek-ai/dsh/package.json')
      cachedHostRequire = createRequire(dshMainPkg)
    } catch {
      cachedHostRequire = baseReq
    }
    return cachedHostRequire
  }
  const anchor = process.argv[1] ? process.argv[1] : import.meta.url
  const baseReq = createRequire(anchor)
  try {
    const dshMainPkg = baseReq.resolve('@deepseek-ai/dsh/package.json')
    cachedHostRequire = createRequire(dshMainPkg)
  } catch {
    cachedHostRequire = baseReq
  }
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
        // Some packages inside `@deepseek-ai/dsh` live one level up in the installation's node_modules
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
 * Resolve the directory containing DSH's bundled `@vscode/ripgrep` (`rg`) binary so `exec_command`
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
