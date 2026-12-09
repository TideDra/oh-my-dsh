window.__ModuleLoader__.load({
  id: '@local/dsh-git-worktrees',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const NS = 'git-worktrees';
    const PANEL_ID = 'git-worktrees';
    const OVERVIEW_URL = 'git-worktrees/overview';
    const CREATE_URL = 'git-worktrees/create';
    const REGISTER_URL = 'git-worktrees/register';
    const REMOVE_URL = 'git-worktrees/remove';

    const zh = {
      'panel.label': 'Worktrees',
      'panel.title': 'Git Worktrees 工作区隔离',
      'panel.subtitle': '为并行实验创建独立的 Git worktree，并按 worktree 组织工作区下的会话。',
      'panel.refresh': '刷新',
      'panel.showAll': '显示全部仓库',
      'panel.empty': '当前已注册的工作区中没有检测到 Git 仓库。',
      'panel.multiOnlyBadge': '{count} 个 worktree',
      'panel.singleBadge': '1 个 worktree',
      'menu.newWorktree': '新建 Worktree…',
      'menu.manageWorktrees': '按 Worktree 组织会话…',
      'modal.title': '新建 Git Worktree',
      'modal.workspace': '所属工作区',
      'modal.nameLabel': 'Worktree 名称',
      'modal.namePlaceholder': '例如：exp-lr-sweep',
      'modal.branchModeNew': '创建新分支',
      'modal.branchModeExisting': '检出已有分支',
      'modal.branchLabel': '分支名称',
      'modal.branchPlaceholder': '默认与 Worktree 同名',
      'modal.baseRefLabel': '基于分支 / 提交',
      'modal.openSessionLabel': '创建后立即在该 Worktree 中打开新会话',
      'modal.hintPath': '目录将创建在：{path}/.worktrees/{name}',
      'modal.cancel': '取消',
      'modal.create': '创建 Worktree',
      'modal.creating': '正在创建…',
      'modal.close': '关闭',
      'wt.mainBadge': '主工作区',
      'wt.linkedBadge': 'Worktree',
      'wt.newSession': '新建会话',
      'wt.remove': '移除',
      'wt.removing': '移除中…',
      'wt.confirmRemove': '确定要移除 worktree「{name}」吗？\n目录：{path}\n（未提交的更改可能会阻止移除）',
      'wt.forceRemovePrompt': '移除失败：{error}\n是否强制移除（--force）？',
      'wt.noSessions': '该 worktree 下暂无会话',
      'wt.sessionUntitled': '未命名会话',
      'wt.sessionBlank': '新会话',
      'wt.sessionRunning': '运行中',
      'wt.sessionArchived': '已归档',
      'wt.hoverLabel': 'Worktree：{name}（{branch}）',
      'wt.newWorktreeBtn': '新建 Worktree',
      'error.generic': '操作失败：{message}',
    };

    const en = {
      'panel.label': 'Worktrees',
      'panel.title': 'Git Worktrees',
      'panel.subtitle': 'Isolate parallel experiments in separate Git worktrees and organize workspace sessions by worktree.',
      'panel.refresh': 'Refresh',
      'panel.showAll': 'Show all repositories',
      'panel.empty': 'No Git repositories detected among registered workspaces.',
      'panel.multiOnlyBadge': '{count} worktrees',
      'panel.singleBadge': '1 worktree',
      'menu.newWorktree': 'New worktree…',
      'menu.manageWorktrees': 'Organize sessions by worktree…',
      'modal.title': 'New Git Worktree',
      'modal.workspace': 'Workspace',
      'modal.nameLabel': 'Worktree name',
      'modal.namePlaceholder': 'e.g. exp-lr-sweep',
      'modal.branchModeNew': 'Create new branch',
      'modal.branchModeExisting': 'Checkout existing branch',
      'modal.branchLabel': 'Branch name',
      'modal.branchPlaceholder': 'Defaults to worktree name',
      'modal.baseRefLabel': 'Base ref / branch',
      'modal.openSessionLabel': 'Open a new session in this worktree immediately',
      'modal.hintPath': 'Will be created at: {path}/.worktrees/{name}',
      'modal.cancel': 'Cancel',
      'modal.create': 'Create worktree',
      'modal.creating': 'Creating…',
      'modal.close': 'Close',
      'wt.mainBadge': 'Main',
      'wt.linkedBadge': 'Worktree',
      'wt.newSession': 'New session',
      'wt.remove': 'Remove',
      'wt.removing': 'Removing…',
      'wt.confirmRemove': 'Remove worktree "{name}"?\nPath: {path}\n(Uncommitted changes may prevent removal.)',
      'wt.forceRemovePrompt': 'Removal failed: {error}\nForce remove (--force)?',
      'wt.noSessions': 'No sessions in this worktree yet',
      'wt.sessionUntitled': 'Untitled',
      'wt.sessionBlank': 'New session',
      'wt.sessionRunning': 'Running',
      'wt.sessionArchived': 'Archived',
      'wt.hoverLabel': 'Worktree: {name} ({branch})',
      'wt.newWorktreeBtn': 'New worktree',
      'error.generic': 'Operation failed: {message}',
    };

    const CSS = `
.gwt-backdrop {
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
.gwt-dialog {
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
}
.gwt-dialog-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 18px 10px;
}
.gwt-dialog-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.gwt-close-btn {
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
}
.gwt-close-btn:hover {
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
}
.gwt-dialog-body {
  padding: 4px 18px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.gwt-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.gwt-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}
.gwt-input, .gwt-select {
  width: 100%;
  box-sizing: border-box;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  outline: none;
}
.gwt-input:focus, .gwt-select:focus {
  border-color: var(--dsw-alias-brand-primary);
}
.gwt-segmented {
  display: flex;
  gap: 6px;
}
.gwt-seg-btn {
  flex: 1;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  cursor: pointer;
}
.gwt-seg-btn.active {
  border-color: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-bg-layer-2);
  font-weight: 500;
}
.gwt-checkbox-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
}
.gwt-hint {
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
  word-break: break-all;
}
.gwt-error {
  font-size: 12px;
  color: var(--dsw-alias-state-error-primary);
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-state-error-primary);
  border-radius: 8px;
  padding: 8px 10px;
}
.gwt-dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 18px 16px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}
.gwt-btn {
  appearance: none;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  border-radius: 8px;
  padding: 6px 12px;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.gwt-btn:hover:not(:disabled) {
  background: var(--dsw-alias-bg-layer-2);
}
.gwt-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.gwt-btn-primary {
  border-color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-brand-primary);
  color: #ffffff;
}
.gwt-btn-primary:hover:not(:disabled) {
  opacity: 0.92;
  background: var(--dsw-alias-brand-primary);
}
.gwt-btn-danger {
  color: var(--dsw-alias-state-error-primary);
}
.gwt-panel {
  height: 100%;
  overflow-y: auto;
  padding: 24px 28px;
  box-sizing: border-box;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
}
.gwt-panel-inner {
  max-width: 920px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.gwt-panel-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.gwt-panel-title {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
}
.gwt-panel-subtitle {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--dsw-alias-label-secondary);
}
.gwt-repo-card {
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1);
  overflow: hidden;
}
.gwt-repo-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
}
.gwt-repo-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.gwt-repo-name {
  font-size: 15px;
  font-weight: 600;
}
.gwt-repo-path {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  margin-top: 2px;
  word-break: break-all;
}
.gwt-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
}
.gwt-badge-accent {
  border-color: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-brand-primary);
}
.gwt-wt-list {
  display: flex;
  flex-direction: column;
}
.gwt-wt-section {
  padding: 14px 16px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.gwt-wt-section:last-child {
  border-bottom: 0;
}
.gwt-wt-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.gwt-wt-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}
.gwt-wt-name {
  font-size: 14px;
  font-weight: 600;
}
.gwt-wt-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.gwt-sessions {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-left: 12px;
  border-left: 2px solid var(--dsw-alias-border-l1);
}
.gwt-session-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 10px;
  border-radius: 8px;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  text-align: left;
  cursor: pointer;
  font-size: 13px;
}
.gwt-session-row:hover {
  background: var(--dsw-alias-bg-layer-2);
}
.gwt-session-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.gwt-session-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gwt-dot-running {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--dsw-alias-brand-primary);
  flex: none;
}
.gwt-hover-chip {
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 2px;
}
[data-row-key^="workspace:"][data-gwt-worktree="true"] > span:first-child > svg:not([data-gwt-icon]) {
  display: none;
}
.gwt-sidebar-wt-icon {
  color: var(--dsw-alias-brand-primary);
  flex: none;
}
`;

    function WorktreeIcon({ size = 16 }) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 20 20',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          style: { flex: 'none' },
        },
        h('circle', { cx: 6, cy: 5, r: 2.2 }),
        h('circle', { cx: 6, cy: 15, r: 2.2 }),
        h('circle', { cx: 14, cy: 8.5, r: 2.2 }),
        h('path', { d: 'M6 7.2v5.6' }),
        h('path', { d: 'M6 11.5c0-2.2 8-0.8 8-0.8' })
      );
    }

    function normalizePath(p) {
      return typeof p === 'string' ? p.replaceAll('\\', '/').replace(/\/+$/, '') : '';
    }

    const DEFAULT_TREE_APPLIED_KEY = 'dsh.git-worktrees.defaultTreeApplied.v1';

    function getWorkspaceViewStore(ctx) {
      try {
        const entries = ctx?.slots?.entries?.('sidebar.workspaces');
        if (!Array.isArray(entries)) return null;
        for (const entry of entries) {
          if (entry?.store && typeof entry.store.create === 'function') {
            const instance = entry.store.create();
            if (
              instance &&
              typeof instance.getSnapshot === 'function' &&
              typeof instance.actions?.setGroupBy === 'function'
            ) {
              return instance;
            }
          }
        }
      } catch {
        // Ignore slot inspection errors
      }
      return null;
    }

    function preferWorkspaceTreeView(ctx, { force = false } = {}) {
      try {
        if (!force && window.localStorage.getItem(DEFAULT_TREE_APPLIED_KEY) === '1') {
          return true;
        }
      } catch {
        // Ignore storage read errors
      }

      const viewInstance = getWorkspaceViewStore(ctx);
      if (viewInstance) {
        try {
          const snap = viewInstance.getSnapshot();
          if (snap && snap.groupBy === 'workspace') {
            viewInstance.actions.setGroupBy('workspace-tree');
          }
          try {
            window.localStorage.setItem(DEFAULT_TREE_APPLIED_KEY, '1');
          } catch {
            // Ignore storage write errors
          }
          return true;
        } catch {
          // Fall through to storage fallback
        }
      }

      try {
        const key = 'dsh.workspace.view.v5';
        const raw = window.localStorage.getItem(key);
        const parsed = raw
          ? JSON.parse(raw)
          : {
              groupBy: 'workspace',
              orderBy: 'updated',
              groupExpansion: {},
              sessionOrderByAccount: {},
              archivedFilter: 'default',
            };
        if (parsed && parsed.groupBy === 'workspace') {
          parsed.groupBy = 'workspace-tree';
          window.localStorage.setItem(key, JSON.stringify(parsed));
        }
      } catch {
        // Ignore storage errors
      }
      return false;
    }

    async function fetchJson(url, options) {
      const res = await fetch(url, {
        credentials: 'same-origin',
        ...options,
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || data.ok === false) {
        const msg = (data && (data.error || data.message)) || `HTTP ${res.status}`;
        throw new Error(msg);
      }
      return data;
    }

    function insertStyle(css) {
      if (typeof document === 'undefined' || !document.head) return () => {};
      const style = document.createElement('style');
      style.setAttribute('data-dsh-plugin', NS);
      style.textContent = css;
      document.head.appendChild(style);
      return () => {
        try {
          style.remove();
        } catch {
          // Ignore
        }
      };
    }

    return {
      inject: ['slots', 'locale', 'workspaces', 'sessions', 'uiWorkspace', 'contextMenus', 'layout'],
      apply(ctx) {
        const disposeLocale = ctx.locale.register(NS, { zh, en });
        const disposeStyles = insertStyle(CSS);

        // Apply workspace-tree as the default view on first load (updating the live store)
        let disposeTreeSlotSub = null;
        if (!preferWorkspaceTreeView(ctx)) {
          disposeTreeSlotSub = ctx.slots?.subscribe?.('sidebar.workspaces', () => {
            if (preferWorkspaceTreeView(ctx) && typeof disposeTreeSlotSub === 'function') {
              const unsub = disposeTreeSlotSub;
              disposeTreeSlotSub = null;
              unsub();
            }
          }) || null;
        }

        // Shared reactive state for overview + modal + focused repo
        let state = {
          repos: [],
          byWorkspaceId: {},
          byWorktreePath: {},
          loading: false,
          error: null,
          modalTarget: null, // { workspaceId, path, displayTitle, branches }
          focusedRepoRoot: null,
        };
        const listeners = new Set();

        function notify() {
          for (const fn of [...listeners]) {
            try {
              fn();
            } catch {
              // Ignore listener error
            }
          }
        }

        function setState(patch) {
          state = { ...state, ...patch };
          notify();
        }

        function subscribe(fn) {
          listeners.add(fn);
          return () => listeners.delete(fn);
        }

        let inflightRefresh = null;
        async function refreshOverview() {
          if (inflightRefresh) return inflightRefresh;
          setState({ loading: true, error: null });
          inflightRefresh = fetchJson(OVERVIEW_URL, { method: 'GET' })
            .then((data) => {
              setState({
                repos: Array.isArray(data.repos) ? data.repos : [],
                byWorkspaceId: data.byWorkspaceId || {},
                byWorktreePath: data.byWorktreePath || {},
                loading: false,
                error: null,
              });
              return data;
            })
            .catch((err) => {
              setState({
                loading: false,
                error: err instanceof Error ? err.message : String(err),
              });
            })
            .finally(() => {
              inflightRefresh = null;
            });
          return inflightRefresh;
        }

        function findRepoForWorkspace(workspaceId, path) {
          const normPath = normalizePath(path);
          return state.repos.find(
            (r) =>
              r.mainWorkspaceId === workspaceId ||
              normalizePath(r.mainRoot) === normPath ||
              r.worktrees.some((wt) => wt.workspaceId === workspaceId || normalizePath(wt.path) === normPath)
          );
        }

        async function openCreateModalForWorkspace(target) {
          let repo = findRepoForWorkspace(target.workspaceId, target.path);
          if (!repo) {
            const data = await refreshOverview();
            if (data && Array.isArray(data.repos)) {
              repo = findRepoForWorkspace(target.workspaceId, target.path);
            }
          }
          setState({
            modalTarget: {
              workspaceId: target.workspaceId,
              path: repo ? repo.mainRoot : target.path,
              displayTitle: target.displayTitle || repo?.title || target.path,
              branches: repo?.branches || [],
            },
          });
        }

        async function openSessionInWorktree(wt) {
          let targetWorkspaceId = wt.workspaceId;
          if (!targetWorkspaceId) {
            const reg = await fetchJson(REGISTER_URL, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ path: wt.path, title: wt.name }),
            });
            targetWorkspaceId = reg.workspace.workspaceId;
            await refreshOverview();
          }
          ctx.uiWorkspace.startSession(targetWorkspaceId);
          ctx.layout.selectPanel('conversation');
        }

        // Initial load & refresh when workspace list changes
        refreshOverview();
        const unsubWs = ctx.workspaces?.list?.subscribe?.(() => {
          refreshOverview();
        });

        // 1. Register Workspace Context Menu actions
        const disposeMenu = ctx.contextMenus.register({
          id: 'git-worktrees.workspace',
          target: 'workspace',
          order: 150,
          resolve: (target) => {
            const wtInfo = state.byWorkspaceId[target.workspaceId];
            const repo = findRepoForWorkspace(target.workspaceId, target.path);
            // If overview hasn't finished or says it's a git repo, offer the actions
            if (wtInfo && wtInfo.isGitRepo === false) return [];
            const items = [
              {
                id: 'new-worktree',
                label: ctx.locale.bind(NS)('menu.newWorktree'),
                icon: { key: 'git-worktrees.branch' },
                separatorBefore: true,
                run: () => {
                  openCreateModalForWorkspace(target);
                },
              },
            ];
            if (repo && repo.worktrees.length > 1) {
              items.push({
                id: 'manage-worktrees',
                label: ctx.locale.bind(NS)('menu.manageWorktrees'),
                icon: { key: 'git-worktrees.branch' },
                run: () => {
                  setState({ focusedRepoRoot: repo.mainRoot });
                  ctx.layout.selectPanel(PANEL_ID);
                },
              });
            }
            return items;
          },
        });

        const disposeMenuIcon = ctx.slots.inject('contextMenu.icon', () =>
          ctx.slots.register(
            { name: 'contextMenu.icon', key: 'git-worktrees.branch' },
            () => h(WorktreeIcon, { size: 15 })
          )
        );

        // 2. Create Worktree Modal (shell.overlay)
        function CreateWorktreeModal() {
          const t = ctx.locale.bind(NS);
          const snap = React.useSyncExternalStore(subscribe, () => state, () => state);
          const target = snap.modalTarget;

          const [name, setName] = React.useState('');
          const [branchMode, setBranchMode] = React.useState('new');
          const [branch, setBranch] = React.useState('');
          const [branchTouched, setBranchTouched] = React.useState(false);
          const [baseRef, setBaseRef] = React.useState('HEAD');
          const [openAfter, setOpenAfter] = React.useState(true);
          const [submitting, setSubmitting] = React.useState(false);
          const [errorMsg, setErrorMsg] = React.useState(null);

          React.useEffect(() => {
            if (!target) return;
            setName('');
            setBranchMode('new');
            setBranch('');
            setBranchTouched(false);
            setBaseRef('HEAD');
            setOpenAfter(true);
            setSubmitting(false);
            setErrorMsg(null);
          }, [target?.workspaceId, target?.path]);

          React.useEffect(() => {
            if (!target) return;
            const onKeyDown = (e) => {
              if (e.key === 'Escape' && !submitting) {
                setState({ modalTarget: null });
              }
            };
            window.addEventListener('keydown', onKeyDown);
            return () => window.removeEventListener('keydown', onKeyDown);
          }, [target, submitting]);

          if (!target) return null;

          const branches = target.branches || [];
          const effectiveBranch =
            branchMode === 'existing'
              ? branch || branches[0] || ''
              : branchTouched
                ? branch
                : name;

          const handleSubmit = async (e) => {
            e.preventDefault();
            if (!name.trim() || submitting) return;
            setSubmitting(true);
            setErrorMsg(null);
            try {
              const res = await fetchJson(CREATE_URL, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  workspaceId: target.workspaceId,
                  repoPath: target.path,
                  name: name.trim(),
                  branch: effectiveBranch.trim() || name.trim(),
                  baseRef: baseRef || 'HEAD',
                  useExistingBranch: branchMode === 'existing',
                }),
              });
              preferWorkspaceTreeView(ctx, { force: true });
              await refreshOverview();
              setState({ modalTarget: null });
              if (openAfter && res?.workspace?.workspaceId) {
                ctx.uiWorkspace.startSession(res.workspace.workspaceId);
                ctx.layout.selectPanel('conversation');
              }
            } catch (err) {
              setErrorMsg(err instanceof Error ? err.message : String(err));
              setSubmitting(false);
            }
          };

          return h(
            'div',
            {
              className: 'gwt-backdrop',
              onClick: (e) => {
                if (e.target === e.currentTarget && !submitting) {
                  setState({ modalTarget: null });
                }
              },
            },
            h(
              'form',
              { className: 'gwt-dialog', onSubmit: handleSubmit },
              h(
                'div',
                { className: 'gwt-dialog-header' },
                h('h2', { className: 'gwt-dialog-title' }, t('modal.title')),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'gwt-close-btn',
                    'aria-label': t('modal.close'),
                    onClick: () => !submitting && setState({ modalTarget: null }),
                  },
                  '×'
                )
              ),
              h(
                'div',
                { className: 'gwt-dialog-body' },
                h(
                  'div',
                  { className: 'gwt-field' },
                  h('span', { className: 'gwt-label' }, t('modal.workspace')),
                  h('div', { style: { fontSize: '13px', fontWeight: 500 } }, target.displayTitle),
                  h('div', { className: 'gwt-hint' }, target.path)
                ),
                h(
                  'div',
                  { className: 'gwt-field' },
                  h('label', { className: 'gwt-label', htmlFor: 'gwt-name-input' }, t('modal.nameLabel')),
                  h('input', {
                    id: 'gwt-name-input',
                    className: 'gwt-input',
                    autoFocus: true,
                    required: true,
                    placeholder: t('modal.namePlaceholder'),
                    value: name,
                    onChange: (e) => setName(e.target.value),
                  }),
                  name.trim() &&
                    h(
                      'div',
                      { className: 'gwt-hint' },
                      t('modal.hintPath', { path: target.path, name: name.trim() })
                    )
                ),
                branches.length > 0 &&
                  h(
                    'div',
                    { className: 'gwt-segmented' },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: `gwt-seg-btn${branchMode === 'new' ? ' active' : ''}`,
                        onClick: () => setBranchMode('new'),
                      },
                      t('modal.branchModeNew')
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: `gwt-seg-btn${branchMode === 'existing' ? ' active' : ''}`,
                        onClick: () => {
                          setBranchMode('existing');
                          if (!branch && branches[0]) setBranch(branches[0]);
                        },
                      },
                      t('modal.branchModeExisting')
                    )
                  ),
                branchMode === 'existing' && branches.length > 0
                  ? h(
                      'div',
                      { className: 'gwt-field' },
                      h('label', { className: 'gwt-label' }, t('modal.branchLabel')),
                      h(
                        'select',
                        {
                          className: 'gwt-select',
                          value: branch || branches[0],
                          onChange: (e) => setBranch(e.target.value),
                        },
                        branches.map((b) => h('option', { key: b, value: b }, b))
                      )
                    )
                  : h(
                      React.Fragment,
                      null,
                      h(
                        'div',
                        { className: 'gwt-field' },
                        h('label', { className: 'gwt-label', htmlFor: 'gwt-branch-input' }, t('modal.branchLabel')),
                        h('input', {
                          id: 'gwt-branch-input',
                          className: 'gwt-input',
                          placeholder: t('modal.branchPlaceholder'),
                          value: branchTouched ? branch : name,
                          onChange: (e) => {
                            setBranchTouched(true);
                            setBranch(e.target.value);
                          },
                        })
                      ),
                      h(
                        'div',
                        { className: 'gwt-field' },
                        h('label', { className: 'gwt-label' }, t('modal.baseRefLabel')),
                        h(
                          'select',
                          {
                            className: 'gwt-select',
                            value: baseRef,
                            onChange: (e) => setBaseRef(e.target.value),
                          },
                          h('option', { value: 'HEAD' }, 'HEAD'),
                          branches.map((b) => h('option', { key: b, value: b }, b))
                        )
                      )
                    ),
                h(
                  'label',
                  { className: 'gwt-checkbox-row' },
                  h('input', {
                    type: 'checkbox',
                    checked: openAfter,
                    onChange: (e) => setOpenAfter(e.target.checked),
                  }),
                  h('span', null, t('modal.openSessionLabel'))
                ),
                errorMsg && h('div', { className: 'gwt-error' }, errorMsg)
              ),
              h(
                'div',
                { className: 'gwt-dialog-footer' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'gwt-btn',
                    disabled: submitting,
                    onClick: () => setState({ modalTarget: null }),
                  },
                  t('modal.cancel')
                ),
                h(
                  'button',
                  {
                    type: 'submit',
                    className: 'gwt-btn gwt-btn-primary',
                    disabled: submitting || !name.trim(),
                  },
                  submitting ? t('modal.creating') : t('modal.create')
                )
              )
            )
          );
        }

        const disposeOverlay = ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register(
            { name: 'shell.overlay', id: 'git-worktrees.modal', order: 55 },
            CreateWorktreeModal
          )
        );

        // 3. Dedicated Git Worktrees Organizer Panel
        function WorktreePanel(slotProps) {
          const t = ctx.locale.bind(NS);
          const snap = React.useSyncExternalStore(subscribe, () => state, () => state);
          const sessionListSnap = slotProps.useSessions((s) => s);
          const workspaceSnap = slotProps.useWorkspaces((s) => s);
          const [busyPath, setBusyPath] = React.useState(null);
          const [actionError, setActionError] = React.useState(null);

          React.useEffect(() => {
            refreshOverview();
          }, []);

          const archivedSet = React.useMemo(
            () => new Set(workspaceSnap?.archivedSessionIds || []),
            [workspaceSnap?.archivedSessionIds]
          );

          const visibleRepos = React.useMemo(() => {
            if (!snap.focusedRepoRoot) return snap.repos;
            const filtered = snap.repos.filter((r) => r.mainRoot === snap.focusedRepoRoot);
            return filtered.length > 0 ? filtered : snap.repos;
          }, [snap.repos, snap.focusedRepoRoot]);

          const handleRemoveWorktree = async (repo, wt) => {
            if (wt.isMain || busyPath) return;
            if (!window.confirm(t('wt.confirmRemove', { name: wt.name, path: wt.path }))) {
              return;
            }
            setBusyPath(wt.path);
            setActionError(null);
            try {
              await fetchJson(REMOVE_URL, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  workspaceId: repo.mainWorkspaceId,
                  worktreeWorkspaceId: wt.workspaceId,
                  repoPath: repo.mainRoot,
                  worktreePath: wt.path,
                  force: false,
                }),
              });
              await refreshOverview();
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              if (window.confirm(t('wt.forceRemovePrompt', { error: msg }))) {
                try {
                  await fetchJson(REMOVE_URL, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({
                      workspaceId: repo.mainWorkspaceId,
                      worktreeWorkspaceId: wt.workspaceId,
                      repoPath: repo.mainRoot,
                      worktreePath: wt.path,
                      force: true,
                    }),
                  });
                  await refreshOverview();
                } catch (forceErr) {
                  setActionError(forceErr instanceof Error ? forceErr.message : String(forceErr));
                }
              } else {
                setActionError(msg);
              }
            } finally {
              setBusyPath(null);
            }
          };

          return h(
            'div',
            { className: 'gwt-panel' },
            h(
              'div',
              { className: 'gwt-panel-inner' },
              h(
                'div',
                { className: 'gwt-panel-header' },
                h(
                  'div',
                  null,
                  h('h1', { className: 'gwt-panel-title' }, t('panel.title')),
                  h('p', { className: 'gwt-panel-subtitle' }, t('panel.subtitle'))
                ),
                h(
                  'div',
                  { style: { display: 'flex', gap: '8px' } },
                  snap.focusedRepoRoot &&
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'gwt-btn',
                        onClick: () => setState({ focusedRepoRoot: null }),
                      },
                      t('panel.showAll')
                    ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'gwt-btn',
                      disabled: snap.loading,
                      onClick: () => refreshOverview(),
                    },
                    t('panel.refresh')
                  )
                )
              ),
              (snap.error || actionError) &&
                h('div', { className: 'gwt-error' }, actionError || snap.error),
              visibleRepos.length === 0 && !snap.loading
                ? h(
                    'div',
                    {
                      style: {
                        padding: '32px',
                        textAlign: 'center',
                        color: 'var(--dsw-alias-label-secondary)',
                        border: '1px dashed var(--dsw-alias-border-l2)',
                        borderRadius: '12px',
                      },
                    },
                    t('panel.empty')
                  )
                : visibleRepos.map((repo) =>
                    h(
                      'div',
                      { key: repo.mainRoot, className: 'gwt-repo-card' },
                      h(
                        'div',
                        { className: 'gwt-repo-header' },
                        h(
                          'div',
                          { style: { minWidth: 0 } },
                          h(
                            'div',
                            { className: 'gwt-repo-title-row' },
                            h('span', { className: 'gwt-repo-name' }, repo.title),
                            h(
                              'span',
                              {
                                className: `gwt-badge${repo.worktrees.length > 1 ? ' gwt-badge-accent' : ''}`,
                              },
                              repo.worktrees.length > 1
                                ? t('panel.multiOnlyBadge', { count: String(repo.worktrees.length) })
                                : t('panel.singleBadge')
                            )
                          ),
                          h('div', { className: 'gwt-repo-path' }, repo.mainRoot)
                        ),
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'gwt-btn gwt-btn-primary',
                            onClick: () =>
                              openCreateModalForWorkspace({
                                workspaceId: repo.mainWorkspaceId,
                                path: repo.mainRoot,
                                displayTitle: repo.title,
                              }),
                          },
                          `+ ${t('wt.newWorktreeBtn')}`
                        )
                      ),
                      h(
                        'div',
                        { className: 'gwt-wt-list' },
                        repo.worktrees.map((wt) => {
                          const byId = sessionListSnap?.byId || {};
                          const wtSessions = (wt.sessionIds || [])
                            .map((sid) => ({ sid, summary: byId[sid] }))
                            .filter(({ summary }) => !summary || summary.origin !== 'subagent');

                          return h(
                            'div',
                            { key: wt.path, className: 'gwt-wt-section' },
                            h(
                              'div',
                              { className: 'gwt-wt-top' },
                              h(
                                'div',
                                { className: 'gwt-wt-meta' },
                                h(
                                  'span',
                                  {
                                    className: `gwt-badge${wt.isMain ? '' : ' gwt-badge-accent'}`,
                                  },
                                  wt.isMain ? t('wt.mainBadge') : t('wt.linkedBadge')
                                ),
                                h('span', { className: 'gwt-wt-name' }, wt.name),
                                h('span', { className: 'gwt-badge' }, wt.branch),
                                wt.head && h('span', { className: 'gwt-hint' }, `#${wt.head}`)
                              ),
                              h(
                                'div',
                                { className: 'gwt-wt-actions' },
                                h(
                                  'button',
                                  {
                                    type: 'button',
                                    className: 'gwt-btn',
                                    onClick: () =>
                                      openSessionInWorktree(wt).catch((err) =>
                                        setActionError(err instanceof Error ? err.message : String(err))
                                      ),
                                  },
                                  `+ ${t('wt.newSession')}`
                                ),
                                !wt.isMain &&
                                  h(
                                    'button',
                                    {
                                      type: 'button',
                                      className: 'gwt-btn gwt-btn-danger',
                                      disabled: busyPath === wt.path,
                                      onClick: () => handleRemoveWorktree(repo, wt),
                                    },
                                    busyPath === wt.path ? t('wt.removing') : t('wt.remove')
                                  )
                              )
                            ),
                            h('div', { className: 'gwt-hint' }, wt.path),
                            wtSessions.length === 0
                              ? h(
                                  'div',
                                  {
                                    className: 'gwt-hint',
                                    style: { paddingLeft: '12px' },
                                  },
                                  t('wt.noSessions')
                                )
                              : h(
                                  'div',
                                  { className: 'gwt-sessions' },
                                  wtSessions.map(({ sid, summary }) => {
                                    const isArchived = archivedSet.has(sid);
                                    const title = summary?.blank
                                      ? t('wt.sessionBlank')
                                      : summary?.displayTitle ||
                                        summary?.projections?.values?.title ||
                                        t('wt.sessionUntitled');
                                    return h(
                                      'button',
                                      {
                                        key: sid,
                                        type: 'button',
                                        className: 'gwt-session-row',
                                        style: isArchived ? { opacity: 0.55 } : undefined,
                                        onClick: () => {
                                          ctx.uiWorkspace.openSession(sid);
                                          ctx.layout.selectPanel('conversation');
                                        },
                                      },
                                      h(
                                        'span',
                                        { className: 'gwt-session-left' },
                                        summary?.running && h('span', { className: 'gwt-dot-running' }),
                                        h('span', { className: 'gwt-session-title' }, title)
                                      ),
                                      h(
                                        'span',
                                        { className: 'gwt-hint' },
                                        summary?.running
                                          ? t('wt.sessionRunning')
                                          : isArchived
                                            ? t('wt.sessionArchived')
                                            : sid.slice(0, 8)
                                      )
                                    );
                                  })
                                )
                          );
                        })
                      )
                    )
                  )
            )
          );
        }

        const disposeSidebarPanel = ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            {
              name: 'sidebar.panellist',
              id: PANEL_ID,
              order: 5,
              label: () => ctx.locale.bind(NS)('panel.label'),
              locale: NS,
            },
            (props) => h(WorktreeIcon, { size: props?.size ?? 16 })
          )
        );

        const disposeMainPanel = ctx.slots.inject('main', () =>
          ctx.slots.register(
            {
              name: 'main',
              key: PANEL_ID,
              locale: NS,
            },
            WorktreePanel
          )
        );

        // 4. Session row hover card worktree badge
        function SessionHoverWorktreeBadge(props) {
          const t = ctx.locale.bind(NS);
          const snap = React.useSyncExternalStore(subscribe, () => state, () => state);
          const sessionCwd = props.useSessions((s) => s.byId?.[props.sessionId]?.cwd);
          if (!sessionCwd) return null;
          const wtMeta = snap.byWorktreePath[normalizePath(sessionCwd)];
          if (!wtMeta || wtMeta.isMain) return null;
          return h(
            'div',
            { className: 'gwt-hover-chip' },
            h(WorktreeIcon, { size: 12 }),
            h('span', null, t('wt.hoverLabel', { name: wtMeta.name, branch: wtMeta.branch }))
          );
        }

        const disposeSessionHover = ctx.slots.inject('sidebar.session.row.hover', () =>
          ctx.slots.register(
            {
              name: 'sidebar.session.row.hover',
              id: 'git-worktrees.hover',
              order: 20,
              locale: NS,
            },
            SessionHoverWorktreeBadge
          )
        );

        // 5. Replace folder icon on sidebar workspace rows that are genuine linked git worktrees
        function createWorktreeSvgElement() {
          const svgNS = 'http://www.w3.org/2000/svg';
          const svg = document.createElementNS(svgNS, 'svg');
          svg.setAttribute('data-gwt-icon', 'true');
          svg.setAttribute('class', 'gwt-sidebar-wt-icon');
          svg.setAttribute('width', '16');
          svg.setAttribute('height', '16');
          svg.setAttribute('viewBox', '0 0 20 20');
          svg.setAttribute('fill', 'none');
          svg.setAttribute('stroke', 'currentColor');
          svg.setAttribute('stroke-width', '1.7');
          svg.setAttribute('stroke-linecap', 'round');
          svg.setAttribute('stroke-linejoin', 'round');
          svg.setAttribute('aria-hidden', 'true');

          const c1 = document.createElementNS(svgNS, 'circle');
          c1.setAttribute('cx', '6');
          c1.setAttribute('cy', '5');
          c1.setAttribute('r', '2.2');
          const c2 = document.createElementNS(svgNS, 'circle');
          c2.setAttribute('cx', '6');
          c2.setAttribute('cy', '15');
          c2.setAttribute('r', '2.2');
          const c3 = document.createElementNS(svgNS, 'circle');
          c3.setAttribute('cx', '14');
          c3.setAttribute('cy', '8.5');
          c3.setAttribute('r', '2.2');
          const p1 = document.createElementNS(svgNS, 'path');
          p1.setAttribute('d', 'M6 7.2v5.6');
          const p2 = document.createElementNS(svgNS, 'path');
          p2.setAttribute('d', 'M6 11.5c0-2.2 8-0.8 8-0.8');
          svg.append(c1, c2, c3, p1, p2);
          return svg;
        }

        function syncSidebarWorktreeIcons() {
          if (typeof document === 'undefined') return;
          const rows = document.querySelectorAll('[data-row-key^="workspace:"]');
          for (const row of rows) {
            const rawKey = row.getAttribute('data-row-key') || '';
            const wsId = rawKey.slice('workspace:'.length);
            const meta = state.byWorkspaceId[wsId];
            const iconSlot = row.firstElementChild;
            if (meta && meta.isLinkedWorktree) {
              row.setAttribute('data-gwt-worktree', 'true');
              if (meta.branch) {
                row.setAttribute('data-gwt-branch', meta.branch);
              }
              if (iconSlot && !iconSlot.querySelector('[data-gwt-icon="true"]')) {
                iconSlot.appendChild(createWorktreeSvgElement());
              }
            } else {
              row.removeAttribute('data-gwt-worktree');
              row.removeAttribute('data-gwt-branch');
              const existing = iconSlot?.querySelector('[data-gwt-icon="true"]');
              if (existing) existing.remove();
            }
          }
        }

        let iconRaf = null;
        const scheduleIconSync = () => {
          if (typeof requestAnimationFrame !== 'function') {
            syncSidebarWorktreeIcons();
            return;
          }
          if (iconRaf !== null) return;
          iconRaf = requestAnimationFrame(() => {
            iconRaf = null;
            syncSidebarWorktreeIcons();
          });
        };

        const unsubStateIcons = subscribe(scheduleIconSync);
        let observer = null;
        if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined' && document.body) {
          observer = new MutationObserver(() => scheduleIconSync());
          observer.observe(document.body, { childList: true, subtree: true });
        }
        scheduleIconSync();

        return () => {
          if (typeof disposeTreeSlotSub === 'function') disposeTreeSlotSub();
          if (typeof unsubWs === 'function') unsubWs();
          unsubStateIcons();
          if (observer) observer.disconnect();
          if (iconRaf !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(iconRaf);
          }
          if (typeof document !== 'undefined') {
            for (const el of document.querySelectorAll('[data-gwt-icon="true"]')) {
              el.remove();
            }
            for (const el of document.querySelectorAll('[data-gwt-worktree]')) {
              el.removeAttribute('data-gwt-worktree');
              el.removeAttribute('data-gwt-branch');
            }
          }
          disposeMenu();
          disposeMenuIcon();
          disposeOverlay();
          disposeSidebarPanel();
          disposeMainPanel();
          disposeSessionHover();
          disposeStyles();
          disposeLocale();
        };
      },
    };
  },
});
