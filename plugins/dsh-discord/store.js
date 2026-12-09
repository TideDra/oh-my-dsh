import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  AVATAR_COLORS,
  AVATAR_STYLES,
  generatePersona,
  isReservedHandle,
  normalizeHandle,
} from './persona.js';

export const DEFAULT_STORE_PATH = join(homedir(), '.dsh', 'dsh-discord', 'state.json');

export const MAX_MESSAGES_PER_GROUP = 1000;
const VALID_WAKE_MODES = new Set(['hybrid', 'all', 'mention_only']);
const VALID_SENDER_TYPES = new Set(['user', 'agent', 'system']);
const LOCK_STALE_MS = 15000;
const LOCK_WAIT_TIMEOUT_MS = 5000;

function clampAutoChain(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 8;
  return Math.max(1, Math.min(50, Math.floor(n)));
}

function sanitizeMessage(raw, groupId) {
  if (!raw || typeof raw !== 'object') return null;
  if (!Number.isInteger(raw.seq) || raw.seq < 1) return null;
  if (typeof raw.content !== 'string' || !raw.content.trim()) return null;
  const senderType = VALID_SENDER_TYPES.has(raw.senderType) ? raw.senderType : null;
  if (!senderType) return null;

  const mentions = Array.isArray(raw.mentions)
    ? raw.mentions
        .filter((m) => m && typeof m === 'object' && typeof m.type === 'string' && typeof m.name === 'string')
        .map((m) => ({
          type: m.type,
          name: m.name,
          ...(typeof m.sessionId === 'string' && m.sessionId ? { sessionId: m.sessionId } : {}),
        }))
    : [];

  let replyTo;
  if (raw.replyTo && typeof raw.replyTo === 'object' && Number.isInteger(raw.replyTo.seq) && raw.replyTo.seq >= 1) {
    replyTo = {
      seq: raw.replyTo.seq,
      ...(VALID_SENDER_TYPES.has(raw.replyTo.senderType) ? { senderType: raw.replyTo.senderType } : {}),
      senderName: typeof raw.replyTo.senderName === 'string' ? raw.replyTo.senderName : 'Unknown',
      snippet: typeof raw.replyTo.snippet === 'string' ? raw.replyTo.snippet : '',
    };
  }

  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : `msg-${randomUUID().slice(0, 12)}`,
    seq: raw.seq,
    groupId,
    senderType,
    ...(typeof raw.senderSessionId === 'string' && raw.senderSessionId ? { senderSessionId: raw.senderSessionId } : {}),
    senderName: typeof raw.senderName === 'string' && raw.senderName ? raw.senderName : senderType === 'user' ? 'You' : 'Agent',
    content: raw.content,
    mentions,
    ...(replyTo ? { replyTo } : {}),
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now(),
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class DiscordStore {
  constructor(filePath = DEFAULT_STORE_PATH) {
    this.filePath = filePath;
    this.lockPath = `${filePath}.lock`;
    this.loaded = false;
    this.loadPromise = null;
    this.loadError = null;
    this.mutationQueue = Promise.resolve();
    this.listeners = new Set();
    this.revision = 0;

    /** @type {Map<string, any>} */
    this.personas = new Map();
    /** @type {Set<string>} Explicit opt-in Discord friend session IDs */
    this.friends = new Set();
    /** @type {Map<string, any>} */
    this.groups = new Map();
    /** @type {Map<string, Map<string, number>>} groupId -> (sessionId -> lastDeliveredSeq) */
    this.cursors = new Map();
    /** @type {Map<string, number>} groupId -> lastUserReadSeq */
    this.userReadSeq = new Map();
    this.preferences = {
      hideGroupTurnsInDm: true,
    };
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(event) {
    const payload = { ...event, revision: this.revision };
    for (const fn of [...this.listeners]) {
      try {
        fn(payload);
      } catch (err) {
        console.warn('[dsh-discord] store listener error:', err);
      }
    }
  }

  /**
   * H01 & H02: Single shared loadPromise; only sets loaded=true after full
   * read + validation + commit. Non-ENOENT errors fail-closed (loadError set)
   * so corrupt files are NEVER silently overwritten with an empty store.
   */
  async load() {
    if (this.loaded) return;
    if (this.loadError) throw this.loadError;
    if (this.loadPromise) return this.loadPromise;

    this.loadPromise = (async () => {
      let raw;
      try {
        raw = await readFile(this.filePath, 'utf8');
      } catch (err) {
        if (err?.code === 'ENOENT') {
          this.loaded = true;
          return;
        }
        const wrapped = new Error(`Failed to read Discord store (${this.filePath}): ${err?.message || err}`);
        wrapped.cause = err;
        this.loadError = wrapped;
        throw wrapped;
      }

      let data;
      try {
        data = JSON.parse(raw);
      } catch (err) {
        const wrapped = new Error(
          `Corrupt JSON in Discord store (${this.filePath}); refusing to overwrite existing data: ${err?.message || err}`
        );
        wrapped.cause = err;
        this.loadError = wrapped;
        throw wrapped;
      }

      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        const wrapped = new Error(`Invalid root schema in Discord store (${this.filePath}); refusing to overwrite`);
        this.loadError = wrapped;
        throw wrapped;
      }

      const nextPersonas = new Map();
      const nextFriends = new Set();
      const nextGroups = new Map();
      const nextCursors = new Map();
      const nextUserReadSeq = new Map();
      const nextPrefs = { hideGroupTurnsInDm: true };
      const nextRevision = Number.isInteger(data.revision) && data.revision >= 0 ? data.revision : 0;

      if (Array.isArray(data.friends)) {
        for (const sid of data.friends) {
          if (typeof sid === 'string' && sid) nextFriends.add(sid);
        }
      }

      if (data.personas && typeof data.personas === 'object') {
        const usedHandles = new Set();
        for (const [sid, p] of Object.entries(data.personas)) {
          if (!p || typeof p !== 'object' || typeof p.name !== 'string') continue;
          let cleanName = p.name.trim().slice(0, 32) || 'Agent';
          if (isReservedHandle(cleanName) || usedHandles.has(normalizeHandle(cleanName))) {
            cleanName = generatePersona(sid, usedHandles).name;
          }
          usedHandles.add(normalizeHandle(cleanName));
          nextPersonas.set(sid, {
            sessionId: sid,
            name: cleanName,
            avatarSeed: typeof p.avatarSeed === 'string' && p.avatarSeed ? p.avatarSeed : sid,
            avatarColor: typeof p.avatarColor === 'string' && p.avatarColor ? p.avatarColor : AVATAR_COLORS[0],
            avatarStyle: AVATAR_STYLES.includes(p.avatarStyle) ? p.avatarStyle : 'bot',
            bio: typeof p.bio === 'string' ? p.bio : '',
            createdAt: Number.isFinite(p.createdAt) ? p.createdAt : Date.now(),
            updatedAt: Number.isFinite(p.updatedAt) ? p.updatedAt : Date.now(),
          });
        }
      }

      if (data.groups && typeof data.groups === 'object') {
        for (const [gid, g] of Object.entries(data.groups)) {
          if (!g || typeof g !== 'object' || typeof g.name !== 'string' || !g.name.trim()) continue;
          // M06: Sanitize & enforce strictly increasing finite integer seqs
          const rawMessages = Array.isArray(g.messages) ? g.messages : [];
          const cleanMessages = [];
          const seenSeqs = new Set();
          let droppedCount = 0;
          for (const item of rawMessages) {
            const clean = sanitizeMessage(item, gid);
            if (!clean || seenSeqs.has(clean.seq)) {
              droppedCount += 1;
              continue;
            }
            seenSeqs.add(clean.seq);
            cleanMessages.push(clean);
          }
          if (droppedCount > 0) {
            console.warn(`[dsh-discord] quarantined ${droppedCount} malformed message(s) in group ${gid}`);
          }
          cleanMessages.sort((a, b) => a.seq - b.seq);
          if (cleanMessages.length > MAX_MESSAGES_PER_GROUP) {
            cleanMessages.splice(0, cleanMessages.length - MAX_MESSAGES_PER_GROUP);
          }
          const lastSeq = cleanMessages.length > 0 ? cleanMessages[cleanMessages.length - 1].seq : 0;
          const rawNextSeq = Number.isInteger(g.nextSeq) && g.nextSeq >= 1 ? g.nextSeq : 1;
          nextGroups.set(gid, {
            id: gid,
            name: g.name.trim().slice(0, 48),
            description: typeof g.description === 'string' ? g.description : '',
            avatarColor: typeof g.avatarColor === 'string' && g.avatarColor ? g.avatarColor : AVATAR_COLORS[0],
            memberIds: Array.isArray(g.memberIds)
              ? [...new Set(g.memberIds.filter((x) => typeof x === 'string' && x))]
              : [],
            nextSeq: Math.max(rawNextSeq, lastSeq + 1),
            autoChainCount: Number.isInteger(g.autoChainCount) && g.autoChainCount >= 0 ? g.autoChainCount : 0,
            chainGeneration: Number.isInteger(g.chainGeneration) && g.chainGeneration >= 0 ? g.chainGeneration : 0,
            settings: {
              wakeMode: VALID_WAKE_MODES.has(g.settings?.wakeMode) ? g.settings.wakeMode : 'hybrid',
              maxAutoChain: clampAutoChain(g.settings?.maxAutoChain ?? 8),
            },
            messages: cleanMessages,
            createdAt: Number.isFinite(g.createdAt) ? g.createdAt : Date.now(),
            updatedAt: Number.isFinite(g.updatedAt) ? g.updatedAt : Date.now(),
          });
        }
      }

      if (data.cursors && typeof data.cursors === 'object') {
        for (const [gid, map] of Object.entries(data.cursors)) {
          if (!map || typeof map !== 'object') continue;
          const m = new Map();
          for (const [sid, seq] of Object.entries(map)) {
            if (Number.isInteger(seq) && seq >= 0) m.set(sid, seq);
          }
          nextCursors.set(gid, m);
        }
      }

      if (data.userReadSeq && typeof data.userReadSeq === 'object') {
        for (const [gid, seq] of Object.entries(data.userReadSeq)) {
          if (Number.isInteger(seq) && seq >= 0) nextUserReadSeq.set(gid, seq);
        }
      }

      if (data.preferences && typeof data.preferences === 'object') {
        if (typeof data.preferences.hideGroupTurnsInDm === 'boolean') {
          nextPrefs.hideGroupTurnsInDm = data.preferences.hideGroupTurnsInDm;
        }
      }

      // Any session already participating in a group is guaranteed to be a friend
      for (const g of nextGroups.values()) {
        for (const mid of g.memberIds) {
          nextFriends.add(mid);
        }
      }

      this.personas = nextPersonas;
      this.friends = nextFriends;
      this.groups = nextGroups;
      this.cursors = nextCursors;
      this.userReadSeq = nextUserReadSeq;
      this.preferences = nextPrefs;
      this.revision = nextRevision;
      this.loaded = true;
    })().finally(() => {
      this.loadPromise = null;
    });

    return this.loadPromise;
  }

  captureMemoryState() {
    const cursorsCopy = new Map();
    for (const [gid, m] of this.cursors.entries()) {
      cursorsCopy.set(gid, new Map(m));
    }
    return {
      revision: this.revision,
      personas: structuredClone(this.personas),
      friends: new Set(this.friends),
      groups: structuredClone(this.groups),
      cursors: cursorsCopy,
      userReadSeq: new Map(this.userReadSeq),
      preferences: { ...this.preferences },
    };
  }

  restoreMemoryState(saved) {
    this.revision = saved.revision;
    this.personas = saved.personas;
    this.friends = saved.friends;
    this.groups = saved.groups;
    this.cursors = saved.cursors;
    this.userReadSeq = saved.userReadSeq;
    this.preferences = saved.preferences;
  }

  async acquireFileLock() {
    await mkdir(dirname(this.filePath), { recursive: true });
    const deadline = Date.now() + LOCK_WAIT_TIMEOUT_MS;
    while (true) {
      try {
        const handle = await open(this.lockPath, 'wx');
        await handle.writeFile(JSON.stringify({ pid: process.pid, time: Date.now() }), 'utf8');
        await handle.close();
        return async () => {
          await rm(this.lockPath, { force: true }).catch(() => {});
        };
      } catch (err) {
        if (err?.code !== 'EEXIST') throw err;
        try {
          const info = await stat(this.lockPath);
          if (Date.now() - info.mtimeMs > LOCK_STALE_MS) {
            await rm(this.lockPath, { force: true }).catch(() => {});
            continue;
          }
        } catch {
          continue;
        }
        if (Date.now() >= deadline) {
          throw new Error(`Timed out acquiring Discord store lock (${this.lockPath})`);
        }
        await sleep(30 + Math.floor(Math.random() * 35));
      }
    }
  }

  serializePayload() {
    const cursorsObj = {};
    for (const [gid, m] of this.cursors.entries()) {
      cursorsObj[gid] = Object.fromEntries(m.entries());
    }
    return JSON.stringify(
      {
        version: 2,
        revision: this.revision,
        friends: [...this.friends],
        personas: Object.fromEntries(this.personas.entries()),
        groups: Object.fromEntries(this.groups.entries()),
        cursors: cursorsObj,
        userReadSeq: Object.fromEntries(this.userReadSeq.entries()),
        preferences: this.preferences,
      },
      null,
      2
    );
  }

  /**
   * M03: Re-read disk state inside file lock if another process/instance wrote
   * a newer revision since our last load/write.
   */
  async reloadFromDiskIfNewerLocked() {
    try {
      const raw = await readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      const diskRev = Number.isInteger(parsed?.revision) ? parsed.revision : 0;
      if (diskRev > this.revision) {
        this.loaded = false;
        this.loadError = null;
        await this.load();
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
  }

  /**
   * H02, H03, M03: Run one serialized atomic mutation transaction:
   * 1. Ensure loaded (fail-closed if corrupt)
   * 2. Acquire cross-process lock & sync if disk has newer revision
   * 3. Snapshot memory state for rollback
   * 4. Execute `mutator()` -> { changed, result, events }
   * 5. If changed, increment revision and atomically write tmp + rename
   * 6. On write failure, rollback memory state and REJECT caller (never emit!)
   * 7. On success, emit events strictly AFTER durability is acknowledged
   */
  runMutation(mutator) {
    const run = async () => {
      await this.load();
      const releaseLock = await this.acquireFileLock();
      let backup = null;
      try {
        await this.reloadFromDiskIfNewerLocked();
        backup = this.captureMemoryState();
        const outcome = mutator();
        if (!outcome || outcome.changed === false) {
          return outcome?.result;
        }
        this.revision += 1;
        const payload = this.serializePayload();
        const tmp = `${this.filePath}.tmp.${process.pid}.${Date.now()}.${randomUUID().slice(0, 6)}`;
        try {
          await writeFile(tmp, payload, 'utf8');
          await rename(tmp, this.filePath);
        } catch (writeErr) {
          await rm(tmp, { force: true }).catch(() => {});
          this.restoreMemoryState(backup);
          throw writeErr;
        }
        if (Array.isArray(outcome.events)) {
          for (const ev of outcome.events) {
            this.emit(ev);
          }
        }
        return outcome.result;
      } catch (err) {
        if (backup) this.restoreMemoryState(backup);
        throw err;
      } finally {
        await releaseLock();
      }
    };

    const resultPromise = this.mutationQueue.then(run, run);
    // Keep internal queue chain alive even if this single call rejects (H03)
    this.mutationQueue = resultPromise.then(
      () => undefined,
      () => undefined
    );
    return resultPromise;
  }

  async flushPendingWrites() {
    await this.mutationQueue;
  }

  existingNames(excludeSessionId = null) {
    const set = new Set();
    for (const [sid, p] of this.personas.entries()) {
      if (sid === excludeSessionId) continue;
      set.add(p.name);
    }
    return set;
  }

  ensurePersonaInMemory(sessionId) {
    if (!sessionId || typeof sessionId !== 'string') return null;
    const existing = this.personas.get(sessionId);
    if (existing) return existing;
    const created = generatePersona(sessionId, this.existingNames());
    this.personas.set(sessionId, created);
    return created;
  }

  getPersona(sessionId) {
    return this.personas.get(sessionId) || null;
  }

  isFriend(sessionId) {
    return Boolean(sessionId && this.friends.has(sessionId));
  }

  async addFriend(sessionId, patch = {}) {
    if (!sessionId || typeof sessionId !== 'string') throw new Error('sessionId is required');
    return this.runMutation(() => {
      const alreadyFriend = this.friends.has(sessionId);
      let cur = this.ensurePersonaInMemory(sessionId);
      let personaModified = false;

      if (typeof patch.name === 'string' && patch.name.trim()) {
        const trimmed = patch.name.trim().replace(/\s+/g, ' ').slice(0, 32);
        if (isReservedHandle(trimmed)) {
          throw new Error(`Persona name "${trimmed}" is reserved for mentions`);
        }
        const norm = normalizeHandle(trimmed);
        for (const [otherSid, otherP] of this.personas.entries()) {
          if (otherSid !== sessionId && normalizeHandle(otherP.name) === norm) {
            throw new Error(`Persona name "${trimmed}" is already used by another agent`);
          }
        }
        cur = { ...cur, name: trimmed, updatedAt: Date.now() };
        personaModified = true;
      }
      if (typeof patch.avatarColor === 'string' && patch.avatarColor.trim()) {
        cur = { ...cur, avatarColor: patch.avatarColor.trim(), updatedAt: Date.now() };
        personaModified = true;
      }
      if (typeof patch.avatarStyle === 'string' && AVATAR_STYLES.includes(patch.avatarStyle)) {
        cur = { ...cur, avatarStyle: patch.avatarStyle, updatedAt: Date.now() };
        personaModified = true;
      }
      if (typeof patch.bio === 'string' && patch.bio.trim()) {
        cur = { ...cur, bio: patch.bio.trim().slice(0, 240), updatedAt: Date.now() };
        personaModified = true;
      }

      this.personas.set(sessionId, cur);
      this.friends.add(sessionId);

      if (alreadyFriend && !personaModified) {
        return { changed: false, result: { sessionId, persona: cur, alreadyFriend: true } };
      }
      return {
        changed: true,
        result: { sessionId, persona: cur, alreadyFriend },
        events: [
          {
            type: 'friend_added',
            sessionId,
            persona: cur,
            friends: [...this.friends],
          },
        ],
      };
    });
  }

  async removeFriend(sessionId) {
    if (!sessionId || typeof sessionId !== 'string') throw new Error('sessionId is required');
    return this.runMutation(() => {
      const existed = this.friends.delete(sessionId);
      const events = [];
      const affectedGroupIds = [];
      for (const group of this.groups.values()) {
        const idx = group.memberIds.indexOf(sessionId);
        if (idx !== -1) {
          group.memberIds.splice(idx, 1);
          this.cursors.get(group.id)?.delete(sessionId);
          const pName = this.personas.get(sessionId)?.name || sessionId.slice(0, 8);
          this.appendSystemNoticeInMemory(group, `${pName} 离开了群聊`);
          group.updatedAt = Date.now();
          affectedGroupIds.push(group.id);
          events.push({ type: 'group_updated', group: this.groupView(group) });
        }
      }
      if (!existed && affectedGroupIds.length === 0) {
        return { changed: false, result: { removed: false, affectedGroupIds: [] } };
      }
      events.push({
        type: 'friend_removed',
        sessionId,
        friends: [...this.friends],
      });
      return {
        changed: true,
        result: { removed: true, affectedGroupIds },
        events,
      };
    });
  }

  async ensurePersonas(sessionIds) {
    const ids = Array.isArray(sessionIds) ? sessionIds.filter((x) => typeof x === 'string' && x) : [];
    return this.runMutation(() => {
      let changed = false;
      const result = {};
      for (const sid of ids) {
        if (!this.personas.has(sid)) {
          const created = generatePersona(sid, this.existingNames());
          this.personas.set(sid, created);
          changed = true;
        }
        result[sid] = this.personas.get(sid);
      }
      return {
        changed,
        result,
        events: changed ? [{ type: 'personas_synced', personas: result }] : [],
      };
    });
  }

  async updatePersona(sessionId, patch = {}) {
    if (!sessionId || typeof sessionId !== 'string') throw new Error('sessionId is required');
    return this.runMutation(() => {
      let cur = this.ensurePersonaInMemory(sessionId);
      if (patch.randomize) {
        const fresh = generatePersona(sessionId, this.existingNames(sessionId), String(Date.now()));
        cur = {
          ...cur,
          avatarSeed: fresh.avatarSeed,
          avatarColor: fresh.avatarColor,
          avatarStyle: fresh.avatarStyle,
          ...(patch.randomizeName ? { name: fresh.name } : {}),
          updatedAt: Date.now(),
        };
      }
      if (typeof patch.name === 'string') {
        const trimmed = patch.name.trim().replace(/\s+/g, ' ').slice(0, 32);
        if (!trimmed) throw new Error('Persona name cannot be empty');
        if (isReservedHandle(trimmed)) {
          throw new Error(`Persona name "${trimmed}" is reserved for mentions`);
        }
        const norm = normalizeHandle(trimmed);
        for (const [otherSid, otherP] of this.personas.entries()) {
          if (otherSid !== sessionId && normalizeHandle(otherP.name) === norm) {
            throw new Error(`Persona name "${trimmed}" is already used by another agent`);
          }
        }
        cur = { ...cur, name: trimmed, updatedAt: Date.now() };
      }
      if (typeof patch.avatarColor === 'string' && patch.avatarColor.trim()) {
        cur = { ...cur, avatarColor: patch.avatarColor.trim(), updatedAt: Date.now() };
      }
      if (typeof patch.avatarStyle === 'string' && AVATAR_STYLES.includes(patch.avatarStyle)) {
        cur = { ...cur, avatarStyle: patch.avatarStyle, updatedAt: Date.now() };
      }
      if (typeof patch.avatarSeed === 'string' && patch.avatarSeed.trim()) {
        cur = { ...cur, avatarSeed: patch.avatarSeed.trim(), updatedAt: Date.now() };
      }
      if (typeof patch.bio === 'string') {
        cur = { ...cur, bio: patch.bio.trim().slice(0, 240), updatedAt: Date.now() };
      }

      this.personas.set(sessionId, cur);
      return {
        changed: true,
        result: cur,
        events: [{ type: 'persona_updated', persona: cur }],
      };
    });
  }

  isMemberOfAnyGroup(sessionId) {
    if (!sessionId || !this.loaded) return false;
    for (const g of this.groups.values()) {
      if (g.memberIds.includes(sessionId)) return true;
    }
    return false;
  }

  groupsForSession(sessionId) {
    const out = [];
    for (const g of this.groups.values()) {
      if (g.memberIds.includes(sessionId)) out.push(g);
    }
    return out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  getGroup(groupId) {
    return this.groups.get(groupId) || null;
  }

  getCursor(groupId, sessionId) {
    return this.cursors.get(groupId)?.get(sessionId) ?? 0;
  }

  async setCursor(groupId, sessionId, seq) {
    if (!Number.isInteger(seq) || seq < 0) return false;
    return this.runMutation(() => {
      const group = this.groups.get(groupId);
      if (!group || !group.memberIds.includes(sessionId)) {
        return { changed: false, result: false };
      }
      let map = this.cursors.get(groupId);
      if (!map) {
        map = new Map();
        this.cursors.set(groupId, map);
      }
      const prev = map.get(sessionId) ?? 0;
      if (seq <= prev) return { changed: false, result: false };
      map.set(sessionId, seq);
      return { changed: true, result: true, events: [] };
    });
  }

  async createGroup({ name, description = '', memberIds = [], wakeMode = 'hybrid', maxAutoChain = 8 }) {
    const cleanName = String(name || '').trim().slice(0, 48);
    if (!cleanName) throw new Error('Group name is required');
    const uniqueMembers = [
      ...new Set((Array.isArray(memberIds) ? memberIds : []).filter((x) => typeof x === 'string' && x)),
    ];

    return this.runMutation(() => {
      for (const sid of uniqueMembers) {
        this.ensurePersonaInMemory(sid);
        this.friends.add(sid);
      }
      const now = Date.now();
      const id = `grp-${randomUUID().slice(0, 12)}`;
      const colorIdx = this.groups.size % AVATAR_COLORS.length;
      const group = {
        id,
        name: cleanName,
        description: String(description || '').trim().slice(0, 240),
        avatarColor: AVATAR_COLORS[colorIdx],
        memberIds: uniqueMembers,
        nextSeq: 1,
        autoChainCount: 0,
        chainGeneration: 0,
        settings: {
          wakeMode: VALID_WAKE_MODES.has(wakeMode) ? wakeMode : 'hybrid',
          maxAutoChain: clampAutoChain(maxAutoChain),
        },
        messages: [],
        createdAt: now,
        updatedAt: now,
      };

      const memberNames = uniqueMembers.map((sid) => this.personas.get(sid)?.name || sid.slice(0, 8));
      const intro = memberNames.length > 0
        ? `群聊「${cleanName}」已创建，初始成员：${memberNames.join('、')}`
        : `群聊「${cleanName}」已创建`;
      const sysMsg = {
        id: `msg-${randomUUID().slice(0, 12)}`,
        seq: group.nextSeq++,
        groupId: id,
        senderType: 'system',
        senderName: 'System',
        content: intro,
        mentions: [],
        createdAt: now,
      };
      group.messages.push(sysMsg);

      const curMap = new Map();
      for (const sid of uniqueMembers) {
        curMap.set(sid, sysMsg.seq);
      }
      this.cursors.set(id, curMap);
      this.userReadSeq.set(id, sysMsg.seq);
      this.groups.set(id, group);
      return {
        changed: true,
        result: group,
        events: [{ type: 'group_updated', group: this.groupView(group) }],
      };
    });
  }

  async updateGroup(groupId, patch = {}) {
    return this.runMutation(() => {
      const group = this.groups.get(groupId);
      if (!group) throw new Error('Group not found');

      if (typeof patch.name === 'string') {
        const cleanName = patch.name.trim().slice(0, 48);
        if (!cleanName) throw new Error('Group name cannot be empty');
        group.name = cleanName;
      }
      if (typeof patch.description === 'string') {
        group.description = patch.description.trim().slice(0, 240);
      }
      if (typeof patch.avatarColor === 'string' && patch.avatarColor.trim()) {
        group.avatarColor = patch.avatarColor.trim();
      }
      if (patch.wakeMode && VALID_WAKE_MODES.has(patch.wakeMode)) {
        group.settings.wakeMode = patch.wakeMode;
      }
      if (patch.maxAutoChain !== undefined) {
        group.settings.maxAutoChain = clampAutoChain(patch.maxAutoChain);
      }
      group.updatedAt = Date.now();
      return {
        changed: true,
        result: group,
        events: [{ type: 'group_updated', group: this.groupView(group) }],
      };
    });
  }

  async deleteGroup(groupId) {
    return this.runMutation(() => {
      if (!this.groups.has(groupId)) return { changed: false, result: false };
      this.groups.delete(groupId);
      this.cursors.delete(groupId);
      this.userReadSeq.delete(groupId);
      return {
        changed: true,
        result: true,
        events: [{ type: 'group_deleted', groupId }],
      };
    });
  }

  appendSystemNoticeInMemory(group, content) {
    const msg = {
      id: `msg-${randomUUID().slice(0, 12)}`,
      seq: group.nextSeq++,
      groupId: group.id,
      senderType: 'system',
      senderName: 'System',
      content,
      mentions: [],
      createdAt: Date.now(),
    };
    group.messages.push(msg);
    if (group.messages.length > MAX_MESSAGES_PER_GROUP) {
      group.messages.splice(0, group.messages.length - MAX_MESSAGES_PER_GROUP);
    }
    return msg;
  }

  async modifyMembers(groupId, action, sessionIds) {
    const ids = [...new Set((Array.isArray(sessionIds) ? sessionIds : []).filter((x) => typeof x === 'string' && x))];
    return this.runMutation(() => {
      const group = this.groups.get(groupId);
      if (!group) throw new Error('Group not found');
      if (ids.length === 0) return { changed: false, result: { group, added: [], removed: [] } };

      const added = [];
      const removed = [];
      const curMap = this.cursors.get(groupId) || new Map();
      this.cursors.set(groupId, curMap);
      const latestSeq = group.messages.length > 0 ? group.messages[group.messages.length - 1].seq : 0;

      if (action === 'add') {
        for (const sid of ids) {
          if (!group.memberIds.includes(sid)) {
            this.ensurePersonaInMemory(sid);
            this.friends.add(sid);
            group.memberIds.push(sid);
            curMap.set(sid, latestSeq);
            added.push(sid);
          }
        }
        if (added.length > 0) {
          const names = added.map((sid) => this.personas.get(sid)?.name || sid.slice(0, 8));
          this.appendSystemNoticeInMemory(group, `${names.join('、')} 加入了群聊`);
        }
      } else if (action === 'remove') {
        for (const sid of ids) {
          const idx = group.memberIds.indexOf(sid);
          if (idx !== -1) {
            group.memberIds.splice(idx, 1);
            curMap.delete(sid);
            removed.push(sid);
          }
        }
        if (removed.length > 0) {
          const names = removed.map((sid) => this.personas.get(sid)?.name || sid.slice(0, 8));
          this.appendSystemNoticeInMemory(group, `${names.join('、')} 离开了群聊`);
        }
      } else {
        throw new Error('Invalid member action');
      }

      if (added.length === 0 && removed.length === 0) {
        return { changed: false, result: { group, added, removed } };
      }

      group.updatedAt = Date.now();
      return {
        changed: true,
        result: { group, added, removed },
        events: [{ type: 'group_updated', group: this.groupView(group) }],
      };
    });
  }

  async removeSessionEverywhere(sessionId) {
    return this.runMutation(() => {
      let changed = false;
      const events = [];
      for (const group of this.groups.values()) {
        const idx = group.memberIds.indexOf(sessionId);
        if (idx !== -1) {
          group.memberIds.splice(idx, 1);
          this.cursors.get(group.id)?.delete(sessionId);
          group.updatedAt = Date.now();
          changed = true;
          events.push({ type: 'group_updated', group: this.groupView(group) });
        }
      }
      if (this.friends.delete(sessionId)) {
        changed = true;
        events.push({ type: 'friend_removed', sessionId, friends: [...this.friends] });
      }
      if (this.personas.delete(sessionId)) {
        changed = true;
      }
      return { changed, result: changed, events };
    });
  }

  async appendSystemNotice(groupId, content) {
    return this.runMutation(() => {
      const group = this.groups.get(groupId);
      if (!group) return { changed: false, result: null };
      const msg = this.appendSystemNoticeInMemory(group, content);
      group.updatedAt = msg.createdAt;
      return {
        changed: true,
        result: msg,
        events: [{ type: 'message', groupId, message: msg }],
      };
    });
  }

  /**
   * H06 & M02: Append one user or agent message atomically.
   * - Does NOT advance sender's delivered cursor (H06), so pending unread
   *   messages from others are never skipped!
   * - Captures exact autoChainCount & chainGeneration at commit time (M02).
   */
  async appendMessage({ groupId, senderType, senderSessionId, senderName, content, mentions = [], replyToSeq }) {
    const cleanContent = String(content || '').trim();
    if (!cleanContent) throw new Error('Message content cannot be empty');

    return this.runMutation(() => {
      const group = this.groups.get(groupId);
      if (!group) throw new Error('Group not found');
      if (senderType === 'agent' && senderSessionId && !group.memberIds.includes(senderSessionId)) {
        throw new Error(`You are not a member of group ${groupId}`);
      }

      const now = Date.now();
      let replyTo;
      if (Number.isInteger(replyToSeq) && replyToSeq >= 1) {
        const target = group.messages.find((m) => m.seq === replyToSeq);
        if (target) {
          replyTo = {
            seq: target.seq,
            senderType: target.senderType,
            senderName: target.senderType === 'user' ? 'User' : target.senderName,
            snippet: target.content.replace(/\s+/g, ' ').slice(0, 80),
          };
        }
      }

      const message = {
        id: `msg-${randomUUID().slice(0, 12)}`,
        seq: group.nextSeq++,
        groupId,
        senderType,
        ...(senderSessionId ? { senderSessionId } : {}),
        senderName: senderName || (senderType === 'user' ? 'You' : 'Agent'),
        content: cleanContent,
        mentions: Array.isArray(mentions) ? mentions : [],
        ...(replyTo ? { replyTo } : {}),
        createdAt: now,
      };

      group.messages.push(message);
      if (group.messages.length > MAX_MESSAGES_PER_GROUP) {
        group.messages.splice(0, group.messages.length - MAX_MESSAGES_PER_GROUP);
      }
      group.updatedAt = now;

      if (senderType === 'user') {
        group.autoChainCount = 0;
        group.chainGeneration = (group.chainGeneration || 0) + 1;
        const prevRead = this.userReadSeq.get(groupId) ?? 0;
        if (message.seq > prevRead) {
          this.userReadSeq.set(groupId, message.seq);
        }
      } else if (senderType === 'agent') {
        group.autoChainCount = (group.autoChainCount || 0) + 1;
      }

      const committedChainCount = group.autoChainCount;
      const committedChainGen = group.chainGeneration || 0;
      const maxAutoChain = group.settings?.maxAutoChain ?? 8;
      const hitAutoLimit = senderType === 'agent' && committedChainCount >= maxAutoChain;

      const events = [
        {
          type: 'message',
          groupId,
          message,
          autoChainCount: committedChainCount,
          userReadSeq: this.userReadSeq.get(groupId) ?? 0,
        },
      ];

      if (hitAutoLimit) {
        const noticeMsg = this.appendSystemNoticeInMemory(
          group,
          `本轮智能体连续发言已达上限（${maxAutoChain} 条），为避免循环对话已暂停自动唤醒；你发言后将恢复。`
        );
        group.updatedAt = noticeMsg.createdAt;
        events.push({ type: 'message', groupId, message: noticeMsg });
      }

      return {
        changed: true,
        result: {
          message,
          groupSnapshot: {
            id: group.id,
            name: group.name,
            memberIds: [...group.memberIds],
            settings: { ...group.settings },
            autoChainCount: committedChainCount,
            chainGeneration: committedChainGen,
            hitAutoLimit,
          },
        },
        events,
      };
    });
  }

  async markUserRead(groupId, seq) {
    return this.runMutation(() => {
      const group = this.groups.get(groupId);
      if (!group) return { changed: false, result: 0 };
      const latest = group.messages.length > 0 ? group.messages[group.messages.length - 1].seq : 0;
      const target = Number.isInteger(seq) && seq > 0 ? Math.min(seq, latest) : latest;
      const prev = this.userReadSeq.get(groupId) ?? 0;
      if (target <= prev) return { changed: false, result: prev };
      this.userReadSeq.set(groupId, target);
      return {
        changed: true,
        result: target,
        events: [{ type: 'read_updated', groupId, seq: target }],
      };
    });
  }

  async updatePreferences(patch = {}) {
    return this.runMutation(() => {
      if (typeof patch.hideGroupTurnsInDm !== 'boolean') {
        return { changed: false, result: { ...this.preferences } };
      }
      if (this.preferences.hideGroupTurnsInDm === patch.hideGroupTurnsInDm) {
        return { changed: false, result: { ...this.preferences } };
      }
      this.preferences.hideGroupTurnsInDm = patch.hideGroupTurnsInDm;
      return {
        changed: true,
        result: { ...this.preferences },
        events: [{ type: 'preferences_updated', preferences: { ...this.preferences } }],
      };
    });
  }

  unreadMessagesForAgent(groupId, sessionId) {
    const group = this.groups.get(groupId);
    if (!group) return [];
    const cursor = this.getCursor(groupId, sessionId);
    return group.messages.filter(
      (m) => m && m.seq > cursor && m.senderType !== 'system' && m.senderSessionId !== sessionId
    );
  }

  groupView(g) {
    const readSeq = this.userReadSeq.get(g.id) ?? 0;
    let unreadCount = 0;
    for (let i = g.messages.length - 1; i >= 0; i--) {
      const m = g.messages[i];
      if (!m || m.seq <= readSeq) break;
      if (m.senderType !== 'user' && m.senderType !== 'system') unreadCount += 1;
    }
    return {
      ...g,
      unreadCount,
      userReadSeq: readSeq,
    };
  }

  snapshot(activeActivity = {}) {
    const groupsOut = {};
    for (const [gid, g] of this.groups.entries()) {
      groupsOut[gid] = this.groupView(g);
    }
    return {
      revision: this.revision,
      friends: [...this.friends],
      personas: Object.fromEntries(this.personas.entries()),
      groups: groupsOut,
      preferences: { ...this.preferences },
      activity: activeActivity,
    };
  }
}
