import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, realpathSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

function ensureFlatTestBridgeIfNeeded(topNodeModules) {
  if (existsSync(join(topNodeModules, '@deepseek-ai/dsh-app-boot/package.json'))) {
    return topNodeModules
  }
  const nestedNm = join(topNodeModules, '@deepseek-ai/dsh/node_modules')
  if (!existsSync(join(nestedNm, '@deepseek-ai/dsh-app-boot/package.json'))) {
    return topNodeModules
  }
  const bridgeDir = join(tmpdir(), `dsh-codex-mode-nm-bridge-${process.uid?.() ?? 'u'}`)
  mkdirSync(join(bridgeDir, '@deepseek-ai'), { recursive: true })
  const tryLink = (target, linkPath) => {
    if (!existsSync(linkPath)) {
      try {
        symlinkSync(target, linkPath)
      } catch {}
    }
  }
  tryLink(join(topNodeModules, '@deepseek-ai/dsh'), join(bridgeDir, '@deepseek-ai/dsh'))
  for (const entry of readdirSync(nestedNm)) {
    if (entry === '@deepseek-ai') {
      for (const scoped of readdirSync(join(nestedNm, '@deepseek-ai'))) {
        tryLink(
          join(nestedNm, '@deepseek-ai', scoped),
          join(bridgeDir, '@deepseek-ai', scoped),
        )
      }
    } else {
      tryLink(join(nestedNm, entry), join(bridgeDir, entry))
    }
  }
  return bridgeDir
}

/**
 * Resolve the active DeepSeek Harness (`node_modules`) root dynamically from:
 * 1. `$DSH_RUNTIME_ROOT` (directory containing `node_modules` or `node_modules` itself);
 * 2. `which dsh` on `$PATH` (resolving symlinks back to the installation's `node_modules`).
 */
export function resolveDshNodeModules() {
  const envRoot = process.env.DSH_RUNTIME_ROOT
  if (typeof envRoot === 'string' && envRoot.trim() !== '') {
    const candidate = envRoot.endsWith('node_modules') ? envRoot : join(envRoot, 'node_modules')
    if (existsSync(join(candidate, '@deepseek-ai/dsh/package.json'))) {
      return ensureFlatTestBridgeIfNeeded(candidate)
    }
  }

  try {
    const dshBin = execFileSync('sh', ['-c', 'command -v dsh'], { encoding: 'utf8' }).trim()
    if (dshBin) {
      const realBin = realpathSync(dshBin)
      let cur = dirname(realBin)
      for (let i = 0; i < 6; i++) {
        if (existsSync(join(cur, '@deepseek-ai/dsh/package.json'))) {
          process.env.DSH_RUNTIME_ROOT ??= dirname(cur)
          return ensureFlatTestBridgeIfNeeded(cur)
        }
        const nm = join(cur, 'node_modules')
        if (existsSync(join(nm, '@deepseek-ai/dsh/package.json'))) {
          process.env.DSH_RUNTIME_ROOT ??= cur
          return ensureFlatTestBridgeIfNeeded(nm)
        }
        const parent = dirname(cur)
        if (parent === cur) break
        cur = parent
      }
    }
  } catch {}

  throw new Error(
    'Unable to locate DeepSeek Harness runtime (`dsh` on PATH or $DSH_RUNTIME_ROOT). Set DSH_RUNTIME_ROOT=/path/to/dsh-install.',
  )
}

/**
 * Best-effort locate an installed native `codex` ELF binary for optional binary-level diff checks.
 * @returns {string | null}
 */
export function resolveOptionalCodexBinary() {
  if (process.env.CODEX_BINARY_PATH && existsSync(process.env.CODEX_BINARY_PATH)) {
    return process.env.CODEX_BINARY_PATH
  }
  try {
    const codexBin = execFileSync('sh', ['-c', 'command -v codex'], { encoding: 'utf8' }).trim()
    if (!codexBin) return null
    const real = realpathSync(codexBin)
    // npm `@openai/codex` wrapper script sits beside `node_modules/@openai/codex-linux-x64/vendor/.../bin/codex`
    const pkgDir = dirname(dirname(real))
    const vendorCandidate = resolve(
      pkgDir,
      'node_modules/@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/bin/codex',
    )
    if (existsSync(vendorCandidate)) return vendorCandidate
    return real
  } catch {
    return null
  }
}
