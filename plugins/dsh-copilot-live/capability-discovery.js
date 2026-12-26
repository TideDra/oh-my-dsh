import { CapabilityCache, capabilityCacheKey, rateLimitKey } from './capability-cache.js';
import { capabilityKeys, trustedCopilotBaseURL } from './catalog.js';

function pendingKeys(detail) {
  const [system, tools, strict, reuse] = capabilityKeys(detail.api);
  const caps = detail.capabilities;
  const missing = [system, strict];
  // A second tool update mechanism would not add a capability here.
  if (caps[system].value !== false && !caps.supportsToolSearch?.value) {
    missing.push(tools);
    if (caps[tools].value !== false) missing.push(reuse);
  }
  return missing.filter(key => caps[key].value === null);
}

// A prepared adapter keeps its original snapshot. Publish fresh objects even
// when the only change is a single confirmed compatibility flag.
function applyEvidence(target, records) {
  const { model, detail } = target;
  const compat = { ...model.compat };
  const capabilities = { ...detail.capabilities };
  for (const key of capabilityKeys(detail.api)) {
    if (capabilities[key].value !== null || !records[key]) continue;
    const { value, verifiedAt } = records[key];
    capabilities[key] = { value, source: 'probe', verifiedAt };
    if (key !== 'prefixCacheReuse') compat[key] = value;
  }
  return { model: { ...model, compat }, detail: { ...detail, capabilities } };
}

export class CapabilityDiscovery {
  constructor(owner, probe, cache) {
    this.owner = owner;
    this.probe = probe;
    this.cache = cache;
    this.ttl = owner.config.capabilityTtlSeconds * 1000;
    this.targets = new Map();
    this.queue = new Map();
    this.pauseUntil = 0;
    this.unavailable = false;
  }

  reset() {
    this.active?.cancel.abort();
    this.queue.clear();
    this.targets.clear();
    this.pauseUntil = 0;
  }

  // Called only on a successful network refresh, never on a stale fallback.
  // No model I/O or duplicate timer is needed to publish the initial directory.
  reconcile(snapshot) {
    const { config, identity, now } = this.owner;
    const targets = new Map();
    const nextQueue = new Map();
    try {
      this.cache ??= new CapabilityCache({ now });
      this.limitKey = rateLimitKey(identity, snapshot.baseURL);
      this.pauseUntil = this.cache.retryAt(this.limitKey);
      for (const [index, detail] of snapshot.details.entries()) {
        if (detail.policy === 'unconfigured' || !capabilityKeys(detail.api).length) continue;
        const key = capabilityCacheKey({ identity, baseURL: snapshot.baseURL, apiVersion: config.apiVersion,
          api: detail.api, id: detail.id, version: detail.version });
        const target = { key, index, model: snapshot.models[index], detail };
        targets.set(key, target);
        if (this.active?.key === key && JSON.stringify(this.targets.get(key)?.detail.capabilities) !==
            JSON.stringify(detail.capabilities)) this.active.cancel.abort();
        const effective = applyEvidence(target, this.cache.read(key, this.ttl));
        snapshot.models[index] = effective.model;
        snapshot.details[index] = effective.detail;
        const manual = this.queue.get(key) === true;
        const missing = pendingKeys(manual ? detail : effective.detail);
        if (!missing.length || (!manual && this.cache.retryAt(key))) continue;
        if (this.active?.key !== key || this.active.cancel.signal.aborted) nextQueue.set(key, manual);
      }
      this.unavailable = false;
    } catch {
      // A missing or busy cache must not interrupt ordinary inference or
      // cause every refresh to issue uncached paid requests.
      this.unavailable = true;
      this.reset();
      return;
    }
    this.targets = targets;
    this.queue = nextQueue;
    if (this.active && !targets.has(this.active.key)) this.active.cancel.abort();
    this.start();
  }

  recheck(id) {
    const target = [...this.targets.values()].find(t => t.detail.id === id);
    if (!target || !pendingKeys(target.detail).length) return false;
    if (this.active?.key !== target.key) this.queue.set(target.key, true);
    this.start();
    return true;
  }

  status() {
    const current = this.active && this.targets.get(this.active.key);
    return { enabled: true, cacheAvailable: !this.unavailable, running: current?.detail.id ?? null,
      recheckable: [...this.targets.values()].filter(t => pendingKeys(t.detail).length).map(t => t.detail.id),
      queued: this.queue.size, pausedUntil: this.pauseUntil > this.owner.now() ? this.pauseUntil : null };
  }

