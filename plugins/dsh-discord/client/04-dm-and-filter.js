// =========================================================================
// Dual-End DM Channel Filter (C-H01, C-M01..C-M04, Strict Referential Stability)
// =========================================================================

function isDiscordGroupUserEvent(ev) {
  return Boolean(ev && ev.type === 'user/message' && ev.data?.source?.kind === 'dsh-discord');
}

function isHumanUserEvent(ev) {
  return Boolean(ev && ev.type === 'user/message' && ev.data?.source?.kind === 'user');
}

function computeDiscordHiddenMask(session) {
  const turnNumbers = new Set();
  const seqRanges = [];
  const directSeqs = new Set();

  let entries;
  try {
    entries = session?.eventSource?.getSnapshot?.()?.entries;
  } catch {
    return null;
  }
  if (!Array.isArray(entries) || entries.length === 0) return null;

  let inTurn = false;
  let currentTurnNum = null;
  let turnStartSeq = null;
  let turnLastSeq = null;
  let turnHasDiscordUser = false;
  let turnHasHumanUser = false;

  let sawAnyTurnStart = false;
  let prefixMinSeq = null;
  let prefixMaxSeq = null;
  let prefixHasDiscordUser = false;
  let prefixHasHumanUser = false;
  let prefixTurnNum = null;

  const commitHiddenTurn = (tNum, startSeq, endSeq) => {
    if (typeof tNum === 'number') turnNumbers.add(tNum);
    if (typeof startSeq === 'number' && typeof endSeq === 'number') {
      seqRanges.push([startSeq - 0.5, endSeq + 0.5]);
    }
  };

  const flushTurn = (closed) => {
    if (inTurn && turnHasDiscordUser && !turnHasHumanUser) {
      commitHiddenTurn(currentTurnNum, turnStartSeq, closed ? turnLastSeq : Infinity);
    }
    inTurn = false;
    currentTurnNum = null;
    turnStartSeq = null;
    turnLastSeq = null;
    turnHasDiscordUser = false;
    turnHasHumanUser = false;
  };

  for (const item of entries) {
    const ev = item?.event;
    if (!ev || typeof ev.seq !== 'number') continue;

    if (ev.type === 'turn/start') {
      if (!sawAnyTurnStart && prefixHasDiscordUser && !prefixHasHumanUser) {
        commitHiddenTurn(prefixTurnNum, prefixMinSeq, prefixMaxSeq);
      }
      sawAnyTurnStart = true;
      flushTurn(true);
      inTurn = true;
      currentTurnNum = typeof ev.data?.turn === 'number' ? ev.data.turn : null;
      turnStartSeq = ev.seq;
      turnLastSeq = ev.seq;
      continue;
    }

    if (inTurn) {
      turnLastSeq = ev.seq;
      if (ev.type === 'user/message') {
        if (isDiscordGroupUserEvent(ev)) {
          turnHasDiscordUser = true;
          directSeqs.add(ev.seq);
        } else if (isHumanUserEvent(ev)) {
          turnHasHumanUser = true;
        }
      }
      if (ev.type === 'turn/end') {
        if (currentTurnNum === null && typeof ev.data?.turn === 'number') {
          currentTurnNum = ev.data.turn;
        }
        flushTurn(true);
      }
    } else {
      if (!sawAnyTurnStart) {
        if (prefixMinSeq === null) prefixMinSeq = ev.seq;
        prefixMaxSeq = ev.seq;
        if (ev.type === 'turn/end' && typeof ev.data?.turn === 'number') {
          prefixTurnNum = ev.data.turn;
        }
        if (ev.type === 'user/message') {
          if (isDiscordGroupUserEvent(ev)) {
            prefixHasDiscordUser = true;
            directSeqs.add(ev.seq);
          } else if (isHumanUserEvent(ev)) {
            prefixHasHumanUser = true;
          }
        }
      } else if (ev.type === 'user/message' && isDiscordGroupUserEvent(ev)) {
        directSeqs.add(ev.seq);
      }
    }
  }

  if (!sawAnyTurnStart && prefixHasDiscordUser && !prefixHasHumanUser) {
    commitHiddenTurn(prefixTurnNum, prefixMinSeq, prefixMaxSeq);
  }
  flushTurn(false);

  if (turnNumbers.size === 0 && seqRanges.length === 0 && directSeqs.size === 0) {
    return null;
  }
  return { turnNumbers, seqRanges, directSeqs };
}

