// =========================================================================
// Main 3-Column Discord Shell + Responsive Drawers (C-M11) + Keyed Views (C-H02/C-H03)
// =========================================================================

function buildWorkspaceFriendGroups(workspaceSnap, sessionListSnap, friendIds) {
  const byId = sessionListSnap?.byId || {};
  const allIds = Array.isArray(sessionListSnap?.ids) ? sessionListSnap.ids : Object.keys(byId);
  const archived = new Set(workspaceSnap?.archivedSessionIds || []);
  const sidechatHidden = readSidechatHiddenIds();
  const friendSet = new Set(Array.isArray(friendIds) ? friendIds : []);

  // Only explicitly added Discord friends appear in the friend list!
  const isVisibleFriend = (sid) => {
    if (!friendSet.has(sid)) return false;
    const sum = byId[sid];
    if (!sum) return false;
    if (archived.has(sid)) return false;
    if (sidechatHidden.has(sid)) return false;
    if (sum.origin === 'subagent') return false;
    return true;
  };

  const titleOf = (sum) =>
    sum?.blank
      ? '新会话'
      : sum?.displayTitle || sum?.projections?.values?.title || '未命名会话';

  const groups = [];
  const claimed = new Set();
  const wsItems = Array.isArray(workspaceSnap?.items) ? workspaceSnap.items : [];

  for (const ws of wsItems) {
    const sessions = [];
    const seenInWs = new Set();
    for (const sid of ws.sessionIds || []) {
      if (seenInWs.has(sid) || !isVisibleFriend(sid)) continue;
      seenInWs.add(sid);
      claimed.add(sid);
      const sum = byId[sid];
      sessions.push({
        sessionId: sid,
        summary: sum,
        title: titleOf(sum),
        workspaceId: ws.workspaceId,
        workspaceTitle: ws.title || ws.path || 'Workspace',
      });
    }
    if (sessions.length > 0) {
      groups.push({
        key: ws.workspaceId,
        workspaceId: ws.workspaceId,
        title: ws.title || ws.path || 'Workspace',
        path: ws.path || '',
        sessions,
      });
    }
  }

  const ungrouped = [];
  for (const sid of allIds) {
    if (claimed.has(sid) || !isVisibleFriend(sid)) continue;
    const sum = byId[sid];
    ungrouped.push({
      sessionId: sid,
      summary: sum,
      title: titleOf(sum),
      workspaceId: null,
      workspaceTitle: '其他会话',
    });
  }
  if (ungrouped.length > 0) {
    groups.push({
      key: '__ungrouped__',
      workspaceId: null,
      title: '其他会话',
      path: '',
      sessions: ungrouped,
    });
  }

  return { groups, byId, wsItems };
}

