window.__ModuleLoader__.load({
  id: '@local/dsh-sidechat',
  factory(require) {
    const React = require('react');
    const ReactDOM = require('react-dom');

    const {
      createElement: h,
      createContext,
      Component,
      useCallback,
      useContext,
      useEffect,
      useLayoutEffect,
      useMemo,
      useRef,
      useState,
      useSyncExternalStore,
    } = React;

    const PLUGIN_ID = 'dsh-sidechat';
    const SIDE_TAB_KIND = 'sidechat';
    const NATIVE_IMPL_ID = 'dsh-sidechat:panel';
    const API_PREFIX = '/api/local/dsh-sidechat';
    const CACHE_KEY = 'dsh-sidechat:registry-cache:v1';
    const REFLOW_KEY_PREFIX = 'dsh-sidechat:reflow:v1:';
    const STYLE_ID = 'dsh-sidechat-styles';
    const NOOP = () => {};

    // =========================================================================
    // 1. Styles (uses DSH CSS variables with safe fallbacks)
    // =========================================================================

    const STYLES = `
.dsh-sc-header-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 9px;
  border-radius: 7px;
  border: 1px solid var(--border-primary, rgba(128, 128, 128, 0.25));
  background: transparent;
  color: var(--text-primary, inherit);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.dsh-sc-header-btn:hover {
  background: var(--bg-hover, rgba(128, 128, 128, 0.12));
}
.dsh-sc-host {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  width: 100%;
  overflow: hidden;
  background: var(--bg-primary, transparent);
}
.dsh-sc-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--border-primary, rgba(128, 128, 128, 0.18));
  background: var(--bg-secondary, rgba(128, 128, 128, 0.04));
  flex-shrink: 0;
}
.dsh-sc-toolbar-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.dsh-sc-toolbar-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.dsh-sc-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(99, 102, 241, 0.12);
  color: var(--text-primary, inherit);
  white-space: nowrap;
}
.dsh-sc-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #22c55e;
  flex-shrink: 0;
}
.dsh-sc-dot[data-running="true"] {
  background: #f59e0b;
}
.dsh-sc-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--border-primary, rgba(128, 128, 128, 0.25));
  background: transparent;
  color: var(--text-primary, inherit);
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 120ms ease, opacity 120ms ease;
}
.dsh-sc-btn:hover:not(:disabled) {
  background: var(--bg-hover, rgba(128, 128, 128, 0.14));
}
.dsh-sc-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.dsh-sc-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 48px 20px 24px;
  text-align: center;
  color: var(--text-secondary, #888);
  user-select: none;
}
.dsh-sc-empty-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 10px;
  background: rgba(99, 102, 241, 0.12);
  color: var(--text-primary, inherit);
}
.dsh-sc-empty-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary, inherit);
}
.dsh-sc-empty-desc {
  font-size: 12px;
  line-height: 1.55;
  max-width: 280px;
}
.dsh-sc-conversation {
  flex: 1 1 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.dsh-sc-chat-view {
  flex: 1 0 auto;
  min-height: auto;
  display: flex;
  flex-direction: column;
}
.dsh-sc-state {
  flex: 1 1 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 24px;
  text-align: center;
  color: var(--text-secondary, #888);
  font-size: 13px;
}
.dsh-sc-state-title {
  font-weight: 600;
  color: var(--text-primary, inherit);
}
.dsh-sc-state-detail {
  font-size: 12px;
  max-width: 320px;
  word-break: break-word;
}
.dsh-sc-sel-toolbar {
  position: fixed;
  z-index: 9999;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 4px;
  border-radius: 9px;
  border: 1px solid var(--border-primary, rgba(128, 128, 128, 0.28));
  background: var(--bg-elevated, var(--bg-primary, #1f2024));
  color: var(--text-primary, #f3f4f6);
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.24);
  transform: translate(-50%, -100%);
  user-select: none;
}
.dsh-sc-sel-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}
.dsh-sc-sel-btn:hover {
  background: var(--bg-hover, rgba(128, 128, 128, 0.18));
}
.dsh-sc-reflow-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary, inherit);
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
.dsh-sc-reflow-action:hover:not(:disabled) {
  background: var(--bg-hover, rgba(128, 128, 128, 0.14));
  color: var(--text-primary, inherit);
}
.dsh-sc-reflow-action[aria-pressed="true"] {
  color: #22c55e;
}
.dsh-sc-dock {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px 10px 4px;
}
.dsh-sc-dock-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.dsh-sc-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  padding: 3px 8px;
  border-radius: 7px;
  border: 1px solid rgba(99, 102, 241, 0.35);
  background: rgba(99, 102, 241, 0.10);
  color: var(--text-primary, inherit);
  font-size: 12px;
}
.dsh-sc-chip-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 260px;
  cursor: pointer;
}
.dsh-sc-chip-rm {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  opacity: 0.7;
  cursor: pointer;
  padding: 0;
  font-size: 13px;
  line-height: 1;
}
.dsh-sc-chip-rm:hover {
  opacity: 1;
  background: rgba(128, 128, 128, 0.2);
}
.dsh-sc-dock-preview {
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-primary, rgba(128, 128, 128, 0.22));
  background: var(--bg-secondary, rgba(128, 128, 128, 0.06));
  font-size: 12px;
  line-height: 1.5;
  max-height: 180px;
  overflow-y: auto;
  white-space: pre-wrap;
  word-break: break-word;
}
.dsh-sc-composer-host {
  display: contents;
}
.dsh-sc-composer-host [data-dsh-sc-hidden-send] {
  display: none !important;
}
.dsh-sc-toast {
  position: fixed;
  bottom: 24px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 10000;
  padding: 7px 14px;
  border-radius: 8px;
  background: var(--bg-elevated, #1f2024);
  color: var(--text-primary, #f3f4f6);
  border: 1px solid var(--border-primary, rgba(128, 128, 128, 0.3));
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.25);
  font-size: 12.5px;
  pointer-events: none;
}
`;

    function installStyles() {
      if (typeof document === 'undefined') return NOOP;
      let el = document.getElementById(STYLE_ID);
      if (!el) {
        el = document.createElement('style');
        el.id = STYLE_ID;
        el.textContent = STYLES;
        (document.head || document.documentElement).appendChild(el);
      }
      return () => {
        const cur = document.getElementById(STYLE_ID);
        if (cur) cur.remove();
      };
    }

    // =========================================================================
    // 2. Icons
    // =========================================================================

    function SideChatIcon({ size = 14 }) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: '1.8',
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        h('rect', { x: '3', y: '3', width: '18', height: '18', rx: '3' }),
        h('path', { d: 'M14 3v18' }),
        h('path', { d: 'M17 9h2' }),
        h('path', { d: 'M17 13h2' })
      );
    }

    function ReflowIcon({ size = 16 }) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: '1.7',
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        h('path', { d: 'M4 4v16M20 12H8m5-5-5 5 5 5' })
      );
    }

    function CheckIcon({ size = 16 }) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: '2',
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        h('path', { d: 'M5 13l4 4L19 7' })
      );
    }

    function SendUpIcon({ size = 18 }) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: '2',
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        h('path', { d: 'M12 19V5m-6 6 6-6 6 6' })
      );
    }

    // =========================================================================
    // 3. Toast notification helper
    // =========================================================================

    function createToastStore() {
      let message = null;
      let timer = null;
      const listeners = new Set();
      const notify = () => {
        for (const fn of [...listeners]) fn();
      };
      return {
        getSnapshot: () => message,
        subscribe(fn) {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
        show(text, durationMs = 2400) {
          message = text;
          notify();
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => {
            message = null;
            timer = null;
            notify();
          }, durationMs);
        },
        dispose() {
          if (timer) clearTimeout(timer);
          message = null;
          listeners.clear();
        },
      };
    }

    // =========================================================================
    // 4. Server-backed Side Session Registry & Visibility Store
    // =========================================================================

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

    function createSideRegistryStore() {
      // Load optimistic cache from localStorage to prevent first-frame flicker;
      // server response immediately replaces it as the source of truth.
      let sessionsMap = new Map();
      try {
        const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
        if (cached && typeof cached === 'object') {
          for (const [k, v] of Object.entries(cached)) {
            if (v && typeof v === 'object' && typeof v.parentSessionId === 'string') {
              sessionsMap.set(k, v);
            }
          }
        }
      } catch {}

      let pendingKnownSets = [];
      let snapshot = {
        sessions: sessionsMap,
        pending: pendingKnownSets,
        synced: false,
      };
      const listeners = new Set();
      const deletedIds = new Set();

      const persistCache = () => {
        try {
          localStorage.setItem(CACHE_KEY, JSON.stringify(Object.fromEntries(sessionsMap.entries())));
        } catch {}
      };

      const notify = () => {
        snapshot = {
          sessions: new Map(sessionsMap),
          pending: [...pendingKnownSets],
          synced: snapshot.synced,
        };
        for (const fn of [...listeners]) fn();
      };

      const replaceFromServer = (rawSessions) => {
        const next = new Map();
        if (rawSessions && typeof rawSessions === 'object') {
          for (const [childId, rec] of Object.entries(rawSessions)) {
            if (rec && typeof rec === 'object' && typeof rec.parentSessionId === 'string') {
              next.set(childId, rec);
            }
          }
        }
        sessionsMap = next;
        snapshot = {
          sessions: new Map(sessionsMap),
          pending: [...pendingKnownSets],
          synced: true,
        };
        persistCache();
        for (const fn of [...listeners]) fn();
      };

      let lastSyncAt = 0;
      let syncInFlight = null;

      const syncFromServer = (force = false) => {
        const now = Date.now();
        if (!force && now - lastSyncAt < 1500 && syncInFlight === null) {
          return Promise.resolve();
        }
        if (syncInFlight) return syncInFlight;
        lastSyncAt = now;
        syncInFlight = apiRequest('/list', { method: 'GET' })
          .then((res) => {
            if (res?.ok && res.sessions) {
              replaceFromServer(res.sessions);
            }
          })
          .catch((err) => {
            console.warn('[dsh-sidechat] syncFromServer failed:', err);
          })
          .finally(() => {
            syncInFlight = null;
          });
        return syncInFlight;
      };

      return {
        getSnapshot: () => snapshot,
        subscribe(fn) {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
        syncFromServer,
        isSideSession(sessionId) {
          return sessionsMap.has(sessionId);
        },
        getRecord(childId) {
          return sessionsMap.get(childId);
        },
        findChildrenOf(parentSessionId) {
          const list = [];
          for (const rec of sessionsMap.values()) {
            if (rec.parentSessionId === parentSessionId) list.push(rec);
          }
          return list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
        },
        beginPending(listSnapshot) {
          const ids = Array.isArray(listSnapshot?.ids)
            ? listSnapshot.ids
            : Object.keys(listSnapshot?.byId || {});
          const known = new Set(ids);
          pendingKnownSets = [...pendingKnownSets, known];
          notify();
          let done = false;
          return () => {
            if (done) return;
            done = true;
            pendingKnownSets = pendingKnownSets.filter((s) => s !== known);
            notify();
          };
        },
        async registerSideSession(childId, parentSessionId, extra = {}) {
          const localRec = {
            childId,
            parentSessionId,
            createdAt: Date.now(),
            ...(extra.topic ? { topic: extra.topic } : {}),
            ...(typeof extra.boundarySeq === 'number' ? { boundarySeq: extra.boundarySeq } : {}),
          };
          sessionsMap.set(childId, localRec);
          persistCache();
          notify();
          try {
            const res = await apiRequest('/register', {
              method: 'POST',
              body: JSON.stringify(localRec),
            });
            if (res?.ok && res.sessions) {
              replaceFromServer(res.sessions);
            }
          } catch (err) {
            console.warn('[dsh-sidechat] registerSideSession failed:', err);
          }
        },
        async updateSideSession(childId, patch) {
          const existing = sessionsMap.get(childId);
          if (existing) {
            sessionsMap.set(childId, { ...existing, ...patch });
            persistCache();
            notify();
          }
          try {
            await apiRequest('/update', {
              method: 'POST',
              body: JSON.stringify({ childId, ...patch }),
            });
          } catch (err) {
            console.warn('[dsh-sidechat] updateSideSession failed:', err);
          }
        },
        async deleteSideSession(childId) {
          if (!childId || deletedIds.has(childId)) return;
          deletedIds.add(childId);
          sessionsMap.delete(childId);
          persistCache();
          notify();
          try {
            await apiRequest('/delete', {
              method: 'POST',
              body: JSON.stringify({ childId }),
            });
          } catch (err) {
            console.warn('[dsh-sidechat] deleteSideSession failed:', err);
          }
        },
      };
    }

    function filterSessionList(list, visibilitySnap) {
      if (!list || typeof list !== 'object') return list;
      if (!Array.isArray(list.ids) || !list.byId || typeof list.byId !== 'object') return list;
      const isHidden = (id) =>
        visibilitySnap.sessions.has(id) ||
        visibilitySnap.pending.some((known) => !known.has(id));
      const anyHidden =
        list.ids.some(isHidden) || Object.keys(list.byId).some(isHidden);
      if (!anyHidden) return list;
      return {
        ...list,
        ids: list.ids.filter((id) => !isHidden(id)),
        byId: Object.fromEntries(
          Object.entries(list.byId).filter(([id]) => !isHidden(id))
        ),
      };
    }

    // =========================================================================
    // 5. Reflow Store (side chat -> main conversation)
    // =========================================================================

    function createReflowStore() {
      let items = [];
      let nextId = 1;
      let version = 0;
      const listeners = new Set();

      try {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (!k || !k.startsWith(REFLOW_KEY_PREFIX)) continue;
          const parsed = JSON.parse(localStorage.getItem(k) || 'null');
          if (!Array.isArray(parsed)) continue;
          for (const item of parsed) {
            if (item && typeof item.id === 'number' && typeof item.sessionId === 'string' && typeof item.text === 'string') {
              items.push(item);
              nextId = Math.max(nextId, item.id + 1);
            }
          }
        }
      } catch {}

      const persist = (sessionId) => {
        try {
          const mine = items.filter((i) => i.sessionId === sessionId);
          const key = REFLOW_KEY_PREFIX + sessionId;
          if (mine.length === 0) localStorage.removeItem(key);
          else localStorage.setItem(key, JSON.stringify(mine));
        } catch {}
      };

      const notify = () => {
        version += 1;
        for (const fn of [...listeners]) fn();
      };

      return {
        getSnapshot: () => version,
        subscribe(fn) {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
        list(sessionId) {
          return items.filter((i) => i.sessionId === sessionId);
        },
        hasSourceKey(sessionId, sourceKey) {
          return items.some((i) => i.sessionId === sessionId && i.sourceKey === sourceKey);
        },
        add(sessionId, sideTitle, text, question, sourceKey) {
          if (sourceKey && items.some((i) => i.sessionId === sessionId && i.sourceKey === sourceKey)) {
            return;
          }
          const item = {
            id: nextId++,
            sessionId,
            sideTitle: sideTitle || '侧边聊天',
            text,
            ...(question && question.trim() ? { question: question.trim() } : {}),
            ...(sourceKey ? { sourceKey } : {}),
            createdAt: Date.now(),
          };
          items = [...items, item];
          persist(sessionId);
          notify();
        },
        remove(id) {
          const target = items.find((i) => i.id === id);
          if (!target) return;
          items = items.filter((i) => i.id !== id);
          persist(target.sessionId);
          notify();
        },
        clearSession(sessionId) {
          if (!items.some((i) => i.sessionId === sessionId)) return;
          items = items.filter((i) => i.sessionId !== sessionId);
          persist(sessionId);
          notify();
        },
      };
    }

    function formatReflowPrefix(items) {
      if (!items || items.length === 0) return '';
      const blocks = items.map((item, idx) => {
        const parts = [];
        if (item.question) parts.push(`【侧边提问】\n${item.question}`);
        parts.push(`【侧边结论】\n${item.text}`);
        return `<sidechat-reflow index="${idx + 1}" title="${String(item.sideTitle || '侧边聊天').replace(/"/g, '&quot;')}">\n${parts.join('\n\n')}\n</sidechat-reflow>`;
      });
      return `${blocks.join('\n\n')}\n\n`;
    }

    // =========================================================================
    // 6. Host Adapters (sessions, sidebarRight, input, models, navigation)
    // =========================================================================

    function currentSessionIdOf(ctx) {
      try {
        const snap = ctx.sessions?.list?.getSnapshot?.();
        if (typeof snap?.current === 'string' && snap.current) return snap.current;
      } catch {}
      try {
        const el = document.querySelector('[data-conversation-session]');
        const attr = el?.getAttribute('data-conversation-session');
        if (attr) return attr;
      } catch {}
      try {
        const m = window.location.pathname.match(/\/sessions\/([^/?#]+)/);
        if (m?.[1]) return decodeURIComponent(m[1]);
      } catch {}
      return '';
    }

    function sidebarRightOf(ctx) {
      try {
        return ctx.get('sidebarRight');
      } catch {
        return undefined;
      }
    }

    function openSession(ctx, sessionId) {
      if (!sessionId) return;
      try {
        if (typeof ctx.sessions?.open === 'function') {
          ctx.sessions.open(sessionId);
          return;
        }
      } catch {}
      try {
        const nav = ctx.get('navigation');
        if (typeof nav?.openSession === 'function') {
          nav.openSession(sessionId);
        }
      } catch {}
    }

    function resolveInput(ctx, sessionId) {
      try {
        if (!sessionId) return undefined;
        const scope = ctx.sessions?.scope?.(sessionId);
        if (!scope) return undefined;
        const conv = ctx.get('conversation');
        const input = conv?.input?.for?.(scope);
        if (!input || typeof input.setDraft !== 'function' || typeof input.submit !== 'function') {
          return undefined;
        }
        return input;
      } catch {
        return undefined;
      }
    }

    function readDraft(input) {
      try {
        const d = input?.state?.getSnapshot?.()?.draft;
        return typeof d === 'string' ? d : '';
      } catch {
        return '';
      }
    }

    function appendDraftToInput(input, text) {
      if (!input || !text) return false;
      try {
        const state = input.state.getSnapshot();
        const cur = typeof state?.draft === 'string' ? state.draft : '';
        const sep = cur.trim() ? '\n\n' : '';
        const nextText = sep + text;
        if (typeof input.insertText === 'function' && typeof state?.draftRev === 'number') {
          return Boolean(input.insertText(nextText, { start: cur.length, end: cur.length, draftRev: state.draftRev }));
        }
        input.setDraft(cur + nextText);
        return true;
      } catch {
        return false;
      }
    }

    function prependTextToInput(input, prefix) {
      if (!input || !prefix) return true;
      try {
        const state = input.state.getSnapshot();
        if (state?.phase !== 'plain') return false;
        const cur = typeof state.draft === 'string' ? state.draft : '';
        if (typeof input.insertText === 'function' && typeof state.draftRev === 'number') {
          return Boolean(input.insertText(prefix, { start: 0, end: 0, draftRev: state.draftRev }));
        }
        input.setDraft(prefix + cur);
        return true;
      } catch {
        return false;
      }
    }

    function focusComposerInside(rootEl) {
      if (!rootEl) return;
      try {
        const editable = rootEl.querySelector('[contenteditable="true"], textarea');
        if (editable && typeof editable.focus === 'function') {
          editable.focus();
        }
      } catch {}
    }

    async function syncModelSelection(ctx, parentSessionId, childId) {
      try {
        const session = ctx.sessions.binding(parentSessionId)?.session;
        const modelSnap = session?.projections?.faceOf?.('modelSelection')?.getSnapshot?.();
        const selection = modelSnap?.next ?? modelSnap?.lastUsed;
        if (!selection?.provider || !selection?.model) return;
        const remote = ctx.get('remote.session') || ctx.get('remote')?.session;
        if (typeof remote?.selectModel === 'function') {
          await remote.selectModel({
            sessionId: childId,
            provider: selection.provider,
            model: selection.model,
            ...(selection.reasoningEffort !== undefined ? { reasoningEffort: selection.reasoningEffort } : {}),
          });
        }
      } catch {}
    }

    function readInheritedBoundary(session) {
      try {
        const entries = session?.eventSource?.getSnapshot?.()?.entries;
        if (!Array.isArray(entries)) return undefined;
        for (let i = entries.length - 1; i >= 0; i--) {
          const ev = entries[i]?.event;
          if (ev?.type === 'session/end-seed' && ev?.data?.inherited === true) {
            return ev.seq;
          }
        }
      } catch {}
      return undefined;
    }

    function extractTextFromLegacyNode(node) {
      if (!node || typeof node !== 'object') return '';
      if (typeof node.text === 'string') return node.text;
      if (typeof node.content === 'string') return node.content;
      if (Array.isArray(node.content)) {
        return node.content
          .filter((p) => p && (p.type === 'text' || typeof p.text === 'string'))
          .map((p) => p.text || '')
          .join('');
      }
      if (Array.isArray(node.blocks)) {
        return node.blocks
          .filter((b) => b && b.kind === 'text' && typeof b.text === 'string')
          .map((b) => b.text)
          .join('');
      }
      return '';
    }

    function collectCompletedReplies(chatState, boundarySeq) {
      const result = [];
      if (!chatState) return result;
      const cutoff = typeof boundarySeq === 'number' ? boundarySeq : -1;
      const legacyNodes = Array.isArray(chatState.legacy?.nodes) ? chatState.legacy.nodes : [];

      // Walk legacy nodes after boundarySeq, pairing user question with final assistant reply
      let currentQuestion = '';
      let pendingReply = null;
      const flush = () => {
        if (pendingReply && pendingReply.text.trim()) {
          result.push(pendingReply);
        }
        pendingReply = null;
      };

      for (const node of legacyNodes) {
        if (!node || typeof node !== 'object') continue;
        const seq = typeof node.seq === 'number' ? node.seq : Infinity;
        if (seq <= cutoff) continue;
        const role = node.role || node.kind;
        if (role === 'user' || role === 'user-message') {
          flush();
          currentQuestion = extractTextFromLegacyNode(node).trim();
        } else if (role === 'assistant' || role === 'assistant-message' || role === 'assistant-step') {
          if (node.streaming || node.interrupted) continue;
          const text = extractTextFromLegacyNode(node).trim();
          if (text) {
            pendingReply = {
              seq,
              messageId: node.messageId || String(seq),
              text,
              question: currentQuestion || undefined,
            };
          }
        }
      }
      flush();
      return result;
    }

    function topicFromText(text) {
      if (!text) return undefined;
      const lines = text
        .split('\n')
        .filter((l) => !l.trimStart().startsWith('>'))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      const chosen = lines || text.replace(/^>\s*/gm, '').replace(/\s+/g, ' ').trim();
      if (!chosen) return undefined;
      const chars = Array.from(chosen);
      return chars.length <= 18 ? chosen : `${chars.slice(0, 18).join('')}…`;
    }

    // =========================================================================
    // 7. Tab Meta & Live Panel Coordination (in-memory per window)
    // =========================================================================

    function createTabMetaStore() {
      const map = new Map(); // `${parentSessionId}:${tabId}` -> { tabId, parentSessionId, childId?, topic?, boundarySeq?, pendingDraft?, number }
      const livePanels = new Map(); // `${parentSessionId}:${tabId}` -> { seedDraft(text), focus() }
      let version = 0;
      const listeners = new Set();

      const keyOf = (parentSessionId, tabId) => `${parentSessionId}:${tabId}`;
      const notify = () => {
        version += 1;
        for (const fn of [...listeners]) fn();
      };

      return {
        getSnapshot: () => version,
        subscribe(fn) {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
        get(parentSessionId, tabId) {
          return map.get(keyOf(parentSessionId, tabId));
        },
        set(parentSessionId, tabId, record, silent = false) {
          map.set(keyOf(parentSessionId, tabId), record);
          if (!silent) notify();
        },
        update(parentSessionId, tabId, mutator) {
          const k = keyOf(parentSessionId, tabId);
          const cur = map.get(k);
          if (!cur) return;
          const next = mutator(cur);
          map.set(k, next);
          notify();
        },
        delete(parentSessionId, tabId) {
          const k = keyOf(parentSessionId, tabId);
          map.delete(k);
          livePanels.delete(k);
          notify();
        },
        nextNumber(parentSessionId) {
          let max = 0;
          for (const rec of map.values()) {
            if (rec.parentSessionId === parentSessionId) {
              max = Math.max(max, rec.number || 0);
            }
          }
          return max + 1;
        },
        registerLive(parentSessionId, tabId, handle) {
          const k = keyOf(parentSessionId, tabId);
          livePanels.set(k, handle);
          return () => {
            if (livePanels.get(k) === handle) livePanels.delete(k);
          };
        },
        getLive(parentSessionId, tabId) {
          return livePanels.get(keyOf(parentSessionId, tabId));
        },
        titleOf(parentSessionId, tabId) {
          const rec = map.get(keyOf(parentSessionId, tabId));
          if (rec?.topic) return `侧边 · ${rec.topic}`;
          if (!rec || rec.number <= 1) return '侧边聊天';
          return `侧边聊天 ${rec.number}`;
        },
      };
    }

    // =========================================================================
    // 8. Side Chat Context & Embedded Conversation Renderer
    // =========================================================================

    const SideContext = createContext(null);

    function SideChatView(props) {
      return h(
        'div',
        { className: 'dsh-sc-chat-view' },
        props.renderSlot('conversation.session', { view: 'chat' })
      );
    }

    function SideConversationContent(props) {
      return props.renderFactorySlot(
        'conversation.content',
        { variant: 'embedded', phase: 'active', hero: false },
        { slots: { views: SideChatView } }
      );
    }

    class PanelErrorBoundary extends Component {
      constructor(props) {
        super(props);
        this.state = { error: null };
      }
      static getDerivedStateFromError(error) {
        return { error: error instanceof Error ? error.message : String(error) };
      }
      render() {
        if (this.state.error) {
          return h(
            'div',
            { className: 'dsh-sc-state' },
            h('div', { className: 'dsh-sc-state-title' }, '侧边聊天渲染出错'),
            h('div', { className: 'dsh-sc-state-detail' }, this.state.error)
          );
        }
        return this.props.children;
      }
    }

    // =========================================================================
    // 9. Side Chat Panel Component
    // =========================================================================

    function SideChatPanel({
      ctx,
      parentSessionId,
      nativeTab,
      tabMetaStore,
      registry,
      reflowStore,
      toastStore,
      SessionProvider,
      renderSlot,
    }) {
      const tabId = nativeTab.id;
      const rootRef = useRef(null);
      const forkStartedRef = useRef(false);
      const [forkError, setForkError] = useState(null);
      const [reference, setReference] = useState(undefined);

      useSyncExternalStore(tabMetaStore.subscribe, tabMetaStore.getSnapshot);
      useSyncExternalStore(reflowStore.subscribe, reflowStore.getSnapshot);

      const meta = tabMetaStore.get(parentSessionId, tabId);
      const childId = meta?.childId;
      const boundarySeq = meta?.boundarySeq;

      // 1. Fork or create side session on first mount if childId is not yet assigned
      useEffect(() => {
        if (childId || forkStartedRef.current) return;
        forkStartedRef.current = true;
        let cancelled = false;

        (async () => {
          const endPending = registry.beginPending(ctx.sessions.list.getSnapshot());
          let createdId = null;
          let detectedBoundary;
          try {
            try {
              createdId = await ctx.sessions.fork({ sessionId: parentSessionId });
            } catch (forkErr) {
              const msg = forkErr instanceof Error ? forkErr.message : String(forkErr);
              if (/fork-unavailable|no completed turn/i.test(msg)) {
                const parentSummary = ctx.sessions.list.getSnapshot().byId?.[parentSessionId];
                const cwd = typeof parentSummary?.cwd === 'string' ? parentSummary.cwd : undefined;
                createdId = await ctx.sessions.create(cwd ? { cwd } : {});
                detectedBoundary = -1;
              } else {
                throw forkErr;
              }
            }

            // Immediately register on server so it is marked as a side session across all browsers
            await registry.registerSideSession(createdId, parentSessionId, {
              boundarySeq: detectedBoundary,
            });

            // If the tab was already closed while forking, immediately purge the newly created session!
            if (cancelled || nativeTab.signal?.aborted) {
              await registry.deleteSideSession(createdId);
              return;
            }

            tabMetaStore.update(parentSessionId, tabId, (cur) => ({
              ...cur,
              childId: createdId,
              ...(detectedBoundary !== undefined ? { boundarySeq: detectedBoundary } : {}),
            }));

            // Best-effort sync model selection from parent session
            void syncModelSelection(ctx, parentSessionId, createdId);
          } catch (err) {
            if (!cancelled) {
              setForkError(err instanceof Error ? err.message : String(err));
            }
          } finally {
            endPending();
          }
        })();

        return () => {
          cancelled = true;
        };
      }, [ctx, parentSessionId, tabId, childId, nativeTab.signal, registry, tabMetaStore]);

      // 2. Retain the child session while this panel is mounted
      useEffect(() => {
        if (!childId) return;
        const acquired = ctx.sessions.retain?.(childId, { source: PLUGIN_ID });
        setReference(acquired);
        // Ensure not archived if somehow archived
        if (typeof ctx.workspaces?.unarchiveSession === 'function') {
          void ctx.workspaces.unarchiveSession(childId).catch(() => {});
        }
        let active = true;
        void acquired?.ready
          ?.then(() => {
            const binding = acquired?.binding ?? ctx.sessions.binding(childId);
            return binding?.session?.open?.();
          })
          .catch((err) => {
            if (active) setForkError(String(err));
          });
        return () => {
          active = false;
          acquired?.release?.();
        };
      }, [ctx, childId]);

      // 3. Apply pendingDraft once child session input is ready
      const pendingDraft = meta?.pendingDraft;
      useEffect(() => {
        if (!childId || !pendingDraft) return;
        let attempts = 0;
        let timer = null;
        const tryApply = () => {
          const input = resolveInput(ctx, childId);
          if (input) {
            if (appendDraftToInput(input, pendingDraft)) {
              tabMetaStore.update(parentSessionId, tabId, (cur) => ({
                ...cur,
                pendingDraft: undefined,
              }));
              requestAnimationFrame(() => focusComposerInside(rootRef.current));
              return;
            }
          }
          if (++attempts < 25) {
            timer = setTimeout(tryApply, 120);
          }
        };
        tryApply();
        return () => {
          if (timer) clearTimeout(timer);
        };
      }, [ctx, childId, pendingDraft, parentSessionId, tabId, tabMetaStore]);

      // 4. Register live panel handle so selection-Q&A can inject text directly
      useEffect(() => {
        return tabMetaStore.registerLive(parentSessionId, tabId, {
          seedDraft(text) {
            const curChild = tabMetaStore.get(parentSessionId, tabId)?.childId;
            const input = curChild ? resolveInput(ctx, curChild) : undefined;
            if (input && appendDraftToInput(input, text)) {
              requestAnimationFrame(() => focusComposerInside(rootRef.current));
              return;
            }
            tabMetaStore.update(parentSessionId, tabId, (cur) => ({
              ...cur,
              pendingDraft: cur.pendingDraft ? `${cur.pendingDraft}\n\n${text}` : text,
            }));
          },
          focus() {
            requestAnimationFrame(() => focusComposerInside(rootRef.current));
          },
        });
      }, [ctx, parentSessionId, tabId, tabMetaStore]);

      // 5. Subscribe to child session & parent session state
      const childBinding = childId ? ctx.sessions.binding(childId) : undefined;
      const childSession = childBinding?.session;
      const childSnap = useSyncExternalStore(
        useCallback((fn) => childSession?.subscribe?.(fn) ?? NOOP, [childSession]),
        () => childSession?.getSnapshot?.() ?? null
      );

      const parentBinding = ctx.sessions.binding(parentSessionId);
      const parentSession = parentBinding?.session;
      const parentSnap = useSyncExternalStore(
        useCallback((fn) => parentSession?.subscribe?.(fn) ?? NOOP, [parentSession]),
        () => parentSession?.getSnapshot?.() ?? null
      );

      // Extract chat state for topic auto-naming and "Reflow All"
      const uiConv = ctx.get('uiConversation');
      const chatTarget = useMemo(() => {
        if (!childBinding || !uiConv?.binding) return undefined;
        try {
          return uiConv.binding(childBinding)?.target?.('chat');
        } catch {
          return undefined;
        }
      }, [uiConv, childBinding]);

      const chatState = useSyncExternalStore(
        useCallback((fn) => chatTarget?.subscribe?.(fn) ?? NOOP, [chatTarget]),
        () => chatTarget?.getSnapshot?.() ?? null
      );

      // Update topic from first user message after fork boundary
      useEffect(() => {
        if (!childId || meta?.topic) return;
        const nodes = chatState?.legacy?.nodes;
        if (!Array.isArray(nodes)) return;
        const cutoff = typeof boundarySeq === 'number' ? boundarySeq : -1;
        const firstUser = nodes.find(
          (n) => (n?.role === 'user' || n?.kind === 'user-message') && (n.seq ?? Infinity) > cutoff
        );
        if (!firstUser) return;
        const topic = topicFromText(extractTextFromLegacyNode(firstUser));
        if (topic) {
          tabMetaStore.update(parentSessionId, tabId, (cur) => (cur.topic ? cur : { ...cur, topic }));
          void registry.updateSideSession(childId, { topic });
        }
      }, [chatState, childId, meta?.topic, boundarySeq, parentSessionId, tabId, tabMetaStore, registry]);

      // Also reactively read boundarySeq from childSession.eventSource; always prefer
      // the larger seq so an older off-by-one saved value upgrades cleanly.
      const observedBoundary = useSyncExternalStore(
        useCallback((fn) => childSession?.eventSource?.subscribe?.(fn) ?? NOOP, [childSession]),
        () => readInheritedBoundary(childSession)
      );
      const effectiveBoundarySeq =
        boundarySeq !== undefined && observedBoundary !== undefined
          ? Math.max(boundarySeq, observedBoundary)
          : boundarySeq ?? observedBoundary;
      useEffect(() => {
        if (childId && observedBoundary !== undefined && (boundarySeq === undefined || observedBoundary > boundarySeq)) {
          tabMetaStore.update(parentSessionId, tabId, (cur) =>
            cur.boundarySeq === undefined || observedBoundary > cur.boundarySeq
              ? { ...cur, boundarySeq: observedBoundary }
              : cur
          );
          void registry.updateSideSession(childId, { boundarySeq: observedBoundary });
        }
      }, [childId, boundarySeq, observedBoundary, parentSessionId, tabId, tabMetaStore, registry]);

      const completedReplies = useMemo(
        () => collectCompletedReplies(chatState, effectiveBoundarySeq),
        [chatState, effectiveBoundarySeq]
      );

      const title = tabMetaStore.titleOf(parentSessionId, tabId);
      const running = childSnap?.running === true;
      const parentRunning = parentSnap?.running === true;

      const allReflowed =
        completedReplies.length > 0 &&
        completedReplies.every((r) => reflowStore.hasSourceKey(parentSessionId, `${childId}:${r.seq}`));

      const handleReflowAll = () => {
        if (!childId || completedReplies.length === 0) return;
        let added = 0;
        for (const r of completedReplies) {
          const sourceKey = `${childId}:${r.seq}`;
          if (!reflowStore.hasSourceKey(parentSessionId, sourceKey)) {
            reflowStore.add(parentSessionId, title, r.text, r.question, sourceKey);
            added++;
          }
        }
        if (added > 0) {
          toastStore.show(`已将 ${added} 条侧边结论加入主对话待回流区`);
        }
      };

      const sideContextValue = useMemo(
        () => ({
          childId,
          parentSessionId,
          title,
          boundarySeq: effectiveBoundarySeq,
          reflowStore,
          toastStore,
        }),
        [childId, parentSessionId, title, effectiveBoundarySeq, reflowStore, toastStore]
      );

      if (forkError) {
        return h(
          'div',
          { className: 'dsh-sc-host', 'data-dsh-sidechat-panel': '' },
          h(
            'div',
            { className: 'dsh-sc-state' },
            h('div', { className: 'dsh-sc-state-title' }, '创建侧边聊天失败'),
            h('div', { className: 'dsh-sc-state-detail' }, forkError)
          )
        );
      }

      if (!childId || !reference) {
        return h(
          'div',
          { className: 'dsh-sc-host', 'data-dsh-sidechat-panel': '' },
          h(
            'div',
            { className: 'dsh-sc-state' },
            h('div', { className: 'dsh-sc-state-title' }, '正在准备侧边聊天…')
          )
        );
      }

      return h(
        'div',
        {
          ref: rootRef,
          className: 'dsh-sc-host',
          'data-dsh-sidechat-panel': childId,
        },
        h(
          'div',
          { className: 'dsh-sc-toolbar' },
          h(
            'div',
            { className: 'dsh-sc-toolbar-left' },
            h(
              'span',
              {
                className: 'dsh-sc-badge',
                title: '已继承主会话上下文（只读模式），关闭标签页后自动清除数据',
              },
              h('span', {
                className: 'dsh-sc-dot',
                'data-running': parentRunning ? 'true' : 'false',
              }),
              parentRunning ? '只读侧边 · 主会话运行中' : '只读侧边 · 主会话空闲'
            )
          ),
          h(
            'div',
            { className: 'dsh-sc-toolbar-right' },
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-sc-btn',
                disabled: running || completedReplies.length === 0 || allReflowed,
                title: '将本侧边聊天的结论回流至主对话',
                onClick: handleReflowAll,
              },
              h(allReflowed ? CheckIcon : ReflowIcon, { size: 13 }),
              allReflowed ? '已全部回流' : '回流至主对话'
            )
          )
        ),
        h(
          'div',
          { className: 'dsh-sc-conversation' },
          h(
            SideContext.Provider,
            { value: sideContextValue },
            h(SessionProvider, { session: reference }, renderSlot('sidechat.conversation', {}))
          )
        )
      );
    }

    // =========================================================================
    // 10. Native Tab Wrapper (handles meta reconciliation & close -> purge!)
    // =========================================================================

    function useReconciledTabMeta(nativeTab, parentSessionId, tabMetaStore, registry, toastStore) {
      const tabId = nativeTab.id;
      const existing = tabMetaStore.get(parentSessionId, tabId);
      const createdRef = useRef(false);

      if (!existing && !nativeTab.signal?.aborted) {
        const params = nativeTab.navigation?.params && typeof nativeTab.navigation.params === 'object'
          ? nativeTab.navigation.params
          : {};
        const record = {
          tabId,
          parentSessionId: typeof params.parentSessionId === 'string' ? params.parentSessionId : parentSessionId,
          ...(typeof params.childId === 'string' && params.childId ? { childId: params.childId } : {}),
          ...(typeof params.pendingDraft === 'string' && params.pendingDraft ? { pendingDraft: params.pendingDraft } : {}),
          ...(typeof params.topic === 'string' && params.topic ? { topic: params.topic } : {}),
          ...(typeof params.boundarySeq === 'number' ? { boundarySeq: params.boundarySeq } : {}),
          number: tabMetaStore.nextNumber(parentSessionId),
        };
        tabMetaStore.set(parentSessionId, tabId, record, true);
        createdRef.current = true;
      }

      useSyncExternalStore(tabMetaStore.subscribe, tabMetaStore.getSnapshot);

      useEffect(() => {
        if (createdRef.current) {
          createdRef.current = false;
          tabMetaStore.update(parentSessionId, tabId, (cur) => ({ ...cur }));
        }
      }, [parentSessionId, tabId, tabMetaStore]);

      // CRITICAL: When user closes the side chat tab (nativeTab.signal aborts),
      // immediately delete the side session data on the server!
      useEffect(() => {
        const onAbort = () => {
          const cur = tabMetaStore.get(parentSessionId, tabId);
          tabMetaStore.delete(parentSessionId, tabId);
          if (cur?.childId) {
            void registry.deleteSideSession(cur.childId).then(() => {
              toastStore.show('已关闭侧边聊天并清除会话数据');
            });
          }
        };
        if (nativeTab.signal?.aborted) {
          onAbort();
          return;
        }
        nativeTab.signal?.addEventListener?.('abort', onAbort, { once: true });
        return () => {
          nativeTab.signal?.removeEventListener?.('abort', onAbort);
        };
      }, [nativeTab.signal, parentSessionId, tabId, tabMetaStore, registry, toastStore]);

      return tabMetaStore.get(parentSessionId, tabId);
    }

    // =========================================================================
    // 11. Open / Focus Side Chat Orchestration
    // =========================================================================

    function openOrFocusSideChat(ctx, parentSessionId, tabMetaStore, registry, options = {}) {
      if (!parentSessionId) return false;
      const sidebar = sidebarRightOf(ctx);
      if (!sidebar || typeof sidebar.openTab !== 'function') return false;

      const { draftText, forceNew = false, restoreChildId } = options;

      // 1. Check existing open sidechat tabs in this parent session
      const existingTabs = (sidebar.tabsIn?.(parentSessionId) || []).filter(
        (t) => t.kind === SIDE_TAB_KIND
      );

      if (!forceNew && existingTabs.length > 0) {
        let target = existingTabs[existingTabs.length - 1];
        if (restoreChildId) {
          const matched = existingTabs.find(
            (t) => tabMetaStore.get(parentSessionId, t.id)?.childId === restoreChildId
          );
          if (matched) target = matched;
        } else {
          const active = sidebar.active?.();
          if (active && existingTabs.some((t) => t.id === active.id)) {
            target = existingTabs.find((t) => t.id === active.id);
          }
        }
        if (draftText) {
          const live = tabMetaStore.getLive(parentSessionId, target.id);
          if (live) {
            live.seedDraft(draftText);
          } else {
            tabMetaStore.update(parentSessionId, target.id, (cur) => ({
              ...cur,
              pendingDraft: cur.pendingDraft ? `${cur.pendingDraft}\n\n${draftText}` : draftText,
            }));
          }
        }
        try {
          sidebar.focus?.(target.id);
        } catch {}
        return true;
      }

      // 2. If not forcing new, check if server already has an active side session for this parent
      //    (e.g., opened in another browser or after page reload)
      let childToRestore = restoreChildId;
      let restoredMeta = null;
      if (!forceNew && !childToRestore) {
        const serverChildren = registry.findChildrenOf(parentSessionId);
        if (serverChildren.length > 0) {
          restoredMeta = serverChildren[serverChildren.length - 1];
          childToRestore = restoredMeta.childId;
        }
      } else if (childToRestore) {
        restoredMeta = registry.getRecord(childToRestore) || null;
      }

      const params = {
        parentSessionId,
        ...(childToRestore ? { childId: childToRestore } : {}),
        ...(restoredMeta?.topic ? { topic: restoredMeta.topic } : {}),
        ...(typeof restoredMeta?.boundarySeq === 'number' ? { boundarySeq: restoredMeta.boundarySeq } : {}),
        ...(draftText ? { pendingDraft: draftText } : {}),
      };

      sidebar.openTab(SIDE_TAB_KIND, { params });
      return true;
    }

    // =========================================================================
    // 12. Lightweight Text Selection Q&A Toolbar (Zero MutationObservers!)
    // =========================================================================

    function formatSelectionQuote(text) {
      const cleaned = text.trim();
      const quoted = cleaned
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n');
      return `${quoted}\n\n`;
    }

    function captureMainSelection(ctx, registry) {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
      const text = sel.toString().trim();
      if (!text) return null;

      const range = sel.getRangeAt(0);
      const container =
        range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
          ? range.commonAncestorContainer
          : range.commonAncestorContainer.parentElement;
      if (!container) return null;

      // Exclude selections inside our own UI, sidechat panel, or editable inputs
      if (
        container.closest('[data-dsh-sidechat-toolbar]') ||
        container.closest('[data-dsh-sidechat-panel]') ||
        container.closest('textarea, input, [contenteditable="true"]')
      ) {
        return null;
      }

      // Must be inside a main conversation session area
      const convEl = container.closest('[data-conversation-session]');
      if (!convEl) return null;

      const sessionId = convEl.getAttribute('data-conversation-session') || currentSessionIdOf(ctx);
      if (!sessionId || registry.isSideSession(sessionId)) return null;

      const rect = range.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) return null;

      return {
        text,
        sessionId,
        left: Math.min(Math.max(rect.left + rect.width / 2, 110), window.innerWidth - 110),
        top: Math.max(rect.top - 8, 48),
      };
    }

    function SelectionOverlay({ ctx, tabMetaStore, registry, toastStore }) {
      const [selSnap, setSelSnap] = useState(null);
      const toastMsg = useSyncExternalStore(toastStore.subscribe, toastStore.getSnapshot);

      useEffect(() => {
        let timer = null;
        const recompute = () => {
          const next = captureMainSelection(ctx, registry);
          setSelSnap((prev) => {
            if (!next && !prev) return prev;
            if (
              prev &&
              next &&
              prev.text === next.text &&
              prev.sessionId === next.sessionId &&
              Math.abs(prev.left - next.left) < 2 &&
              Math.abs(prev.top - next.top) < 2
            ) {
              return prev;
            }
            return next;
          });
        };

        const onSelectionChange = () => {
          if (timer) clearTimeout(timer);
          timer = setTimeout(recompute, 150);
        };

        const onMouseDown = (ev) => {
          if (ev.target instanceof Element && ev.target.closest('[data-dsh-sidechat-toolbar]')) {
            return;
          }
          setSelSnap(null);
        };

        const onScroll = () => {
          setSelSnap(null);
        };

        document.addEventListener('mouseup', recompute);
        document.addEventListener('keyup', onSelectionChange);
        document.addEventListener('selectionchange', onSelectionChange);
        document.addEventListener('mousedown', onMouseDown);
        window.addEventListener('scroll', onScroll, true);

        return () => {
          if (timer) clearTimeout(timer);
          document.removeEventListener('mouseup', recompute);
          document.removeEventListener('keyup', onSelectionChange);
          document.removeEventListener('selectionchange', onSelectionChange);
          document.removeEventListener('mousedown', onMouseDown);
          window.removeEventListener('scroll', onScroll, true);
        };
      }, [ctx, registry]);

      const handleAskInSide = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (!selSnap) return;
        const draft = formatSelectionQuote(selSnap.text);
        const ok = openOrFocusSideChat(ctx, selSnap.sessionId, tabMetaStore, registry, {
          draftText: draft,
        });
        if (!ok) {
          toastStore.show('当前无法打开侧边聊天栏');
        }
        window.getSelection()?.removeAllRanges?.();
        setSelSnap(null);
      };

      const handleQuoteToMain = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (!selSnap) return;
        const input = resolveInput(ctx, selSnap.sessionId);
        if (typeof input?.insertQuote === 'function') {
          input.insertQuote(selSnap.text);
        } else if (input) {
          appendDraftToInput(input, formatSelectionQuote(selSnap.text));
        }
        window.getSelection()?.removeAllRanges?.();
        setSelSnap(null);
      };

      return ReactDOM.createPortal(
        h(
          React.Fragment,
          null,
          selSnap &&
            h(
              'div',
              {
                className: 'dsh-sc-sel-toolbar',
                'data-dsh-sidechat-toolbar': '',
                style: { left: `${selSnap.left}px`, top: `${selSnap.top}px` },
              },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-sc-sel-btn',
                  onMouseDown: (e) => e.preventDefault(),
                  onClick: handleAskInSide,
                },
                h(SideChatIcon, { size: 13 }),
                '侧边提问'
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-sc-sel-btn',
                  onMouseDown: (e) => e.preventDefault(),
                  onClick: handleQuoteToMain,
                },
                '引用'
              )
            ),
          toastMsg && h('div', { className: 'dsh-sc-toast', role: 'status' }, toastMsg)
        ),
        document.body
      );
    }

    // =========================================================================
    // 13. Reflow Action on Side Assistant Messages & Main Composer Dock/Submit
    // =========================================================================

    function SideReflowActionButton(props) {
      const side = useContext(SideContext);
      const chatState = props.useChat ? props.useChat((s) => s) : null;
      const reflowTick = useSyncExternalStore(
        side?.reflowStore?.subscribe ?? (() => NOOP),
        side?.reflowStore?.getSnapshot ?? (() => 0)
      );
      void reflowTick;

      if (!side || !side.childId || !chatState) return null;

      const replies = collectCompletedReplies(chatState, side.boundarySeq);
      const match = replies.find((r) => r.messageId === props.messageId);
      if (!match) return null;

      const sourceKey = `${side.childId}:${match.seq}`;
      const added = side.reflowStore.hasSourceKey(side.parentSessionId, sourceKey);
      const label = added ? '已加入主对话回流区' : '回流至主对话';

      return h(
        'button',
        {
          type: 'button',
          className: 'dsh-sc-reflow-action',
          title: label,
          'aria-label': label,
          'aria-pressed': added,
          disabled: added,
          onClick: () => {
            side.reflowStore.add(
              side.parentSessionId,
              side.title,
              match.text,
              match.question,
              sourceKey
            );
            side.toastStore.show('已加入主对话待回流区，发送时自动携带');
          },
        },
        h(added ? CheckIcon : ReflowIcon, { size: 16 })
      );
    }

    function createReflowDockComponent(ctx, reflowStore) {
      return function ReflowDock(props) {
        useSyncExternalStore(reflowStore.subscribe, reflowStore.getSnapshot);
        const [expandedId, setExpandedId] = useState(null);
        const sessionId = props?.sessionId || currentSessionIdOf(ctx);
        if (!sessionId) return null;

        const items = reflowStore.list(sessionId);
        if (items.length === 0) return null;

        const expandedItem = items.find((i) => i.id === expandedId) || null;

        return h(
          'div',
          { className: 'dsh-sc-dock' },
          h(
            'div',
            { className: 'dsh-sc-dock-bar' },
            items.map((item) => {
              const preview = item.text.replace(/\s+/g, ' ').trim();
              const snippet = preview.length > 28 ? `${preview.slice(0, 28)}…` : preview;
              return h(
                'span',
                { key: item.id, className: 'dsh-sc-chip' },
                h(ReflowIcon, { size: 12 }),
                h(
                  'span',
                  {
                    className: 'dsh-sc-chip-text',
                    title: '点击预览待回流内容',
                    onClick: () => setExpandedId((cur) => (cur === item.id ? null : item.id)),
                  },
                  `${item.sideTitle}: ${snippet}`
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-sc-chip-rm',
                    title: '移除此条回流',
                    'aria-label': '移除',
                    onClick: () => reflowStore.remove(item.id),
                  },
                  '×'
                )
              );
            }),
            items.length > 1 &&
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-sc-btn',
                  onClick: () => reflowStore.clearSession(sessionId),
                },
                '清空回流'
              )
          ),
          expandedItem &&
            h(
              'div',
              { className: 'dsh-sc-dock-preview' },
              expandedItem.question ? `问：${expandedItem.question}\n\n答：${expandedItem.text}` : expandedItem.text
            )
        );
      };
    }

    function findSendButtonInCard(rootEl) {
      if (!rootEl) return null;
      const buttons = rootEl.querySelectorAll('button');
      for (const btn of buttons) {
        if (btn.hasAttribute('data-dsh-sc-submit')) continue;
        const label = (btn.getAttribute('aria-label') || btn.getAttribute('title') || '').toLowerCase();
        if (label.includes('send') || label.includes('发送') || label.includes('queue') || label.includes('steer')) {
          return btn;
        }
      }
      return null;
    }

    function registerComposerReflowInterceptor(ctx, reflowStore) {
      const slots = ctx.slots;
      if (typeof slots?.entries !== 'function' || typeof slots?.subscribe !== 'function') return;

      function WrappedComposer({ Original, props }) {
        useSyncExternalStore(reflowStore.subscribe, reflowStore.getSnapshot);
        const inputSnap = props.useInput ? props.useInput((s) => s) : undefined;
        const sessionSnap = props.useSession ? props.useSession((s) => s) : undefined;
        const busyMode = props.useBusyEnter ? props.useBusyEnter((m) => m) : 'queue';
        const sessionId = props.sessionId || currentSessionIdOf(ctx);
        const reflowItems = sessionId ? reflowStore.list(sessionId) : [];
        const hasReflow = reflowItems.length > 0;
        const draftEmpty = !inputSnap?.draft?.trim() && (inputSnap?.attachmentIds || inputSnap?.imageIds || []).length === 0;
        const reflowOnly = hasReflow && draftEmpty;

        const rootRef = useRef(null);
        const [seat] = useState(() => document.createElement('span'));
        const [nativeBtn, setNativeBtn] = useState(null);

        const submitWithReflow = useCallback(
          (nativeSubmit, mode, source) => {
            const currentItems = sessionId ? reflowStore.list(sessionId) : [];
            if (currentItems.length === 0) {
              nativeSubmit(mode, source);
              return;
            }
            const input = resolveInput(ctx, sessionId);
            if (!input) {
              nativeSubmit(mode, source);
              return;
            }
            const state = input.state.getSnapshot();
            if (state.phase !== 'plain' || (state.draft || '').trimStart().startsWith('/')) {
              nativeSubmit(mode, source);
              return;
            }
            const prefix = formatReflowPrefix(currentItems);
            if (prependTextToInput(input, prefix)) {
              reflowStore.clearSession(sessionId);
            }
            nativeSubmit(mode, source);
          },
          [sessionId]
        );

        const keyboard = useMemo(() => {
          if (!props.keyboard) return props.keyboard;
          return new Proxy(props.keyboard, {
            get(target, prop) {
              if (prop === 'submit') {
                return (mode, source) => submitWithReflow(target.submit.bind(target), mode, source);
              }
              if (prop === 'steerQueue' && hasReflow) {
                return () =>
                  submitWithReflow(
                    target.submit.bind(target),
                    busyMode === 'queue' ? 'steer' : 'queue',
                    'enter'
                  );
              }
              const val = Reflect.get(target, prop, target);
              return typeof val === 'function' ? val.bind(target) : val;
            },
          });
        }, [props.keyboard, hasReflow, busyMode, submitWithReflow]);

        useLayoutEffect(() => {
          if (!reflowOnly || !rootRef.current) return;
          const btn = findSendButtonInCard(rootRef.current);
          if (!btn) return;
          setNativeBtn(btn);
          seat.style.display = 'contents';
          btn.parentElement?.append(seat);
          if (!sessionSnap?.running) btn.setAttribute('data-dsh-sc-hidden-send', '');
          return () => {
            btn.removeAttribute('data-dsh-sc-hidden-send');
            seat.remove();
          };
        }, [reflowOnly, sessionSnap?.running, sessionId, seat]);

        const mode = sessionSnap?.running ? busyMode : undefined;

        return h(
          'div',
          { className: 'dsh-sc-composer-host', ref: rootRef },
          h(Original, { ...props, keyboard }),
          reflowOnly &&
            nativeBtn &&
            ReactDOM.createPortal(
              h(
                'button',
                {
                  type: 'button',
                  'data-dsh-sc-submit': '',
                  className: nativeBtn.className,
                  title: '发送回流结论至主对话',
                  'aria-label': '发送回流结论至主对话',
                  onClick: () => keyboard?.submit?.(mode, 'click'),
                },
                h(SendUpIcon, { size: 18 })
              ),
              seat
            )
        );
      }

      slots.inject('conversation.composer.bar', () => {
        const patched = new Map();
        const patch = () => {
          for (const entry of slots.entries('conversation.composer.bar')) {
            if (patched.has(entry) || typeof entry.component !== 'function') continue;
            const Original = entry.component;
            const Wrapped = (props) => h(WrappedComposer, { Original, props });
            try {
              entry.component = Wrapped;
              patched.set(entry, { original: Original, wrapped: Wrapped });
            } catch {}
          }
        };
        patch();
        const off = slots.subscribe('conversation.composer.bar', patch);
        return () => {
          off();
          for (const [entry, info] of patched) {
            if (entry.component === info.wrapped) entry.component = info.original;
          }
        };
      });
    }

    // =========================================================================
    // 14. Left Session List Filter & Main-Session-Only Entry Guard
    // =========================================================================

    function registerSessionListFilter(ctx, registry) {
      const SLOT = 'sidebar.workspaces';
      const slots = ctx.slots;
      if (typeof slots?.entries !== 'function' || typeof slots?.subscribe !== 'function') return;

      slots.inject(SLOT, () => {
        const patched = new Map();
        const patch = () => {
          for (const entry of slots.entries(SLOT)) {
            if (patched.has(entry) || typeof entry.component !== 'function') continue;
            if (!entry.children?.['sidebar.workspaces.directoryFlow']) continue;
            const Original = entry.component;

            function Projection({ props, useSessions }) {
              const all = useSessions((v) => v);
              const vis = useSyncExternalStore(registry.subscribe, registry.getSnapshot);
              const visible = useMemo(() => filterSessionList(all, vis), [all, vis]);
              const projected = useCallback((selector) => selector(visible), [visible]);
              return h(Original, { ...props, useSessions: projected });
            }

            function FilteredWorkspace(props) {
              return typeof props.useSessions === 'function'
                ? h(Projection, { props, useSessions: props.useSessions })
                : h(Original, props);
            }

            try {
              entry.component = FilteredWorkspace;
              patched.set(entry, { original: Original, wrapped: FilteredWorkspace });
            } catch {}
          }
        };
        patch();
        const off = slots.subscribe(SLOT, patch);
        const wake = slots.register(
          { name: SLOT, priority: 10000, id: 'dsh-sidechat-list-filter-wake' },
          () => null
        );
        return () => {
          off();
          for (const [entry, info] of patched) {
            if (entry.component === info.wrapped) entry.component = info.original;
          }
          wake();
        };
      });
    }

    function registerMainEntryGuard(ctx, registry, tabMetaStore, toastStore) {
      let redirecting = false;
      const check = () => {
        if (redirecting) return;
        const curId = currentSessionIdOf(ctx);
        if (!curId) return;
        const rec = registry.getRecord(curId);
        if (!rec || !rec.parentSessionId || rec.parentSessionId === curId) return;
        redirecting = true;
        try {
          openSession(ctx, rec.parentSessionId);
          setTimeout(() => {
            openOrFocusSideChat(ctx, rec.parentSessionId, tabMetaStore, registry, {
              restoreChildId: rec.childId,
            });
            toastStore.show('侧边会话仅能从主会话的侧边栏进入，已为您跳转回主会话');
          }, 180);
        } finally {
          setTimeout(() => {
            redirecting = false;
          }, 400);
        }
      };

      const offList = ctx.sessions?.list?.subscribe?.(check) ?? NOOP;
      const offReg = registry.subscribe(check);
      window.addEventListener('popstate', check);
      check();

      return () => {
        offList();
        offReg();
        window.removeEventListener('popstate', check);
      };
    }

    // =========================================================================
    // 14.5 Side Chat History Hider (Clean Initial View, Zero Inherited DOM)
    // =========================================================================

    function nodeSeqOf(node) {
      if (!node || typeof node !== 'object') return undefined;
      if (typeof node.anchorSeq === 'number') return node.anchorSeq;
      if (typeof node.seq === 'number') return node.seq;
      if (typeof node.data?.finalNode?.seq === 'number') return node.data.finalNode.seq;
      if (typeof node.location?.turn?.start?.seq === 'number') return node.location.turn.start.seq;
      return undefined;
    }

    function entrySeqAfterBoundary(entry, nodeStore, groupedView, boundarySeq) {
      if (typeof boundarySeq !== 'number') return false;
      if (!entry || typeof entry !== 'object') return false;
      if (entry.kind === 'node') {
        const seq = nodeSeqOf(nodeStore?.get?.(entry.key));
        return typeof seq === 'number' && seq > boundarySeq;
      }
      if (entry.kind === 'group') {
        const group = groupedView?.groupSource?.(entry.key)?.getSnapshot?.();
        const keys = group?.nodeKeys ?? group?.keys ?? group?.members ?? entry.keys;
        if (Array.isArray(keys) && keys.length > 0) {
          return keys.some((item) => {
            const k = typeof item === 'string' ? item : item?.key;
            const seq = nodeSeqOf(k ? nodeStore?.get?.(k) : item);
            return typeof seq === 'number' && seq > boundarySeq;
          });
        }
        if (typeof group?.anchorSeq === 'number') return group.anchorSeq > boundarySeq;
        if (typeof entry.anchorSeq === 'number') return entry.anchorSeq > boundarySeq;
        if (typeof entry.endSeq === 'number') return entry.endSeq > boundarySeq;
        return false;
      }
      return false;
    }

    function registerSideHistoryHider(ctx) {
      const slots = ctx.slots;
      if (typeof slots?.entries !== 'function' || typeof slots?.subscribe !== 'function') return;

      // Wrap `conversation.view` (id: 'chat') directly so we intercept ALL data
      // sources (`useChat`, `useConversation`, `useSession`, `useProjection`, and
      // `renderSlot('conversation.chat.flow')`) before ChatView mounts any old nodes.
      slots.inject('conversation.view', () => {
        const patched = new Map();
        const patch = () => {
          for (const entry of slots.entries('conversation.view')) {
            if (entry.options?.id !== 'chat' || entry.options?.priority === 10000 || patched.has(entry)) continue;
            if (typeof entry.component !== 'function') continue;
            const Original = entry.component;

            function SideScopedView(props) {
              const side = useContext(SideContext);
              const boundarySeq = side?.boundarySeq;

              const wrappedUseSession = useCallback(
                (selector) =>
                  props.useSession((snap) =>
                    selector(snap && snap.hasMore ? { ...snap, hasMore: false } : snap)
                  ),
                [props.useSession]
              );

              const wrappedUseProjection = useCallback(
                (name) => {
                  const val = props.useProjection ? props.useProjection(name) : undefined;
                  return name === 'turnOutline' ? undefined : val;
                },
                [props.useProjection]
              );

              const rawNodes = props.useChat ? props.useChat((s) => s.nodes) : null;

              const wrappedUseChat = useCallback(
                (selector) =>
                  props.useChat((snap) => {
                    if (!snap) return selector(snap);
                    const filteredOrder =
                      typeof boundarySeq === 'number' && Array.isArray(snap.order)
                        ? snap.order.filter((key) => {
                            const seq = nodeSeqOf(snap.nodes?.get?.(key));
                            return typeof seq === 'number' && seq > boundarySeq;
                          })
                        : [];
                    const filteredNav = snap.navigation
                      ? {
                          ...snap.navigation,
                          items: () => {
                            const items = snap.navigation.items?.() ?? [];
                            if (typeof boundarySeq !== 'number') return [];
                            return items.filter((item) => {
                              const seq = nodeSeqOf(snap.nodes?.get?.(item?.anchorKey));
                              return typeof seq === 'number' && seq > boundarySeq;
                            });
                          },
                        }
                      : snap.navigation;
                    return selector({
                      ...snap,
                      order: filteredOrder,
                      navigation: filteredNav,
                    });
                  }),
                [props.useChat, boundarySeq]
              );

              const wrappedUseConversation = useCallback(
                (selector) =>
                  props.useConversation((snap) => {
                    if (!snap || !snap.views || typeof snap.views.grouped !== 'function') {
                      return selector(snap);
                    }
                    const wrappedViews = {
                      ...snap.views,
                      grouped: (viewName) => {
                        const grouped = snap.views.grouped(viewName);
                        if (viewName !== 'chat' || !grouped) return grouped;
                        const filteredEntries = Array.isArray(grouped.entries)
                          ? grouped.entries.filter((item) =>
                              entrySeqAfterBoundary(item, rawNodes, grouped, boundarySeq)
                            )
                          : [];
                        return { ...grouped, entries: filteredEntries };
                      },
                    };
                    return selector({ ...snap, views: wrappedViews });
                  }),
                [props.useConversation, rawNodes, boundarySeq]
              );

              const wrappedRenderSlot = useCallback(
                (slotName, slotProps, options) => {
                  if (slotName === 'conversation.chat.flow') {
                    const rawEntries = Array.isArray(slotProps?.entries) ? slotProps.entries : [];
                    const filtered = rawEntries.filter((item) =>
                      entrySeqAfterBoundary(item, rawNodes, null, boundarySeq)
                    );
                    const hasPending =
                      Array.isArray(slotProps?.pendingInputs) && slotProps.pendingInputs.length > 0;
                    if (filtered.length === 0 && !hasPending) {
                      return h(
                        'div',
                        { className: 'dsh-sc-empty' },
                        h('div', { className: 'dsh-sc-empty-icon' }, h(SideChatIcon, { size: 18 })),
                        h('div', { className: 'dsh-sc-empty-title' }, '侧边聊天（只读模式）'),
                        h(
                          'div',
                          { className: 'dsh-sc-empty-desc' },
                          '已同步主会话上下文并隐藏历史记录。模型在此仅可执行只读操作，可直接提问或划词追问。'
                        )
                      );
                    }
                    return props.renderSlot(slotName, { ...slotProps, entries: filtered }, options);
                  }
                  return props.renderSlot(slotName, slotProps, options);
                },
                [props.renderSlot, rawNodes, boundarySeq]
              );

              if (!side) return h(Original, props);
              return h(Original, {
                ...props,
                useSession: wrappedUseSession,
                useChat: wrappedUseChat,
                useConversation: wrappedUseConversation,
                renderSlot: wrappedRenderSlot,
                ...(props.useProjection ? { useProjection: wrappedUseProjection } : {}),
              });
            }

            try {
              entry.component = SideScopedView;
              patched.set(entry, { original: Original, wrapped: SideScopedView });
            } catch {}
          }
        };
        const refresh = () => {
          if (slots.entries('conversation.view').length > 0) {
            try {
              slots.register({ name: 'conversation.view', id: 'chat', priority: 10000 }, () => null)();
            } catch {}
          }
        };
        patch();
        const off = slots.subscribe('conversation.view', patch);
        refresh();
        return () => {
          off();
          for (const [entry, info] of patched) {
            if (entry.component === info.wrapped) entry.component = info.original;
          }
          refresh();
        };
      });
    }

    // =========================================================================
    // 15. Plugin Entry
    // =========================================================================

    return {
      inject: ['sessions', 'workspaces', 'slots', 'connection', 'locale'],

      apply(ctx) {
        console.log('[dsh-sidechat] client v1.0.5 active');
        const registry = createSideRegistryStore();
        const tabMetaStore = createTabMetaStore();
        const reflowStore = createReflowStore();
        const toastStore = createToastStore();

        // 1. Install CSS & sync authoritative side-session list from server
        ctx.effect(() => installStyles(), 'dsh-sidechat: styles');
        ctx.effect(() => {
          void registry.syncFromServer(true);
          const onFocus = () => void registry.syncFromServer(false);
          window.addEventListener('focus', onFocus);
          // Re-sync when session list changes (e.g. another browser created/deleted a side session)
          const offList = ctx.sessions?.list?.subscribe?.(() => {
            void registry.syncFromServer(false);
          }) ?? NOOP;
          return () => {
            window.removeEventListener('focus', onFocus);
            offList();
            toastStore.dispose();
          };
        }, 'dsh-sidechat: server registry sync');

        // 2. Hide all server-marked side sessions from left session list & guard direct entry
        registerSessionListFilter(ctx, registry);
        ctx.effect(
          () => registerMainEntryGuard(ctx, registry, tabMetaStore, toastStore),
          'dsh-sidechat: main entry guard'
        );

        // 3. Register embedded native conversation slot, history hider & assistant reflow action
        registerSideHistoryHider(ctx);
        ctx.slots.inject('sidechat.conversation', () =>
          ctx.slots.register({ name: 'sidechat.conversation' }, SideConversationContent)
        );
        ctx.slots.inject('conversation.chat.assistant-actions', () =>
          ctx.slots.register(
            { name: 'conversation.chat.assistant-actions', id: 'dsh-sidechat-reflow', order: 100 },
            SideReflowActionButton
          )
        );

        // 4. Register main conversation reflow dock & submit interceptor
        ctx.slots.inject('conversation.input.dock', () =>
          ctx.slots.register(
            {
              name: 'conversation.input.dock',
              id: 'dsh-sidechat-reflow-dock',
              order: 10,
              registrant: PLUGIN_ID,
            },
            createReflowDockComponent(ctx, reflowStore)
          )
        );
        registerComposerReflowInterceptor(ctx, reflowStore);

        // 5. Register top header "侧边聊天" button
        try {
          ctx.slots.inject('conversation.session.header.utilities', () => {
            function HeaderSideChatButton() {
              const listSnap = useSyncExternalStore(
                (fn) => ctx.sessions.list.subscribe(fn),
                () => ctx.sessions.list.getSnapshot()
              );
              void listSnap;
              const sessionId = currentSessionIdOf(ctx);
              if (!sessionId || registry.isSideSession(sessionId)) return null;
              return h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-sc-header-btn',
                  title: '在右侧栏打开侧边聊天',
                  'aria-label': '打开侧边聊天',
                  onClick: () => {
                    openOrFocusSideChat(ctx, sessionId, tabMetaStore, registry);
                  },
                },
                h(SideChatIcon, { size: 13 }),
                '侧边聊天'
              );
            }
            return ctx.slots.register(
              {
                name: 'conversation.session.header.utilities',
                id: 'dsh-sidechat-header-btn',
                order: 10,
                registrant: PLUGIN_ID,
              },
              HeaderSideChatButton
            );
          });
        } catch (err) {
          console.warn('[dsh-sidechat] header button registration failed:', err);
        }

        // 6. Register native right sidebar tab type + body + live title
        ctx.inject(['sidebarRightTabs'], (injected) => {
          const tabs = injected.get('sidebarRightTabs');
          if (!tabs || typeof tabs.register !== 'function') return;

          const disposeType = tabs.register({
            id: NATIVE_IMPL_ID,
            kind: SIDE_TAB_KIND,
            multiple: true,
            keepMounted: true,
            priority: 'extension',
            title: () => '侧边聊天',
            guide: [
              {
                order: 60,
                title: () => '侧边聊天',
                icon: (p) => h(SideChatIcon, { size: p?.size ?? 16 }),
              },
            ],
          });

          function NativeBody(props) {
            const info = props.useTabInfo();
            const nativeTab = info.tab;
            useReconciledTabMeta(nativeTab, props.sessionId, tabMetaStore, registry, toastStore);
            return h(
              PanelErrorBoundary,
              null,
              h(SideChatPanel, {
                ctx,
                parentSessionId: props.sessionId,
                nativeTab,
                tabMetaStore,
                registry,
                reflowStore,
                toastStore,
                SessionProvider: props.SessionProvider,
                renderSlot: props.renderSlot,
              })
            );
          }

          function NativeTitle(props) {
            const info = props.useTabInfo();
            useReconciledTabMeta(info.tab, props.sessionId, tabMetaStore, registry, toastStore);
            return tabMetaStore.titleOf(props.sessionId, info.tab.id);
          }

          const disposeBody = ctx.slots.inject('sidebar.right.pane.tab', () =>
            ctx.slots.register(
              {
                name: 'sidebar.right.pane.tab',
                key: NATIVE_IMPL_ID,
                children: { 'sidechat.conversation': { kind: 'single', scope: 'session' } },
                inject: (sessionId) => ({ sessionId }),
              },
              NativeBody
            )
          );

          const disposeTitle = ctx.slots.inject('sidebar.right.pane.tab.title', () =>
            ctx.slots.register(
              {
                name: 'sidebar.right.pane.tab.title',
                key: NATIVE_IMPL_ID,
                inject: (sessionId) => ({ sessionId }),
              },
              NativeTitle
            )
          );

          return () => {
            disposeBody();
            disposeTitle();
            disposeType();
          };
        });

        // 7. Mount lightweight selection-Q&A overlay (uses shell.overlay slot if available, else portal)
        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register(
            {
              name: 'shell.overlay',
              id: 'dsh-sidechat-overlay',
              order: 60,
            },
            () => h(SelectionOverlay, { ctx, tabMetaStore, registry, toastStore })
          )
        );
      },
    };
  },
});
