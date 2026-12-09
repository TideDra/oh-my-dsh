const PLUGIN_ID = 'dsh-discord';
const PANEL_ID = 'dsh-discord';
const API_PREFIX = '/api/local/dsh-discord';
const SIDECHAT_CACHE_KEY = 'dsh-sidechat:registry-cache:v1';
const RECENT_DM_KEY = 'dsh-discord:recent-dms:v1';
const MAX_CLIENT_MESSAGES = 1000;
const NOOP = () => {};

const CLIENT_AVATAR_COLORS = [
  '#5865F2', '#57F287', '#FEE75C', '#EB459E',
  '#ED4245', '#3BA55D', '#FAA61A', '#00AFF4',
  '#9B59B6', '#E67E22', '#1ABC9C', '#E91E63',
  '#3498DB', '#F1C40F', '#FF6B6B', '#7289DA',
];

const CLIENT_AVATAR_STYLES = ['bot', 'cat', 'fox', 'owl', 'orbit', 'gem'];

async function apiRequest(path, options) {
  const res = await fetch(`${API_PREFIX}${path}`, {
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      ...(options?.headers || {}),
    },
    ...options,
  });
  const data = await res.json().catch(() => ({ ok: false }));
  if (!res.ok) {
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  return data;
}

function readSidechatHiddenIds() {
  try {
    const raw = localStorage.getItem(SIDECHAT_CACHE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return new Set(Object.keys(parsed));
    }
  } catch {}
  return new Set();
}

function loadRecentDms() {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_DM_KEY) || '[]');
    if (Array.isArray(parsed)) return parsed.filter((x) => typeof x === 'string' && x).slice(0, 20);
  } catch {}
  return [];
}

function saveRecentDms(list) {
  try {
    localStorage.setItem(RECENT_DM_KEY, JSON.stringify(list.slice(0, 20)));
  } catch {}
}

/**
 * C-M06: Single source of truth for group unreadCount derived from monotonic userReadSeq.
 */
function computeGroupUnread(messages, userReadSeq) {
  if (!Array.isArray(messages) || messages.length === 0) return 0;
  const readSeq = Number.isInteger(userReadSeq) ? userReadSeq : 0;
  let count = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m || m.seq <= readSeq) break;
    if (m.senderType !== 'user' && m.senderType !== 'system') count += 1;
  }
  return count;
}

function normalizeClientGroup(rawGroup, prevGroup) {
  const msgs = Array.isArray(rawGroup?.messages)
    ? rawGroup.messages.slice(-MAX_CLIENT_MESSAGES)
    : [];
  const userReadSeq = Math.max(
    Number.isInteger(prevGroup?.userReadSeq) ? prevGroup.userReadSeq : 0,
    Number.isInteger(rawGroup?.userReadSeq) ? rawGroup.userReadSeq : 0
  );
  return {
    ...rawGroup,
    messages: msgs,
    userReadSeq,
    unreadCount: computeGroupUnread(msgs, userReadSeq),
  };
}

