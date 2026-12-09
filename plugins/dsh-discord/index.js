import { randomUUID } from 'node:crypto';
import { resolveMentions } from './persona.js';
import { DEFAULT_STORE_PATH, DiscordStore } from './store.js';

export const name = 'dsh-discord';

const API_PREFIX = '/api/local/dsh-discord';
const MAX_BODY_BYTES = 256 * 1024;
const COALESCE_MS = 400;
const MAX_BATCH_MESSAGES = 25;
const MAX_SSE_QUEUE = 128;

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) throw new Error('PAYLOAD_TOO_LARGE');
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function formatClock(ts) {
  try {
    const d = new Date(ts);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  } catch {
    return '--:--';
  }
}

function createDiscordUserMessage(text, meta) {
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    content: Object.freeze([Object.freeze({ type: 'text', text })]),
    source: Object.freeze({
      kind: 'dsh-discord',
      form: 'relay',
      deliveryId: randomUUID(),
      ...meta,
    }),
  });
}

function formatMessageLines(messages, totalUnread) {
  const omitted = Math.max(0, totalUnread - messages.length);
  const lines = [];
  if (omitted > 0) {
    lines.push(`(${omitted} earlier unread message(s) omitted; call discord_read_group to inspect older history.)`);
  }
  for (const m of messages) {
    const who = m.senderType === 'user' ? 'User (human)' : `@${m.senderName}`;
    let replyNote = '';
    if (m.replyTo) {
      const isHumanReplyTarget =
        m.replyTo.senderType === 'user' ||
        m.replyTo.senderName === 'You' ||
        m.replyTo.senderName === 'User';
      const replyTargetLabel = isHumanReplyTarget ? 'User (human)' : `@${m.replyTo.senderName}`;
      replyNote = ` [replying to #${m.replyTo.seq} ${replyTargetLabel}]`;
    }
    lines.push(`[#${m.seq}] [${formatClock(m.createdAt)}] ${who}${replyNote}: ${m.content}`);
  }
  return lines.join('\n');
}

/**
 * M07: Bounded SSE client wrapper with backpressure & slow-client eviction.
 */
class BoundedSseClient {
  constructor(res, onClose) {
    this.res = res;
    this.onClose = onClose;
    this.queue = [];
    this.draining = false;
    this.closed = false;

    this.onDrain = () => {
      this.draining = false;
      this.flush();
    };
    this.res.on('drain', this.onDrain);
  }

  enqueue(frame) {
    if (this.closed) return false;
    if (!this.draining && this.queue.length === 0) {
      try {
        const ok = this.res.write(frame);
        if (!ok) this.draining = true;
        return true;
      } catch {
        this.close();
        return false;
      }
    }
    if (this.queue.length >= MAX_SSE_QUEUE) {
      // Slow consumer exceeded bounded queue; evict to prevent memory growth
      this.close();
      return false;
    }
    this.queue.push(frame);
    return true;
  }

  flush() {
    while (!this.closed && !this.draining && this.queue.length > 0) {
      const next = this.queue.shift();
      try {
        const ok = this.res.write(next);
        if (!ok) {
          this.draining = true;
          break;
        }
      } catch {
        this.close();
        return;
      }
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.queue.length = 0;
    try { this.res.off?.('drain', this.onDrain); } catch {}
    try { this.res.end(); } catch {}
    try { this.onClose?.(this); } catch {}
  }
}

function isCurrentOpenTurnPureDiscord(agent) {
  try {
    const events = agent?.session?.snapshotEvents?.();
    if (!Array.isArray(events) || events.length === 0) return false;
    let openStartIdx = -1;
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i];
      if (!ev) continue;
      if (ev.type === 'turn/end') return false;
      if (ev.type === 'turn/start') {
        openStartIdx = i;
        break;
      }
    }
    if (openStartIdx === -1) return false;
    let hasDiscordEvent = false;
    let hasHumanUser = false;
    for (let i = openStartIdx + 1; i < events.length; i++) {
      const ev = events[i];
      if (!ev || ev.type !== 'user/message') continue;
      const kind = ev.data?.source?.kind;
      if (kind === 'dsh-discord') hasDiscordEvent = true;
      else if (kind === 'user') hasHumanUser = true;
    }
    return hasDiscordEvent && !hasHumanUser;
  } catch {
    return false;
  }
}