function DiscordFriendsSection({
  workspaceGroups,
  personas,
  activeView,
  currentGroup,
  store,
  onSelectDm,
  onEditPersona,
  onCreateFriend,
}) {
  const [search, setSearch] = useState('');
  const [collapsed, setCollapsed] = useState(() => new Set());
  const lower = search.trim().toLowerCase();

  const totalCount = useMemo(
    () => workspaceGroups.reduce((acc, wg) => acc + wg.sessions.length, 0),
    [workspaceGroups]
  );

  const toggleWs = (key) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleQuickAddToGroup = async (e, sid) => {
    e.stopPropagation();
    if (!currentGroup) return;
    const inGroup = currentGroup.memberIds.includes(sid);
    try {
      await store.modifyMembers(currentGroup.id, inGroup ? 'remove' : 'add', [sid]);
      const pName = personas[sid]?.name || sid.slice(0, 8);
      store.showToast(inGroup ? `已将 @${pName} 移出 #${currentGroup.name}` : `已将 @${pName} 拉入 #${currentGroup.name}`);
    } catch (err) {
      store.showToast(`操作失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return h(
    'div',
    { className: 'dsh-dc-friends-section' },
    h(
      'div',
      { className: 'dsh-dc-section-head' },
      h('span', null, `智能体好友 — ${totalCount}`),
      h(
        'button',
        {
          type: 'button',
          className: 'dsh-dc-icon-btn',
          style: { width: 22, height: 22 },
          title: '创建新的智能体好友（底层新建独立会话）',
          onClick: () => onCreateFriend(null),
        },
        h(PlusIcon, { size: 14 })
      )
    ),
    totalCount > 0 &&
      h(
        'div',
        { className: 'dsh-dc-search-wrap' },
        h('span', { className: 'dsh-dc-search-icon' }, h(SearchIcon, { size: 12 })),
        h('input', {
          type: 'text',
          className: 'dsh-dc-search',
          placeholder: '搜索好友…',
          value: search,
          onChange: (e) => setSearch(e.target.value),
        }),
        search &&
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-dc-search-clear',
              'aria-label': '清空搜索',
              onClick: () => setSearch(''),
            },
            '×'
          )
      ),
    h(
      'div',
      null,
      totalCount === 0
        ? h(
            'div',
            { className: 'dsh-dc-empty-friends' },
            h('div', null, '暂无好友。可在原生左侧会话右键「添加为 Discord 好友」，或点击上方 + 创建新好友。'),
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-dc-btn',
                style: { justifyContent: 'center', height: 28, fontSize: 12 },
                onClick: () => onCreateFriend(null),
              },
              h(PlusIcon, { size: 12 }),
              '创建好友'
            )
          )
        : workspaceGroups.map((wg) => {
            const visibleSessions = wg.sessions.filter((item) => {
              if (!lower) return true;
              const pName = (personas[item.sessionId]?.name || '').toLowerCase();
              return (
                pName.includes(lower) ||
                item.title.toLowerCase().includes(lower) ||
                wg.title.toLowerCase().includes(lower)
              );
            });
            if (lower && visibleSessions.length === 0) return null;
            const isOpen = lower ? true : !collapsed.has(wg.key);

            return h(
              'div',
              { key: wg.key, className: 'dsh-dc-ws-group' },
              h(
                'div',
                {
                  className: 'dsh-dc-ws-head',
                  title: wg.path || wg.title,
                  onClick: () => toggleWs(wg.key),
                },
                h(
                  'div',
                  { className: 'dsh-dc-ws-head-left' },
                  h(ChevronIcon, { open: isOpen }),
                  h('span', { className: 'dsh-dc-ws-name' }, wg.title),
                  h('span', { style: { opacity: 0.65 } }, `(${visibleSessions.length})`)
                ),
                wg.workspaceId &&
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-dc-icon-btn',
                      style: { width: 22, height: 22 },
                      title: `在「${wg.title}」创建新好友`,
                      onClick: (e) => {
                        e.stopPropagation();
                        onCreateFriend(wg.workspaceId);
                      },
                    },
                    h(PlusIcon, { size: 12 })
                  )
              ),
          isOpen &&
            visibleSessions.map((item) => {
              const sid = item.sessionId;
              const persona = personas[sid];
              const isSelectedDm = activeView.kind === 'dm' && activeView.id === sid;
              const inCurrentGroup = currentGroup ? currentGroup.memberIds.includes(sid) : false;
              const status = item.summary?.running
                ? 'running'
                : item.summary?.agentAvailable
                  ? 'online'
                  : 'idle';

              return h(
                'div',
                {
                  key: sid,
                  className: 'dsh-dc-friend-row',
                  'data-active': isSelectedDm ? 'true' : 'false',
                  title: `${persona?.name || sid.slice(0, 8)} · ${item.title}`,
                  onClick: () => onSelectDm(sid),
                },
                h(PersonaAvatar, { persona, size: 32, status }),
                h(
                  'div',
                  { className: 'dsh-dc-row-text' },
                  h(
                    'div',
                    { className: 'dsh-dc-row-title', style: { display: 'flex', alignItems: 'center', gap: 5 } },
                    h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' } }, persona?.name || sid.slice(0, 8)),
                    inCurrentGroup &&
                      h('span', { className: 'dsh-dc-in-group-tag' }, '群内')
                  ),
                  h('div', { className: 'dsh-dc-row-sub' }, item.title)
                ),
                h(
                  'div',
                  { className: 'dsh-dc-friend-actions' },
                  currentGroup &&
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-dc-icon-btn',
                        style: { width: 24, height: 24, fontSize: 12, fontWeight: 700 },
                        title: inCurrentGroup ? `移出 #${currentGroup.name}` : `拉入 #${currentGroup.name}`,
                        onClick: (e) => void handleQuickAddToGroup(e, sid),
                      },
                      inCurrentGroup ? '−' : '+'
                    ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-dc-icon-btn',
                      style: { width: 24, height: 24 },
                      title: '修改昵称和头像',
                      onClick: (e) => {
                        e.stopPropagation();
                        onEditPersona(sid);
                      },
                    },
                    h(EditIcon, { size: 12 })
                  )
                )
              );
            })
        );
      })
    )
  );
}

