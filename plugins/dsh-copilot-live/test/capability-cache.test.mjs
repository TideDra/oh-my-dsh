import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { it } from 'node:test';
import { CapabilityCache, capabilityCacheKey } from '../capability-cache.js';

const route = {
  identity: 'fake-account-identity', baseURL: 'https://api.example.test',
  api: 'openai-responses', apiVersion: '2026-06-01', id: 'custom-assistant', version: 'revision-a',
};
const key = capabilityCacheKey(route);
const ttl = 1000;

function temporaryDatabase(t) {
  const root = mkdtempSync(join(tmpdir(), 'copilot-capabilities-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return join(root, 'cache', 'capabilities.sqlite');
}

it('partitions cached evidence by account, endpoint, protocol and API/model versions', () => {
  assert.match(key, /^[a-f0-9]{64}$/);
  assert.equal(key, capabilityCacheKey({ ...route }));
  for (const field of Object.keys(route)) {
    assert.notEqual(key, capabilityCacheKey({ ...route, [field]: 'other' }));
  }
  assert.throws(() => capabilityCacheKey({ ...route, identity: undefined }));
});

it('merges and expires each boolean independently and never stores inconclusive evidence', t => {
  let now = 1000;
  const cache = new CapabilityCache({ path: ':memory:', now: () => now });
  t.after(() => cache.close());
  assert.equal(cache.commit(key, cache.claim(key, ttl), {
    supportsStrictMode: false, supportsAdditionalTools: true, prefixCacheReuse: 'unknown',
  }), true);
  now += 400;
  cache.commit(key, cache.claim(key, ttl), { supportsStrictMode: null, supportsAdditionalTools: false });
  assert.deepEqual(cache.read(key, ttl), {
    supportsStrictMode: { value: false, verifiedAt: 1000 },
    supportsAdditionalTools: { value: false, verifiedAt: 1400 },
  });
  now = 2000;
  assert.deepEqual(cache.read(key, ttl), { supportsAdditionalTools: { value: false, verifiedAt: 1400 } });
  now = 2400;
  assert.deepEqual(cache.read(key, ttl), {});
  now = 500;
  assert.deepEqual(cache.read(key, ttl), {}, 'a backward clock jump must not replay future evidence');
});

it('persists verified values and retry deadlines across restart without raw identifiers or bodies', t => {
  const path = temporaryDatabase(t);
  const settings = { path, now: () => 1000 };
  const first = new CapabilityCache(settings);
  const secret = 'never-cache-this-secret';
  first.commit(key, first.claim(key, ttl), {
    supportsStrictMode: true, prompt: secret, [secret]: true, prefixCacheReuse: null,
  });
  first.commit(key, first.claim(key, ttl), {}, 2500);
  first.close();
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o077, 0);
  const bytes = readFileSync(path);
  for (const value of [secret, ...Object.values(route)]) assert.ok(!bytes.includes(value));
  const next = new CapabilityCache(settings);
  t.after(() => next.close());
  assert.deepEqual(next.read(key, ttl), { supportsStrictMode: { value: true, verifiedAt: 1000 } });
  assert.equal(next.retryAt(key), 2500);
  assert.equal(next.release(key, next.claim(key, ttl)), true);
  assert.equal(next.retryAt(key), 2500);
  next.commit(key, next.claim(key, ttl), { supportsAdditionalTools: true });
  assert.equal(next.retryAt(key), 0);
});

it('shares leases across processes and fences expired and replaced writers', t => {
  const path = temporaryDatabase(t);
  let now = 1000;
  const owner = new CapabilityCache({ path, now: () => now });
  t.after(() => owner.close());
  const prior = owner.claim(key, ttl);
  assert.ok(prior);
  const child = `
    import { CapabilityCache } from '${new URL('../capability-cache.js', import.meta.url).href}';
    const cache = new CapabilityCache({ path: process.argv[1], now: () => Number(process.argv[3]) });
    console.log(JSON.stringify(cache.claim(process.argv[2], ${ttl})));
    cache.close();
  `;
  const claimElsewhere = () => JSON.parse(execFileSync(process.execPath,
    ['--input-type=module', '-e', child, path, key, String(now)], { encoding: 'utf8' }));
  assert.equal(claimElsewhere(), null);
  now += ttl;
  assert.equal(owner.commit(key, prior, { supportsStrictMode: false }), false);
  const replacement = claimElsewhere();
  assert.ok(replacement && replacement !== prior);
  assert.equal(owner.release(key, prior), false);
  assert.equal(owner.commit(key, prior, { supportsStrictMode: false }, now + ttl), false);
  assert.equal(owner.claim(key, ttl), null);
  assert.equal(owner.commit(key, replacement, { supportsAdditionalTools: true }), true);
  assert.deepEqual(owner.read(key, ttl), { supportsAdditionalTools: { value: true, verifiedAt: now } });
  assert.equal(owner.retryAt(key), 0);
});

it('reports contention at first open instead of claiming uncoordinated work', t => {
  const path = temporaryDatabase(t);
  mkdirSync(dirname(path));
  const first = new DatabaseSync(path);
  try {
    first.exec('BEGIN EXCLUSIVE');
    assert.throws(() => new CapabilityCache({ path }), { errcode: 5 });
  } finally { first.close(); }
  const next = new CapabilityCache({ path });
  t.after(() => next.close());
  assert.ok(next.claim(key, ttl));
});

it('rolls back both the lease and all values on partial failure and skips busy claims', t => {
  const path = temporaryDatabase(t);
  const cache = new CapabilityCache({ path, now: () => 1000 });
  t.after(() => cache.close());
  const token = cache.claim(key, ttl);
  assert.throws(() => cache.commit(key, token, {
    supportsMidConvoSystemMessages: true,
    get prefixCacheReuse() { throw new Error('simulated failure'); },
  }, 3000), /simulated failure/);
  assert.deepEqual(cache.read(key, ttl), {});
  assert.equal(cache.retryAt(key), 0);
  assert.equal(cache.claim(key, ttl), null);
  assert.equal(cache.release(key, token), true);
  const other = new DatabaseSync(path);
  try {
    other.exec('BEGIN IMMEDIATE');
    assert.equal(cache.claim(key, ttl), null);
  } finally { other.close(); }
  assert.ok(cache.claim(key, ttl));
});
