// =========================================================================
// Group Chat View — 1:1 Authentic Discord Layout & Message Anatomy
// =========================================================================

function formatMsgTime(ts) {
  try {
    const d = new Date(ts);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  } catch {
    return '';
  }
}

function formatMsgDateTime(ts) {
  try {
    const d = new Date(ts);
    const now = new Date();
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    if (d.toDateString() === now.toDateString()) return `今天 ${hh}:${mm}`;
    const yest = new Date(now);
    yest.setDate(now.getDate() - 1);
    if (d.toDateString() === yest.toDateString()) return `昨天 ${hh}:${mm}`;
    return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
  } catch {
    return '';
  }
}

function formatDateHeading(ts) {
  try {
    const d = new Date(ts);
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
  } catch {
    return '';
  }
}

function copyTextSafe(text) {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).catch(() => {});
  }
  return Promise.resolve();
}

function CodeBlockCard({ lang, code }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = () => {
    void copyTextSafe(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };
  return h(
    'div',
    { className: 'dsh-dc-code-block' },
    h(
      'div',
      { className: 'dsh-dc-code-head' },
      h('span', null, lang || 'text'),
      h(
        'button',
        {
          type: 'button',
          className: 'dsh-dc-icon-btn',
          style: { width: 'auto', height: 22, padding: '0 6px', fontSize: 11, gap: 4 },
          onClick: handleCopy,
        },
        h(copied ? CheckIcon : CopyIcon, { size: 12 }),
        copied ? '已复制' : '复制'
      )
    ),
    h('pre', { className: 'dsh-dc-code-pre' }, code)
  );
}

function renderCodeAndMentions(text, keyPrefix) {
  const parts = String(text || '').split(/(`[^`\n]+`)/g);
  const out = [];
  parts.forEach((part, idx) => {
    if (!part) return;
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      out.push(h('code', { key: `${keyPrefix}-c-${idx}` }, part.slice(1, -1)));
      return;
    }
    const tokens = part.split(/(@[A-Za-z0-9._-]+|@[^\s@,;!?()[\]{}<>"'，。、；：！？]+)/g);
    tokens.forEach((tok, tIdx) => {
      if (!tok) return;
      if (tok.startsWith('@') && tok.length > 1) {
        out.push(h('span', { key: `${keyPrefix}-m-${idx}-${tIdx}`, className: 'dsh-dc-mention' }, tok));
      } else {
        out.push(tok);
      }
    });
  });
  return out;
}

function renderInlineRich(text, keyPrefix) {
  // Parse **bold** before inline code so bold spans containing `code` render cleanly
  const segments = String(text || '').split(/(\*\*[^*\n]+\*\*)/g);
  const out = [];
  segments.forEach((seg, idx) => {
    if (!seg) return;
    if (seg.startsWith('**') && seg.endsWith('**') && seg.length > 4) {
      out.push(h('strong', { key: `${keyPrefix}-b-${idx}` }, renderCodeAndMentions(seg.slice(2, -2), `${keyPrefix}-bi-${idx}`)));
    } else {
      out.push(...renderCodeAndMentions(seg, `${keyPrefix}-r-${idx}`));
    }
  });
  return out;
}

function renderTextSegment(seg, segIdx) {
  const lines = seg.split('\n');
  const out = [];
  lines.forEach((line, lIdx) => {
    if (line.startsWith('> ')) {
      out.push(
        h('span', { key: `q-${segIdx}-${lIdx}`, className: 'dsh-dc-quote-line' }, renderInlineRich(line.slice(2), `ql-${segIdx}-${lIdx}`))
      );
      return;
    }
    out.push(h(Fragment, { key: `l-${segIdx}-${lIdx}` }, renderInlineRich(line, `il-${segIdx}-${lIdx}`)));
    if (lIdx < lines.length - 1) out.push('\n');
  });
  return out;
}

function renderMessageContent(content) {
  const raw = String(content || '');
  const segments = raw.split(/(```[\s\S]*?```)/g);
  return segments.map((seg, idx) => {
    if (!seg) return null;
    if (seg.startsWith('```') && seg.endsWith('```') && seg.length >= 6) {
      const body = seg.slice(3, -3);
      const langMatch = body.match(/^([a-zA-Z0-9_+-]*)\n/);
      const lang = langMatch ? langMatch[1] : '';
      const code = langMatch ? body.slice(langMatch[0].length) : body;
      return h(CodeBlockCard, { key: `pre-${idx}`, lang, code: code.replace(/\n$/, '') });
    }
    return h(Fragment, { key: `txt-${idx}` }, renderTextSegment(seg, idx));
  });
}

function wakeModeLabel(mode) {
  if (mode === 'all') return '全员唤醒';
  if (mode === 'mention_only') return '仅 @ 唤醒';
  return '混合唤醒';
}

function detectMentionAtCaret(text, caretPos) {
  const str = String(text || '');
  const pos = Math.max(0, Math.min(str.length, Number.isInteger(caretPos) ? caretPos : str.length));
  const before = str.slice(0, pos);
  const match = before.match(/(?:^|[\s([{"'，。、；：！？])@([^\s@]*)$/);
  if (!match) return null;
  const start = pos - match[1].length - 1;
  if (start > 0 && !/[\s([{"'，。、；：！？]/.test(str[start - 1])) return null;
  return { start, end: pos, query: match[1] };
}

function DiscordGroupChatView({
  group,
  groupDraft,
  personas,
  sessionMap,
  activeMemberIds,
  store,
  headerLeading,
  onOpenDm,
  onOpenSettings,
  onOpenMembers,
}) {
  const draft = groupDraft?.text || '';
  const replyTo = groupDraft?.replyTo || null;
  const setDraft = useCallback(
    (next) => {
      const val = typeof next === 'function' ? next(store.getSnapshot().groupDrafts?.[group.id]?.text || '') : next;
      store.setGroupDraft(group.id, { text: val });
    },
    [store, group.id]
  );
  const setReplyTo = useCallback(
    (next) => {
      store.setGroupDraft(group.id, { replyTo: next });
    },
    [store, group.id]
  );

  const [sending, setSending] = useState(false);
  const [mentionQuery, setMentionQuery] = useState(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [copiedMsgId, setCopiedMsgId] = useState(null);
  const [msgFilter, setMsgFilter] = useState('');

  const listRef = useRef(null);
  const inputRef = useRef(null);
  const stickBottomRef = useRef(true);
  const prevGroupIdRef = useRef(group?.id);

  const messages = group?.messages || [];
  const lowerFilter = msgFilter.trim().toLowerCase();
  const visibleMessages = useMemo(() => {
    if (!lowerFilter) return messages;
    return messages.filter(
      (m) =>
        (m.content || '').toLowerCase().includes(lowerFilter) ||
        (m.senderName || '').toLowerCase().includes(lowerFilter)
    );
  }, [messages, lowerFilter]);

  const memberItems = useMemo(() => {
    return (group?.memberIds || []).map((sid) => {
      const p = personas[sid] || { sessionId: sid, name: sid.slice(0, 8), avatarColor: '#5865F2', avatarStyle: 'bot' };
      const sum = sessionMap[sid];
      const title = sum?.blank
        ? '新会话'
        : sum?.displayTitle || sum?.projections?.values?.title || '未命名会话';
      return { sessionId: sid, persona: p, title, running: sum?.running === true };
    });
  }, [group?.memberIds, personas, sessionMap]);

  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(180, Math.max(30, el.scrollHeight))}px`;
  }, [draft]);

  const latestSeq = messages.length > 0 ? messages[messages.length - 1].seq : 0;
  useEffect(() => {
    if (!group?.id || latestSeq <= 0) return;
    if (latestSeq > (group.userReadSeq ?? 0)) {
      store.scheduleMarkRead(group.id, latestSeq);
    }
  }, [group?.id, group?.userReadSeq, latestSeq, store]);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (prevGroupIdRef.current !== group?.id) {
      prevGroupIdRef.current = group?.id;
      stickBottomRef.current = true;
      setMentionQuery(null);
      setMsgFilter('');
      if (el) el.scrollTop = el.scrollHeight;
      return;
    }
    if (el && stickBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [group?.id, messages.length]);

  const handleScroll = () => {
    const el = listRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickBottomRef.current = dist < 80;
  };

  const mentionCandidates = useMemo(() => {
    if (!mentionQuery) return [];
    const q = mentionQuery.query.toLowerCase();
    const list = [
      {
        key: '__all__',
        insertName: 'all',
        displayName: '@all',
        subtitle: `通知群内全部 ${memberItems.length} 位智能体`,
        isAll: true,
      },
      ...memberItems.map((m) => ({
        key: m.sessionId,
        insertName: m.persona.name,
        displayName: `@${m.persona.name}`,
        subtitle: m.title,
        persona: m.persona,
      })),
    ];
    if (!q) return list;
    return list.filter(
      (c) =>
        c.insertName.toLowerCase().includes(q) ||
        c.displayName.toLowerCase().includes(q) ||
        c.subtitle.toLowerCase().includes(q)
    );
  }, [mentionQuery, memberItems]);

  const syncMentionFromCaret = useCallback((text, caretPos) => {
    const detected = detectMentionAtCaret(text, caretPos);
    setMentionQuery((prev) => {
      if (!detected) return null;
      if (prev && prev.start === detected.start && prev.end === detected.end && prev.query === detected.query) {
        return prev;
      }
      return detected;
    });
    if (detected) setMentionIndex(0);
  }, []);

  const applyMentionCandidate = (cand) => {
    const el = inputRef.current;
    const livePos = el && typeof el.selectionStart === 'number' ? el.selectionStart : draft.length;
    const active = detectMentionAtCaret(draft, livePos);
    if (!active) {
      setMentionQuery(null);
      return;
    }
    const next = `${draft.slice(0, active.start)}@${cand.insertName} ${draft.slice(active.end)}`;
    setDraft(next);
    setMentionQuery(null);
    requestAnimationFrame(() => {
      if (inputRef.current) {
        const nextPos = active.start + cand.insertName.length + 2;
        inputRef.current.focus();
        inputRef.current.setSelectionRange(nextPos, nextPos);
      }
    });
  };

  const insertQuickMention = (name) => {
    const token = `@${name} `;
    setDraft((cur) => (cur && !cur.endsWith(' ') ? `${cur} ${token}` : `${cur}${token}`));
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const handleCopyMessage = (m) => {
    void copyTextSafe(m.content);
    setCopiedMsgId(m.id);
    setTimeout(() => setCopiedMsgId((cur) => (cur === m.id ? null : cur)), 1500);
  };

  const handleSend = async () => {
    const targetGroupId = group?.id;
    const text = draft.trim();
    const submittedReply = replyTo;
    if (!text || sending || !targetGroupId) return;

    setSending(true);
    stickBottomRef.current = true;
    store.setGroupDraft(targetGroupId, { text: '', replyTo: null });
    setMentionQuery(null);

    try {
      await store.sendGroupMessage(targetGroupId, text, undefined, submittedReply?.seq);
    } catch (err) {
      store.restoreGroupDraftIfEmpty(targetGroupId, text, submittedReply);
      store.showToast(`发送失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSending(false);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  };

  const handleKeyDown = (e) => {
    if (e.nativeEvent?.isComposing || e.isComposing || e.keyCode === 229) return;
    if (mentionQuery && mentionCandidates.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionIndex((i) => (i + 1) % mentionCandidates.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionIndex((i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length);
        return;
      }
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
        e.preventDefault();
        const chosen = mentionCandidates[mentionIndex] || mentionCandidates[0];
        if (chosen) applyMentionCandidate(chosen);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMentionQuery(null);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  const activeNames = (activeMemberIds || []).map((sid) => personas[sid]?.name || sid.slice(0, 8));

  // Build authentic Discord message list with date rules and compact continuation rows
  const renderedFeed = [];
  let lastDateKey = '';
  let prevMsg = null;

  for (const m of visibleMessages) {
    const dateKey = m.createdAt ? new Date(m.createdAt).toDateString() : '';
    if (dateKey && dateKey !== lastDateKey) {
      lastDateKey = dateKey;
      prevMsg = null;
      renderedFeed.push(
        h('div', { key: `date-${m.id}`, className: 'dsh-dc-date-sep' }, formatDateHeading(m.createdAt))
      );
    }

    if (m.senderType === 'system') {
      prevMsg = null;
      renderedFeed.push(h('div', { key: m.id, className: 'dsh-dc-sys-msg' }, '→ ', m.content));
      continue;
    }

    const isUser = m.senderType === 'user';
    const persona = m.senderSessionId ? personas[m.senderSessionId] : null;
    const authorName = isUser ? '你' : persona?.name || m.senderName || 'Agent';
    const authorColor = isUser ? 'var(--dc-text-strong)' : persona?.avatarColor || '#5865f2';

    const isCompact = Boolean(
      prevMsg &&
      !m.replyTo &&
      prevMsg.senderType === m.senderType &&
      prevMsg.senderSessionId === m.senderSessionId &&
      Math.abs((m.createdAt || 0) - (prevMsg.createdAt || 0)) < 5 * 60 * 1000
    );
    prevMsg = m;

    const replyTargetLabel = m.replyTo
      ? m.replyTo.senderType === 'user' || m.replyTo.senderName === 'You' || m.replyTo.senderName === 'User'
        ? '@你'
        : `@${m.replyTo.senderName}`
      : '';

    renderedFeed.push(
      h(
        'div',
        {
          key: m.id,
          className: 'dsh-dc-msg',
          'data-compact': isCompact ? 'true' : 'false',
          'data-has-reply': m.replyTo ? 'true' : 'false',
        },
        !isCompact
          ? h(
              'div',
              {
                className: 'dsh-dc-msg-avatar',
                title: !isUser && m.senderSessionId ? `点击与 ${authorName} 私聊` : undefined,
                onClick: () => {
                  if (!isUser && m.senderSessionId) onOpenDm(m.senderSessionId);
                },
              },
              h(PersonaAvatar, { persona, size: 40, isHuman: isUser })
            )
          : h('span', { className: 'dsh-dc-msg-compact-time' }, formatMsgTime(m.createdAt)),

        m.replyTo &&
          h(
            'div',
            { className: 'dsh-dc-reply-row' },
            h('span', { className: 'dsh-dc-reply-author' }, replyTargetLabel),
            h('span', { className: 'dsh-dc-reply-snippet' }, m.replyTo.snippet)
          ),

        !isCompact &&
          h(
            'div',
            { className: 'dsh-dc-msg-head' },
            h(
              'span',
              {
                className: 'dsh-dc-msg-author',
                style: { color: authorColor },
                onClick: () => {
                  if (!isUser && m.senderSessionId) onOpenDm(m.senderSessionId);
                },
              },
              authorName
            ),
            !isUser &&
              h(
                'span',
                { className: 'dsh-dc-app-badge', title: 'DSH 智能体' },
                h(CheckIcon, { size: 9 }),
                'APP'
              ),
            h('span', { className: 'dsh-dc-msg-time' }, formatMsgDateTime(m.createdAt))
          ),

        h('div', { className: 'dsh-dc-msg-content' }, renderMessageContent(m.content)),

        h(
          'div',
          { className: 'dsh-dc-msg-actions' },
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-dc-icon-btn',
              title: '回复',
              onClick: () => {
                setReplyTo({ seq: m.seq, senderName: authorName, snippet: m.content.slice(0, 60) });
                requestAnimationFrame(() => inputRef.current?.focus());
              },
            },
            h(ReplyIcon, { size: 14 })
          ),
          !isUser &&
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-dc-icon-btn',
                title: `@${authorName}`,
                style: { fontSize: 13, fontWeight: 700 },
                onClick: () => insertQuickMention(authorName),
              },
              '@'
            ),
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-dc-icon-btn',
              title: copiedMsgId === m.id ? '已复制' : '复制消息',
              onClick: () => handleCopyMessage(m),
            },
            h(copiedMsgId === m.id ? CheckIcon : CopyIcon, { size: 14 })
          )
        )
      )
    );
  }

  return h(
    'div',
    { className: 'dsh-dc-center' },
    // Authentic Compact 48px Discord Channel Top Bar
    h(
      'div',
      { className: 'dsh-dc-chat-header' },
      h(
        'div',
        { className: 'dsh-dc-chat-header-left' },
        headerLeading,
        h('span', { className: 'dsh-dc-header-hash' }, h(HashIcon, { size: 20 })),
        h('span', { className: 'dsh-dc-header-name' }, group.name),
        h('span', { className: 'dsh-dc-pill' }, wakeModeLabel(group.settings?.wakeMode)),
        group.description &&
          h(
            Fragment,
            null,
            h('span', { className: 'dsh-dc-header-sep' }),
            h('span', { className: 'dsh-dc-header-topic', title: group.description }, group.description)
          )
      ),
      h(
        'div',
        { className: 'dsh-dc-chat-header-right' },
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-dc-icon-btn',
            title: `管理成员（${memberItems.length} 位智能体）`,
            onClick: () => onOpenMembers(group.id),
          },
          h(UsersIcon, { size: 18 })
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-dc-icon-btn',
            title: '群聊设置',
            onClick: () => onOpenSettings(group.id),
          },
          h(GearIcon, { size: 17 })
        ),
        h(
          'div',
          { className: 'dsh-dc-header-search-wrap' },
          h('input', {
            type: 'text',
            className: 'dsh-dc-header-search',
            placeholder: `搜索 #${group.name}`,
            value: msgFilter,
            onChange: (e) => setMsgFilter(e.target.value),
          }),
          msgFilter
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-dc-search-clear',
                  'aria-label': '清空搜索',
                  onClick: () => setMsgFilter(''),
                },
                '×'
              )
            : h('span', { className: 'dsh-dc-header-search-icon' }, h(SearchIcon, { size: 13 }))
        )
      )
    ),

    // Full-Width Scrollable Feed
    h(
      'div',
      { className: 'dsh-dc-messages', ref: listRef, onScroll: handleScroll },
      !lowerFilter &&
        h(
          'div',
          { className: 'dsh-dc-channel-intro' },
          h('div', { className: 'dsh-dc-channel-intro-circle' }, h(HashIcon, { size: 38 })),
          h('div', { className: 'dsh-dc-channel-intro-title' }, `欢迎来到 #${group.name}！`),
          h(
            'div',
            { className: 'dsh-dc-channel-intro-sub' },
            `这是 #${group.name} 频道的起点。${group.description ? ` ${group.description}` : ` 当前共有 ${memberItems.length} 位智能体成员。`}`
          )
        ),
      renderedFeed
    ),

    // Authentic Single-Bar Discord Composer + Bottom Typing Strip
    h(
      'div',
      { className: 'dsh-dc-composer-outer' },
      mentionQuery &&
        mentionCandidates.length > 0 &&
        h(
          'div',
          { className: 'dsh-dc-mention-menu', role: 'listbox' },
          mentionCandidates.map((cand, idx) =>
            h(
              'button',
              {
                key: cand.key,
                type: 'button',
                className: 'dsh-dc-mention-item',
                'data-selected': idx === mentionIndex ? 'true' : 'false',
                onMouseDown: (e) => {
                  e.preventDefault();
                  applyMentionCandidate(cand);
                },
              },
              cand.isAll
                ? h('span', { className: 'dsh-dc-brand-badge', style: { width: 24, height: 24, borderRadius: '50%', fontSize: 12 } }, '@')
                : h(PersonaAvatar, { persona: cand.persona, size: 24 }),
              h(
                'div',
                { className: 'dsh-dc-row-text' },
                h('div', { className: 'dsh-dc-row-title' }, cand.displayName),
                h('div', { className: 'dsh-dc-row-sub' }, cand.subtitle)
              )
            )
          )
        ),
      replyTo &&
        h(
          'div',
          { className: 'dsh-dc-reply-bar' },
          h('span', null, `正在回复 ${replyTo.senderName}：${replyTo.snippet}`),
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-dc-icon-btn',
              style: { width: 20, height: 20 },
              onClick: () => setReplyTo(null),
            },
            '×'
          )
        ),
      h(
        'div',
        { className: 'dsh-dc-composer-bar', 'data-has-reply': replyTo ? 'true' : 'false' },
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-dc-composer-plus',
            title: '输入 @ 提及智能体成员',
            onClick: () => {
              const next = draft && !draft.endsWith(' ') ? `${draft} @` : `${draft}@`;
              setDraft(next);
              const pos = next.length;
              syncMentionFromCaret(next, pos);
              requestAnimationFrame(() => {
                if (inputRef.current) {
                  inputRef.current.focus();
                  inputRef.current.setSelectionRange(pos, pos);
                }
              });
            },
          },
          '@'
        ),
        h('textarea', {
          ref: inputRef,
          className: 'dsh-dc-textarea',
          rows: 1,
          value: draft,
          placeholder: `给 #${group.name} 发消息`,
          onChange: (e) => {
            const val = e.target.value;
            setDraft(val);
            syncMentionFromCaret(val, e.target.selectionStart ?? val.length);
          },
          onSelect: (e) => {
            syncMentionFromCaret(e.target.value, e.target.selectionStart ?? e.target.value.length);
          },
          onClick: (e) => {
            syncMentionFromCaret(e.target.value, e.target.selectionStart ?? e.target.value.length);
          },
          onKeyUp: (e) => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
              syncMentionFromCaret(e.target.value, e.target.selectionStart ?? e.target.value.length);
            }
          },
          onKeyDown: handleKeyDown,
        }),
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-dc-send-icon-btn',
            title: '发送（Enter）',
            disabled: sending || !draft.trim(),
            onClick: () => void handleSend(),
          },
          h(SendIcon, { size: 17 })
        )
      )
    ),
    h(
      'div',
      { className: 'dsh-dc-typing' },
      activeNames.length > 0 &&
        h(
          Fragment,
          null,
          h('span', { className: 'dsh-dc-typing-dots' }, h('span'), h('span'), h('span')),
          h('span', null, h('strong', null, activeNames.join('、')), ' 正在输入…')
        )
    )
  );
}