function DiscordModeOverlay(props) {
  const { ctx, store, SessionProvider, renderSlot, useWorkspaces, useSessions } = props;
  const dc = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const workspaceSnap = useWorkspaces ? useWorkspaces((s) => s) : null;
  const sessionListSnap = useSessions ? useSessions((s) => s) : null;

  const [modal, setModal] = useState(null);
  const [narrow, setNarrow] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 780 : false
  );
  const [drawerSide, setDrawerSide] = useState(null); // null | 'left' | 'right'
  const colsRef = useRef(null);

  // C-M11: Track viewport width so narrow viewports collapse sidebars into drawers, keeping center 100% usable
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => {
      const isNarrow = window.innerWidth <= 780;
      setNarrow(isNarrow);
      if (!isNarrow) setDrawerSide(null);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // C-L01: Mark underlying columns inert while a modal dialog is open
  useEffect(() => {
    const el = colsRef.current;
    if (!el) return;
    if (modal) {
      el.setAttribute('inert', '');
      el.setAttribute('aria-hidden', 'true');
    } else {
      el.removeAttribute('inert');
      el.removeAttribute('aria-hidden');
    }
  }, [modal]);

  const { groups: workspaceGroups, byId: sessionMap, wsItems } = useMemo(
    () => buildWorkspaceFriendGroups(workspaceSnap, sessionListSnap, dc.friends),
    [workspaceSnap, sessionListSnap, dc.friends]
  );

  // When not in Discord mode, render ONLY the lightweight toast (if triggered from native right-click menu)
  if (!dc.active) {
    return dc.toast ? h('div', { className: 'dsh-dc-toast', role: 'status' }, dc.toast) : null;
  }

  const friendSet = new Set(dc.friends || []);

  const groupList = Object.values(dc.groups || {}).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const activeGroup = dc.view.kind === 'group' ? dc.groups[dc.view.id] || null : null;
  const activeDmId = dc.view.kind === 'dm' ? dc.view.id : null;

  const findWorkspaceTitleFor = (sid) => {
    for (const wg of workspaceGroups) {
      if (wg.sessions.some((s) => s.sessionId === sid)) return wg.title;
    }
    return '';
  };

  const handleExitDiscord = () => {
    store.setActive(false);
    try {
      ctx.layout?.selectPanel?.('conversation');
    } catch {}
  };

  const handleOpenInNative = (sid) => {
    store.setActive(false);
    try {
      ctx.uiWorkspace?.openSession?.(sid);
      ctx.layout?.selectPanel?.('conversation');
    } catch {}
  };

  const handleSelectGroup = (gid) => {
    store.openGroup(gid);
    if (narrow) setDrawerSide(null);
  };

  const handleSelectDm = (sid) => {
    store.openDm(sid);
    if (narrow) setDrawerSide(null);
  };

  const narrowHeaderControls = narrow
    ? h(
        'button',
        {
          type: 'button',
          className: 'dsh-dc-btn',
          style: { padding: '0 8px' },
          onClick: () => setDrawerSide((cur) => (cur === 'left' ? null : 'left')),
        },
        '频道与好友'
      )
    : null;

  return h(
    'div',
    { className: 'dsh-dc-root', 'data-dsh-discord-mode': 'true' },
    h(
      'div',
      { ref: colsRef, className: 'dsh-dc-shell-cols' },
      narrow &&
        drawerSide &&
        h('div', {
          className: 'dsh-dc-drawer-backdrop',
          onClick: () => setDrawerSide(null),
        }),

      // 1. Authentic Discord Left Sidebar: Server Header + Channels + Workspace Friends + Bottom User Bar
      h(
        'aside',
        {
          className: 'dsh-dc-left',
          'data-hidden': narrow && drawerSide !== 'left' ? 'true' : 'false',
          'data-drawer': narrow ? 'true' : 'false',
        },
        h(
          'div',
          { className: 'dsh-dc-brand' },
          h(
            'div',
            { className: 'dsh-dc-brand-left' },
            h('span', { className: 'dsh-dc-brand-badge' }, h(DiscordNavIcon, { size: 14 })),
            h('span', { className: 'dsh-dc-brand-title' }, 'DSH Discord')
          ),
          h(
            'div',
            { className: 'dsh-dc-brand-actions' },
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-dc-icon-btn',
                title: '创建新的智能体好友',
                onClick: () => setModal({ type: 'create-friend', workspaceId: null }),
              },
              h(UserPlusIcon, { size: 16 })
            ),
            narrow &&
              h(
                'button',
                { type: 'button', className: 'dsh-dc-icon-btn', 'aria-label': '关闭侧栏', onClick: () => setDrawerSide(null) },
                '×'
              )
          )
        ),
        h(
          'div',
          { className: 'dsh-dc-left-scroll' },
          h(
            'div',
            { className: 'dsh-dc-section-head' },
            h('span', null, `群聊频道 — ${groupList.length}`),
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-dc-icon-btn',
                style: { width: 22, height: 22 },
                title: '新建群聊',
                onClick: () => setModal({ type: 'create-group' }),
              },
              h(PlusIcon, { size: 14 })
            )
          ),
          groupList.length === 0
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-dc-channel-row',
                  onClick: () => setModal({ type: 'create-group' }),
                },
                h('span', { className: 'dsh-dc-channel-hash' }, h(PlusIcon, { size: 15 })),
                h('span', { className: 'dsh-dc-channel-name' }, '创建第一个群聊')
              )
            : groupList.map((g) => {
                const isSelected = activeGroup?.id === g.id;
                const typingCount = (dc.activity?.[g.id] || []).length;
                const hasUnread = (g.unreadCount || 0) > 0;
                return h(
                  'div',
                  {
                    key: g.id,
                    role: 'button',
                    tabIndex: 0,
                    className: 'dsh-dc-channel-row',
                    'data-active': isSelected ? 'true' : 'false',
                    'data-unread': hasUnread ? 'true' : 'false',
                    onClick: () => handleSelectGroup(g.id),
                    onKeyDown: (e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleSelectGroup(g.id);
                      }
                    },
                  },
                  h('span', { className: 'dsh-dc-channel-hash' }, h(HashIcon, { size: 17 })),
                  h('span', { className: 'dsh-dc-channel-name' }, g.name),
                  typingCount > 0 && h('span', { className: 'dsh-dc-typing-dot-mini', title: `${typingCount} 位智能体正在输入…` }),
                  hasUnread && h('span', { className: 'dsh-dc-unread' }, g.unreadCount > 99 ? '99+' : g.unreadCount),
                  h(
                    'span',
                    {
                      className: 'dsh-dc-channel-hover-act',
                      title: '邀请/管理群成员',
                      onClick: (e) => {
                        e.stopPropagation();
                        setModal({ type: 'group-settings', groupId: g.id, tab: 'members' });
                      },
                    },
                    h(UserPlusIcon, { size: 14 })
                  )
                );
              }),
          h('div', { className: 'dsh-dc-friends-divider' }),
          h(DiscordFriendsSection, {
            workspaceGroups,
            personas: dc.personas,
            activeView: dc.view,
            currentGroup: activeGroup,
            store,
            onSelectDm: handleSelectDm,
            onEditPersona: (sid) => setModal({ type: 'edit-persona', sessionId: sid }),
            onCreateFriend: (wsId) => setModal({ type: 'create-friend', workspaceId: wsId || null }),
          })
        ),
        // Classic Discord Bottom-Left User Bar
        h(
          'div',
          { className: 'dsh-dc-userbar' },
          h(
            'div',
            { className: 'dsh-dc-userbar-me' },
            h(PersonaAvatar, { size: 32, status: 'online', isHuman: true }),
            h(
              'div',
              null,
              h('div', { className: 'dsh-dc-userbar-name' }, 'You'),
              h('div', { className: 'dsh-dc-userbar-status' }, '在线')
            )
          ),
          h(
            'div',
            { className: 'dsh-dc-userbar-actions' },
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-dc-icon-btn',
                title: 'Discord 模式设置',
                onClick: () => setModal({ type: 'prefs' }),
              },
              h(GearIcon, { size: 16 })
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-dc-exit-btn',
                title: '退出 Discord 模式，返回原生 DSH 界面',
                onClick: handleExitDiscord,
              },
              h(ExitIcon, { size: 12 }),
              '返回 DSH'
            )
          )
        )
      ),

      // 2. Main Column: Keyed Group Chat (C-H03), Keyed Native 1v1 DM (C-H02), or Home
      activeGroup
        ? h(DiscordGroupChatView, {
            key: activeGroup.id,
            group: activeGroup,
            groupDraft: dc.groupDrafts?.[activeGroup.id],
            personas: dc.personas,
            sessionMap,
            activeMemberIds: dc.activity?.[activeGroup.id] || [],
            store,
            headerLeading: narrowHeaderControls,
            onOpenDm: handleSelectDm,
            onOpenSettings: (gid) => setModal({ type: 'group-settings', groupId: gid, tab: 'settings' }),
            onOpenMembers: (gid) => setModal({ type: 'group-settings', groupId: gid, tab: 'members' }),
          })
        : activeDmId
          ? h(DiscordDmView, {
              key: activeDmId,
              ctx,
              sessionId: activeDmId,
              persona: dc.personas[activeDmId],
              summary: sessionMap[activeDmId],
              workspaceTitle: findWorkspaceTitleFor(activeDmId),
              SessionProvider,
              renderSlot,
              headerLeading: narrowHeaderControls,
              onEditPersona: (sid) => setModal({ type: 'edit-persona', sessionId: sid }),
              onAddToGroup: (sid) => setModal({ type: 'add-to-group', sessionId: sid }),
              onOpenInNative: handleOpenInNative,
            })
          : h(
              'div',
              { className: 'dsh-dc-center' },
              narrow &&
                h(
                  'div',
                  { className: 'dsh-dc-chat-header' },
                  h('div', { className: 'dsh-dc-chat-header-left' }, narrowHeaderControls),
                  h(
                    'button',
                    { type: 'button', className: 'dsh-dc-exit-btn', onClick: handleExitDiscord },
                    h(ExitIcon, { size: 12 }),
                    '返回 DSH'
                  )
                ),
              h(
                'div',
                { className: 'dsh-dc-home' },
                h(
                  'div',
                  { className: 'dsh-dc-home-card' },
                  h('div', { className: 'dsh-dc-channel-intro-circle' }, h(DiscordNavIcon, { size: 34 })),
                  h('div', { style: { fontSize: 22, fontWeight: 800, color: 'var(--dc-text-strong)' } }, 'DSH Discord'),
                  h(
                    'div',
                    { style: { fontSize: 13.5, color: 'var(--dc-text-muted)', lineHeight: 1.55 } },
                    '选择左侧频道或好友开始对话，或直接创建新的智能体好友与多智能体群聊。'
                  ),
                  h(
                    'div',
                    { style: { display: 'flex', gap: 10, marginTop: 6, flexWrap: 'wrap', justifyContent: 'center' } },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-dc-btn dsh-dc-btn-primary',
                        style: { height: 34, padding: '0 16px' },
                        onClick: () => setModal({ type: 'create-friend', workspaceId: null }),
                      },
                      h(UserPlusIcon, { size: 14 }),
                      '创建好友'
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-dc-btn',
                        style: { height: 34, padding: '0 16px' },
                        onClick: () => setModal({ type: 'create-group' }),
                      },
                      h(PlusIcon, { size: 14 }),
                      '创建多智能体群聊'
                    )
                  )
                )
              )
            )
    ),

    // Modals (outside inert cols wrapper)
    modal?.type === 'create-friend' &&
      h(CreateFriendModal, {
        ctx,
        workspaces: wsItems,
        initialWorkspaceId: modal.workspaceId,
        store,
        onCreated: (newSid) => handleSelectDm(newSid),
        onClose: () => setModal(null),
      }),
    modal?.type === 'create-group' &&
      h(CreateGroupModal, {
        workspaceGroups,
        personas: dc.personas,
        store,
        onClose: () => setModal(null),
      }),
    modal?.type === 'group-settings' &&
      dc.groups[modal.groupId] &&
      h(GroupSettingsModal, {
        key: modal.groupId,
        group: dc.groups[modal.groupId],
        initialTab: modal.tab || 'settings',
        workspaceGroups,
        personas: dc.personas,
        store,
        onClose: () => setModal(null),
      }),
    modal?.type === 'edit-persona' &&
      h(EditPersonaModal, {
        key: modal.sessionId,
        sessionId: modal.sessionId,
        persona: dc.personas[modal.sessionId],
        store,
        onClose: () => setModal(null),
      }),
    modal?.type === 'add-to-group' &&
      h(AddFriendToGroupModal, {
        key: modal.sessionId,
        sessionId: modal.sessionId,
        persona: dc.personas[modal.sessionId],
        groups: dc.groups,
        store,
        onClose: () => setModal(null),
      }),
    modal?.type === 'prefs' &&
      h(DiscordPrefsModal, {
        preferences: dc.preferences,
        store,
        onClose: () => setModal(null),
      }),

    // Toast
    dc.toast && h('div', { className: 'dsh-dc-toast', role: 'status' }, dc.toast)
  );
}