function isSeqHidden(seq, mask) {
  if (!mask || typeof seq !== 'number' || !Number.isFinite(seq)) return false;
  if (mask.directSeqs.has(seq)) return true;
  for (let i = 0; i < mask.seqRanges.length; i++) {
    const [lo, hi] = mask.seqRanges[i];
    if (seq >= lo && seq <= hi) return true;
  }
  return false;
}

function discordNodeSeqOf(node) {
  if (!node || typeof node !== 'object') return undefined;
  if (typeof node.seq === 'number') return node.seq;
  if (typeof node.anchorSeq === 'number') return node.anchorSeq;
  if (typeof node.data?.finalNode?.seq === 'number') return node.data.finalNode.seq;
  if (typeof node.location?.turn?.start?.seq === 'number') return node.location.turn.start.seq;
  return undefined;
}

function isNodeHidden(node, mask) {
  if (!mask || !node || typeof node !== 'object') return false;
  const turnNum = node.location?.turn?.number ?? node.turn ?? node.data?.turn;
  if (typeof turnNum === 'number' && mask.turnNumbers.has(turnNum)) return true;
  if (typeof node.seq === 'number' && isSeqHidden(node.seq, mask)) return true;
  if (typeof node.anchorSeq === 'number' && isSeqHidden(node.anchorSeq, mask)) return true;
  const derived = discordNodeSeqOf(node);
  if (typeof derived === 'number' && isSeqHidden(derived, mask)) return true;
  return false;
}

function isMemberRefHidden(item, nodeStore, mask) {
  if (!mask || !item) return false;
  if (typeof item === 'string') {
    return isNodeHidden(nodeStore?.get?.(item), mask);
  }
  const node = item.key ? nodeStore?.get?.(item.key) : null;
  if (node && isNodeHidden(node, mask)) return true;
  return isNodeHidden(item, mask);
}

function isEntryCompletelyHidden(entry, nodeStore, groupedView, mask) {
  if (!mask || !entry || typeof entry !== 'object') return false;
  if (entry.kind === 'node') {
    return isNodeHidden(nodeStore?.get?.(entry.key), mask);
  }
  if (entry.kind === 'group') {
    const group = groupedView?.groupSource?.(entry.key)?.getSnapshot?.();
    const members = group?.members ?? group?.nodeKeys ?? group?.keys ?? entry.keys;
    if (Array.isArray(members) && members.length > 0) {
      return members.every((item) => isMemberRefHidden(item, nodeStore, mask));
    }
    const fallbackSeq = group?.anchorSeq ?? entry.anchorSeq ?? entry.endSeq;
    return typeof fallbackSeq === 'number' && isSeqHidden(fallbackSeq, mask);
  }
  return false;
}

/**
 * C-M02 + React useSyncExternalStore referential stability:
 * Wrap grouped view preserving prototype methods and caching every derived snapshot
 * in WeakMaps so repeated getSnapshot() calls always return identical references.
 */
function wrapGroupedView(grouped, rawNodes, mask) {
  if (!grouped || !mask) return grouped;
  const filteredEntries = Array.isArray(grouped.entries)
    ? grouped.entries.filter((item) => !isEntryCompletelyHidden(item, rawNodes, grouped, mask))
    : grouped.entries;

  const clone = Object.create(Object.getPrototypeOf(grouped));
  Object.assign(clone, grouped, { entries: filteredEntries });

  if (typeof grouped.groupSource === 'function') {
    const sourceCache = new Map();
    clone.groupSource = (key) => {
      const origSource = grouped.groupSource(key);
      if (!origSource || typeof origSource.getSnapshot !== 'function') return origSource;
      if (sourceCache.has(key)) return sourceCache.get(key);
      const snapCache = new WeakMap();
      const wrappedSource = Object.create(Object.getPrototypeOf(origSource));
      Object.assign(wrappedSource, origSource);
      wrappedSource.getSnapshot = () => {
        const snap = origSource.getSnapshot();
        if (!snap || typeof snap !== 'object') return snap;
        if (snapCache.has(snap)) return snapCache.get(snap);
        const next = { ...snap };
        if (Array.isArray(snap.members)) {
          next.members = snap.members.filter((m) => !isMemberRefHidden(m, rawNodes, mask));
        }
        if (Array.isArray(snap.nodeKeys)) {
          next.nodeKeys = snap.nodeKeys.filter((m) => !isMemberRefHidden(m, rawNodes, mask));
        }
        if (Array.isArray(snap.keys)) {
          next.keys = snap.keys.filter((m) => !isMemberRefHidden(m, rawNodes, mask));
        }
        snapCache.set(snap, next);
        return next;
      };
      if (typeof origSource.subscribe === 'function') {
        wrappedSource.subscribe = origSource.subscribe.bind(origSource);
      }
      sourceCache.set(key, wrappedSource);
      return wrappedSource;
    };
  }

  return clone;
}

