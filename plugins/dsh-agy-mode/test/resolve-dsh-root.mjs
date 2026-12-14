import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/**
 * Resolve the active DeepSeek Harness (`node_modules`) root dynamically from:
 * 1. `$DSH_RUNTIME_ROOT` (directory containing `node_modules` or `node_modules` itself);
 * 2. `command -v dsh` on `$PATH`;
 * 3. `~/.npm/_npx/*` cached `@deepseek-ai/dsh` checkout.
 */
export function resolveDshNodeModules() {
  const envRoot = process.env.DSH_RUNTIME_ROOT
  if (typeof envRoot === 'string' && envRoot.trim() !== '') {
    const candidate = envRoot.endsWith('node_modules') ? envRoot : join(envRoot, 'node_modules')
    if (existsSync(join(candidate, '@deepseek-ai/dsh-app-boot/package.json'))) return candidate
    const nested = join(candidate, '@deepseek-ai/dsh/node_modules')
    if (existsSync(join(nested, '@deepseek-ai/dsh-app-boot/package.json'))) return nested
  }

  try {
    const dshBin = execFileSync('sh', ['-c', 'command -v dsh'], { encoding: 'utf8' }).trim()
    if (dshBin) {
      const realBin = realpathSync(dshBin)
      let cur = dirname(realBin)
      for (let i = 0; i < 6; i++) {
        if (existsSync(join(cur, '@deepseek-ai/dsh/package.json'))) {
          const nestedNm = join(cur, '@deepseek-ai/dsh/node_modules')
          if (
            !existsSync(join(cur, '@deepseek-ai/dsh-app-boot/package.json')) &&
            existsSync(join(nestedNm, '@deepseek-ai/dsh-app-boot/package.json'))
          ) {
            process.env.DSH_RUNTIME_ROOT ??= join(cur, '@deepseek-ai/dsh')
            return nestedNm
          }
          process.env.DSH_RUNTIME_ROOT ??= dirname(cur)
          return cur
        }
        const nm = join(cur, 'node_modules')
        if (existsSync(join(nm, '@deepseek-ai/dsh/package.json'))) {
          const nestedNm = join(nm, '@deepseek-ai/dsh/node_modules')
          if (
            !existsSync(join(nm, '@deepseek-ai/dsh-app-boot/package.json')) &&
            existsSync(join(nestedNm, '@deepseek-ai/dsh-app-boot/package.json'))
          ) {
            process.env.DSH_RUNTIME_ROOT ??= join(nm, '@deepseek-ai/dsh')
            return nestedNm
          }
          process.env.DSH_RUNTIME_ROOT ??= cur
          return nm
        }
        const parent = dirname(cur)
        if (parent === cur) break
        cur = parent
      }
    }
  } catch {}

  const npxBase = join(homedir(), '.npm', '_npx')
  if (existsSync(npxBase)) {
    for (const ent of readdirSync(npxBase)) {
      const nm = join(npxBase, ent, 'node_modules')
      if (existsSync(join(nm, '@deepseek-ai/dsh/package.json'))) {
        process.env.DSH_RUNTIME_ROOT ??= join(npxBase, ent)
        return nm
      }
    }
  }

  throw new Error(
    'Unable to locate DeepSeek Harness runtime (`dsh` on PATH or $DSH_RUNTIME_ROOT).',
  )
}

export function resolveDshCliEntry() {
  if (process.env.DSH_RUNTIME_ROOT) {
    const cli = join(resolveDshPackageDir(), 'lib/bin.js')
    if (existsSync(cli)) return cli
  }
  try {
    const dshBin = execFileSync('sh', ['-c', 'command -v dsh'], { encoding: 'utf8' }).trim()
    if (dshBin && existsSync(dshBin)) return realpathSync(dshBin)
  } catch {}
  const nm = resolveDshNodeModules()
  const parentPkg = dirname(nm)
  const candidates = [
    join(nm, '.bin', 'dsh'),
    join(nm, '@deepseek-ai', 'dsh', 'lib', 'bin.js'),
    join(nm, '@deepseek-ai', 'dsh', 'bin', 'dsh.js'),
    join(parentPkg, 'lib', 'bin.js'),
    join(parentPkg, 'bin', 'dsh.js'),
    join(parentPkg, 'lib', 'cli.js'),
  ]
  for (const c of candidates) {
    if (existsSync(c)) return c
  }
  return 'dsh'
}

export function resolveDshPackageDir() {
  const nm = resolveDshNodeModules()
  const direct = join(nm, '@deepseek-ai', 'dsh')
  if (existsSync(join(direct, 'package.json'))) return direct
  return dirname(nm)
}

export function resolveOptionalAgyBinary(workspaceRoot) {
  if (process.env.AGY_BIN) {
    if (!existsSync(process.env.AGY_BIN)) throw new Error('AGY_BIN does not exist')
    return realpathSync(process.env.AGY_BIN)
  }
  const localAgy = join(workspaceRoot, '.re-artifacts', 'agy-cli', 'agy')
  if (existsSync(localAgy)) return localAgy
  const localAntigravity = join(workspaceRoot, '.re-artifacts', 'agy-cli', 'antigravity')
  if (existsSync(localAntigravity)) return localAntigravity
  try {
    const bin = execFileSync('sh', ['-c', 'command -v agy'], { encoding: 'utf8' }).trim()
    if (bin && existsSync(bin)) return realpathSync(bin)
  } catch {}
  return null
}