function DiscordMainPanelBridge({ store }) {
  useEffect(() => {
    store.setActive(true);
    return () => {
      store.setActive(false);
    };
  }, [store]);
  return null;
}

/**
 * Native session list right-click menu item: "添加为 Discord 好友" / "移出 Discord 好友"
 */
function SessionDiscordFriendMenuItem(props) {
  const { sessionId, displayTitle, useMenuOpenState, useSessions, store } = props;
  const dc = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const summary = useSessions ? useSessions((s) => s?.byId?.[sessionId]) : null;

  if (!sessionId) return null;
  if (summary?.origin === 'subagent') return null;
  if (readSidechatHiddenIds().has(sessionId)) return null;

  let openState = null;
  try {
    openState = typeof useMenuOpenState === 'function' ? useMenuOpenState() : null;
  } catch {
    openState = null;
  }

  const isFriend = Array.isArray(dc.friends) && dc.friends.includes(sessionId);
  const persona = dc.personas?.[sessionId];

  const handleClick = (e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    try {
      if (openState && typeof openState[1] === 'function') openState[1](false);
    } catch {}

    const label = displayTitle || summary?.displayTitle || '该会话';
    if (isFriend) {
      void store
        .removeFriend(sessionId)
        .then(() => {
          store.showToast(`已将「${label}」移出 Discord 好友`);
        })
        .catch((err) => {
          store.showToast(`移出好友失败：${err instanceof Error ? err.message : String(err)}`);
        });
    } else {
      void store
        .addFriend(sessionId)
        .then((res) => {
          const pName = res?.persona?.name || persona?.name || '';
          store.showToast(`已将「${label}」添加为 Discord 好友${pName ? ` (@${pName})` : ''}`);
        })
        .catch((err) => {
          store.showToast(`添加好友失败：${err instanceof Error ? err.message : String(err)}`);
        });
    }
  };

  return h(
    'button',
    {
      type: 'button',
      role: 'menuitem',
      className: 'dsh-dc-ctx-menu-item',
      'data-dsh-discord-friend-menu': sessionId,
      onClick: handleClick,
    },
    h('span', { className: 'dsh-dc-ctx-menu-icon' }, h(DiscordNavIcon, { size: 15 })),
    h(
      'span',
      null,
      isFriend
        ? `移出 Discord 好友${persona?.name ? ` (@${persona.name})` : ''}`
        : '添加为 Discord 好友'
    )
  );
}