function filterTurnOutlineValue(val, mask) {
  if (!val || !mask) return val;
  const isTurnItemHidden = (item) => {
    if (!item || typeof item !== 'object') return false;
    const tNum = item.turn ?? item.turnNumber ?? item.number;
    if (typeof tNum === 'number' && mask.turnNumbers.has(tNum)) return true;
    const seq = item.seq ?? item.startSeq ?? item.anchorSeq ?? item.userSeq;
    if (typeof seq === 'number' && isSeqHidden(seq, mask)) return true;
    return false;
  };
  if (Array.isArray(val)) {
    return val.filter((item) => !isTurnItemHidden(item));
  }
  if (typeof val === 'object') {
    if (Array.isArray(val.turns)) {
      return { ...val, turns: val.turns.filter((item) => !isTurnItemHidden(item)) };
    }
    if (Array.isArray(val.items)) {
      return { ...val, items: val.items.filter((item) => !isTurnItemHidden(item)) };
    }
  }
  return val;
}

/**
 * Build referentially stable memoized snapshot projections for useChat / useConversation / useProjection.
 * Critical for React 18/19 useSyncExternalStore: repeated selector evaluations on the same
 * underlying snapshot MUST return the exact same object/array references to avoid infinite re-renders!
 */
function createStableFilterAdapters(mask, rawNodes) {
  const chatSnapCache = new WeakMap();
  const convSnapCache = new WeakMap();
  const outlineCache = new WeakMap();

  const deriveChatSnap = (snap) => {
    if (!snap || typeof snap !== 'object' || !mask) return snap;
    const cached = chatSnapCache.get(snap);
    if (cached) return cached;
    const filteredOrder = Array.isArray(snap.order)
      ? snap.order.filter((key) => !isNodeHidden(snap.nodes?.get?.(key), mask))
      : snap.order;
    let cachedNavItems;
    const filteredNav = snap.navigation
      ? {
          ...snap.navigation,
          items: () => {
            if (cachedNavItems === undefined) {
              const items = snap.navigation.items?.() ?? [];
              cachedNavItems = items.filter((item) => !isNodeHidden(snap.nodes?.get?.(item?.anchorKey), mask));
            }
            return cachedNavItems;
          },
        }
      : snap.navigation;
    const derived = {
      ...snap,
      order: filteredOrder,
      navigation: filteredNav,
    };
    chatSnapCache.set(snap, derived);
    return derived;
  };

  const deriveConvSnap = (snap) => {
    if (!snap || typeof snap !== 'object' || !mask || !snap.views || typeof snap.views.grouped !== 'function') {
      return snap;
    }
    const cached = convSnapCache.get(snap);
    if (cached) return cached;
    const groupedCache = new Map();
    const wrappedViews = Object.create(Object.getPrototypeOf(snap.views));
    Object.assign(wrappedViews, snap.views, {
      grouped: (viewName) => {
        if (viewName !== 'chat') return snap.views.grouped(viewName);
        if (!groupedCache.has('chat')) {
          const grouped = snap.views.grouped('chat');
          groupedCache.set('chat', grouped ? wrapGroupedView(grouped, rawNodes, mask) : grouped);
        }
        return groupedCache.get('chat');
      },
    });
    const derived = { ...snap, views: wrappedViews };
    convSnapCache.set(snap, derived);
    return derived;
  };

  const deriveOutline = (val) => {
    if (!val || typeof val !== 'object' || !mask) return val;
    const cached = outlineCache.get(val);
    if (cached) return cached;
    const derived = filterTurnOutlineValue(val, mask);
    outlineCache.set(val, derived);
    return derived;
  };

  return { deriveChatSnap, deriveConvSnap, deriveOutline };
}

