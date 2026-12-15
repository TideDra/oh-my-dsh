import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { resolveDshNodeModules } from './resolve-dsh-root.mjs'

// Tests must never inherit a daily profile, a session URL or user settings.
// Resolve DSH before changing HOME so npx and npm layouts both work.
resolveDshNodeModules()
process.umask(0o077)
const dir = mkdtempSync(join(tmpdir(), 'agy-tests-'))
const selected = process.argv.slice(2)
const tests = selected.length ? selected : ['unit-test', 'verify-web-preset', 'qa-verification-suite',
  'wire-payload-diff', 'native-1530', 'workflow-lifecycle', 'source-1530', 'workflow-source', 'summary-source',
  'swarm-source', 'artifact-source', 'logic-parity', 'schema-parity', 'logic-contracts', 'host-lifecycle']
const forward = ['PATH', 'LANG', 'LC_ALL', 'TERM', 'DSH_RUNTIME_ROOT', 'PLAYWRIGHT_CORE_PATH',
  'CHROMIUM_PATH', 'SCREENSHOT_DIR', 'AGY_BUNDLE_DIR', 'AGY_REQUIRE_NATIVE', 'AGY_AUDIT_DIR', 'AGY_LIVE_WEB', 'AGY_LOCAL_TEST_KEY']
let child
let interrupted
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  process.on(sig, () => {
    interrupted = sig
    child?.kill(sig)
  })
}
try {
  for (const name of tests) {
    if (!/^[a-z0-9-]+$/.test(name)) throw new Error('Expected a test file basename')
    const home = join(dir, name)
    const run = join(home, 'run')
    mkdirSync(run, { recursive: true })
    const env = Object.fromEntries(forward.filter(key => process.env[key]).map(key => [key, process.env[key]]))
    if (process.env.AGY_BIN) env.AGY_BIN = resolve(process.env.AGY_BIN)
    Object.assign(env, {
      HOME: home, DSH_HOME: join(home, 'dsh'), DSH_TELEMETRY_DISABLED: '1',
      TMPDIR: home, XDG_RUNTIME_DIR: run, XDG_CACHE_HOME: join(home, 'cache'),
      XDG_CONFIG_HOME: join(home, 'config'), XDG_STATE_HOME: join(home, 'state'),
    })
    child = spawn(process.execPath, ['test/' + name + '.mjs'], {
      env, stdio: ['ignore', 'pipe', 'pipe'],
    })
    for (const stream of [child.stdout, child.stderr]) {
      const lines = createInterface({ input: stream })
      lines.on('line', line => {
        if (line.includes('dsh web: http')) return
        console.log(line.replace(/token=[^\s]+/g, '[redacted]'))
      })
    }
    const code = await new Promise((done, fail) => {
      child.once('error', fail)
      child.once('close', value => done(value))
    })
    child = null
    if (code !== 0 || interrupted) {
      process.exitCode = code || 1
      break
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
