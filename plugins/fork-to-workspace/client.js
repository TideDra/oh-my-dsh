window.__ModuleLoader__.load({
  id: '@local/fork-to-workspace',
  factory(require) {
    const React = require('react');
    const ReactDOM = require('react-dom');
    const store = require('@deepseek-ai/dsh-client-store');
    const h = React.createElement;

    const FORK_ROUTE = 'fork-to-workspace/fork';
    const NS = 'fork-to-workspace';

    const dicts = {
      zh: {
        menuLabel: '分叉到工作区…',
        turnActionLabel: '分支到工作区',
        turnActionUnavailable: '仅可从已完成轮次的最后一条消息分支到工作区',
        turnSuffix: '第 {turn} 轮',
        modalTitle: '分叉会话到工作区',
        modalDesc: '为分叉后的新会话选择一个目标工作区（新会话将使用该工作区作为根目录）。',
        sourceLabel: '源会话',
        currentTag: '当前',
        addWorkspace: '选择其他文件夹…',
        emptyWorkspaces: '暂无可用工作区，请先添加一个文件夹。',
        cancel: '取消',
        confirm: '分叉并打开',
        forking: '正在分叉…',
        close: '关闭',
        errorMigration: '请先打开源会话完成格式迁移后再分叉。',
        errorNoTurn: '该会话还没有已完成的对话轮次，无法分叉。',
        errorGeneric: '分叉失败：{msg}',
      },
      en: {
        menuLabel: 'Fork to workspace…',
        turnActionLabel: 'Branch to workspace',
        turnActionUnavailable: 'Available only on the last message of a completed turn',
        turnSuffix: 'Turn {turn}',
        modalTitle: 'Fork session to workspace',
        modalDesc: 'Choose a target workspace for the forked session (its working directory root will switch to that workspace).',
        sourceLabel: 'Source session',
        currentTag: 'Current',
        addWorkspace: 'Choose another folder…',
        emptyWorkspaces: 'No workspaces available yet. Choose a folder first.',
        cancel: 'Cancel',
        confirm: 'Fork & open',
        forking: 'Forking…',
        close: 'Close',
        errorMigration: 'Open the source session to finish migration before forking.',
        errorNoTurn: 'This session has no completed turn to fork from yet.',
        errorGeneric: 'Fork failed: {msg}',
      },
    };

    const CSS = `
.ftw-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1200;
  background: rgba(0, 0, 0, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  pointer-events: auto;
}
.ftw-dialog {
  width: 100%;
  max-width: 460px;
  background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-primary);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 14px;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.28);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  font-family: var(--dsw-font-family, inherit);
}
.ftw-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 18px 10px;
}
.ftw-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  line-height: 22px;
  color: var(--dsw-alias-label-primary);
}
.ftw-close {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  width: 28px;
  height: 28px;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 18px;
  line-height: 1;
}
.ftw-close:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.14));
  color: var(--dsw-alias-label-primary);
}
.ftw-body {
  padding: 0 18px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ftw-desc {
  margin: 0;
  font-size: 13px;
  line-height: 19px;
  color: var(--dsw-alias-label-secondary);
}
.ftw-source {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
  padding: 6px 10px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ftw-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 260px;
  overflow-y: auto;
  padding-right: 2px;
}
.ftw-item {
  appearance: none;
  width: 100%;
  text-align: left;
  cursor: pointer;
  border-radius: 10px;
  padding: 9px 12px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  display: flex;
  flex-direction: column;
  gap: 2px;
  transition: border-color 120ms ease, background-color 120ms ease;
}
.ftw-item:hover:not(:disabled) {
  background: var(--dsw-alias-bg-layer-2);
}
.ftw-item[data-selected="true"] {
  border-color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-bg-layer-2);
}
.ftw-item-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.ftw-item-title {
  font-size: 13px;
  font-weight: 500;
  line-height: 18px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ftw-badge {
  flex: none;
  font-size: 11px;
  line-height: 16px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-secondary);
  border: 1px solid var(--dsw-alias-border-l1);
}
.ftw-item-path {
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ftw-add-btn {
  appearance: none;
  border: 1px dashed var(--dsw-alias-border-l2);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  border-radius: 10px;
  padding: 8px 12px;
  font-size: 13px;
  line-height: 18px;
  cursor: pointer;
  text-align: center;
}
.ftw-add-btn:hover:not(:disabled) {
  background: var(--dsw-alias-bg-layer-2);
}
.ftw-empty {
  font-size: 13px;
  color: var(--dsw-alias-label-secondary);
  padding: 10px 0;
  text-align: center;
}
.ftw-error {
  font-size: 12px;
  line-height: 17px;
  color: var(--dsw-alias-state-error-primary);
}
.ftw-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 18px 16px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}
.ftw-btn {
  appearance: none;
  border-radius: 9px;
  padding: 7px 14px;
  font-size: 13px;
  font-weight: 500;
  line-height: 18px;
  cursor: pointer;
  border: 1px solid var(--dsw-alias-border-l2);
  background: transparent;
  color: var(--dsw-alias-label-primary);
}
.ftw-btn:hover:not(:disabled) {
  background: var(--dsw-alias-bg-layer-2);
}
.ftw-btn:disabled {
  opacity: 0.55;
  cursor: default;
}
.ftw-btn-primary {
  border-color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-brand-primary);
  color: #fff;
}
.ftw-btn-primary:hover:not(:disabled) {
  filter: brightness(1.06);
  background: var(--dsw-alias-brand-primary);
}
.ftw-turn-action {
  width: calc(28px + var(--dsh-content-font-delta, 0px));
  height: calc(28px + var(--dsh-content-font-delta, 0px));
  border-radius: var(--dsw-radius-sm, 6px);
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
  background: transparent;
  border: none;
  justify-content: center;
  align-items: center;
  padding: 5px;
  display: inline-flex;
}
.ftw-turn-action svg {
  width: calc(17px + var(--dsh-content-font-delta, 0px));
  height: calc(17px + var(--dsh-content-font-delta, 0px));
}
@media (hover: hover) {
  .ftw-turn-action:hover:not([data-unavailable="true"]) {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-secondary);
  }
}
.ftw-turn-action[data-unavailable="true"] {
  opacity: 0.4;
  cursor: not-allowed;
}
@keyframes ftw-tooltip-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}
.ftw-tooltip-bubble {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  position: fixed;
  z-index: 1100;
  width: max-content;
  box-sizing: border-box;
  max-width: min(50vw, calc(100vw - 24px));
  max-height: calc(100vh - 24px);
  overflow: auto;
  padding: 3px 7px;
  border-radius: var(--dsw-radius-sm, 6px);
  background: var(--dsw-alias-tooltip-bg, rgba(22, 24, 29, 0.92));
  color: var(--dsw-static-neutral-bluish-00, #ffffff);
  font-family: var(--dsw-font-family, inherit);
  font-size: 13px;
  line-height: 20px;
  white-space: pre-line;
  overflow-wrap: break-word;
  pointer-events: none;
  transform: translate(-50%);
  animation: ftw-tooltip-in 0.15s var(--ds-ease-in-out, ease-in-out);
}
@media (prefers-reduced-motion: reduce) {
  .ftw-tooltip-bubble {
    animation: none;
  }
}
`;

    function ForkIcon() {
      return h(
        'svg',
        {
          viewBox: '0 0 16 16',
          width: 15,
          height: 15,
          fill: 'none',
          'aria-hidden': true,
        },
        h('circle', { cx: 4, cy: 3.5, r: 1.5, stroke: 'currentColor', strokeWidth: 1.3 }),
        h('circle', { cx: 4, cy: 12.5, r: 1.5, stroke: 'currentColor', strokeWidth: 1.3 }),
        h('circle', { cx: 12, cy: 8, r: 1.5, stroke: 'currentColor', strokeWidth: 1.3 }),
        h('path', {
          d: 'M4 5V11M4 5C4 7 6.5 8 10.5 8',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinecap: 'round',
        })
      );
    }

    function ForkToWorkspaceTurnIcon() {
      return h(
        'svg',
        {
          viewBox: '0 0 20 20',
          fill: 'none',
          'aria-hidden': true,
        },
        h('circle', { cx: 5.5, cy: 4.5, r: 1.75, stroke: 'currentColor', strokeWidth: 1.5 }),
        h('circle', { cx: 5.5, cy: 15.5, r: 1.75, stroke: 'currentColor', strokeWidth: 1.5 }),
        h('path', {
          d: 'M5.5 6.25V13.75M5.5 6.25C5.5 8.8 7.5 10 10.2 10',
          stroke: 'currentColor',
          strokeWidth: 1.5,
          strokeLinecap: 'round',
        }),
        h('path', {
          d: 'M11.2 10.2C11.2 9.54 11.74 9 12.4 9H14.1L14.9 9.9H17.1C17.76 9.9 18.3 10.44 18.3 11.1V14.7C18.3 15.36 17.76 15.9 17.1 15.9H12.4C11.74 15.9 11.2 15.36 11.2 14.7V10.2Z',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinejoin: 'round',
        })
      );
    }

    return {
      inject: ['slots', 'contextMenus', 'workspaces', 'sessions', 'uiWorkspace', 'locale', 'remoteAccess'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, dicts), 'fork-to-workspace: locale');
        const t = ctx.locale.bind(NS);

        if (typeof document !== 'undefined') {
          const styleId = '@local/fork-to-workspace/styles';
          if (document.querySelector(`style[data-plugin-css="${styleId}"]`) === null) {
            const style = document.createElement('style');
            style.dataset.plugin = '@local/fork-to-workspace';
            style.dataset.pluginCss = styleId;
            style.textContent = CSS;
            document.head.appendChild(style);
            ctx.effect(() => () => style.remove(), 'fork-to-workspace: styles');
          }
        }

        const pendingRequest = store.createSnapshotStore(null);

        function usePendingRequest() {
          return React.useSyncExternalStore(
            (fn) => pendingRequest.subscribe(fn),
            () => pendingRequest.getSnapshot()
          );
        }

        function useWorkspaceList() {
          return React.useSyncExternalStore(
            (fn) => ctx.workspaces.list.subscribe(fn),
            () => ctx.workspaces.list.getSnapshot()
          );
        }

        ctx.slots.inject('contextMenu.icon', () =>
          ctx.slots.register({ name: 'contextMenu.icon', key: 'fork-to-workspace.icon' }, ForkIcon)
        );

        ctx.effect(
          () =>
            ctx.contextMenus.register({
              id: 'fork-to-workspace.action',
              target: 'session',
              order: 310,
              observe: ({ sessionId }) => [
                ctx.locale,
                ctx.remoteAccess.source('session', sessionId, 'session/fork'),
              ],
              resolve: (target) => {
                if (!ctx.remoteAccess.source('session', target.sessionId, 'session/fork').getSnapshot()) {
                  return [];
                }
                return [
                  {
                    id: 'fork-to-workspace',
                    label: t('menuLabel'),
                    icon: { key: 'fork-to-workspace.icon' },
                    run: () => {
                      pendingRequest.set({
                        sessionId: target.sessionId,
                        displayTitle: target.displayTitle || target.sessionId,
                      });
                    },
                  },
                ];
              },
            }),
          'fork-to-workspace: session menu'
        );

        function ForkToWorkspaceModal() {
          const req = usePendingRequest();
          const wsSnapshot = useWorkspaceList();
          const workspaces = wsSnapshot.items || [];

          const currentWorkspaceId = React.useMemo(() => {
            if (!req) return undefined;
            return workspaces.find((w) => Array.isArray(w.sessionIds) && w.sessionIds.includes(req.sessionId))
              ?.workspaceId;
          }, [req, workspaces]);

          const [selectedId, setSelectedId] = React.useState(undefined);
          const [submitting, setSubmitting] = React.useState(false);
          const [picking, setPicking] = React.useState(false);
          const [error, setError] = React.useState(null);

          React.useEffect(() => {
            if (!req) return;
            setError(null);
            setSubmitting(false);
            const fallback = workspaces.find((w) => w.workspaceId !== currentWorkspaceId)?.workspaceId ?? workspaces[0]?.workspaceId;
            setSelectedId(fallback);
          }, [req?.sessionId]);

          React.useEffect(() => {
            if (!req) return undefined;
            const onKeyDown = (e) => {
              if (e.key === 'Escape' && !submitting && !picking) {
                e.preventDefault();
                pendingRequest.set(null);
              }
            };
            window.addEventListener('keydown', onKeyDown);
            return () => window.removeEventListener('keydown', onKeyDown);
          }, [req, submitting, picking]);

          if (!req) return null;

          const close = () => {
            if (submitting || picking) return;
            pendingRequest.set(null);
          };

          const handleAddFolder = async () => {
            if (submitting || picking) return;
            setPicking(true);
            setError(null);
            try {
              const path = await ctx.uiWorkspace.pickDirectory();
              if (!path) return;
              const created = await ctx.workspaces.create({ path });
              if (created?.workspaceId) {
                setSelectedId(created.workspaceId);
              }
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err));
            } finally {
              setPicking(false);
            }
          };

          const handleConfirm = async () => {
            if (!selectedId || submitting || picking) return;
            setSubmitting(true);
            setError(null);
            try {
              const res = await fetch(FORK_ROUTE, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  sessionId: req.sessionId,
                  workspaceId: selectedId,
                  allowMigration: false,
                  ...(req.atSeq === undefined ? {} : { atSeq: req.atSeq }),
                }),
              });
              const payload = await res.json().catch(() => ({}));
              if (!res.ok) {
                if (payload?.code === 'session/migration-required') {
                  throw new Error(t('errorMigration'));
                }
                if (payload?.code === 'session/fork-unavailable') {
                  throw new Error(t('errorNoTurn'));
                }
                throw new Error(payload?.message || `HTTP ${res.status}`);
              }

              const childId = payload.sessionId;
              pendingRequest.set(null);
              ctx.uiWorkspace.openSession(childId);
            } catch (err) {
              setError(
                err instanceof Error
                  ? err.message
                  : t('errorGeneric', { msg: String(err) })
              );
            } finally {
              setSubmitting(false);
            }
          };

          return h(
            'div',
            {
              className: 'ftw-backdrop',
              role: 'presentation',
              onClick: (e) => {
                if (e.target === e.currentTarget) close();
              },
            },
            h(
              'div',
              {
                className: 'ftw-dialog',
                role: 'dialog',
                'aria-modal': true,
                'aria-labelledby': 'ftw-dialog-title',
              },
              h(
                'div',
                { className: 'ftw-header' },
                h('h2', { id: 'ftw-dialog-title', className: 'ftw-title' }, t('modalTitle')),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'ftw-close',
                    'aria-label': t('close'),
                    disabled: submitting || picking,
                    onClick: close,
                  },
                  '×'
                )
              ),
              h(
                'div',
                { className: 'ftw-body' },
                h('p', { className: 'ftw-desc' }, t('modalDesc')),
                h(
                  'div',
                  { className: 'ftw-source', title: req.displayTitle },
                  req.turn !== undefined
                    ? `${t('sourceLabel')}: ${req.displayTitle} (${t('turnSuffix', { turn: String(req.turn) })})`
                    : `${t('sourceLabel')}: ${req.displayTitle}`
                ),
                workspaces.length === 0
                  ? h('div', { className: 'ftw-empty' }, t('emptyWorkspaces'))
                  : h(
                      'div',
                      { className: 'ftw-list', role: 'listbox' },
                      workspaces.map((ws) => {
                        const selected = ws.workspaceId === selectedId;
                        const isCurrent = ws.workspaceId === currentWorkspaceId;
                        return h(
                          'button',
                          {
                            key: ws.workspaceId,
                            type: 'button',
                            role: 'option',
                            'aria-selected': selected,
                            'data-selected': selected ? 'true' : 'false',
                            className: 'ftw-item',
                            disabled: submitting || picking,
                            onClick: () => setSelectedId(ws.workspaceId),
                          },
                          h(
                            'div',
                            { className: 'ftw-item-top' },
                            h('span', { className: 'ftw-item-title' }, ws.title || ws.path),
                            isCurrent ? h('span', { className: 'ftw-badge' }, t('currentTag')) : null
                          ),
                          h('span', { className: 'ftw-item-path', title: ws.path }, ws.path)
                        );
                      })
                    ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'ftw-add-btn',
                    disabled: submitting || picking,
                    onClick: handleAddFolder,
                  },
                  t('addWorkspace')
                ),
                error ? h('div', { className: 'ftw-error', role: 'alert' }, error) : null
              ),
              h(
                'div',
                { className: 'ftw-footer' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'ftw-btn',
                    disabled: submitting || picking,
                    onClick: close,
                  },
                  t('cancel')
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'ftw-btn ftw-btn-primary',
                    disabled: !selectedId || submitting || picking,
                    onClick: handleConfirm,
                  },
                  submitting ? t('forking') : t('confirm')
                )
              )
            )
          );
        }

        function TurnActionWithTooltip({ label, unavailable, onClick, children }) {
          const btnRef = React.useRef(null);
          const [coords, setCoords] = React.useState(null);

          const show = () => {
            const el = btnRef.current;
            if (!el) return;
            const rect = el.getBoundingClientRect();
            const center = rect.left + rect.width / 2;
            setCoords({
              left: Math.min(Math.max(center, 12), window.innerWidth - 12),
              top: rect.bottom + 6,
            });
          };

          const hide = () => setCoords(null);

          React.useEffect(() => {
            if (!coords) return undefined;
            const onKeyDown = (e) => {
              if (e.key === 'Escape') hide();
            };
            const onScroll = () => hide();
            window.addEventListener('keydown', onKeyDown, true);
            window.addEventListener('scroll', onScroll, true);
            return () => {
              window.removeEventListener('keydown', onKeyDown, true);
              window.removeEventListener('scroll', onScroll, true);
            };
          }, [coords]);

          const bubble =
            coords && typeof document !== 'undefined'
              ? ReactDOM.createPortal(
                  h(
                    'span',
                    {
                      className: 'ftw-tooltip-bubble',
                      role: 'tooltip',
                      style: {
                        left: `${coords.left}px`,
                        top: `${coords.top}px`,
                      },
                    },
                    h('span', null, label)
                  ),
                  document.body
                )
              : null;

          return h(
            React.Fragment,
            null,
            h(
              'button',
              {
                ref: btnRef,
                type: 'button',
                className: 'ftw-turn-action',
                'aria-label': t('turnActionLabel'),
                'aria-disabled': unavailable ? 'true' : undefined,
                'data-unavailable': unavailable ? 'true' : undefined,
                onPointerEnter: (e) => {
                  if (e.pointerType !== 'touch') show();
                },
                onPointerLeave: hide,
                onFocus: show,
                onBlur: hide,
                onClick: () => {
                  hide();
                  if (!unavailable) onClick();
                },
              },
              children
            ),
            bubble
          );
        }

        function TurnForkToWorkspaceButton({ messageId, sessionId, useAccess, useChat }) {
          const forkAllowed = useAccess('session/fork');
          const turnInfo = useChat((snapshot) => {
            if (!snapshot?.nodes) return null;
            for (const node of snapshot.nodes.values()) {
              if (node?.kind !== 'turn-tail') continue;
              const data = node.data;
              if (data?.closing?.finalNode?.messageId !== messageId) continue;

              let hasLaterChatNode = false;
              const closingSeq = data.closing?.finalNode?.seq ?? data.seq;
              const keys = snapshot.locations?.getTurn?.(data.turn);
              if (Array.isArray(keys)) {
                for (let i = keys.length - 1; i >= 0; i -= 1) {
                  const candidate = snapshot.nodes.get(keys[i]);
                  if (
                    candidate === undefined ||
                    candidate.kind === 'turn-tail' ||
                    candidate.kind === 'turn-process' ||
                    candidate.kind === 'turn-max-tokens'
                  ) {
                    continue;
                  }
                  if ((candidate.anchorSeq ?? -1) > closingSeq) {
                    hasLaterChatNode = true;
                  }
                  break;
                }
              }

              return {
                seq: data.seq,
                turn: data.turn,
                unavailable: Boolean(data.branchUnavailable) || hasLaterChatNode,
              };
            }
            return null;
          });

          if (!forkAllowed || !turnInfo) return null;

          const label = turnInfo.unavailable ? t('turnActionUnavailable') : t('turnActionLabel');
          return h(
            TurnActionWithTooltip,
            {
              label,
              unavailable: turnInfo.unavailable,
              onClick: () => {
                const summary = ctx.sessions.list.getSnapshot().byId?.[sessionId];
                pendingRequest.set({
                  sessionId,
                  displayTitle: summary?.title || sessionId,
                  atSeq: turnInfo.seq,
                  turn: turnInfo.turn,
                });
              },
            },
            h(ForkToWorkspaceTurnIcon)
          );
        }

        ctx.slots.inject('conversation.chat.assistant-actions', () =>
          ctx.slots.register(
            {
              name: 'conversation.chat.assistant-actions',
              id: 'fork-to-workspace.assistant-action',
              order: 200,
            },
            TurnForkToWorkspaceButton
          )
        );

        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register(
            {
              name: 'shell.overlay',
              id: 'fork-to-workspace.modal',
              order: 50,
            },
            ForkToWorkspaceModal
          )
        );
      },
    };
  },
});