function DiscordFilteredChatViewInner({ Original, props, ctx, store }) {
  const dcSnap = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const hideEnabled = dcSnap.preferences?.hideGroupTurnsInDm !== false;
  const sessionId = props.sessionId || props.useSession?.((s) => s?.id);
  const binding = sessionId ? ctx.sessions?.binding?.(sessionId) : undefined;
  const session = binding?.session;

  const eventSnap = useSyncExternalStore(
    useCallback((fn) => session?.eventSource?.subscribe?.(fn) ?? NOOP, [session]),
    () => session?.eventSource?.getSnapshot?.() ?? null
  );

  const mask = useMemo(() => {
    if (!hideEnabled || !session) return null;
    void eventSnap;
    try {
      return computeDiscordHiddenMask(session);
    } catch {
      return null;
    }
  }, [hideEnabled, session, eventSnap]);

  const rawNodes = props.useChat ? props.useChat((s) => s.nodes) : null;

  const adapters = useMemo(
    () => (mask ? createStableFilterAdapters(mask, rawNodes) : null),
    [mask, rawNodes]
  );

  const wrappedUseChat = useCallback(
    (selector) =>
      props.useChat((snap) => {
        try {
          return selector(adapters ? adapters.deriveChatSnap(snap) : snap);
        } catch {
          return selector(snap);
        }
      }),
    [props.useChat, adapters]
  );

  const wrappedUseConversation = useCallback(
    (selector) =>
      props.useConversation((snap) => {
        try {
          return selector(adapters ? adapters.deriveConvSnap(snap) : snap);
        } catch {
          return selector(snap);
        }
      }),
    [props.useConversation, adapters]
  );

  const wrappedUseProjection = useCallback(
    (projName) => {
      const val = props.useProjection ? props.useProjection(projName) : undefined;
      if (projName === 'turnOutline' && adapters) {
        try {
          return adapters.deriveOutline(val);
        } catch {
          return val;
        }
      }
      return val;
    },
    [props.useProjection, adapters]
  );

  const wrappedRenderSlot = useCallback(
    (slotName, slotProps, options) => {
      if (slotName === 'conversation.chat.flow' && mask) {
        try {
          const rawEntries = Array.isArray(slotProps?.entries) ? slotProps.entries : [];
          const filtered = rawEntries.filter(
            (item) => !isEntryCompletelyHidden(item, rawNodes, null, mask)
          );
          return props.renderSlot(slotName, { ...slotProps, entries: filtered }, options);
        } catch {
          return props.renderSlot(slotName, slotProps, options);
        }
      }
      return props.renderSlot(slotName, slotProps, options);
    },
    [props.renderSlot, rawNodes, mask]
  );

  if (!mask) return h(Original, props);
  return h(Original, {
    ...props,
    useChat: wrappedUseChat,
    useConversation: wrappedUseConversation,
    renderSlot: wrappedRenderSlot,
    ...(props.useProjection ? { useProjection: wrappedUseProjection } : {}),
  });
}

function registerDiscordTurnFilter(ctx, store) {
  const slots = ctx.slots;
  if (typeof slots?.entries !== 'function' || typeof slots?.subscribe !== 'function') return () => {};

  return slots.inject('conversation.view', () => {
    let filterDisposed = false;
    const patched = new Map();

    const patch = () => {
      if (filterDisposed) return;
      for (const entry of slots.entries('conversation.view')) {
        if (entry.options?.id !== 'chat' || entry.options?.priority === 10000 || patched.has(entry)) continue;
        if (typeof entry.component !== 'function') continue;
        const Original = entry.component;

        function DiscordFilteredChatView(props) {
          if (filterDisposed) return h(Original, props);
          return h(DiscordFilteredChatViewInner, { Original, props, ctx, store });
        }

        try {
          entry.component = DiscordFilteredChatView;
          patched.set(entry, { original: Original, wrapped: DiscordFilteredChatView });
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
      filterDisposed = true;
      off();
      for (const [entry, info] of patched) {
        if (entry.component === info.wrapped) entry.component = info.original;
      }
      refresh();
    };
  });
}

// =========================================================================
// Embedded Native DM Conversation View (C-H02)
// =========================================================================

function DiscordDmChatView(props) {
  return h(
    'div',
    { className: 'dsh-dc-dm-chat-view' },
    props.renderSlot('conversation.session', { view: 'chat' })
  );
}

function DiscordDmConversationContent(props) {
  return props.renderFactorySlot(
    'conversation.content',
    { variant: 'embedded', phase: 'active', hero: false },
    { slots: { views: DiscordDmChatView } }
  );
}

class DmErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
  componentDidUpdate(prevProps) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }
  render() {
    if (this.state.error) {
      return h(
        'div',
        { className: 'dsh-dc-home' },
        h('div', { style: { fontWeight: 700, fontSize: 14 } }, '私聊会话渲染出错'),
        h('div', { style: { fontSize: 12, opacity: 0.75, maxWidth: 360 } }, this.state.error)
      );
    }
    return this.props.children;
  }
}

