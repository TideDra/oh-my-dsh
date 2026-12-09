window.__ModuleLoader__.load({
  id: '@local/dsh-session-history-cache',
  factory(require) {
    const React = require('react');
    const ReactDOM = require('react-dom');
    const h = React.createElement;

    const NS = 'local-session-history-cache';
    const SOURCE = 'sessionHistoryCache';
    const STYLE_TAG_ID = '@local/dsh-session-history-cache/settings.css';
    const CAPACITY_OPTIONS = [0, 5, 10, 20, 30, 50];

    const DICTS = {
      zh: {
        title: '缓存会话历史',
        description: '保留最近访问会话的内存历史与实时流，切换回已打开会话时免重新加载（当前后台已缓存 {count} / {max} 个）',
        disabledHint: '已关闭（切换会话时将释放历史并重新加载）',
        capacityAria: '选择最大缓存会话数',
        optionOff: '关闭缓存 (0)',
        optionCount: '最多 {n} 个会话',
        clear: '释放缓存',
        error: '保存缓存设置失败，请稍后重试。',
      },
      en: {
        title: 'Cache session history',
        description: 'Keep recently visited session histories retained in memory for instant switching without reloading ({count} / {max} cached)',
        disabledHint: 'Disabled (switching sessions releases and reloads history)',
        capacityAria: 'Select maximum cached sessions',
        optionOff: 'Off (0)',
        optionCount: 'Up to {n} sessions',
        clear: 'Clear cache',
        error: 'Failed to save cache preference. Please try again.',
      },
    };

    const CSS = `
.shc_row {
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 16px 0;
  display: flex;
}
.shc_rowText {
  flex-direction: column;
  flex: 1;
  gap: 4px;
  min-width: 0;
  padding-right: 24px;
  display: flex;
}
@media (width <= 767px) {
  .shc_row {
    flex-wrap: wrap;
  }
  .shc_rowText {
    padding-right: 0;
  }
}
.shc_title {
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  font-weight: 400;
  line-height: 22px;
}
.shc_desc {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 400;
  line-height: 18px;
}
.shc_error {
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 18px;
  margin-top: 2px;
}
.shc_controls {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex: none;
}
.shc_selector {
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
  height: 34px;
  font: inherit;
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
  align-items: center;
  gap: 10px;
  padding: 0 12px;
  font-size: 13px;
  line-height: 20px;
  display: inline-flex;
  white-space: nowrap;
}
.shc_selector:hover:not(:disabled) {
  border-color: var(--dsw-alias-border-l2);
}
.shc_selector:disabled {
  opacity: 0.6;
  cursor: default;
}
.shc_clearBtn {
  border-radius: 8px;
  background: transparent;
  border: 1px solid var(--dsw-alias-border-l1);
  height: 34px;
  font: inherit;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  align-items: center;
  padding: 0 10px;
  font-size: 12px;
  line-height: 18px;
  display: inline-flex;
  white-space: nowrap;
}
.shc_clearBtn:hover:not(:disabled) {
  color: var(--dsw-alias-label-primary);
  border-color: var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
}
.shc_clearBtn:disabled {
  opacity: 0.45;
  cursor: default;
}
.shc_menu {
  position: fixed;
  z-index: 1200;
  min-width: 168px;
  padding: 4px;
  border-radius: 10px;
  background: var(--dsw-alias-bg-overlay);
  border: 1px solid var(--dsw-alias-border-l1);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.shc_menuItem {
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  padding: 6px 10px;
  text-align: left;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.shc_menuItem:hover,
.shc_menuItem[data-active="true"] {
  background: var(--dsw-alias-bg-layer-2);
}
.shc_check {
  color: var(--dsw-alias-brand-primary);
  flex: none;
}
`;

    function formatCopy(template, vars) {
      if (!vars) return template;
      return template.replace(/\{(\w+)\}/g, (_, key) => (vars[key] !== undefined ? String(vars[key]) : ''));
    }

    function pickLang(localeService) {
      const snap = localeService?.getSnapshot?.() ?? localeService?.getLocale?.();
      const id = snap?.active ?? snap?.locale ?? 'zh';
      return String(id).toLowerCase().startsWith('zh') ? 'zh' : 'en';
    }

    function createObservable(initial) {
      let current = initial;
      const listeners = new Set();
      return {
        getSnapshot: () => current,
        set(next) {
          if (Object.is(current, next)) return;
          current = next;
          for (const listener of [...listeners]) {
            try { listener(); } catch (err) { console.error('[session-history-cache] listener failed:', err); }
          }
        },
        subscribe(listener) {
          listeners.add(listener);
          return () => { listeners.delete(listener); };
        },
      };
    }

    class LruSessionCache {
      constructor(sessions, workspaces, configForm) {
        this.sessions = sessions;
        this.workspaces = workspaces;
        this.configForm = configForm;
        this.entries = new Map(); // sessionId -> SessionReference (insertion order: oldest -> newest)
        this.sessionWatchers = new Map(); // SessionReference -> unsubscribe
        this.mainSubscription = undefined;
        this.lastMainId = undefined;
        this.reconciling = false;
        this.reconcileQueued = false;
        this.reconcileScheduled = false;
        this.disposed = false;
        this.disposers = [];
        this.store = createObservable(this.buildState());
      }

      effectivePrefs() {
        const val = this.configForm?.getSnapshot?.()?.value;
        const enabled = typeof val?.enabled === 'boolean' ? val.enabled : true;
        const rawMax = typeof val?.maxCachedSessions === 'number' && Number.isFinite(val.maxCachedSessions)
          ? Math.max(0, Math.min(50, Math.trunc(val.maxCachedSessions)))
          : 10;
        const cacheSubagents = typeof val?.cacheSubagents === 'boolean' ? val.cacheSubagents : true;
        return {
          enabled,
          maxCachedSessions: rawMax,
          effectiveCap: enabled ? rawMax : 0,
          cacheSubagents,
        };
      }

      buildState() {
        const prefs = this.effectivePrefs();
        const cachedIds = [];
        for (const [id, ref] of this.entries.entries()) {
          if (ref !== null) cachedIds.push(id);
        }
        return {
          enabled: prefs.enabled,
          maxCachedSessions: prefs.maxCachedSessions,
          effectiveCap: prefs.effectiveCap,
          cacheSubagents: prefs.cacheSubagents,
          cachedCount: cachedIds.length,
          cachedIds,
        };
      }

      publish() {
        if (this.disposed) return;
        const prev = this.store.getSnapshot();
        const next = this.buildState();
        if (
          prev.enabled === next.enabled
          && prev.maxCachedSessions === next.maxCachedSessions
          && prev.effectiveCap === next.effectiveCap
          && prev.cacheSubagents === next.cacheSubagents
          && prev.cachedCount === next.cachedCount
          && prev.cachedIds.length === next.cachedIds.length
          && prev.cachedIds.every((id, idx) => id === next.cachedIds[idx])
        ) {
          return;
        }
        this.store.set(next);
      }

      start() {
        if (this.sessions?.list?.subscribe) {
          this.disposers.push(this.sessions.list.subscribe(() => this.reconcile()));
        }
        if (this.workspaces?.list?.subscribe) {
          this.disposers.push(this.workspaces.list.subscribe(() => this.reconcile()));
        }
        if (this.configForm?.subscribe) {
          this.disposers.push(this.configForm.subscribe(() => this.reconcile()));
        }
        this.reconcile();
      }

      currentMainSessionId(listSnapshot) {
        if (!listSnapshot?.byId) return undefined;
        if (
          this.lastMainId !== undefined
          && (this.sessions.retainInfo?.(this.lastMainId)?.getSnapshot?.()?.retainedBy?.mainView ?? 0) > 0
        ) {
          return this.lastMainId;
        }
        for (const row of Object.values(listSnapshot.byId)) {
          if ((row?.retainedBy?.mainView ?? 0) > 0) {
            return row.id;
          }
        }
        return undefined;
      }

      isEligibleForCache(sessionId, listSnapshot, archivedSet, prefs) {
        const row = listSnapshot?.byId?.[sessionId];
        if (!row) return false;
        if (archivedSet.has(sessionId)) return false;
        if (!prefs.cacheSubagents && row.origin === 'subagent') return false;

        // Blank, removed, or errored sessions should not stay cached
        const binding = this.sessions.binding?.(sessionId);
        if (binding?.session?.getSnapshot) {
          const snap = binding.session.getSnapshot();
          if (snap.removed || snap.blank || snap.openState === 'error') return false;
        } else if (row.blank) {
          return false;
        }
        return true;
      }

      resolveRetainTarget(sessionId, listSnapshot) {
        const binding = this.sessions.binding?.(sessionId);
        const existingAddress = binding?.session?.getSnapshot?.()?.subagent?.address;
        if (existingAddress !== undefined) return existingAddress;
        const row = listSnapshot?.byId?.[sessionId];
        if (row?.origin === 'subagent') {
          const address = typeof this.sessions.subagentAddress === 'function'
            ? this.sessions.subagentAddress(sessionId)
            : undefined;
          if (address !== undefined) return address;
        }
        return sessionId;
      }

      touchOrRetain(sessionId, listSnapshot) {
        const existing = this.entries.get(sessionId);
        if (existing !== undefined) {
          let valid = false;
          try {
            valid = this.sessions.binding?.(sessionId) === existing.binding;
          } catch {
            valid = false;
          }
          if (valid) {
            // Move to MRU tail
            this.entries.delete(sessionId);
            this.entries.set(sessionId, existing);
            return;
          }
          this.releaseEntry(sessionId);
        }

        // Pre-insert sentinel before calling `sessions.retain(...)`:
        // `sessions.retain` synchronously updates `sessions.list` (`publishRetention`),
        // which invokes `sessions.list` subscribers on the same call stack.
        this.entries.set(sessionId, null);
        try {
          const target = this.resolveRetainTarget(sessionId, listSnapshot);
          const ref = this.sessions.retain(target, { source: SOURCE });
          if (this.disposed) {
            this.entries.delete(sessionId);
            ref.release();
            return;
          }
          this.entries.set(sessionId, ref);
          const binding = ref.binding;
          if (binding?.session?.subscribe) {
            const unsub = binding.session.subscribe(() => {
              if (this.entries.get(sessionId) !== ref) return;
              const snap = binding.session.getSnapshot();
              if (snap.removed || snap.openState === 'error') {
                this.scheduleReconcile();
              }
            });
            this.sessionWatchers.set(ref, unsub);
          }
        } catch (err) {
          if (this.entries.get(sessionId) === null) {
            this.entries.delete(sessionId);
          }
          console.warn('[session-history-cache] skipped retaining session:', sessionId, err);
        }
      }

      releaseEntry(sessionId) {
        if (!this.entries.has(sessionId)) return;
        const ref = this.entries.get(sessionId);
        this.entries.delete(sessionId);
        if (!ref) return;
        const unsub = this.sessionWatchers.get(ref);
        if (unsub !== undefined) {
          this.sessionWatchers.delete(ref);
          try { unsub(); } catch {}
        }
        try {
          ref.release();
        } catch {
          // Idempotent release guard
        }
      }

      scheduleReconcile() {
        if (this.disposed || this.reconcileScheduled) return;
        this.reconcileScheduled = true;
        queueMicrotask(() => {
          this.reconcileScheduled = false;
          if (!this.disposed) this.reconcile();
        });
      }

      reconcile() {
        if (this.disposed) return;
        if (this.reconciling) {
          this.reconcileQueued = true;
          return;
        }
        this.reconciling = true;
        try {
          let guard = 0;
          do {
            this.reconcileQueued = false;
            this.reconcileOnce();
            guard += 1;
            if (guard >= 8) {
              if (this.reconcileQueued) this.scheduleReconcile();
              break;
            }
          } while (this.reconcileQueued && !this.disposed);
        } finally {
          this.reconciling = false;
          this.reconcileQueued = false;
        }
      }

      reconcileOnce() {
        if (this.disposed) return;
        const listSnapshot = this.sessions?.list?.getSnapshot?.();
        if (!listSnapshot || listSnapshot.phase !== 'ready') {
          this.publish();
          return;
        }

        const archivedIds = this.workspaces?.list?.getSnapshot?.()?.archivedSessionIds ?? [];
        const archivedSet = new Set(archivedIds);
        const prefs = this.effectivePrefs();

        // 1. Prune cached entries whose generation ended or became ineligible
        for (const [id, ref] of [...this.entries.entries()]) {
          if (ref === null) continue;
          let activeBinding = false;
          try {
            activeBinding = this.sessions.binding?.(id) === ref.binding;
          } catch {
            activeBinding = false;
          }
          if (!activeBinding || !this.isEligibleForCache(id, listSnapshot, archivedSet, prefs)) {
            this.releaseEntry(id);
          }
        }

        // 2. Track active mainView session (including blank -> engaged transitions)
        const mainId = this.currentMainSessionId(listSnapshot);
        if (mainId !== this.lastMainId) {
          this.mainSubscription?.();
          this.mainSubscription = undefined;
          this.lastMainId = mainId;
          if (mainId !== undefined) {
            const mainBinding = this.sessions.binding?.(mainId);
            if (mainBinding?.session?.subscribe) {
              this.mainSubscription = mainBinding.session.subscribe(() => {
                if (this.lastMainId === mainId) this.scheduleReconcile();
              });
            }
          }
        }

        // Enforce capacity BEFORE retaining mainId if mainId is not yet in `entries`,
        // or retain first and evict oldest non-main entries so `retain` + `release` never thrash.
        if (prefs.effectiveCap === 0) {
          for (const id of [...this.entries.keys()]) {
            this.releaseEntry(id);
          }
        } else {
          if (mainId !== undefined && this.isEligibleForCache(mainId, listSnapshot, archivedSet, prefs)) {
            this.touchOrRetain(mainId, listSnapshot);
          }
          const maxTotal = (mainId !== undefined && this.entries.has(mainId))
            ? prefs.effectiveCap + 1
            : prefs.effectiveCap;
          while (this.entries.size > maxTotal) {
            let victim;
            for (const candidateId of this.entries.keys()) {
              if (candidateId !== mainId) {
                victim = candidateId;
                break;
              }
            }
            if (victim === undefined) break;
            this.releaseEntry(victim);
          }
        }

        this.publish();
      }

      clearBackground() {
        const mainId = this.lastMainId;
        for (const id of [...this.entries.keys()]) {
          if (id !== mainId) {
            this.releaseEntry(id);
          }
        }
        this.publish();
      }

      async setCapacity(nextCap) {
        if (!this.configForm) throw new Error('Settings form unavailable');
        if (nextCap <= 0) {
          const ok = await this.configForm.set('enabled', false);
          if (!ok) throw new Error('Failed to update enabled');
        } else {
          const snap = this.configForm.getSnapshot?.()?.value;
          const ops = [{ op: 'set', path: ['maxCachedSessions'], value: nextCap }];
          if (snap?.enabled === false) {
            ops.unshift({ op: 'set', path: ['enabled'], value: true });
          }
          const ok = await this.configForm.mutate(ops);
          if (!ok) throw new Error('Failed to update capacity');
        }
        this.reconcile();
      }

      dispose() {
        if (this.disposed) return;
        this.disposed = true;
        this.mainSubscription?.();
        this.mainSubscription = undefined;
        for (const off of this.disposers.splice(0)) {
          try { off(); } catch {}
        }
        for (const id of [...this.entries.keys()]) {
          this.releaseEntry(id);
        }
      }
    }

    function ChevronDown() {
      return h(
        'svg',
        { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
        h('path', {
          d: 'M4 6l4 4 4-4',
          stroke: 'currentColor',
          strokeWidth: '1.5',
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      );
    }

    function CheckIcon() {
      return h(
        'svg',
        { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true', className: 'shc_check' },
        h('path', {
          d: 'M3.5 8.5l3 3 6-6.5',
          stroke: 'currentColor',
          strokeWidth: '1.6',
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      );
    }

    function createSettingsRow(cache, localeService) {
      return function SessionHistoryCacheRow() {
        const state = React.useSyncExternalStore(
          cache.store.subscribe,
          cache.store.getSnapshot,
          cache.store.getSnapshot,
        );
        const subscribeLocale = React.useCallback(
          cb => (localeService?.subscribe ? localeService.subscribe(cb) : () => {}),
          [],
        );
        const getLang = React.useCallback(() => pickLang(localeService), []);
        const lang = React.useSyncExternalStore(subscribeLocale, getLang, getLang);
        const dict = DICTS[lang] ?? DICTS.en;

        const [menuOpen, setMenuOpen] = React.useState(false);
        const [menuPos, setMenuPos] = React.useState({ top: 0, right: 0 });
        const [busy, setBusy] = React.useState(false);
        const [failed, setFailed] = React.useState(false);
        const triggerRef = React.useRef(null);
        const menuRef = React.useRef(null);

        const currentOption = state.enabled ? state.maxCachedSessions : 0;
        const options = CAPACITY_OPTIONS.includes(currentOption)
          ? CAPACITY_OPTIONS
          : [...CAPACITY_OPTIONS, currentOption].sort((a, b) => a - b);

        const optionLabel = n => (n === 0 ? dict.optionOff : formatCopy(dict.optionCount, { n }));

        const updatePosition = React.useCallback(() => {
          const btn = triggerRef.current;
          if (!btn) return;
          const rect = btn.getBoundingClientRect();
          const spaceBelow = window.innerHeight - rect.bottom;
          const estimatedHeight = options.length * 34 + 12;
          const top = spaceBelow >= estimatedHeight || rect.top < estimatedHeight
            ? rect.bottom + 6
            : Math.max(8, rect.top - estimatedHeight - 6);
          const right = Math.max(8, window.innerWidth - rect.right);
          setMenuPos({ top, right });
        }, [options.length]);

        React.useEffect(() => {
          if (!menuOpen) return undefined;
          updatePosition();
          const onPointerDown = event => {
            const target = event.target;
            if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
            setMenuOpen(false);
          };
          const onKeyDown = event => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              setMenuOpen(false);
              triggerRef.current?.focus({ preventScroll: true });
            }
          };
          window.addEventListener('mousedown', onPointerDown, true);
          window.addEventListener('keydown', onKeyDown, true);
          window.addEventListener('resize', updatePosition);
          window.addEventListener('scroll', updatePosition, true);
          return () => {
            window.removeEventListener('mousedown', onPointerDown, true);
            window.removeEventListener('keydown', onKeyDown, true);
            window.removeEventListener('resize', updatePosition);
            window.removeEventListener('scroll', updatePosition, true);
          };
        }, [menuOpen, updatePosition]);

        const onSelectOption = async value => {
          setMenuOpen(false);
          triggerRef.current?.focus({ preventScroll: true });
          if (value === currentOption) return;
          setFailed(false);
          setBusy(true);
          try {
            await cache.setCapacity(value);
          } catch {
            setFailed(true);
          } finally {
            setBusy(false);
          }
        };

        const onClear = () => {
          cache.clearBackground();
        };

        const mainId = cache.lastMainId;
        const backgroundCount = state.cachedIds.filter(id => id !== mainId).length;
        const descText = state.effectiveCap > 0
          ? formatCopy(dict.description, { count: backgroundCount, max: state.effectiveCap })
          : dict.disabledHint;

        const dropdownMenu = menuOpen && typeof document !== 'undefined'
          ? ReactDOM.createPortal(
              h(
                'div',
                {
                  ref: menuRef,
                  role: 'menu',
                  className: 'shc_menu',
                  style: { top: `${menuPos.top}px`, right: `${menuPos.right}px` },
                },
                ...options.map(opt =>
                  h(
                    'button',
                    {
                      key: String(opt),
                      type: 'button',
                      role: 'menuitemradio',
                      'aria-checked': opt === currentOption,
                      className: 'shc_menuItem',
                      'data-active': opt === currentOption ? 'true' : undefined,
                      onClick: () => { void onSelectOption(opt); },
                    },
                    h('span', null, optionLabel(opt)),
                    opt === currentOption ? h(CheckIcon) : null,
                  ),
                ),
              ),
              document.body,
            )
          : null;

        return h(
          'div',
          { className: 'shc_row', 'data-session-history-cache-row': 'true' },
          h(
            'div',
            { className: 'shc_rowText' },
            h('div', { className: 'shc_title' }, dict.title),
            h('div', { className: 'shc_desc' }, descText),
            failed ? h('div', { className: 'shc_error', role: 'alert' }, dict.error) : null,
          ),
          h(
            'div',
            { className: 'shc_controls' },
            state.effectiveCap > 0
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'shc_clearBtn',
                    disabled: backgroundCount === 0,
                    onClick: onClear,
                  },
                  dict.clear,
                )
              : null,
            h(
              'button',
              {
                ref: triggerRef,
                type: 'button',
                className: 'shc_selector',
                'aria-label': dict.capacityAria,
                'aria-haspopup': 'menu',
                'aria-expanded': menuOpen,
                disabled: busy,
                onClick: () => setMenuOpen(open => !open),
              },
              h('span', null, optionLabel(currentOption)),
              h(ChevronDown),
            ),
          ),
          dropdownMenu,
        );
      };
    }

    return {
      inject: ['sessions', 'slots'],
      apply(ctx) {
        const sessions = ctx.get('sessions');
        const workspaces = ctx.get('workspaces');
        const locale = ctx.get('locale');
        const configForms = ctx.get('configForms');
        const form = configForms?.get ? configForms.get(NS) : undefined;

        const cache = new LruSessionCache(sessions, workspaces, form);

        ctx.effect(() => {
          let styleEl = null;
          if (typeof document !== 'undefined') {
            styleEl = document.querySelector(`style[data-plugin-css=${JSON.stringify(STYLE_TAG_ID)}]`);
            if (!styleEl) {
              styleEl = document.createElement('style');
              styleEl.dataset.plugin = '@local/dsh-session-history-cache';
              styleEl.dataset.pluginCss = STYLE_TAG_ID;
              styleEl.textContent = CSS;
              document.head.appendChild(styleEl);
            }
          }
          cache.start();

          return () => {
            cache.dispose();
            if (styleEl && styleEl.parentNode) {
              styleEl.parentNode.removeChild(styleEl);
            }
          };
        }, 'session-history-cache: lifecycle');

        const RowComponent = createSettingsRow(cache, locale);
        ctx.slots.inject('settings.general.item', () =>
          ctx.slots.register(
            {
              name: 'settings.general.item',
              id: 'session-history-cache',
              order: 13,
            },
            RowComponent,
          ),
        );
      },
    };
  },
});
