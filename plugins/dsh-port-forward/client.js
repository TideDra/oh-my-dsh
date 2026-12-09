window.__ModuleLoader__.load({
  id: '@local/dsh-port-forward',
  factory(require) {
    const React = require('react');
    const {
      createElement: h,
      useCallback,
      useEffect,
      useRef,
      useState,
    } = React;

    const PLUGIN_ID = 'dsh-port-forward';
    const TAB_KIND = 'port-forward';
    const TAB_IMPL_ID = 'dsh-port-forward:preview';
    const API_PREFIX = '/api/local/dsh-port-forward';
    const PREVIEW_PREFIX = '/preview';
    const STYLE_ID = 'dsh-port-forward-styles';

    const STYLES = `
.dsh-pf-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  width: 100%;
  overflow: hidden;
  background: var(--dsw-alias-bg-base, var(--bg-primary, transparent));
  color: var(--dsw-alias-label-primary, var(--text-primary, inherit));
  font-size: 12.5px;
}
.dsh-pf-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  height: 38px;
  padding: 5px 8px;
  box-sizing: border-box;
  border-bottom: 0.5px solid var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.22));
  flex-shrink: 0;
}
.dsh-pf-addr-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1;
}
.dsh-pf-badge {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  font-weight: 600;
  padding: 2px 6px;
  border-radius: 5px;
  background: rgba(34, 197, 94, 0.14);
  color: var(--dsw-alias-label-primary, inherit);
  flex-shrink: 0;
}
.dsh-pf-addr {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11.5px;
  color: var(--dsw-alias-label-secondary, rgba(128, 128, 128, 0.9));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dsh-pf-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.dsh-pf-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 26px;
  padding: 0 8px;
  border-radius: 6px;
  border: 0.5px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.28));
  background: transparent;
  color: inherit;
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 120ms ease;
}
.dsh-pf-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.14));
}
.dsh-pf-btn-primary {
  background: var(--dsw-alias-state-business-primary, #2563eb);
  border-color: transparent;
  color: #fff;
}
.dsh-pf-btn-primary:hover {
  opacity: 0.92;
  background: var(--dsw-alias-state-business-primary, #2563eb);
}
.dsh-pf-iframe {
  flex: 1;
  width: 100%;
  min-height: 0;
  border: 0;
  background: #fff;
}
.dsh-pf-center {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 24px;
  color: var(--dsw-alias-label-tertiary, rgba(128, 128, 128, 0.85));
  text-align: center;
}
.dsh-pf-form {
  display: flex;
  gap: 6px;
  width: 100%;
  max-width: 420px;
}
.dsh-pf-input {
  flex: 1;
  min-width: 0;
  height: 30px;
  padding: 0 10px;
  border-radius: 6px;
  border: 0.5px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.32));
  background: var(--dsw-alias-bg-layer-1, rgba(128, 128, 128, 0.06));
  color: inherit;
  font-size: 12px;
  outline: none;
}
.dsh-pf-input:focus {
  border-color: var(--dsw-alias-state-business-primary, #3b82f6);
}
.dsh-pf-title-icon {
  flex: none;
  margin-right: 4px;
  vertical-align: -2px;
}
`;

    function ensureStyles() {
      if (typeof document === 'undefined') return;
      if (document.getElementById(STYLE_ID)) return;
      const style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = STYLES;
      document.head.appendChild(style);
    }

    function GlobeIcon({ size = 14, className }) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 16 16',
          fill: 'none',
          className,
          'aria-hidden': true,
        },
        h('circle', {
          cx: 8,
          cy: 8,
          r: 6,
          stroke: 'currentColor',
          strokeWidth: 1.3,
        }),
        h('path', {
          d: 'M2.4 8h11.2M8 2c1.7 1.7 2.5 3.7 2.5 6S9.7 12.3 8 14C6.3 12.3 5.5 10.3 5.5 8S6.3 3.7 8 2z',
          stroke: 'currentColor',
          strokeWidth: 1.15,
        })
      );
    }

    function parseLocalServiceUrl(rawHref) {
      if (typeof rawHref !== 'string' || !rawHref) return null;
      let url;
      try {
        url = new URL(rawHref);
      } catch {
        return null;
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
      const host = url.hostname.toLowerCase();
      const isLocal =
        host === 'localhost' ||
        host === '127.0.0.1' ||
        host === '0.0.0.0' ||
        host === '[::1]' ||
        host === '::1';
      if (!isLocal) return null;
      const port = url.port ? Number(url.port) : (url.protocol === 'https:' ? 443 : 80);
      if (!Number.isInteger(port) || port < 1024 || port > 65535) return null;
      const currentPort = window.location.port ? Number(window.location.port) : null;
      if (currentPort && port === currentPort) return null;

      const pathname = url.pathname || '/';
      const search = url.search || '';
      const hash = url.hash || '';
      const proxyPath = `${PREVIEW_PREFIX}/${port}${pathname}${search}${hash}`;
      const segments = pathname.split('/').filter(Boolean);
      const leaf = segments.length > 0 ? segments[segments.length - 1] : '';
      const title = leaf ? `:${port} · ${leaf}` : `:${port}`;

      return {
        port,
        originalUrl: url.href,
        pathname,
        search,
        hash,
        proxyPath,
        title,
      };
    }

    function parseManualInput(raw) {
      const trimmed = String(raw || '').trim();
      if (!trimmed) return null;
      if (/^\d{4,5}$/.test(trimmed)) {
        return parseLocalServiceUrl(`http://127.0.0.1:${trimmed}/`);
      }
      const normalized = /^[a-z]+:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
      return parseLocalServiceUrl(normalized);
    }

    // Track active preview tabs per port so closing the last tab automatically revokes forwarding.
    const portTabRefs = new Map(); // port -> Set<tabId>

    async function authorizePort(port, originalUrl) {
      const res = await fetch(`${API_PREFIX}/authorize`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ port, url: originalUrl || '' }),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`授权端口 ${port} 失败 (${res.status}): ${text}`);
      }
      return res.json();
    }

    function revokePort(port) {
      fetch(`${API_PREFIX}/revoke`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ port }),
      }).catch(() => {});
    }

    function retainPortTab(port, tabId) {
      let set = portTabRefs.get(port);
      if (!set) {
        set = new Set();
        portTabRefs.set(port, set);
      }
      set.add(tabId);
    }

    function releasePortTab(port, tabId) {
      const set = portTabRefs.get(port);
      if (!set) return;
      set.delete(tabId);
      if (set.size === 0) {
        portTabRefs.delete(port);
        revokePort(port);
      }
    }

    // Bypass flag so clicking "新标签打开" inside our preview toolbar isn't intercepted back.
    let bypassWindowOpen = false;
    function openRealNewTab(url) {
      bypassWindowOpen = true;
      try {
        window.open(url, '_blank', 'noopener');
      } finally {
        bypassWindowOpen = false;
      }
    }

    function PreviewTabBody({ useTabInfo }) {
      const { tab } = useTabInfo();
      const initialTarget = parseLocalServiceUrl(tab?.navigation?.params?.url || '');
      const [target, setTarget] = useState(initialTarget);
      const [draft, setDraft] = useState('');
      const [ready, setReady] = useState(false);
      const [error, setError] = useState('');
      const [reloadSeq, setReloadSeq] = useState(0);
      const activePortRef = useRef(null);

      // Update target if tab params change
      useEffect(() => {
        const next = parseLocalServiceUrl(tab?.navigation?.params?.url || '');
        if (next && next.proxyPath !== target?.proxyPath) {
          setTarget(next);
        }
      }, [tab?.navigation?.params?.url]);

      // Authorize port whenever target changes, and tie lifetime to tab.signal
      useEffect(() => {
        if (!target) return;
        let cancelled = false;
        const port = target.port;
        const tabId = tab.id;

        if (activePortRef.current !== null && activePortRef.current !== port) {
          releasePortTab(activePortRef.current, tabId);
        }
        activePortRef.current = port;
        retainPortTab(port, tabId);

        setReady(false);
        setError('');
        authorizePort(port, target.originalUrl)
          .then(() => {
            if (!cancelled) setReady(true);
          })
          .catch((err) => {
            if (!cancelled) setError(err?.message || '端口转发授权失败');
          });

        return () => {
          cancelled = true;
        };
      }, [target?.port, target?.proxyPath, tab.id]);

      // Auto-revoke when this sidebar tab is closed
      useEffect(() => {
        const onAbort = () => {
          if (activePortRef.current !== null) {
            releasePortTab(activePortRef.current, tab.id);
            activePortRef.current = null;
          }
        };
        if (tab.signal?.aborted) {
          onAbort();
          return;
        }
        tab.signal?.addEventListener?.('abort', onAbort, { once: true });
        return () => {
          tab.signal?.removeEventListener?.('abort', onAbort);
        };
      }, [tab.id, tab.signal]);

      const handleSubmit = useCallback((e) => {
        e.preventDefault();
        const parsed = parseManualInput(draft);
        if (!parsed) {
          setError('请输入 1024-65535 端口号或 http://127.0.0.1:<port>/... 地址');
          return;
        }
        setError('');
        setDraft('');
        setTarget(parsed);
      }, [draft]);

      if (!target) {
        return h(
          'div',
          { className: 'dsh-pf-root' },
          h(
            'div',
            { className: 'dsh-pf-center' },
            h(GlobeIcon, { size: 28 }),
            h('div', null, '点击聊天中的 http://127.0.0.1:<端口> 链接将自动转发并在此预览'),
            h(
              'form',
              { className: 'dsh-pf-form', onSubmit: handleSubmit },
              h('input', {
                className: 'dsh-pf-input',
                value: draft,
                placeholder: '或手动输入端口 / URL（如 8766 或 http://127.0.0.1:8766/）',
                onChange: (e) => setDraft(e.target.value),
              }),
              h(
                'button',
                { type: 'submit', className: 'dsh-pf-btn dsh-pf-btn-primary' },
                '打开'
              )
            ),
            error ? h('div', { style: { color: '#ef4444', fontSize: '12px' } }, error) : null
          )
        );
      }

      const displayPath = `${target.pathname}${target.search}${target.hash}`;

      return h(
        'div',
        { className: 'dsh-pf-root' },
        h(
          'div',
          { className: 'dsh-pf-toolbar' },
          h(
            'div',
            { className: 'dsh-pf-addr-wrap' },
            h('span', { className: 'dsh-pf-badge', title: '已开启按需转发，关闭标签页自动停止' }, `:${target.port}`),
            h('span', { className: 'dsh-pf-addr', title: target.originalUrl }, displayPath)
          ),
          h(
            'div',
            { className: 'dsh-pf-actions' },
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-pf-btn',
                onClick: () => setReloadSeq((n) => n + 1),
              },
              '刷新'
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-pf-btn',
                onClick: () => openRealNewTab(`${window.location.origin}${target.proxyPath}`),
              },
              '新标签打开'
            )
          )
        ),
        error
          ? h(
              'div',
              { className: 'dsh-pf-center', style: { color: '#ef4444' } },
              error
            )
          : !ready
            ? h('div', { className: 'dsh-pf-center' }, `正在转发端口 ${target.port}…`)
            : h('iframe', {
                key: `${target.proxyPath}:${reloadSeq}`,
                className: 'dsh-pf-iframe',
                src: target.proxyPath,
                title: target.title,
              })
      );
    }

    function PreviewTabTitle({ useTabInfo }) {
      const { tab } = useTabInfo();
      const parsed = parseLocalServiceUrl(tab?.navigation?.params?.url || '');
      return h(
        React.Fragment,
        null,
        h(GlobeIcon, { size: 13, className: 'dsh-pf-title-icon' }),
        parsed ? parsed.title : '网页预览'
      );
    }

    return {
      name: PLUGIN_ID,
      inject: ['slots'],
      apply(ctx) {
        ensureStyles();

        let rawOpenTab = null;

        const openForwardedInSidebar = (parsed) => {
          // Kick off authorization immediately in parallel with tab opening
          authorizePort(parsed.port, parsed.originalUrl).catch(() => {});
          const sidebar = (() => {
            try {
              return ctx.get('sidebarRight');
            } catch {
              return undefined;
            }
          })();
          const openFn = rawOpenTab || sidebar?.openTab?.bind(sidebar);
          if (typeof openFn === 'function') {
            openFn(TAB_KIND, {
              params: { url: parsed.originalUrl },
              revealIfOpened: true,
            });
            return true;
          }
          return false;
        };

        // 1. Intercept sidebarRight.openTab("browser", { params: { url } })
        ctx.inject(['sidebarRight'], (injected) => {
          const sidebar = injected.get('sidebarRight');
          if (!sidebar || typeof sidebar.openTab !== 'function') return;
          const original = sidebar.openTab.bind(sidebar);
          rawOpenTab = original;

          sidebar.openTab = (kind, options) => {
            if (kind === 'browser') {
              const parsed = parseLocalServiceUrl(options?.params?.url);
              if (parsed) {
                return openForwardedInSidebar(parsed);
              }
            }
            return original(kind, options);
          };

          return () => {
            sidebar.openTab = original;
            rawOpenTab = null;
          };
        });

        // 2. Intercept window.open for local service URLs (covers openExternalLink when linkOpening !== 'sidebar')
        const origWindowOpen = window.open;
        if (typeof origWindowOpen === 'function') {
          window.open = function (url, target, features) {
            if (!bypassWindowOpen && typeof url === 'string') {
              const parsed = parseLocalServiceUrl(url);
              if (parsed && openForwardedInSidebar(parsed)) {
                return null;
              }
            }
            return origWindowOpen.apply(this, arguments);
          };
          ctx.effect(() => () => {
            window.open = origWindowOpen;
          });
        }

        // 3. Intercept direct clicks on <a href="http://127.0.0.1:...">
        const onDocumentClick = (event) => {
          if (event.defaultPrevented || event.button !== 0) return;
          const target = event.target;
          if (!(target instanceof Element)) return;
          const anchor = target.closest('a[href]');
          if (!anchor) return;
          const rawHref = anchor.getAttribute('href') || anchor.href;
          const parsed = parseLocalServiceUrl(rawHref);
          if (!parsed) return;
          if (openForwardedInSidebar(parsed)) {
            event.preventDefault();
            event.stopPropagation();
          }
        };
        document.addEventListener('click', onDocumentClick, true);
        ctx.effect(() => () => {
          document.removeEventListener('click', onDocumentClick, true);
        });

        // 4. Register right sidebar "网页预览" tab type
        ctx.inject(['sidebarRightTabs'], (injected) => {
          const tabs = injected.get('sidebarRightTabs');
          if (!tabs || typeof tabs.register !== 'function') return;

          const disposeType = tabs.register({
            id: TAB_IMPL_ID,
            kind: TAB_KIND,
            multiple: true,
            keepMounted: true,
            priority: 'extension',
            title: () => '网页预览',
            guide: [
              {
                id: 'port-forward-preview',
                order: 65,
                title: () => '网页预览',
                icon: (p) => h(GlobeIcon, { size: p?.size ?? 16 }),
              },
            ],
          });

          const disposeBody = ctx.slots.inject('sidebar.right.pane.tab', () =>
            ctx.slots.register(
              {
                name: 'sidebar.right.pane.tab',
                key: TAB_IMPL_ID,
                inject: (sessionId) => ({ sessionId }),
              },
              PreviewTabBody
            )
          );

          const disposeTitle = ctx.slots.inject('sidebar.right.pane.tab.title', () =>
            ctx.slots.register(
              {
                name: 'sidebar.right.pane.tab.title',
                key: TAB_IMPL_ID,
                inject: (sessionId) => ({ sessionId }),
              },
              PreviewTabTitle
            )
          );

          return () => {
            disposeBody();
            disposeTitle();
            disposeType();
          };
        });
      },
    };
  },
});
