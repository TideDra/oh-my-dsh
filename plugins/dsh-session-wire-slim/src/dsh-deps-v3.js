import { realpathSync } from 'node:fs'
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
    const baseReq = createRequire(join(envRoot, 'package.json'))
    try {
      cachedHostRequire = createRequire(baseReq.resolve('@deepseek-ai/dsh/package.json'))
    } catch {
      cachedHostRequire = baseReq
    }
    return cachedHostRequire
  }
  let anchor = process.argv[1] ? process.argv[1] : import.meta.url
  if (typeof anchor === 'string' && !anchor.startsWith('file:')) {
    try {
      anchor = realpathSync(anchor)
    } catch {}
  }
  const baseReq = createRequire(anchor)
  try {
    cachedHostRequire = createRequire(baseReq.resolve('@deepseek-ai/dsh/package.json'))
  } catch {
    cachedHostRequire = baseReq
  }
  return cachedHostRequire
}

export async function importDshPackage(specifier, ctx) {
  try {
    return await import(specifier)
  } catch {
    const req = getHostRequire(ctx)
    return await import(pathToFileURL(req.resolve(specifier)).href)
  }
}
