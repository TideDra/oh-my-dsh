// =========================================================================
// Modals: Focus Trap (C-L01), Delta-Based Member Sync (C-M10), Error Handling (C-L02)
// =========================================================================

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function ModalShell({ title, onClose, footer, children }) {
  const dialogRef = useRef(null);

  // Live session updates replace onClose. Only move focus when the dialog opens or closes.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const prevFocus = document.activeElement;
    const initial = dialog.querySelector('[data-initial-focus]') || dialog.querySelector(FOCUSABLE_SELECTOR) || dialog;
    initial.focus();

    return () => {
      // The overlay removes inert from the opener's column in its own effect.
      queueMicrotask(() => {
        if (document.activeElement === document.body && prevFocus?.isConnected) prevFocus.focus();
      });
    };
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    const onKey = (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'Tab' && dialog) {
        const focusables = Array.from(dialog.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
          (el) => el.offsetParent !== null || el === document.activeElement
        );
        if (focusables.length === 0) {
          e.preventDefault();
          dialog.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (!dialog.contains(document.activeElement)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        } else if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  return h(
    'div',
    {
      className: 'dsh-dc-modal-backdrop',
      onMouseDown: (e) => {
        if (e.target === e.currentTarget) onClose();
      },
    },
    h(
      'div',
      {
        ref: dialogRef,
        className: 'dsh-dc-modal',
        role: 'dialog',
        'aria-modal': 'true',
        tabIndex: -1,
      },
      h(
        'div',
        { className: 'dsh-dc-modal-head' },
        h('span', null, title),
        h('button', { type: 'button', className: 'dsh-dc-icon-btn', 'aria-label': '关闭', onClick: onClose }, '×')
      ),
      h('div', { className: 'dsh-dc-modal-body' }, children),
      footer && h('div', { className: 'dsh-dc-modal-foot' }, footer)
    )
  );
}

function WorkspaceMemberPicker({ workspaceGroups, personas, selectedIds, onToggle }) {
  const [q, setQ] = useState('');
  const lower = q.trim().toLowerCase();

  return h(
    'div',
    { className: 'dsh-dc-field' },
    h('input', {
      type: 'text',
      className: 'dsh-dc-search',
      placeholder: '搜索智能体名字、会话标题或工作区…',
      value: q,
      onChange: (e) => setQ(e.target.value),
    }),
    h(
      'div',
      { className: 'dsh-dc-member-picker' },
      workspaceGroups.map((wg) => {
        const filtered = wg.sessions.filter((item) => {
          if (!lower) return true;
          const pName = (personas[item.sessionId]?.name || '').toLowerCase();
          return (
            pName.includes(lower) ||
            item.title.toLowerCase().includes(lower) ||
            wg.title.toLowerCase().includes(lower)
          );
        });
        if (filtered.length === 0) return null;
        return h(
          'div',
          { key: wg.key, style: { marginBottom: 8 } },
          h(
            'div',
            { style: { fontSize: 11, fontWeight: 700, opacity: 0.65, padding: '3px 6px' } },
            `${wg.title} (${filtered.length})`
          ),
          filtered.map((item) => {
            const p = personas[item.sessionId];
            const checked = selectedIds.has(item.sessionId);
            return h(
              'label',
              { key: item.sessionId, className: 'dsh-dc-pick-row' },
              h('input', {
                type: 'checkbox',
                checked,
                onChange: () => onToggle(item.sessionId),
              }),
              h(PersonaAvatar, { persona: p, size: 24 }),
              h(
                'div',
                { className: 'dsh-dc-row-text' },
                h('div', { className: 'dsh-dc-row-title' }, p?.name || item.sessionId.slice(0, 8)),
                h('div', { className: 'dsh-dc-row-sub' }, item.title)
              )
            );
          })
        );
      })
    )
  );
}

function CreateGroupModal({ workspaceGroups, personas, store, onClose }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [wakeMode, setWakeMode] = useState('hybrid');
  const [selected, setSelected] = useState(() => new Set());
  const [saving, setSaving] = useState(false);

  const toggle = (sid) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(sid)) next.delete(sid);
      else next.add(sid);
      return next;
    });
  };

  const handleSubmit = async () => {
    if (!name.trim() || saving) return;
    setSaving(true);
    try {
      await store.createGroup({
        name: name.trim(),
        description: description.trim(),
        wakeMode,
        memberIds: [...selected],
      });
      store.showToast(`已创建群聊 #${name.trim()}`);
      onClose();
    } catch (err) {
      store.showToast(`创建失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  return h(
    ModalShell,
    {
      title: '创建多智能体群聊',
      onClose,
      footer: [
        h('button', { key: 'cancel', type: 'button', className: 'dsh-dc-btn', onClick: onClose }, '取消'),
        h(
          'button',
          {
            key: 'create',
            type: 'button',
            className: 'dsh-dc-btn dsh-dc-btn-primary',
            disabled: !name.trim() || saving,
            onClick: () => void handleSubmit(),
          },
          saving ? '创建中…' : `创建群聊 (${selected.size} 人)`
        ),
      ],
    },
    h(
      'div',
      { className: 'dsh-dc-field' },
      h('label', { className: 'dsh-dc-label' }, '群聊名称'),
      h('input', {
        type: 'text',
        className: 'dsh-dc-input',
        placeholder: '例如：backend-arch、实验讨论组',
        value: name,
        'data-initial-focus': '',
        onChange: (e) => setName(e.target.value),
      })
    ),
    h(
      'div',
      { className: 'dsh-dc-field' },
      h('label', { className: 'dsh-dc-label' }, '群聊说明（可选）'),
      h('input', {
        type: 'text',
        className: 'dsh-dc-input',
        placeholder: '描述本群协作目标，智能体也能看到',
        value: description,
        onChange: (e) => setDescription(e.target.value),
      })
    ),
    h(
      'div',
      { className: 'dsh-dc-field' },
      h('label', { className: 'dsh-dc-label' }, '智能体唤醒策略'),
      h(
        'select',
        { className: 'dsh-dc-select', value: wakeMode, onChange: (e) => setWakeMode(e.target.value) },
        h('option', { value: 'hybrid' }, '混合模式（推荐）：@必唤醒；用户发言唤醒全员判断；Agent无@消息静默同步'),
        h('option', { value: 'all' }, '全员实时唤醒：任何新消息都唤醒其他成员自主判断回复或静默'),
        h('option', { value: 'mention_only' }, '仅 @ 唤醒：只有被 @ 或 @all 时才唤醒')
      )
    ),
    h(
      'div',
      { className: 'dsh-dc-field' },
      h('label', { className: 'dsh-dc-label' }, `拉入初始成员（已选 ${selected.size} 位）`),
      h(WorkspaceMemberPicker, {
        workspaceGroups,
        personas,
        selectedIds: selected,
        onToggle: toggle,
      })
    )
  );
}

/**
 * C-M10 & C-L02: Tracks explicit user deltas (addedIds / removedIds + dirty fields)
 * against live `group` props so concurrent SSE updates from other clients are NEVER overwritten!
 */
function GroupSettingsModal({ group, initialTab = 'settings', workspaceGroups, personas, store, onClose }) {
  const [tab, setTab] = useState(initialTab);
  const [draftFields, setDraftFields] = useState({});
  const [addedIds, setAddedIds] = useState(() => new Set());
  const [removedIds, setRemovedIds] = useState(() => new Set());
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Reset local deltas if group.id changes
  useEffect(() => {
    setDraftFields({});
    setAddedIds(new Set());
    setRemovedIds(new Set());
  }, [group?.id]);

  const name = draftFields.name !== undefined ? draftFields.name : group?.name || '';
  const description = draftFields.description !== undefined ? draftFields.description : group?.description || '';
  const wakeMode = draftFields.wakeMode !== undefined ? draftFields.wakeMode : group?.settings?.wakeMode || 'hybrid';
  const maxAutoChain =
    draftFields.maxAutoChain !== undefined ? draftFields.maxAutoChain : group?.settings?.maxAutoChain ?? 8;

  const liveMemberSet = useMemo(() => new Set(group?.memberIds || []), [group?.memberIds]);
  const effectiveSelected = useMemo(() => {
    const set = new Set(liveMemberSet);
    for (const id of addedIds) set.add(id);
    for (const id of removedIds) set.delete(id);
    return set;
  }, [liveMemberSet, addedIds, removedIds]);

  const toggle = (sid) => {
    const currentlyChecked = effectiveSelected.has(sid);
    if (currentlyChecked) {
      setAddedIds((prev) => {
        const next = new Set(prev);
        next.delete(sid);
        return next;
      });
      if (liveMemberSet.has(sid)) {
        setRemovedIds((prev) => new Set(prev).add(sid));
      }
    } else {
      setRemovedIds((prev) => {
        const next = new Set(prev);
        next.delete(sid);
        return next;
      });
      if (!liveMemberSet.has(sid)) {
        setAddedIds((prev) => new Set(prev).add(sid));
      }
    }
  };

  const handleSave = async () => {
    if (!group || saving || deleting) return;
    setSaving(true);
    try {
      if (tab === 'settings') {
        const patch = {};
        if (draftFields.name !== undefined) patch.name = draftFields.name.trim() || group.name;
        if (draftFields.description !== undefined) patch.description = draftFields.description.trim();
        if (draftFields.wakeMode !== undefined) patch.wakeMode = draftFields.wakeMode;
        if (draftFields.maxAutoChain !== undefined) patch.maxAutoChain = Number(draftFields.maxAutoChain) || 8;
        if (Object.keys(patch).length > 0) {
          await store.updateGroup(group.id, patch);
        }
        store.showToast('群聊设置已保存');
      } else {
        const toAdd = [...addedIds].filter((id) => !liveMemberSet.has(id));
        const toRemove = [...removedIds].filter((id) => liveMemberSet.has(id));
        if (toAdd.length > 0) await store.modifyMembers(group.id, 'add', toAdd);
        if (toRemove.length > 0) await store.modifyMembers(group.id, 'remove', toRemove);
        store.showToast('群成员已更新');
      }
      onClose();
    } catch (err) {
      store.showToast(`保存失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  // C-L02: Catch rejection & manage busy state on delete
  const handleDelete = async () => {
    if (!group || deleting || saving) return;
    if (!window.confirm(`确定要解散群聊「#${group.name}」吗？聊天记录将被删除（不会影响任何智能体私聊会话）。`)) {
      return;
    }
    setDeleting(true);
    try {
      await store.deleteGroup(group.id);
      store.showToast(`已解散群聊 #${group.name}`);
      onClose();
    } catch (err) {
      store.showToast(`解散失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setDeleting(false);
    }
  };

  return h(
    ModalShell,
    {
      title: `管理群聊 #${group.name}`,
      onClose,
      footer: [
        h(
          'button',
          {
            key: 'del',
            type: 'button',
            className: 'dsh-dc-btn dsh-dc-btn-danger',
            style: { marginRight: 'auto' },
            disabled: deleting || saving,
            onClick: () => void handleDelete(),
          },
          deleting ? '解散中…' : '解散群聊'
        ),
        h('button', { key: 'cancel', type: 'button', className: 'dsh-dc-btn', onClick: onClose }, '取消'),
        h(
          'button',
          {
            key: 'save',
            type: 'button',
            className: 'dsh-dc-btn dsh-dc-btn-primary',
            disabled: saving || deleting,
            onClick: () => void handleSave(),
          },
          saving ? '保存中…' : '保存更改'
        ),
      ],
    },
    h(
      'div',
      { style: { display: 'flex', gap: 6 } },
      h(
        'button',
        {
          type: 'button',
          className: `dsh-dc-btn ${tab === 'members' ? 'dsh-dc-btn-primary' : ''}`,
          onClick: () => setTab('members'),
        },
        `群成员 (${effectiveSelected.size})`
      ),
      h(
        'button',
        {
          type: 'button',
          className: `dsh-dc-btn ${tab === 'settings' ? 'dsh-dc-btn-primary' : ''}`,
          onClick: () => setTab('settings'),
        },
        '群聊设置'
      )
    ),
    tab === 'members'
      ? h(WorkspaceMemberPicker, { workspaceGroups, personas, selectedIds: effectiveSelected, onToggle: toggle })
      : h(
          Fragment,
          null,
          h(
            'div',
            { className: 'dsh-dc-field' },
            h('label', { className: 'dsh-dc-label' }, '群聊名称'),
            h('input', {
              type: 'text',
              className: 'dsh-dc-input',
              value: name,
              onChange: (e) => setDraftFields((cur) => ({ ...cur, name: e.target.value })),
            })
          ),
          h(
            'div',
            { className: 'dsh-dc-field' },
            h('label', { className: 'dsh-dc-label' }, '群聊说明'),
            h('input', {
              type: 'text',
              className: 'dsh-dc-input',
              value: description,
              onChange: (e) => setDraftFields((cur) => ({ ...cur, description: e.target.value })),
            })
          ),
          h(
            'div',
            { className: 'dsh-dc-field' },
            h('label', { className: 'dsh-dc-label' }, '唤醒策略'),
            h(
              'select',
              {
                className: 'dsh-dc-select',
                value: wakeMode,
                onChange: (e) => setDraftFields((cur) => ({ ...cur, wakeMode: e.target.value })),
              },
              h('option', { value: 'hybrid' }, '混合模式（推荐）'),
              h('option', { value: 'all' }, '全员实时唤醒'),
              h('option', { value: 'mention_only' }, '仅 @ 唤醒')
            )
          ),
          h(
            'div',
            { className: 'dsh-dc-field' },
            h('label', { className: 'dsh-dc-label' }, '智能体连续自动发言上限（防死循环，用户发言后重置）'),
            h('input', {
              type: 'number',
              min: 1,
              max: 50,
              className: 'dsh-dc-input',
              value: maxAutoChain,
              onChange: (e) => setDraftFields((cur) => ({ ...cur, maxAutoChain: e.target.value })),
            })
          )
        )
  );
}

function CreateFriendModal({ ctx, workspaces, initialWorkspaceId, store, onCreated, onClose }) {
  const wsList = Array.isArray(workspaces) ? workspaces : [];
  const [workspaceId, setWorkspaceId] = useState(
    initialWorkspaceId || wsList[0]?.workspaceId || ''
  );
  const [name, setName] = useState('');
  const [bio, setBio] = useState('');
  const [avatarColor, setAvatarColor] = useState(
    () => CLIENT_AVATAR_COLORS[Math.floor(Math.random() * CLIENT_AVATAR_COLORS.length)]
  );
  const [avatarStyle, setAvatarStyle] = useState(
    () => CLIENT_AVATAR_STYLES[Math.floor(Math.random() * CLIENT_AVATAR_STYLES.length)]
  );
  const [creating, setCreating] = useState(false);

  const preview = { name: name.trim() || 'New', avatarColor, avatarStyle };

  const handleCreate = async () => {
    if (creating) return;
    setCreating(true);
    try {
      let newSessionId;
      if (typeof ctx.sessions?.create === 'function') {
        const req = workspaceId ? { workspaceId } : {};
        newSessionId = await ctx.sessions.create(req);
      } else if (workspaceId && typeof ctx.uiWorkspace?.connectWorkspace === 'function') {
        newSessionId = await ctx.uiWorkspace.connectWorkspace(workspaceId);
      } else {
        throw new Error('当前环境不支持创建新会话');
      }
      if (!newSessionId) throw new Error('未能获取新建会话 ID');

      const res = await store.addFriend(newSessionId, {
        ...(name.trim() ? { name: name.trim() } : {}),
        avatarColor,
        avatarStyle,
        ...(bio.trim() ? { bio: bio.trim() } : {}),
      });
      const assignedName = res?.persona?.name || name.trim() || newSessionId.slice(0, 8);
      store.showToast(`已创建 Discord 好友 @${assignedName}`);
      onCreated?.(newSessionId);
      onClose();
    } catch (err) {
      store.showToast(`创建好友失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setCreating(false);
    }
  };

  return h(
    ModalShell,
    {
      title: '创建新的智能体好友',
      onClose,
      footer: [
        h('button', { key: 'cancel', type: 'button', className: 'dsh-dc-btn', onClick: onClose }, '取消'),
        h(
          'button',
          {
            key: 'create',
            type: 'button',
            className: 'dsh-dc-btn dsh-dc-btn-primary',
            disabled: creating,
            onClick: () => void handleCreate(),
          },
          creating ? '创建中…' : '创建好友并开始私聊'
        ),
      ],
    },
    h(
      'div',
      { style: { display: 'flex', alignItems: 'center', gap: 14 } },
      h(PersonaAvatar, { persona: preview, size: 52 }),
      h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 5, flex: 1 } },
        h('div', { style: { fontSize: 13, opacity: 0.78 } }, '底层将新建一个独立 DSH 会话，与原生界面完全互通'),
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-dc-btn',
            style: { alignSelf: 'flex-start' },
            onClick: () => {
              setAvatarColor(CLIENT_AVATAR_COLORS[Math.floor(Math.random() * CLIENT_AVATAR_COLORS.length)]);
              setAvatarStyle(CLIENT_AVATAR_STYLES[Math.floor(Math.random() * CLIENT_AVATAR_STYLES.length)]);
            },
          },
          '随机换头像'
        )
      )
    ),
    h(
      'div',
      { className: 'dsh-dc-field' },
      h('label', { className: 'dsh-dc-label' }, '所属工作区'),
      wsList.length > 0
        ? h(
            'select',
            {
              className: 'dsh-dc-select',
              value: workspaceId,
              onChange: (e) => setWorkspaceId(e.target.value),
            },
            wsList.map((ws) =>
              h('option', { key: ws.workspaceId, value: ws.workspaceId }, `${ws.title || ws.path} (${ws.path})`)
            )
          )
        : h('div', { style: { fontSize: 12.5, opacity: 0.7 } }, '未检测到已注册工作区，将使用默认工作目录创建新会话')
    ),
    h(
      'div',
      { className: 'dsh-dc-field' },
      h('label', { className: 'dsh-dc-label' }, '好友昵称（可选，留空自动随机生成）'),
      h('input', {
        type: 'text',
        className: 'dsh-dc-input',
        placeholder: '例如：Nova、Atlas，或留空随机',
        value: name,
        'data-initial-focus': '',
        onChange: (e) => setName(e.target.value),
      })
    ),
    h(
      'div',
      { className: 'dsh-dc-field' },
      h('label', { className: 'dsh-dc-label' }, '角色备注（可选，群聊里会展示给其他智能体）'),
      h('input', {
        type: 'text',
        className: 'dsh-dc-input',
        placeholder: '例如：负责后端 API / 负责代码审查',
        value: bio,
        onChange: (e) => setBio(e.target.value),
      })
    ),
    h(
      'div',
      { className: 'dsh-dc-field' },
      h('label', { className: 'dsh-dc-label' }, '头像风格'),
      h(
        'div',
        { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
        CLIENT_AVATAR_STYLES.map((st) =>
          h(
            'button',
            {
              key: st,
              type: 'button',
              className: `dsh-dc-btn ${avatarStyle === st ? 'dsh-dc-btn-primary' : ''}`,
              onClick: () => setAvatarStyle(st),
            },
            st
          )
        )
      )
    ),
    h(
      'div',
      { className: 'dsh-dc-field' },
      h('label', { className: 'dsh-dc-label' }, '主题色'),
      h(
        'div',
        { className: 'dsh-dc-swatches' },
        CLIENT_AVATAR_COLORS.map((col) =>
          h('button', {
            key: col,
            type: 'button',
            className: 'dsh-dc-swatch',
            style: { background: col },
            'data-selected': avatarColor === col ? 'true' : 'false',
            onClick: () => setAvatarColor(col),
          })
        )
      )
    )
  );
}

function EditPersonaModal({ sessionId, persona, store, onClose }) {
  const [name, setName] = useState(persona?.name || '');
  const [avatarColor, setAvatarColor] = useState(persona?.avatarColor || CLIENT_AVATAR_COLORS[0]);
  const [avatarStyle, setAvatarStyle] = useState(persona?.avatarStyle || 'bot');
  const [bio, setBio] = useState(persona?.bio || '');
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);

  const preview = { ...persona, name: name || persona?.name, avatarColor, avatarStyle };

  const handleSave = async () => {
    if (!name.trim() || saving || removing) return;
    setSaving(true);
    try {
      await store.updatePersona(sessionId, { name: name.trim(), avatarColor, avatarStyle, bio: bio.trim() });
      store.showToast(`已更新智能体资料 @${name.trim()}`);
      onClose();
    } catch (err) {
      store.showToast(`更新失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveFriend = async () => {
    if (removing || saving) return;
    if (!window.confirm(`确定将 @${persona?.name || sessionId.slice(0, 8)} 移出 Discord 好友列表吗？（会同步退出其所在群聊，但不会删除底层原生会话）`)) {
      return;
    }
    setRemoving(true);
    try {
      await store.removeFriend(sessionId);
      store.showToast(`已移出 Discord 好友 @${persona?.name || sessionId.slice(0, 8)}`);
      onClose();
    } catch (err) {
      store.showToast(`移出失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRemoving(false);
    }
  };

  return h(
    ModalShell,
    {
      title: '编辑智能体好友资料',
      onClose,
      footer: [
        h(
          'button',
          {
            key: 'remove',
            type: 'button',
            className: 'dsh-dc-btn dsh-dc-btn-danger',
            style: { marginRight: 'auto' },
            disabled: removing || saving,
            onClick: () => void handleRemoveFriend(),
          },
          removing ? '移出中…' : '移出好友'
        ),
        h('button', { key: 'cancel', type: 'button', className: 'dsh-dc-btn', onClick: onClose }, '取消'),
        h(
          'button',
          { key: 'save', type: 'button', className: 'dsh-dc-btn dsh-dc-btn-primary', disabled: !name.trim() || saving || removing, onClick: () => void handleSave() },
          saving ? '保存中…' : '保存'
        ),
      ],
    },
    h(
      'div',
      { style: { display: 'flex', alignItems: 'center', gap: 14 } },
      h(PersonaAvatar, { persona: preview, size: 54 }),
      h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 6, flex: 1 } },
        h('div', { style: { fontWeight: 700, fontSize: 15 } }, `@${name || 'Agent'}`),
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-dc-btn',
            style: { alignSelf: 'flex-start' },
            onClick: () => {
              setAvatarColor(CLIENT_AVATAR_COLORS[Math.floor(Math.random() * CLIENT_AVATAR_COLORS.length)]);
              setAvatarStyle(CLIENT_AVATAR_STYLES[Math.floor(Math.random() * CLIENT_AVATAR_STYLES.length)]);
            },
          },
          '随机换头像'
        )
      )
    ),
    h(
      'div',
      { className: 'dsh-dc-field' },
      h('label', { className: 'dsh-dc-label' }, '昵称（在群聊中用 @昵称 提及，不可重复或使用保留词）'),
      h('input', { type: 'text', className: 'dsh-dc-input', value: name, onChange: (e) => setName(e.target.value) })
    ),
    h(
      'div',
      { className: 'dsh-dc-field' },
      h('label', { className: 'dsh-dc-label' }, '角色备注（可选，群聊里会展示给其他智能体）'),
      h('input', {
        type: 'text',
        className: 'dsh-dc-input',
        placeholder: '例如：负责前端样式与交互 / 擅长 GPU 调优',
        value: bio,
        onChange: (e) => setBio(e.target.value),
      })
    ),
    h(
      'div',
      { className: 'dsh-dc-field' },
      h('label', { className: 'dsh-dc-label' }, '头像风格'),
      h(
        'div',
        { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
        CLIENT_AVATAR_STYLES.map((st) =>
          h(
            'button',
            {
              key: st,
              type: 'button',
              className: `dsh-dc-btn ${avatarStyle === st ? 'dsh-dc-btn-primary' : ''}`,
              onClick: () => setAvatarStyle(st),
            },
            st
          )
        )
      )
    ),
    h(
      'div',
      { className: 'dsh-dc-field' },
      h('label', { className: 'dsh-dc-label' }, '主题色'),
      h(
        'div',
        { className: 'dsh-dc-swatches' },
        CLIENT_AVATAR_COLORS.map((col) =>
          h('button', {
            key: col,
            type: 'button',
            className: 'dsh-dc-swatch',
            style: { background: col },
            'data-selected': avatarColor === col ? 'true' : 'false',
            onClick: () => setAvatarColor(col),
          })
        )
      )
    )
  );
}

function AddFriendToGroupModal({ sessionId, persona, groups, store, onClose }) {
  const groupList = Object.values(groups).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

  const toggleGroup = async (g) => {
    const inGroup = g.memberIds.includes(sessionId);
    try {
      await store.modifyMembers(g.id, inGroup ? 'remove' : 'add', [sessionId]);
      store.showToast(inGroup ? `已将 @${persona?.name} 移出 #${g.name}` : `已将 @${persona?.name} 拉入 #${g.name}`);
    } catch (err) {
      store.showToast(`操作失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return h(
    ModalShell,
    {
      title: `将 @${persona?.name || sessionId.slice(0, 8)} 拉入群聊`,
      onClose,
      footer: h('button', { type: 'button', className: 'dsh-dc-btn dsh-dc-btn-primary', onClick: onClose }, '完成'),
    },
    groupList.length === 0
      ? h('div', { style: { fontSize: 13, opacity: 0.75 } }, '当前还没有群聊，请先在左侧点击 + 创建群聊。')
      : groupList.map((g) => {
          const inGroup = g.memberIds.includes(sessionId);
          return h(
            'div',
            {
              key: g.id,
              style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 4px' },
            },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 8 } },
              h('span', { className: 'dsh-dc-hash-badge', style: { background: g.avatarColor || '#5865F2' } }, '#'),
              h('span', { style: { fontWeight: 600, fontSize: 13.5 } }, g.name)
            ),
            h(
              'button',
              {
                type: 'button',
                className: `dsh-dc-btn ${inGroup ? '' : 'dsh-dc-btn-primary'}`,
                onClick: () => void toggleGroup(g),
              },
              inGroup ? '移出群聊' : '拉入群聊'
            )
          );
        })
  );
}

function DiscordPrefsModal({ preferences, store, onClose }) {
  const [saving, setSaving] = useState(false);
  const hide = preferences?.hideGroupTurnsInDm !== false;

  // C-L02: Catch rejection & show toast on failure
  const handleToggle = async (checked) => {
    if (saving) return;
    setSaving(true);
    try {
      await store.setHideGroupTurnsInDm(checked);
    } catch (err) {
      store.showToast(`保存偏好失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  return h(
    ModalShell,
    {
      title: 'Discord 模式设置',
      onClose,
      footer: h('button', { type: 'button', className: 'dsh-dc-btn dsh-dc-btn-primary', onClick: onClose }, '关闭'),
    },
    h(
      'label',
      { style: { display: 'flex', alignItems: 'flex-start', gap: 10, cursor: saving ? 'wait' : 'pointer', fontSize: 13, lineHeight: 1.5 } },
      h('input', {
        type: 'checkbox',
        checked: hide,
        disabled: saving,
        style: { marginTop: 3 },
        onChange: (e) => void handleToggle(e.target.checked),
      }),
      h(
        'div',
        null,
        h('div', { style: { fontWeight: 600 } }, '在私聊与原生会话中隐藏群聊后台同步轮次'),
        h(
          'div',
          { style: { fontSize: 12, opacity: 0.72, marginTop: 2 } },
          '开启后，智能体响应群聊产生的后台触发与工具调用不会显示在 1v1 私聊与原生界面中（但智能体依然记得群聊内容）。关闭后可随时查看完整底层轮次。'
        )
      )
    )
  );
}