// =========================================================================
// Cordis Client Plugin Export
// =========================================================================

return {
  inject: ['sessions', 'workspaces', 'slots', 'layout', 'locale', 'uiWorkspace'],

  apply(ctx) {
    console.log('[dsh-discord] client v1.0.2 active');
    const store = createDiscordClientStore();

    const disposeLocale = ctx.locale.register(PLUGIN_ID, {
      en: { 'panel.label': 'Discord' },
      zh: { 'panel.label': 'Discord' },
    });

    ctx.effect(() => installStyles(), 'dsh-discord: styles');
    ctx.effect(() => {
      store.start();
      return () => store.dispose();
    }, 'dsh-discord: store');

    // Dual-end DM filter: hides background Discord group sync turns in 1v1 DM & native chat
    const disposeTurnFilter = registerDiscordTurnFilter(ctx, store);

    // Embedded native conversation slot for Discord 1v1 DMs
    const disposeDmSlot = ctx.slots.inject('discord.dm.conversation', () =>
      ctx.slots.register({ name: 'discord.dm.conversation' }, DiscordDmConversationContent)
    );

    // Native session list right-click context menu: "添加为 Discord 好友" / "移出 Discord 好友"
    let disposeSessionMenu = () => {};
    try {
      disposeSessionMenu = ctx.slots.inject('sidebar.workspaces.session.menu.item', () =>
        ctx.slots.register(
          {
            name: 'sidebar.workspaces.session.menu.item',
            id: 'dsh-discord-friend-toggle',
            order: 520,
            locale: PLUGIN_ID,
          },
          (ownerProps) => h(SessionDiscordFriendMenuItem, { ...ownerProps, store })
        )
      );
    } catch (err) {
      console.warn('[dsh-discord] session menu slot unavailable:', err);
    }

    // Left sidebar panel icon button to enter Discord mode
    const disposeSidebarBtn = ctx.slots.inject('sidebar.panellist', () =>
      ctx.slots.register(
        {
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 8,
          label: () => ctx.locale.bind(PLUGIN_ID)('panel.label'),
          locale: PLUGIN_ID,
        },
        (p) => h(DiscordNavIcon, { size: p?.size ?? 17 })
      )
    );

    // Main panel bridge: selecting the Discord sidebar icon activates full-screen overlay
    const disposeMainBridge = ctx.slots.inject('main', () =>
      ctx.slots.register(
        { name: 'main', key: PANEL_ID, locale: PLUGIN_ID },
        () => h(DiscordMainPanelBridge, { store })
      )
    );

    // Full-screen Discord mode overlay (returns null when inactive; zero DOM impact in native mode)
    const disposeOverlay = ctx.slots.inject('shell.overlay', () =>
      ctx.slots.register(
        {
          name: 'shell.overlay',
          id: 'dsh-discord-overlay',
          order: 65,
          children: { 'discord.dm.conversation': { kind: 'single', scope: 'session' } },
        },
        (slotProps) => h(DiscordModeOverlay, { ...slotProps, ctx, store })
      )
    );

    return () => {
      disposeOverlay();
      disposeMainBridge();
      disposeSidebarBtn();
      disposeSessionMenu();
      disposeDmSlot();
      disposeTurnFilter();
      disposeLocale();
    };
  },
};