function DiscordDmView({
  ctx,
  sessionId,
  persona,
  summary,
  workspaceTitle,
  SessionProvider,
  renderSlot,
  headerLeading,
  onEditPersona,
  onAddToGroup,
  onOpenInNative,
}) {
  const [retained, setRetained] = useState({ sessionId: null, reference: null });
  const [loadError, setLoadError] = useState(null);

  useEffect(() => {
    if (!sessionId) {
      setRetained({ sessionId: null, reference: null });
      return;
    }
    setLoadError(null);
    const acquired = ctx.sessions?.retain?.(sessionId, {
      source: PLUGIN_ID,
      facets: { conversation: true },
    });
    setRetained({ sessionId, reference: acquired || null });
    let active = true;
    void acquired?.ready
      ?.then(() => {
        if (!active) return;
        const binding = acquired?.binding ?? ctx.sessions.binding(sessionId);
        return binding?.session?.open?.();
      })
      .catch((err) => {
        if (active) setLoadError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      active = false;
      setRetained((cur) => (cur.reference === acquired ? { sessionId: null, reference: null } : cur));
      acquired?.release?.();
    };
  }, [ctx, sessionId]);

  const matchedRef = retained.sessionId === sessionId ? retained.reference : null;
  const title = summary?.blank
    ? '新会话'
    : summary?.displayTitle || summary?.projections?.values?.title || '未命名会话';
  const running = summary?.running === true;
  const status = running ? 'running' : summary?.agentAvailable ? 'online' : 'idle';

  return h(
    'div',
    { className: 'dsh-dc-center' },
    h(
      'div',
      { className: 'dsh-dc-chat-header' },
      h(
        'div',
        { className: 'dsh-dc-chat-header-left' },
        headerLeading,
        h(PersonaAvatar, { persona, size: 26, status }),
        h('span', { className: 'dsh-dc-header-name' }, persona?.name || sessionId.slice(0, 8)),
        h(
          'span',
          { className: 'dsh-dc-app-badge', title: 'DSH 智能体' },
          h(CheckIcon, { size: 9 }),
          'APP'
        ),
        workspaceTitle && h('span', { className: 'dsh-dc-pill' }, workspaceTitle),
        h('span', { className: 'dsh-dc-header-sep' }),
        h(
          'span',
          { className: 'dsh-dc-header-topic', title },
          `${running ? '正在处理 · ' : ''}${title}`
        )
      ),
      h(
        'div',
        { className: 'dsh-dc-chat-header-right' },
        h(
          'button',
          { type: 'button', className: 'dsh-dc-icon-btn', title: '编辑好友资料', onClick: () => onEditPersona(sessionId) },
          h(EditIcon, { size: 15 })
        ),
        h(
          'button',
          { type: 'button', className: 'dsh-dc-icon-btn', title: '拉入群聊', onClick: () => onAddToGroup(sessionId) },
          h(UserPlusIcon, { size: 16 })
        ),
        h(
          'button',
          { type: 'button', className: 'dsh-dc-exit-btn', title: '在原生 DSH 中打开此会话', onClick: () => onOpenInNative(sessionId) },
          '原生打开'
        )
      )
    ),
    h(
      'div',
      { className: 'dsh-dc-dm-container' },
      loadError
        ? h(
            'div',
            { className: 'dsh-dc-home' },
            h('div', { style: { fontWeight: 700 } }, '加载私聊会话失败'),
            h('div', { style: { fontSize: 12, opacity: 0.75 } }, loadError)
          )
        : !matchedRef || !SessionProvider
          ? h('div', { className: 'dsh-dc-home' }, '正在连接智能体私聊会话…')
          : h(
              DmErrorBoundary,
              { resetKey: sessionId },
              h(
                SessionProvider,
                { key: sessionId, session: matchedRef },
                renderSlot('discord.dm.conversation', {})
              )
            )
    )
  );
}