  start() {
    if (this.running || !this.queue.size || this.owner.now() < this.pauseUntil) return;
    // One serial worker per active directory. A refresh replaces pending work
    // rather than appending another full batch behind the current one.
    this.running = Promise.resolve().then(async () => {
      while (this.queue.size && this.owner.now() >= this.pauseUntil) {
        const [key, manual] = this.queue.entries().next().value;
        this.queue.delete(key);
        const cancel = new AbortController();
        this.active = { key, cancel };
        try {
          await this.check(key, manual, cancel.signal);
        } catch {
          if (!cancel.signal.aborted) {
            this.unavailable = true;
            this.queue.clear();
          }
        } finally { this.active = undefined; }
      }
    }).finally(() => {
      this.running = undefined;
      this.start();
    });
  }

  publish(key) {
    const target = this.targets.get(key);
    if (!target) return;
    const { model, detail } = applyEvidence(target, this.cache.read(key, this.ttl));
    const { snapshot } = this.owner;
    this.owner.publish({ ...snapshot, models: snapshot.models.with(target.index, model),
      details: snapshot.details.with(target.index, detail) });
  }

  async check(key, manual, cancel) {
    const { owner, cache } = this;
    const { config, generation, now } = owner;
    this.pauseUntil = cache.retryAt(this.limitKey);
    if (this.pauseUntil) {
      this.queue.set(key, manual);
      return;
    }
    const timeout = config.capabilityProbeTimeoutMs;
    const token = cache.claim(key, Math.ceil(timeout + config.requestTimeoutMs));
    if (!token) return; // Another process owns this exact account/route/version.
    let committed = false;
    try {
      // Another worker may have completed between queueing and lease acquisition.
      const target = this.targets.get(key);
      const effective = applyEvidence(target, manual ? {} : cache.read(key, this.ttl));
      const missing = pendingKeys(effective.detail);
      if (!missing.length || (!manual && cache.retryAt(key))) {
        this.publish(key);
        return;
      }
      const signal = AbortSignal.any([cancel, AbortSignal.timeout(timeout)]);
      const verify = async deadline => {
        cancel.throwIfAborted();
        await owner.reconcileIdentity(deadline);
        cancel.throwIfAborted();
        if (generation !== owner.generation || owner.closed) throw new Error('Inactive account');
      };
      const resolveAuth = async () => {
        signal.throwIfAborted();
        const auth = await owner.auth.resolve(signal);
        await verify(signal);
        signal.throwIfAborted();
        if (trustedCopilotBaseURL(auth.baseUrl ?? 'https://api.individual.githubcopilot.com') !== target.model.baseUrl) {
          throw new Error('Endpoint changed');
        }
        return auth;
      };
      const partial = {};
      const onEvidence = (key, value) => { if (!signal.aborted) partial[key] = value; };
      let result;
      try {
        result = await this.probe({ ...effective, missing, signal, resolveAuth, onEvidence,
          fetchImpl: owner.fetchImpl, apiVersion: config.apiVersion });
      } catch {
        result = { values: partial, transient: true };
      }
      // A timed-out check can still contribute an earlier completed item.
      // Bound the final credential read by the remaining lease grace period.
      const fence = AbortSignal.any([cancel, AbortSignal.timeout(Math.ceil(config.requestTimeoutMs))]);
      try { await verify(fence); }
      catch {
        if (!cancel.aborted) this.queue.clear();
        return;
      }
      if (signal.aborted) result = { values: partial, transient: true };
      const values = Object.fromEntries(missing.filter(k => typeof result.values[k] === 'boolean')
        .map(k => [k, result.values[k]]));
      const incomplete = Object.keys(values).length < missing.length;
      const refreshMs = Math.ceil(config.refreshIntervalSeconds * 1000);
      if (result.retryAfterMs) {
        this.pauseUntil = now() + Math.max(refreshMs, result.retryAfterMs);
        cache.pause(this.limitKey, this.pauseUntil);
      }
      const delay = result.transient ? refreshMs : config.capabilityRetrySeconds * 1000;
      const retryAt = this.pauseUntil > now() ? this.pauseUntil : incomplete ? now() + delay : 0;
      committed = cache.commit(key, token, values, retryAt);
      if (committed) this.publish(key);
    } finally {
      if (!committed) cache.release(key, token);
    }
  }

  async dispose() {
    this.reset();
    await this.running;
    this.cache?.close();
  }
}
