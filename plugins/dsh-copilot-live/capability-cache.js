import { createHash, randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { ALL_CAPABILITY_KEYS } from './catalog.js';

// Increment when the evidence required for a positive or negative result changes.
const PROBE_VERSION = 1;

export function capabilityCachePath() {
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh');
  return join(home, 'cache', 'copilot-live', 'capabilities.sqlite');
}

export function capabilityCacheKey({ identity, baseURL, api, apiVersion, id, version }) {
  if (!identity || !baseURL || !api || !id) throw new TypeError('Incomplete capability cache identity');
  return createHash('sha256').update(JSON.stringify([
    PROBE_VERSION, identity, baseURL, api, apiVersion, id, version ?? null,
  ])).digest('hex');
}

// A server's Retry-After applies across the queue, even after a host restart.
export function rateLimitKey(identity, baseURL) {
  return createHash('sha256').update(JSON.stringify(['rate-limit', identity, baseURL])).digest('hex');
}

// Leases, including those left by interrupted processes, are scoped to one
// model version. No SQLite transaction is held while a probe is in flight.
export class CapabilityCache {
  #db;
  #now;
  #read;
  #retryAt;

  constructor({ path = capabilityCachePath(), now = Date.now } = {}) {
    // Loading this plugin without activating its provider needs no database.
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    if (path !== ':memory:') {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      closeSync(openSync(path, 'a', 0o600));
    }
    this.#now = now;
    const db = this.#db = new DatabaseSync(path);
    try {
      // Bound synchronous lock waits and avoid an fsync per probe operation.
      // A cache miss after power loss is harmless. Transactions stay atomic.
      db.exec(`
        PRAGMA busy_timeout = 25;
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        CREATE TABLE IF NOT EXISTS probes (
          scope TEXT PRIMARY KEY,
          token TEXT, expires_at INTEGER NOT NULL, retry_at INTEGER NOT NULL DEFAULT 0
        ) STRICT;
        CREATE TABLE IF NOT EXISTS capabilities (
          scope TEXT NOT NULL, name TEXT NOT NULL,
          value INTEGER NOT NULL CHECK(value IN (0,1)), verified_at INTEGER NOT NULL,
          PRIMARY KEY (scope, name)
        ) STRICT;
      `);
      this.#read = db.prepare(`
        SELECT name, value, verified_at FROM capabilities
        WHERE scope = ? AND verified_at > ? AND verified_at <= ?
      `);
      this.#retryAt = db.prepare('SELECT retry_at FROM probes WHERE scope = ?');
    } catch (error) {
      db.close();
      throw error;
    }
  }

  read(key, ttlMs) {
    const now = this.#now();
    const results = this.#read.all(key, now - ttlMs, now);
    return Object.fromEntries(results.filter(row => ALL_CAPABILITY_KEYS.includes(row.name))
      .map(row => [row.name, { value: row.value === 1, verifiedAt: row.verified_at }]));
  }

  // Manual probes may bypass backoff, but must still acquire the same lease.
  retryAt(key) {
    const time = this.#retryAt.get(key)?.retry_at;
    return time > this.#now() ? time : 0;
  }

  pause(key, until) {
    if (!/^[0-9a-f]{64}$/.test(key) || !Number.isSafeInteger(until)) throw new TypeError('Invalid cooldown');
    this.#db.prepare(`
      INSERT INTO probes(scope, expires_at, retry_at) VALUES (?, 0, ?)
      ON CONFLICT(scope) DO UPDATE SET retry_at = max(probes.retry_at, excluded.retry_at)
    `).run(key, until);
  }

  claim(key, leaseMs) {
    if (!/^[0-9a-f]{64}$/.test(key)) throw new TypeError('Expected a hashed capability key');
    if (!Number.isSafeInteger(leaseMs) || leaseMs <= 0) throw new RangeError('Invalid capability lease duration');
    const token = randomUUID();
    const now = this.#now();
    try {
      const result = this.#db.prepare(`
        INSERT INTO probes(scope, token, expires_at) VALUES (?, ?, ?)
        ON CONFLICT(scope) DO UPDATE SET token = excluded.token, expires_at = excluded.expires_at
          WHERE probes.token IS NULL OR probes.expires_at <= ?
      `).run(key, token, now + leaseMs, now);
      return result.changes ? token : null;
    } catch (error) {
      if (error.errcode === 5) return null; // SQLITE_BUSY
      throw error;
    }
  }

  commit(key, token, values, retryAt = 0) {
    if (!Number.isSafeInteger(retryAt) || retryAt < 0) throw new RangeError('Invalid capability retry time');
    const db = this.#db;
    db.exec('BEGIN IMMEDIATE');
    try {
      const now = this.#now();
      const owner = db.prepare(`
        UPDATE probes SET token = NULL, expires_at = 0, retry_at = ?
        WHERE scope = ? AND token = ? AND expires_at > ?
      `).run(retryAt, key, token, now);
      if (!owner.changes) {
        db.exec('ROLLBACK');
        return false;
      }
      const upsert = db.prepare(`
        INSERT INTO capabilities(scope, name, value, verified_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(scope, name) DO UPDATE SET value = excluded.value, verified_at = excluded.verified_at
      `);
      for (const name of ALL_CAPABILITY_KEYS) {
        if (!Object.hasOwn(values, name)) continue;
        const value = values[name];
        if (typeof value === 'boolean') upsert.run(key, name, Number(value), now);
      }
      db.exec('COMMIT');
      return true;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  release(key, token) {
    return this.#db.prepare('UPDATE probes SET token = NULL, expires_at = 0 WHERE scope = ? AND token = ?')
      .run(key, token).changes === 1;
  }

  close() {
    if (this.#db.isOpen) this.#db.close();
  }
}