function createDiscordClientStore() {
  let state = {
    active: false,
    connected: false,
    revision: -1,
    friends: [],
    personas: {},
    groups: {},
    preferences: { hideGroupTurnsInDm: true },
    activity: {},
    view: { kind: 'home', id: null },
    recentDms: loadRecentDms(),
    groupDrafts: {}, // C-H03: per-groupId { text, replyTo }
    toast: null,
  };
  let toastTimer = null;
  let sse = null;
  let reconnectTimer = null;
  let disposed = false;
  const markReadTimers = new Map(); // groupId -> { timer, seq }
  const listeners = new Set();

  const notify = () => {
    for (const fn of [...listeners]) fn();
  };

  const setState = (updater) => {
    const next = typeof updater === 'function' ? updater(state) : { ...state, ...updater };
    if (next === state) return;
    state = next;
    notify();
  };

  /**
   * C-M06: Debounced durable mark-read so viewing a group always advances Host userReadSeq.
   */
  const scheduleMarkRead = (groupId, seq) => {
    if (!groupId || !Number.isInteger(seq) || seq <= 0 || disposed) return;
    const existing = markReadTimers.get(groupId);
    if (existing) {
      existing.seq = Math.max(existing.seq, seq);
      return;
    }
    const entry = {
      seq,
      timer: setTimeout(() => {
        markReadTimers.delete(groupId);
        if (disposed) return;
        void apiRequest('/groups/mark-read', {
          method: 'POST',
          body: JSON.stringify({ groupId, seq: entry.seq }),
        }).catch(() => {});
      }, 160),
    };
    markReadTimers.set(groupId, entry);
  };

  /**
   * C-M05: Enforce server monotonic revision barrier on full snapshots so a slow
   * GET /state or createGroup response can NEVER roll back newer SSE updates.
   */
  const applyServerSnapshot = (snap) => {
    if (!snap || typeof snap !== 'object') return;
    const incomingRev = Number.isInteger(snap.revision) ? snap.revision : 0;
    setState((cur) => {
      if (cur.revision >= 0 && incomingRev < cur.revision) {
        return cur;
      }
      const nextGroups = {};
      if (snap.groups && typeof snap.groups === 'object') {
        for (const [gid, g] of Object.entries(snap.groups)) {
          nextGroups[gid] = normalizeClientGroup(g, cur.groups[gid]);
        }
      }
      return {
        ...cur,
        connected: true,
        revision: Math.max(cur.revision, incomingRev),
        friends: Array.isArray(snap.friends) ? snap.friends : cur.friends,
        personas: snap.personas && typeof snap.personas === 'object' ? snap.personas : cur.personas,
        groups: snap.groups && typeof snap.groups === 'object' ? nextGroups : cur.groups,
        preferences: snap.preferences && typeof snap.preferences === 'object'
          ? { ...cur.preferences, ...snap.preferences }
          : cur.preferences,
        activity: snap.activity && typeof snap.activity === 'object' ? snap.activity : cur.activity,
      };
    });
  };

  const syncFromServer = async () => {
    try {
      const data = await apiRequest('/state', { method: 'GET' });
      if (data?.ok) applyServerSnapshot(data);
    } catch (err) {
      console.warn('[dsh-discord] syncFromServer failed:', err);
    }
  };

  const connectSse = () => {
    if (disposed || typeof EventSource === 'undefined') return;
    if (sse) {
      try { sse.close(); } catch {}
      sse = null;
    }
    const es = new EventSource(`${API_PREFIX}/events`, { withCredentials: true });
    sse = es;

    es.addEventListener('state', (ev) => {
      try { applyServerSnapshot(JSON.parse(ev.data)); } catch {}
    });

    es.addEventListener('friend_added', (ev) => {
      try {
        const d = JSON.parse(ev.data);
        setState((cur) => ({
          ...cur,
          revision: Number.isInteger(d.revision) ? Math.max(cur.revision, d.revision) : cur.revision,
          friends: Array.isArray(d.friends)
            ? d.friends
            : d.sessionId && !cur.friends.includes(d.sessionId)
              ? [...cur.friends, d.sessionId]
              : cur.friends,
          personas: d.persona?.sessionId
            ? { ...cur.personas, [d.persona.sessionId]: d.persona }
            : cur.personas,
        }));
      } catch {}
    });

    es.addEventListener('friend_removed', (ev) => {
      try {
        const d = JSON.parse(ev.data);
        setState((cur) => {
          const nextFriends = Array.isArray(d.friends)
            ? d.friends
            : cur.friends.filter((id) => id !== d.sessionId);
          const nextView =
            cur.view.kind === 'dm' && cur.view.id === d.sessionId
              ? { kind: 'home', id: null }
              : cur.view;
          return {
            ...cur,
            revision: Number.isInteger(d.revision) ? Math.max(cur.revision, d.revision) : cur.revision,
            friends: nextFriends,
            view: nextView,
          };
        });
      } catch {}
    });

    es.addEventListener('personas_synced', (ev) => {
      try {
        const d = JSON.parse(ev.data);
        if (d?.personas) {
          setState((cur) => ({
            ...cur,
            revision: Number.isInteger(d.revision) ? Math.max(cur.revision, d.revision) : cur.revision,
            personas: { ...cur.personas, ...d.personas },
          }));
        }
      } catch {}
    });

    es.addEventListener('persona_updated', (ev) => {
      try {
        const d = JSON.parse(ev.data);
        if (d?.persona?.sessionId) {
          setState((cur) => ({
            ...cur,
            revision: Number.isInteger(d.revision) ? Math.max(cur.revision, d.revision) : cur.revision,
            personas: { ...cur.personas, [d.persona.sessionId]: d.persona },
          }));
        }
      } catch {}
    });

    es.addEventListener('group_updated', (ev) => {
      try {
        const d = JSON.parse(ev.data);
        if (d?.group?.id) {
          setState((cur) => ({
            ...cur,
            revision: Number.isInteger(d.revision) ? Math.max(cur.revision, d.revision) : cur.revision,
            groups: {
              ...cur.groups,
              [d.group.id]: normalizeClientGroup(d.group, cur.groups[d.group.id]),
            },
          }));
        }
      } catch {}
    });

    es.addEventListener('group_deleted', (ev) => {
      try {
        const d = JSON.parse(ev.data);
        if (!d?.groupId) return;
        setState((cur) => {
          const nextGroups = { ...cur.groups };
          delete nextGroups[d.groupId];
          const nextDrafts = { ...cur.groupDrafts };
          delete nextDrafts[d.groupId];
          const nextView =
            cur.view.kind === 'group' && cur.view.id === d.groupId
              ? { kind: 'home', id: null }
              : cur.view;
          return {
            ...cur,
            revision: Number.isInteger(d.revision) ? Math.max(cur.revision, d.revision) : cur.revision,
            groups: nextGroups,
            groupDrafts: nextDrafts,
            view: nextView,
          };
        });
      } catch {}
    });

    es.addEventListener('message', (ev) => {
      try {
        const d = JSON.parse(ev.data);
        if (!d?.groupId || !d?.message) return;
        let shouldMarkSeq = 0;
        setState((cur) => {
          const g = cur.groups[d.groupId];
          if (!g) return cur;
          const exists = g.messages?.some((m) => m.id === d.message.id || m.seq === d.message.seq);
          let nextMessages = exists ? g.messages : [...(g.messages || []), d.message];
          // C-M07: Enforce same 1000-message retention bound as Host
          if (nextMessages.length > MAX_CLIENT_MESSAGES) {
            nextMessages = nextMessages.slice(-MAX_CLIENT_MESSAGES);
          }
          const isViewingThis = cur.active && cur.view.kind === 'group' && cur.view.id === d.groupId;
          let nextReadSeq = Math.max(
            Number.isInteger(g.userReadSeq) ? g.userReadSeq : 0,
            Number.isInteger(d.userReadSeq) ? d.userReadSeq : 0
          );
          if (isViewingThis && Number.isInteger(d.message.seq) && d.message.seq > nextReadSeq) {
            nextReadSeq = d.message.seq;
            shouldMarkSeq = d.message.seq;
          }
          return {
            ...cur,
            revision: Number.isInteger(d.revision) ? Math.max(cur.revision, d.revision) : cur.revision,
            groups: {
              ...cur.groups,
              [d.groupId]: {
                ...g,
                messages: nextMessages,
                updatedAt: d.message.createdAt || Date.now(),
                autoChainCount: typeof d.autoChainCount === 'number' ? d.autoChainCount : g.autoChainCount,
                userReadSeq: nextReadSeq,
                unreadCount: computeGroupUnread(nextMessages, nextReadSeq),
              },
            },
          };
        });
        if (shouldMarkSeq > 0) {
          scheduleMarkRead(d.groupId, shouldMarkSeq);
        }
      } catch {}
    });

    es.addEventListener('read_updated', (ev) => {
      try {
        const d = JSON.parse(ev.data);
        if (!d?.groupId) return;
        setState((cur) => {
          const g = cur.groups[d.groupId];
          if (!g) return cur;
          // C-M06: Monotonic readSeq update — never wipe out messages with seq > d.seq
          const nextReadSeq = Math.max(
            Number.isInteger(g.userReadSeq) ? g.userReadSeq : 0,
            Number.isInteger(d.seq) ? d.seq : 0
          );
          return {
            ...cur,
            revision: Number.isInteger(d.revision) ? Math.max(cur.revision, d.revision) : cur.revision,
            groups: {
              ...cur.groups,
              [d.groupId]: {
                ...g,
                userReadSeq: nextReadSeq,
                unreadCount: computeGroupUnread(g.messages, nextReadSeq),
              },
            },
          };
        });
      } catch {}
    });

    es.addEventListener('preferences_updated', (ev) => {
      try {
        const d = JSON.parse(ev.data);
        if (d?.preferences) {
          setState((cur) => ({
            ...cur,
            revision: Number.isInteger(d.revision) ? Math.max(cur.revision, d.revision) : cur.revision,
            preferences: { ...cur.preferences, ...d.preferences },
          }));
        }
      } catch {}
    });

    es.addEventListener('activity', (ev) => {
      try {
        const d = JSON.parse(ev.data);
        if (d?.activity) {
          setState((cur) => ({ ...cur, activity: d.activity }));
        }
      } catch {}
    });

    es.onerror = () => {
      try { es.close(); } catch {}
      if (sse === es) sse = null;
      if (!disposed && !reconnectTimer) {
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          connectSse();
        }, 2500);
      }
    };
  };

  const ensuredIds = new Set();
  let ensureTimer = null;
  let pendingEnsure = new Set();

  const ensurePersonas = (sessionIds) => {
    let added = false;
    for (const sid of sessionIds) {
      if (!sid || ensuredIds.has(sid) || state.personas[sid]) continue;
      pendingEnsure.add(sid);
      added = true;
    }
    if (!added || ensureTimer) return;
    ensureTimer = setTimeout(() => {
      ensureTimer = null;
      const batch = [...pendingEnsure];
      pendingEnsure.clear();
      if (batch.length === 0) return;
      for (const sid of batch) ensuredIds.add(sid);
      void apiRequest('/personas/ensure', {
        method: 'POST',
        body: JSON.stringify({ sessionIds: batch }),
      })
        .then((res) => {
          if (res?.ok && res.personas) {
            setState((cur) => ({
              ...cur,
              revision: Number.isInteger(res.revision) ? Math.max(cur.revision, res.revision) : cur.revision,
              personas: { ...cur.personas, ...res.personas },
            }));
          }
        })
        .catch(() => {
          for (const sid of batch) ensuredIds.delete(sid);
        });
    }, 120);
  };

  return {
    getSnapshot: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    start() {
      disposed = false;
      void syncFromServer();
      connectSse();
    },
    dispose() {
      disposed = true;
      if (sse) {
        try { sse.close(); } catch {}
        sse = null;
      }
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (ensureTimer) {
        clearTimeout(ensureTimer);
        ensureTimer = null;
      }
      if (toastTimer) {
        clearTimeout(toastTimer);
        toastTimer = null;
      }
      for (const entry of markReadTimers.values()) {
        clearTimeout(entry.timer);
      }
      markReadTimers.clear();
      listeners.clear();
    },
    setActive(active) {
      if (state.active === active) return;
      setState((cur) => ({ ...cur, active }));
      if (active && state.view.kind === 'group' && state.view.id) {
        const g = state.groups[state.view.id];
        const latestSeq = g?.messages?.length ? g.messages[g.messages.length - 1].seq : 0;
        if (latestSeq > (g?.userReadSeq ?? 0)) {
          scheduleMarkRead(state.view.id, latestSeq);
        }
      }
    },
    openGroup(groupId) {
      let seqToMark = 0;
      setState((cur) => {
        const g = cur.groups[groupId];
        if (!g) return { ...cur, view: { kind: 'group', id: groupId } };
        const latestSeq = g.messages?.length ? g.messages[g.messages.length - 1].seq : 0;
        const nextReadSeq = Math.max(g.userReadSeq ?? 0, latestSeq);
        if (nextReadSeq > (g.userReadSeq ?? 0)) seqToMark = nextReadSeq;
        return {
          ...cur,
          view: { kind: 'group', id: groupId },
          groups: {
            ...cur.groups,
            [groupId]: {
              ...g,
              userReadSeq: nextReadSeq,
              unreadCount: computeGroupUnread(g.messages, nextReadSeq),
            },
          },
        };
      });
      if (seqToMark > 0) scheduleMarkRead(groupId, seqToMark);
    },
    openDm(sessionId) {
      const nextRecent = [sessionId, ...state.recentDms.filter((id) => id !== sessionId)].slice(0, 20);
      saveRecentDms(nextRecent);
      setState((cur) => ({
        ...cur,
        view: { kind: 'dm', id: sessionId },
        recentDms: nextRecent,
      }));
    },
    openHome() {
      setState((cur) => ({ ...cur, view: { kind: 'home', id: null } }));
    },
    // C-H03 & C-H04: Per-group draft state management
    setGroupDraft(groupId, patch) {
      if (!groupId) return;
      setState((cur) => {
        const prev = cur.groupDrafts[groupId] || { text: '', replyTo: null };
        const next = {
          text: patch.text !== undefined ? patch.text : prev.text,
          replyTo: patch.replyTo !== undefined ? patch.replyTo : prev.replyTo,
        };
        if (next.text === prev.text && next.replyTo === prev.replyTo) return cur;
        return {
          ...cur,
          groupDrafts: { ...cur.groupDrafts, [groupId]: next },
        };
      });
    },
    restoreGroupDraftIfEmpty(groupId, text, replyTo) {
      if (!groupId) return;
      setState((cur) => {
        const prev = cur.groupDrafts[groupId] || { text: '', replyTo: null };
        if (prev.text && prev.text.trim()) return cur; // Do NOT clobber newer draft user typed
        return {
          ...cur,
          groupDrafts: {
            ...cur.groupDrafts,
            [groupId]: { text, replyTo: prev.replyTo ?? replyTo ?? null },
          },
        };
      });
    },
    showToast(text, durationMs = 2600) {
      setState((cur) => ({ ...cur, toast: text }));
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        toastTimer = null;
        setState((cur) => ({ ...cur, toast: null }));
      }, durationMs);
    },
    ensurePersonas,
    syncFromServer,
    scheduleMarkRead,
    async addFriend(sessionId, patch = {}) {
      const res = await apiRequest('/friends/add', {
        method: 'POST',
        body: JSON.stringify({ sessionId, ...patch }),
      });
      setState((cur) => ({
        ...cur,
        revision: Number.isInteger(res.revision) ? Math.max(cur.revision, res.revision) : cur.revision,
        friends: Array.isArray(res.friends)
          ? res.friends
          : cur.friends.includes(sessionId)
            ? cur.friends
            : [...cur.friends, sessionId],
        personas: res.persona?.sessionId
          ? { ...cur.personas, [res.persona.sessionId]: res.persona }
          : cur.personas,
      }));
      return res;
    },
    async removeFriend(sessionId) {
      const res = await apiRequest('/friends/remove', {
        method: 'POST',
        body: JSON.stringify({ sessionId }),
      });
      setState((cur) => ({
        ...cur,
        revision: Number.isInteger(res.revision) ? Math.max(cur.revision, res.revision) : cur.revision,
        friends: Array.isArray(res.friends)
          ? res.friends
          : cur.friends.filter((id) => id !== sessionId),
        view: cur.view.kind === 'dm' && cur.view.id === sessionId ? { kind: 'home', id: null } : cur.view,
      }));
      return res;
    },
    async updatePersona(sessionId, patch) {
      const res = await apiRequest('/personas/update', {
        method: 'POST',
        body: JSON.stringify({ sessionId, ...patch }),
      });
      if (res?.persona) {
        setState((cur) => ({
          ...cur,
          revision: Number.isInteger(res.revision) ? Math.max(cur.revision, res.revision) : cur.revision,
          personas: { ...cur.personas, [sessionId]: res.persona },
        }));
      }
      return res?.persona;
    },
    async createGroup(payload) {
      const res = await apiRequest('/groups/create', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (res?.state) applyServerSnapshot(res.state);
      if (res?.group?.id) {
        this.openGroup(res.group.id);
      }
      return res?.group;
    },
    async updateGroup(groupId, patch) {
      const res = await apiRequest('/groups/update', {
        method: 'POST',
        body: JSON.stringify({ groupId, ...patch }),
      });
      return res?.group;
    },
    async deleteGroup(groupId) {
      await apiRequest('/groups/delete', {
        method: 'POST',
        body: JSON.stringify({ groupId }),
      });
    },
    async modifyMembers(groupId, action, sessionIds) {
      const res = await apiRequest('/groups/members', {
        method: 'POST',
        body: JSON.stringify({ groupId, action, sessionIds }),
      });
      return res;
    },
    async sendGroupMessage(groupId, content, mentions, replyToSeq) {
      const res = await apiRequest('/groups/send', {
        method: 'POST',
        body: JSON.stringify({
          groupId,
          content,
          mentions,
          ...(typeof replyToSeq === 'number' ? { replyToSeq } : {}),
        }),
      });
      return res;
    },
    async setHideGroupTurnsInDm(hideGroupTurnsInDm) {
      const res = await apiRequest('/preferences', {
        method: 'POST',
        body: JSON.stringify({ hideGroupTurnsInDm }),
      });
      if (res?.preferences) {
        setState((cur) => ({
          ...cur,
          revision: Number.isInteger(res.revision) ? Math.max(cur.revision, res.revision) : cur.revision,
          preferences: { ...cur.preferences, ...res.preferences },
        }));
      }
    },
  };
}
