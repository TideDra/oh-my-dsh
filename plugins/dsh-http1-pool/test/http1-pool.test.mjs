import test from 'node:test'
import assert from 'node:assert/strict'
import http2 from 'node:http2'
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { installHttp1Pool } from '../index.js'

function createSelfSignedCert() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-http1-pool-test-'))
  execSync(
    `openssl req -x509 -newkey rsa:2048 -keyout ${tmp}/key.pem -out ${tmp}/cert.pem -days 1 -nodes -subj "/CN=127.0.0.1" 2>/dev/null`,
  )
  return {
    key: fs.readFileSync(`${tmp}/key.pem`),
    cert: fs.readFileSync(`${tmp}/cert.pem`),
    cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }),
  }
}

test('forces Node fetch from HTTP/2 to HTTP/1.1 and restores cleanly on dispose', async (t) => {
  const certInfo = createSelfSignedCert()
  const prevTls = process.env.NODE_TLS_REJECT_UNAUTHORIZED
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'

  const versions = []
  const srv = http2.createSecureServer(
    { key: certInfo.key, cert: certInfo.cert, allowHTTP1: true },
    (req, res) => {
      versions.push(req.httpVersion)
      res.end(req.httpVersion)
    },
  )

  t.after(() => {
    srv.close()
    certInfo.cleanup()
    if (prevTls === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = prevTls
  })

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve))
  const url = `https://127.0.0.1:${srv.address().port}/ping`

  // 1. Baseline: Node v26 negotiates HTTP/2
  const baseline = await (await fetch(url)).text()
  assert.equal(baseline, '2.0')

  // 2. Active plugin: forces HTTP/1.1
  const handle = installHttp1Pool()
  try {
    const forced = await (await fetch(url)).text()
    assert.equal(forced, '1.1')
    assert.ok(handle.stats.forced >= 1)
  } finally {
    handle.dispose()
  }

  // 3. After dispose: restores original HTTP/2 behavior
  const restored = await (await fetch(url)).text()
  assert.equal(restored, '2.0')
  assert.deepEqual(versions, ['2.0', '1.1', '2.0'])
})

test('respects optional hosts allowlist and wraps dynamically replaced dispatchers', () => {
  const sym2 = Symbol.for('undici.globalDispatcher.2')
  const fakeGlobal = {}
  const calls = []

  const makeDispatcher = (tag) => ({
    dispatch(opts, handler) {
      calls.push({ tag, origin: opts.origin, allowH2: opts.allowH2 })
      return handler
    },
  })

  fakeGlobal[sym2] = makeDispatcher('initial')
  const handle = installHttp1Pool({
    target: fakeGlobal,
    hosts: ['api.githubcopilot.com', '*.example.com'],
  })

  try {
    fakeGlobal[sym2].dispatch({ origin: 'https://api.githubcopilot.com' }, {})
    fakeGlobal[sym2].dispatch({ origin: 'https://sub.example.com' }, {})
    fakeGlobal[sym2].dispatch({ origin: 'https://other.org' }, {})

    // Simulate dsh-http-proxy replacing the global dispatcher later
    fakeGlobal[sym2] = makeDispatcher('replaced')
    fakeGlobal[sym2].dispatch({ origin: 'https://api.githubcopilot.com' }, {})
  } finally {
    handle.dispose()
  }

  fakeGlobal[sym2].dispatch({ origin: 'https://api.githubcopilot.com' }, {})

  assert.deepEqual(calls, [
    { tag: 'initial', origin: 'https://api.githubcopilot.com', allowH2: false },
    { tag: 'initial', origin: 'https://sub.example.com', allowH2: false },
    { tag: 'initial', origin: 'https://other.org', allowH2: undefined },
    { tag: 'replaced', origin: 'https://api.githubcopilot.com', allowH2: false },
    { tag: 'replaced', origin: 'https://api.githubcopilot.com', allowH2: undefined },
  ])
})