export function apply(ctx, _config, options = {}) {
  const storePath = typeof options?.storePath === 'string' ? options.storePath : DEFAULT_STORE_PATH;
  const coalesceMs = typeof options?.coalesceMs === 'number' ? options.coalesceMs : COALESCE_MS;
  const store = new DiscordStore(storePath);

  let disposed = false;
  const backgroundTasks = new Set();

  /** @type {Set<BoundedSseClient>} */
  const sseClients = new Set();

  /** @type {Map<string, Set<string>>} groupId -> Set<sessionId> currently handling a group wake */
  const activeGroupAgents = new Map();

  /**
   * H05, M01, M02: Unified per-(groupId, sessionId) delivery coordinator.
   * Key: `${groupId}:${sessionId}`
   * Value: {
   *   groupId, sessionId,
   *   mode: 'wake' | 'sync',
   *   mentioned: boolean,
   *   reason: string,
   *   fromHuman: boolean,
   *   chainGeneration: number,
   *   timer: any,
   *   inFlight: boolean,
   *   requeue: null | { mode, mentioned, reason, fromHuman, chainGeneration }
   * }
   */
  const deliveries = new Map();

  // H08: Track every background promise and guarantee rejection containment
  function trackBackground(promise, label) {
    const wrapped = Promise.resolve(promise)
      .catch((err) => {
        console.warn(`[dsh-discord] background task "${label}" failed:`, err?.message || err);
      })
      .finally(() => {
        backgroundTasks.delete(wrapped);
      });
    backgroundTasks.add(wrapped);
    return wrapped;
  }

  function activitySnapshot() {
    const out = {};
    for (const [gid, set] of activeGroupAgents.entries()) {
      if (set.size > 0) out[gid] = [...set];
    }
    return out;
  }

  function broadcastSse(eventType, data) {
    if (sseClients.size === 0) return;
    const frame = `event: ${eventType}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of [...sseClients]) {
      if (!client.enqueue(frame)) {
        sseClients.delete(client);
      }
    }
  }

  function setGroupAgentActive(groupId, sessionId, active) {
    let set = activeGroupAgents.get(groupId);
    if (active) {
      if (!set) {
        set = new Set();
        activeGroupAgents.set(groupId, set);
      }
      if (!set.has(sessionId)) {
        set.add(sessionId);
        broadcastSse('activity', { activity: activitySnapshot(), revision: store.revision });
      }
    } else if (set && set.delete(sessionId)) {
      if (set.size === 0) activeGroupAgents.delete(groupId);
      broadcastSse('activity', { activity: activitySnapshot(), revision: store.revision });
    }
  }

  function clearAgentActivityEverywhere(sessionId) {
    let changed = false;
    for (const [gid, set] of [...activeGroupAgents.entries()]) {
      if (set.delete(sessionId)) {
        changed = true;
        if (set.size === 0) activeGroupAgents.delete(gid);
      }
    }
    if (changed) {
      broadcastSse('activity', { activity: activitySnapshot(), revision: store.revision });
    }
  }

  function cancelDelivery(groupId, sessionId) {
    const key = `${groupId}:${sessionId}`;
    const entry = deliveries.get(key);
    if (!entry) return;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    entry.requeue = null;
    if (!entry.inFlight) {
      deliveries.delete(key);
    }
  }

  function cancelPendingAutoWakesForGroup(groupId, chainGeneration) {
    for (const [key, entry] of [...deliveries.entries()]) {
      if (entry.groupId !== groupId) continue;
      if (entry.mode === 'wake' && !entry.fromHuman && entry.chainGeneration === chainGeneration) {
        if (entry.timer) {
          clearTimeout(entry.timer);
          entry.timer = null;
        }
        if (entry.requeue && !entry.requeue.fromHuman && entry.requeue.chainGeneration === chainGeneration) {
          entry.requeue = null;
        }
        if (!entry.inFlight) {
          deliveries.delete(key);
        }
      }
    }
  }

  function cancelAllDeliveriesForGroup(groupId) {
    for (const [key, entry] of [...deliveries.entries()]) {
      if (entry.groupId !== groupId) continue;
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      entry.requeue = null;
      if (!entry.inFlight) deliveries.delete(key);
    }
  }

  function getSessionTitle(sessionId) {
    try {
      const sessions = ctx.get('sessions');
      const live = sessions?.get?.(sessionId);
      const titleSvc = ctx.get('sessionTitle');
      if (live && titleSvc && typeof titleSvc.of === 'function') {
        const t = titleSvc.of(live);
        if (typeof t === 'string' && t) return t;
      }
    } catch {}
    return '';
  }

  function formatMemberRoster(group, selfSessionId) {
    return group.memberIds
      .map((sid) => {
        const p = store.getPersona(sid);
        const title = getSessionTitle(sid);
        const selfTag = sid === selfSessionId ? ' (you)' : '';
        const bioTag = p?.bio ? ` — ${p.bio}` : '';
        const titleTag = title ? ` [session: ${title}]` : '';
        return `- @${p?.name || sid.slice(0, 8)}${selfTag}${titleTag}${bioTag}`;
      })
      .join('\n');
  }

  async function resolveOrResumeAgent(sessionId) {
    const live = ctx.get('agents')?.get?.(sessionId);
    if (live) return live;
    const sc = ctx.get('sessionController');
    if (sc && typeof sc.resolveAgent === 'function') {
      const res = await sc.resolveAgent(sessionId);
      if (res && 'agent' in res && res.agent) return res.agent;
      throw new Error(res?.error?.message || `Unable to resume session ${sessionId}`);
    }
    throw new Error('sessionController unavailable');
  }

  async function flushSessionDurably(agent) {
    const sessions = ctx.get('sessions');
    if (!sessions || typeof sessions.flush !== 'function') return;
    const ok = await sessions.flush(agent.session);
    if (ok === false) {
      throw new Error('Session persistence did not acknowledge group delivery');
    }
  }

  function mergeDeliveryIntent(a, b) {
    const mode = a.mode === 'wake' || b.mode === 'wake' ? 'wake' : 'sync';
    const mentioned = Boolean(a.mentioned || b.mentioned);
    const fromHuman = Boolean(a.fromHuman || b.fromHuman);
    const chainGeneration = Math.max(a.chainGeneration || 0, b.chainGeneration || 0);
    const reason = mentioned ? 'mentioned' : fromHuman ? 'user_broadcast' : a.reason || b.reason;
    return { mode, mentioned, reason, fromHuman, chainGeneration };
  }

  /**
   * H04, H05, H08, M01, M02: Unified per-(groupId, sessionId) delivery worker.
   * - Never lets passive sync preempt a pending/in-flight wake.
   * - Re-validates !disposed, group/member existence, chain limits, unread set,
   *   and live agent identity after every await.
   * - Commits cursor ONLY AFTER followup/inject AND sessions.flush succeed!
   */
  async function executeDelivery(entry) {
    if (disposed) return;
    const { groupId, sessionId } = entry;
    const intent = {
      mode: entry.mode,
      mentioned: entry.mentioned,
      reason: entry.reason,
      fromHuman: entry.fromHuman,
      chainGeneration: entry.chainGeneration,
    };

    entry.inFlight = true;
    try {
      await store.load();
      if (disposed) return;

      const group = store.getGroup(groupId);
      if (!group || !group.memberIds.includes(sessionId)) return;

      // M02: Re-check auto-chain budget right before waking an agent-triggered delivery
      if (intent.mode === 'wake' && !intent.fromHuman) {
        const maxAutoChain = group.settings?.maxAutoChain ?? 8;
        if (
          (group.chainGeneration || 0) === intent.chainGeneration &&
          (group.autoChainCount || 0) >= maxAutoChain
        ) {
          // Downgrade to passive sync if live, do not wake past auto-chain limit
          intent.mode = 'sync';
        }
      }

      const initialUnread = store.unreadMessagesForAgent(groupId, sessionId);
      if (initialUnread.length === 0) return;

      let agent;
      if (intent.mode === 'wake') {
        try {
          agent = await resolveOrResumeAgent(sessionId);
        } catch (err) {
          console.warn(
            `[dsh-discord] failed to resume agent ${sessionId} for group ${groupId}:`,
            err?.message || err
          );
          return;
        }
      } else {
        agent = ctx.get('agents')?.get?.(sessionId);
        if (!agent || typeof agent.inject !== 'function') return;
      }

      // M01: Re-validate EVERY invariant after async resolveOrResumeAgent
      if (disposed) return;
      const freshGroup = store.getGroup(groupId);
      if (!freshGroup || !freshGroup.memberIds.includes(sessionId)) return;
      const currentLive = ctx.get('agents')?.get?.(sessionId);
      if (currentLive !== agent) return;

      if (intent.mode === 'wake' && !intent.fromHuman) {
        const maxAutoChain = freshGroup.settings?.maxAutoChain ?? 8;
        if (
          (freshGroup.chainGeneration || 0) === intent.chainGeneration &&
          (freshGroup.autoChainCount || 0) >= maxAutoChain
        ) {
          intent.mode = 'sync';
        }
      }

      const unread = store.unreadMessagesForAgent(groupId, sessionId);
      if (unread.length === 0) return;

      const selfPersona = store.getPersona(sessionId) || { name: sessionId.slice(0, 8) };
      const slice = unread.slice(-MAX_BATCH_MESSAGES);
      const latestSeq = unread[unread.length - 1].seq;

      if (intent.mode === 'wake') {
        const eventText = [
          `<dsh-discord-group-event group_id="${freshGroup.id}" group_name="${freshGroup.name.replace(/"/g, '&quot;')}" your_name="@${selfPersona.name}" mentioned="${intent.mentioned ? 'true' : 'false'}" trigger="${intent.reason}">`,
          `You received ${unread.length} new message(s) in Discord group #${freshGroup.name} (${freshGroup.id}).`,
          `Your persona in Discord is @${selfPersona.name}.`,
          `Members in #${freshGroup.name}:`,
          formatMemberRoster(freshGroup, sessionId),
          ``,
          `New messages:`,
          formatMessageLines(slice, unread.length),
          ``,
          `Channel rules:`,
          `- This is a Discord group channel, separate from your 1-on-1 DM with the user.`,
          `- Plain assistant text is NOT posted to the group. To speak in #${freshGroup.name}, call discord_send_message(group_id="${freshGroup.id}", content=..., mentions=[...]).`,
          intent.mentioned
            ? `- You were @mentioned in this batch; please respond via discord_send_message (you may use your workspace tools first if needed), or call discord_stay_silent if no reply is appropriate.`
            : `- Reply via discord_send_message ONLY if the message is relevant to your workspace/role or you have useful input. If you are idle/solely woken for this event and need not reply, call discord_stay_silent(group_id="${freshGroup.id}"); if you are mid-task on other work, simply continue your work.`,
          `</dsh-discord-group-event>`,
        ].join('\n');

        const msg = createDiscordUserMessage(eventText, {
          channel: 'group',
          mode: 'wake',
          groupId: freshGroup.id,
          groupName: freshGroup.name,
          mentioned: intent.mentioned,
        });

        // H04 + Real-time steering: steer() wakes idle agents AND injects into next-step of running agents!
        if (typeof agent.steer === 'function') {
          agent.steer(msg);
        } else {
          agent.followup(msg);
        }
        await flushSessionDurably(agent);
        if (!disposed) {
          await store.setCursor(freshGroup.id, sessionId, latestSeq);
          setGroupAgentActive(freshGroup.id, sessionId, true);
          if (typeof agent.whenIdle === 'function') {
            trackBackground(
              Promise.resolve(agent.whenIdle()).finally(() => {
                setGroupAgentActive(freshGroup.id, sessionId, false);
              }),
              `whenIdle:${freshGroup.id}:${sessionId}`
            );
          }
        }
      } else {
        // Passive sync (live agent only, no wake)
        if (typeof agent.inject !== 'function') return;
        const syncText = [
          `<dsh-discord-group-sync group_id="${freshGroup.id}" group_name="${freshGroup.name.replace(/"/g, '&quot;')}" your_name="@${selfPersona.name}">`,
          `Background update from Discord group #${freshGroup.name} (${freshGroup.id}) — no reply required; do NOT call discord_stay_silent for this background sync, simply continue your current work:`,
          formatMessageLines(slice, unread.length),
          `</dsh-discord-group-sync>`,
        ].join('\n');

        const msg = createDiscordUserMessage(syncText, {
          channel: 'group',
          mode: 'sync',
          groupId: freshGroup.id,
          groupName: freshGroup.name,
        });

        // H04: Inject + durably flush BEFORE committing cursor!
        agent.inject(msg);
        await flushSessionDurably(agent);
        if (!disposed) {
          await store.setCursor(freshGroup.id, sessionId, latestSeq);
        }
      }
    } catch (err) {
      // H08 & H04: Contain error; cursor stays unadvanced so next event retries cleanly
      console.warn(
        `[dsh-discord] delivery (${intent.mode}) failed for ${groupId}/${sessionId}:`,
        err?.message || err
      );
      setGroupAgentActive(groupId, sessionId, false);
    } finally {
      entry.inFlight = false;
      const key = `${groupId}:${sessionId}`;
      if (!disposed && entry.requeue) {
        const nextIntent = entry.requeue;
        entry.requeue = null;
        entry.mode = nextIntent.mode;
        entry.mentioned = nextIntent.mentioned;
        entry.reason = nextIntent.reason;
        entry.fromHuman = nextIntent.fromHuman;
        entry.chainGeneration = nextIntent.chainGeneration;
        scheduleEntryTimer(entry);
      } else if (!entry.timer) {
        if (deliveries.get(key) === entry) deliveries.delete(key);
      }
    }
  }

  function scheduleEntryTimer(entry) {
    if (disposed || entry.timer) return;
    const delay = entry.mode === 'wake' ? coalesceMs : 50;
    entry.timer = setTimeout(() => {
      entry.timer = null;
      if (disposed) {
        deliveries.delete(`${entry.groupId}:${entry.sessionId}`);
        return;
      }
      trackBackground(executeDelivery(entry), `deliver:${entry.groupId}:${entry.sessionId}`);
    }, delay);
  }

  function enqueueDelivery(groupId, sessionId, intent) {
    if (disposed) return;
    const key = `${groupId}:${sessionId}`;
    const existing = deliveries.get(key);
    if (existing) {
      if (existing.inFlight) {
        existing.requeue = existing.requeue
          ? mergeDeliveryIntent(existing.requeue, intent)
          : { ...intent };
        return;
      }
      // H05: Merge into pending entry; wake ALWAYS wins over sync!
      const merged = mergeDeliveryIntent(existing, intent);
      const upgradedToWake = existing.mode !== 'wake' && merged.mode === 'wake';
      existing.mode = merged.mode;
      existing.mentioned = merged.mentioned;
      existing.reason = merged.reason;
      existing.fromHuman = merged.fromHuman;
      existing.chainGeneration = merged.chainGeneration;
      if (upgradedToWake && existing.timer) {
        clearTimeout(existing.timer);
        existing.timer = null;
      }
      scheduleEntryTimer(existing);
      return;
    }

    const entry = {
      groupId,
      sessionId,
      mode: intent.mode,
      mentioned: Boolean(intent.mentioned),
      reason: intent.reason || 'group_message',
      fromHuman: Boolean(intent.fromHuman),
      chainGeneration: intent.chainGeneration || 0,
      timer: null,
      inFlight: false,
      requeue: null,
    };
    deliveries.set(key, entry);
    scheduleEntryTimer(entry);
  }

  function dispatchGroupMessage(groupSnapshot, message) {
    const wakeMode = groupSnapshot.settings?.wakeMode || 'hybrid';
    const hitAutoLimit = Boolean(groupSnapshot.hitAutoLimit);
    const chainGeneration = groupSnapshot.chainGeneration || 0;
    const fromHuman = message.senderType === 'user';
    const mentionsAll = message.mentions.some((m) => m.type === 'all');
    const mentionedAgentIds = new Set(
      message.mentions.filter((m) => m.type === 'agent' && m.sessionId).map((m) => m.sessionId)
    );

    if (hitAutoLimit) {
      // M02: Cancel any older queued auto-chain wake timers for this generation
      cancelPendingAutoWakesForGroup(groupSnapshot.id, chainGeneration);
    }

    const wokenNames = [];
    const syncedNames = [];

    for (const targetId of groupSnapshot.memberIds) {
      if (targetId === message.senderSessionId) continue;
      const persona = store.getPersona(targetId);
      const isMentioned = mentionsAll || mentionedAgentIds.has(targetId);

      let shouldWake = false;
      let reason = 'group_message';

      if (!hitAutoLimit) {
        if (wakeMode === 'mention_only') {
          shouldWake = isMentioned;
          reason = 'mentioned';
        } else if (wakeMode === 'all') {
          shouldWake = true;
          reason = isMentioned ? 'mentioned' : 'all_mode';
        } else {
          if (isMentioned) {
            shouldWake = true;
            reason = 'mentioned';
          } else if (fromHuman) {
            shouldWake = true;
            reason = 'user_broadcast';
          }
        }
      }

      if (shouldWake) {
        wokenNames.push(persona?.name || targetId.slice(0, 8));
        enqueueDelivery(groupSnapshot.id, targetId, {
          mode: 'wake',
          mentioned: isMentioned,
          reason,
          fromHuman,
          chainGeneration,
        });
      } else {
        syncedNames.push(persona?.name || targetId.slice(0, 8));
        // H05: Enqueue via unified coordinator so passive sync NEVER preempts a pending wake
        enqueueDelivery(groupSnapshot.id, targetId, {
          mode: 'sync',
          mentioned: false,
          reason: 'passive_sync',
          fromHuman,
          chainGeneration,
        });
      }
    }

    return { wokenNames, syncedNames, hitAutoLimit };
  }

  // =========================================================================
  // Agent Tools (ONLY activated when the calling agent is in >= 1 group)
  // Uses AgentToolRegistry-compatible ToolSource via ctx.tools.include()
  // =========================================================================

  const DISCORD_TOOL_NAMES = Object.freeze([
    'discord_list_groups',
    'discord_read_group',
    'discord_send_message',
    'discord_stay_silent',
  ]);

  class DiscordAgentToolRegistry {
    constructor(definitions) {
      this._definitions = Object.freeze([...definitions]);
      this._byName = new Map(this._definitions.map((d) => [d.name, d]));
      this._added = new WeakMap();
    }

    get(toolName, scope) {
      if (scope !== undefined && this._added.get(scope)?.has(toolName) !== true) {
        return undefined;
      }
      return this._byName.get(toolName);
    }

    getAll(scope) {
      if (scope === undefined) return this._definitions;
      const names = this._added.get(scope);
      return names === undefined ? [] : this._definitions.filter((t) => names.has(t.name));
    }

    set(agent, names) {
      if (!agent || typeof agent !== 'object') return;
      for (const toolName of names) {
        if (!this._byName.has(toolName)) {
          throw new Error(`cannot add unregistered tool "${toolName}" to an Agent`);
        }
      }
      this._added.set(agent, new Set(names));
    }
  }

  /** @type {DiscordAgentToolRegistry | null} */
  let activeToolRegistry = null;

  function syncAgentTools(agent) {
    if (!activeToolRegistry || !agent || typeof agent !== 'object' || !agent.id) return;
    const sid = String(agent.id);
    const inGroup = store.isMemberOfAnyGroup(sid);
    activeToolRegistry.set(agent, inGroup ? DISCORD_TOOL_NAMES : []);
  }

  function syncAllAgentTools() {
    if (!activeToolRegistry) return;
    const agents = ctx.get('agents');
    const list = typeof agents?.list === 'function' ? agents.list() : [];
    for (const agent of list) {
      syncAgentTools(agent);
    }
  }

  // Relay durable store changes to all connected SSE clients and sync per-agent tool visibility
  const unsubStore = store.subscribe((ev) => {
    syncAllAgentTools();
    broadcastSse(ev.type, ev);
  });

  const offAgentCreated = ctx.on?.('agent/created', ({ agent }) => {
    if (!agent?.id || disposed) return;
    syncAgentTools(agent);
    const sid = String(agent.id);
    trackBackground(
      (async () => {
        await store.load();
        if (disposed) return;
        syncAgentTools(agent);
        const myGroups = store.groupsForSession(sid);
        for (const g of myGroups) {
          const unread = store.unreadMessagesForAgent(g.id, sid);
          if (unread.length === 0) continue;
          enqueueDelivery(g.id, sid, {
            mode: 'sync',
            mentioned: false,
            reason: 'agent_created_sync',
            fromHuman: false,
            chainGeneration: g.chainGeneration || 0,
          });
        }
      })(),
      `agent-created:${sid}`
    );
  });

  const offPresetSelected = ctx.on?.('agent-preset/selected', (payload) => {
    const agent = payload?.agent;
    if (!agent?.id || disposed) return;
    syncAgentTools(agent);
  });

  const offAgentStatus = ctx.on?.('agent/status', ({ agent, status }) => {
    if (!agent?.id) return;
    if (status === 'idle') {
      clearAgentActivityEverywhere(String(agent.id));
    }
  });

  const offAgentDisposed = ctx.on?.('agent/disposed', ({ agent }) => {
    if (!agent?.id) return;
    clearAgentActivityEverywhere(String(agent.id));
  });

  const offSessionRemoved = ctx.on?.('api-session/removed', (removedId) => {
    if (typeof removedId !== 'string' || !removedId || disposed) return;
    clearAgentActivityEverywhere(removedId);
    for (const [key, entry] of [...deliveries.entries()]) {
      if (entry.sessionId === removedId) {
        cancelDelivery(entry.groupId, removedId);
      }
    }
    trackBackground(store.removeSessionEverywhere(removedId), `remove-session:${removedId}`);
  });

  ctx.effect(() => {
    trackBackground(store.load(), 'initial-load');
    return () => {
      disposed = true;
      unsubStore();
      try { offAgentCreated?.(); } catch {}
      try { offPresetSelected?.(); } catch {}
      try { offAgentStatus?.(); } catch {}
      try { offAgentDisposed?.(); } catch {}
      try { offSessionRemoved?.(); } catch {}
      for (const entry of deliveries.values()) {
        if (entry.timer) clearTimeout(entry.timer);
        entry.timer = null;
        entry.requeue = null;
      }
      deliveries.clear();
      for (const client of [...sseClients]) {
        client.close();
      }
      sseClients.clear();
      // M03: Best-effort drain of any in-flight store write
      void store.flushPendingWrites().catch(() => {});
    };
  }, 'dsh-discord: lifecycle');

  // =========================================================================
  // System Prompt Section (ONLY injected for agents in >= 1 Discord group)
  // =========================================================================

  ctx.inject(['systemPrompt'], (injected) => {
    const systemPrompt = injected.get('systemPrompt');
    if (!systemPrompt || typeof systemPrompt.section !== 'function') return;
    const order = typeof systemPrompt.getSectionOrder === 'function'
      ? systemPrompt.getSectionOrder('PLAN_POLICY') + 5
      : 55;

    return systemPrompt.section({
      name: 'dsh-discord:group-channel',
      order,
      text: (context) => {
        const sid = String(context?.agent?.session?.header?.id ?? context?.agent?.id ?? '');
        if (!sid || !store.isMemberOfAnyGroup(sid)) return '';
        const persona = store.getPersona(sid);
        const groups = store.groupsForSession(sid);
        const groupList = groups
          .map((g) => {
            const members = g.memberIds
              .map((mid) => `@${store.getPersona(mid)?.name || mid.slice(0, 8)}`)
              .join(', ');
            return `- #${g.name} (id: ${g.id}; members: ${members})`;
          })
          .join('\n');

        return [
          '<discord_group_channel>',
          `You participate in DSH Discord group chats as @${persona?.name || 'Agent'}.`,
          'Your active groups:',
          groupList,
          'Rules:',
          '- Your 1-on-1 DM with the user and Discord group chats are separate channels.',
          '- Plain assistant text goes ONLY to the 1-on-1 DM, NEVER to a group.',
          '- To post in a group, call `discord_send_message`. Use `@Name` in content or `mentions` to ping teammates or `@User`.',
          '- When woken by `<dsh-discord-group-event>`, reply via `discord_send_message` only if relevant or mentioned; otherwise call `discord_stay_silent` immediately.',
          '</discord_group_channel>',
        ].join('\n');
      },
    });
  });

  // =========================================================================
  // Agent Tools (ONLY activated when the calling agent is in >= 1 group)
  // =========================================================================

  ctx.inject(['tools'], (injected) => {
    const tools = injected.get('tools');
    if (!tools || typeof tools.include !== 'function') return;

    const jsonRender = (_args, value) => [
      { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) },
    ];

    const definitions = [
      {
        name: 'discord_list_groups',
        description: 'List the Discord groups you belong to, including group IDs, member persona names, your own persona name, and unread counts.',
        parameters: {
          type: 'object',
          properties: {},
          additionalProperties: false,
        },
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: jsonRender,
        },
        isConcurrencySafe: () => true,
        async execute(_args, exec) {
          await store.load();
          const sid = String(exec.agent?.id ?? '');
          const self = store.getPersona(sid);
          const groups = store.groupsForSession(sid).map((g) => ({
            group_id: g.id,
            name: g.name,
            description: g.description,
            wake_mode: g.settings?.wakeMode || 'hybrid',
            unread_count: store.unreadMessagesForAgent(g.id, sid).length,
            members: g.memberIds.map((mid) => {
              const p = store.getPersona(mid);
              const pName = p?.name || mid.slice(0, 8);
              return {
                name: pName,
                handle: `@${pName}`,
                is_self: mid === sid,
                ...(p?.bio ? { bio: p.bio } : {}),
              };
            }),
          }));
          return {
            your_name: self?.name || 'Agent',
            your_handle: `@${self?.name || 'Agent'}`,
            groups,
          };
        },
      },
      {
        name: 'discord_read_group',
        description: 'Read recent messages and member roster of a Discord group you belong to.',
        parameters: {
          type: 'object',
          properties: {
            group_id: {
              type: 'string',
              description: 'Target group ID (from discord_list_groups or a group event).',
            },
            limit: {
              type: 'integer',
              description: 'Maximum messages to return (1–50, default 20).',
            },
            before_seq: {
              type: 'integer',
              description: 'Optional sequence number; return messages strictly older than this seq.',
            },
          },
          required: ['group_id'],
          additionalProperties: false,
        },
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: jsonRender,
        },
        isConcurrencySafe: () => true,
        async execute(args, exec) {
          await store.load();
          const sid = String(exec.agent?.id ?? '');
          const groupId = String(args?.group_id || '').trim();
          const group = store.getGroup(groupId);
          if (!group) return { ok: false, error: `Group not found: ${groupId}` };
          if (!group.memberIds.includes(sid)) {
            return { ok: false, error: `You are not a member of group ${groupId}` };
          }
          const limit = Math.max(1, Math.min(50, Number(args?.limit) || 20));
          const beforeSeq = typeof args?.before_seq === 'number' ? args.before_seq : Infinity;
          const filtered = group.messages.filter((m) => m.seq < beforeSeq);
          const slice = filtered.slice(-limit);
          const latestSeq = group.messages.length > 0 ? group.messages[group.messages.length - 1].seq : 0;
          if (!Number.isFinite(beforeSeq) && latestSeq > 0) {
            await store.setCursor(group.id, sid, latestSeq);
          }
          return {
            ok: true,
            group_id: group.id,
            name: group.name,
            description: group.description,
            has_more: filtered.length > slice.length,
            members: group.memberIds.map((mid) => {
              const p = store.getPersona(mid);
              const pName = p?.name || mid.slice(0, 8);
              return { name: pName, handle: `@${pName}`, is_self: mid === sid };
            }),
            messages: slice.map((m) => ({
              seq: m.seq,
              time: formatClock(m.createdAt),
              sender_type: m.senderType,
              sender: m.senderType === 'user' ? 'User' : m.senderName,
              content: m.content,
              ...(m.mentions?.length ? { mentions: m.mentions.map((x) => x.name) } : {}),
              ...(m.replyTo ? { reply_to_seq: m.replyTo.seq } : {}),
            })),
          };
        },
      },
      {
        name: 'discord_send_message',
        description: 'Post a message to a Discord group chat. Plain assistant text does not appear in groups; always use this tool to speak in a group.',
        parameters: {
          type: 'object',
          properties: {
            group_id: {
              type: 'string',
              description: 'Target group ID.',
            },
            content: {
              type: 'string',
              description: 'Message body to post in the group. You can include @Name inline to mention members.',
            },
            mentions: {
              type: 'array',
              items: { type: 'string' },
              description: 'Optional list of persona names to mention (e.g. ["Atlas", "all", "User"]).',
            },
            reply_to_seq: {
              type: 'integer',
              description: 'Optional message seq number to reply to.',
            },
          },
          required: ['group_id', 'content'],
          additionalProperties: false,
        },
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: jsonRender,
        },
        isConcurrencySafe: () => false,
        async execute(args, exec) {
          await store.load();
          const sid = String(exec.agent?.id ?? '');
          const groupId = String(args?.group_id || '').trim();
          const content = String(args?.content || '').trim();
          const group = store.getGroup(groupId);
          if (!group) return { ok: false, error: `Group not found: ${groupId}` };
          if (!group.memberIds.includes(sid)) {
            return { ok: false, error: `You are not a member of group ${groupId}` };
          }
          if (!content) return { ok: false, error: 'Message content cannot be empty' };

          const selfPersona = store.getPersona(sid) || { sessionId: sid, name: sid.slice(0, 8) };
          const memberPersonas = group.memberIds.map((mid) => store.getPersona(mid)).filter(Boolean);
          const mentions = resolveMentions(content, args?.mentions, memberPersonas);

          const { message, groupSnapshot } = await store.appendMessage({
            groupId: group.id,
            senderType: 'agent',
            senderSessionId: sid,
            senderName: selfPersona.name,
            content,
            mentions,
            replyToSeq: typeof args?.reply_to_seq === 'number' ? args.reply_to_seq : undefined,
          });

          const delivery = dispatchGroupMessage(groupSnapshot, message);
          return {
            ok: true,
            group_id: group.id,
            seq: message.seq,
            posted_as: `@${selfPersona.name}`,
            mentioned: mentions.map((m) => (m.type === 'all' ? '@all' : `@${m.name}`)),
            woken_members: delivery.wokenNames,
            synced_members: delivery.syncedNames,
            ...(delivery.hitAutoLimit ? { notice: 'Auto-chain limit reached; waiting for user input.' } : {}),
          };
        },
      },
      {
        name: 'discord_stay_silent',
        description: 'End this Discord group-event turn without posting any message when the group messages do not require your reply.',
        parameters: {
          type: 'object',
          properties: {
            group_id: {
              type: 'string',
              description: 'Group ID whose event you reviewed.',
            },
            reason: {
              type: 'string',
              description: 'Optional brief note for why no reply is needed.',
            },
          },
          required: ['group_id'],
          additionalProperties: false,
        },
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: jsonRender,
        },
        isConcurrencySafe: () => true,
        async execute(args, exec) {
          const sid = String(exec.agent?.id ?? '');
          const groupId = String(args?.group_id || '').trim();
          if (groupId && sid) {
            setGroupAgentActive(groupId, sid, false);
          }
          // Only conclude the turn when this open turn is a pure Discord group-wake turn
          // (never prematurely abort an ongoing human DM / work turn that received a steered group message!)
          const concludedTurn = isCurrentOpenTurnPureDiscord(exec.agent);
          if (concludedTurn && typeof exec.concludeTurn === 'function') {
            exec.concludeTurn();
          }
          return {
            ok: true,
            silent: true,
            concluded_turn: concludedTurn,
            group_id: groupId,
            ...(typeof args?.reason === 'string' && args.reason.trim() ? { reason: args.reason.trim() } : {}),
          };
        },
      },
    ];

    const registry = new DiscordAgentToolRegistry(definitions);
    activeToolRegistry = registry;
    const disposeInclude = tools.include(registry);

    syncAllAgentTools();
    trackBackground(
      store.load().then(() => {
        if (!disposed && activeToolRegistry === registry) {
          syncAllAgentTools();
        }
      }),
      'tools-initial-sync'
    );

    return () => {
      if (activeToolRegistry === registry) activeToolRegistry = null;
      try { disposeInclude?.(); } catch {}
    };
  });

  // =========================================================================
  // HTTP & SSE API (/api/local/dsh-discord/*) — DSH 0.2.3+ auth: 'required' + peer
  // =========================================================================

  ctx.inject(['webServer'], (injected) => {
    const webServer = injected.get('webServer');
    if (!webServer || typeof webServer.register !== 'function') {
      return;
    }

    console.log(`[dsh-discord] server routes registered under ${API_PREFIX}`);

    return webServer.register({
      kind: 'prefix',
      path: API_PREFIX,
      auth: 'required',
      handler: async (req, res, peer) => {
        res.setHeader('x-dsh-discord-version', '1.0.11');

        // Fail-closed: require admitted peer from WebServer authentication layer
        if (peer === undefined) {
          sendJson(res, 401, { ok: false, error: 'unauthorized' });
          return;
        }

        const urlPath = (req.url || '').split('?')[0];
        const subPath = urlPath.startsWith(API_PREFIX) ? urlPath.slice(API_PREFIX.length) : urlPath;

        // 1. SSE real-time stream (M07: bounded queue + clean timer teardown)
        if (req.method === 'GET' && subPath === '/events') {
          try {
            await store.load();
          } catch (err) {
            sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
            return;
          }
          res.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            connection: 'keep-alive',
          });
          let pingTimer = null;
          const client = new BoundedSseClient(res, (c) => {
            if (pingTimer) {
              clearInterval(pingTimer);
              pingTimer = null;
            }
            sseClients.delete(c);
          });
          sseClients.add(client);
          client.enqueue(`event: state\ndata: ${JSON.stringify(store.snapshot(activitySnapshot()))}\n\n`);
          pingTimer = setInterval(() => {
            if (!client.enqueue(': ping\n\n')) {
              client.close();
            }
          }, 25000);
          req.on('close', () => client.close());
          return;
        }

        // 2. Full state snapshot
        if (req.method === 'GET' && (subPath === '/state' || subPath === '/state/')) {
          try {
            await store.load();
            sendJson(res, 200, { ok: true, ...store.snapshot(activitySnapshot()) });
          } catch (err) {
            sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }

        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
          return;
        }

        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          sendJson(res, err?.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, {
            ok: false,
            error: 'bad-request',
          });
          return;
        }

        try {
          if (subPath === '/friends/add') {
            const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
            if (!sessionId) {
              sendJson(res, 400, { ok: false, error: 'sessionId is required' });
              return;
            }
            const resAdd = await store.addFriend(sessionId, body);
            sendJson(res, 200, {
              ok: true,
              ...resAdd,
              friends: [...store.friends],
              revision: store.revision,
            });
            return;
          }

          if (subPath === '/friends/remove') {
            const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
            if (!sessionId) {
              sendJson(res, 400, { ok: false, error: 'sessionId is required' });
              return;
            }
            const resRem = await store.removeFriend(sessionId);
            if (resRem.affectedGroupIds?.length > 0) {
              for (const gid of resRem.affectedGroupIds) {
                cancelDelivery(gid, sessionId);
                setGroupAgentActive(gid, sessionId, false);
              }
            }
            sendJson(res, 200, {
              ok: true,
              sessionId,
              removed: resRem.removed,
              friends: [...store.friends],
              revision: store.revision,
            });
            return;
          }

          if (subPath === '/personas/ensure') {
            const ids = Array.isArray(body?.sessionIds) ? body.sessionIds : [];
            const personas = await store.ensurePersonas(ids);
            sendJson(res, 200, { ok: true, personas, revision: store.revision });
            return;
          }

          if (subPath === '/personas/update') {
            const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
            if (!sessionId) {
              sendJson(res, 400, { ok: false, error: 'sessionId is required' });
              return;
            }
            const persona = await store.updatePersona(sessionId, body);
            sendJson(res, 200, { ok: true, persona, revision: store.revision });
            return;
          }

          if (subPath === '/groups/create') {
            const group = await store.createGroup({
              name: body?.name,
              description: body?.description,
              memberIds: body?.memberIds,
              wakeMode: body?.wakeMode,
              maxAutoChain: body?.maxAutoChain,
            });
            sendJson(res, 200, { ok: true, group, state: store.snapshot(activitySnapshot()) });
            return;
          }

          if (subPath === '/groups/update') {
            const groupId = typeof body?.groupId === 'string' ? body.groupId.trim() : '';
            if (!groupId) {
              sendJson(res, 400, { ok: false, error: 'groupId is required' });
              return;
            }
            const group = await store.updateGroup(groupId, body);
            sendJson(res, 200, { ok: true, group, revision: store.revision });
            return;
          }

          if (subPath === '/groups/delete') {
            const groupId = typeof body?.groupId === 'string' ? body.groupId.trim() : '';
            const deleted = await store.deleteGroup(groupId);
            if (deleted) {
              cancelAllDeliveriesForGroup(groupId);
              activeGroupAgents.delete(groupId);
              broadcastSse('activity', { activity: activitySnapshot(), revision: store.revision });
            }
            sendJson(res, 200, { ok: true, deleted, revision: store.revision });
            return;
          }

          if (subPath === '/groups/members') {
            const groupId = typeof body?.groupId === 'string' ? body.groupId.trim() : '';
            const action = body?.action;
            const sessionIds = Array.isArray(body?.sessionIds) ? body.sessionIds : [];
            const result = await store.modifyMembers(groupId, action, sessionIds);
            if (result.removed?.length > 0) {
              for (const sid of result.removed) {
                cancelDelivery(groupId, sid);
                setGroupAgentActive(groupId, sid, false);
              }
            }
            sendJson(res, 200, { ok: true, ...result, revision: store.revision });
            return;
          }

          if (subPath === '/groups/send') {
            await store.load();
            const groupId = typeof body?.groupId === 'string' ? body.groupId.trim() : '';
            const content = typeof body?.content === 'string' ? body.content.trim() : '';
            const group = store.getGroup(groupId);
            if (!group) {
              sendJson(res, 404, { ok: false, error: 'Group not found' });
              return;
            }
            if (!content) {
              sendJson(res, 400, { ok: false, error: 'Message content cannot be empty' });
              return;
            }
            const memberPersonas = group.memberIds.map((mid) => store.getPersona(mid)).filter(Boolean);
            const mentions = resolveMentions(content, body?.mentions, memberPersonas);
            const { message, groupSnapshot } = await store.appendMessage({
              groupId: group.id,
              senderType: 'user',
              senderName: 'User',
              content,
              mentions,
              replyToSeq: typeof body?.replyToSeq === 'number' ? body.replyToSeq : undefined,
            });
            const delivery = dispatchGroupMessage(groupSnapshot, message);
            sendJson(res, 200, { ok: true, message, delivery, revision: store.revision });
            return;
          }

          if (subPath === '/groups/mark-read') {
            const groupId = typeof body?.groupId === 'string' ? body.groupId.trim() : '';
            const seq = await store.markUserRead(groupId, body?.seq);
            sendJson(res, 200, { ok: true, seq, revision: store.revision });
            return;
          }

          if (subPath === '/preferences') {
            const preferences = await store.updatePreferences(body);
            sendJson(res, 200, { ok: true, preferences, revision: store.revision });
            return;
          }

          sendJson(res, 404, { ok: false, error: 'not-found' });
        } catch (err) {
          sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      },
    });
  });
}
