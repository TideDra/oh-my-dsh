window.__ModuleLoader__.load({
  id: '@local/dsh-codex-mode',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const LOCALE_NS = 'codex-mode-ultra'
    const STYLE_TAG_ID = '@local/dsh-codex-mode/client.css'

    const CSS = [
      '.codexUltra_wrap { display: inline-flex; align-items: center; gap: 6px; }',
      '.codexUltra_btn {',
      '  display: inline-flex;',
      '  align-items: center;',
      '  gap: 5px;',
      '  height: 28px;',
      '  padding: 0 8px;',
      '  border-radius: 6px;',
      '  border: 1px solid var(--dsw-alias-border-l1);',
      '  background: transparent;',
      '  color: var(--dsw-alias-label-secondary);',
      '  font-size: 13px;',
      '  font-weight: 500;',
      '  line-height: 20px;',
      '  cursor: pointer;',
      '  user-select: none;',
      '  transition: background-color 0.14s ease, color 0.14s ease, border-color 0.14s ease;',
      '}',
      '.codexUltra_btn[aria-checked="true"] {',
      '  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 38%, transparent);',
      '  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent);',
      '  color: var(--dsw-alias-brand-primary);',
      '}',
      '@media (hover: hover) {',
      '  .codexUltra_btn:hover:not(:disabled) {',
      '    background: var(--dsw-alias-bg-layer-2);',
      '    color: var(--dsw-alias-label-primary);',
      '  }',
      '  .codexUltra_btn[aria-checked="true"]:hover:not(:disabled) {',
      '    background: color-mix(in srgb, var(--dsw-alias-brand-primary) 18%, transparent);',
      '    color: var(--dsw-alias-brand-primary);',
      '  }',
      '}',
      '.codexUltra_btn:focus-visible {',
      '  outline: 2px solid var(--dsw-alias-brand-primary);',
      '  outline-offset: 2px;',
      '}',
      '.codexUltra_btn:disabled { opacity: 0.55; cursor: default; }',
      '.codexUltra_icon { width: 13px; height: 13px; flex: none; display: block; }',
      '.codexUltra_dot {',
      '  width: 6px;',
      '  height: 6px;',
      '  border-radius: 999px;',
      '  flex: none;',
      '  background: var(--dsw-alias-state-idle-primary);',
      '}',
      '.codexUltra_btn[aria-checked="true"] .codexUltra_dot {',
      '  background: var(--dsw-alias-brand-primary);',
      '}',
      '@container (width <= 460px) {',
      '  .codexUltra_label { display: none; }',
      '}',
      '.codexUltra_err { color: var(--dsw-alias-state-error-primary); font-size: 12px; line-height: 18px; }',
    ].join('\n')

    const EN_DICT = {
      'notice.close': 'Close', 'notice.reply': 'Reply', 'notice.custom': 'Type an answer',
      'ultra.label': 'Ultra',
      'ultra.on.title': 'Codex Ultra mode is ON (proactive multi-agent delegation) — click to turn off (/ultra off)',
      'ultra.off.title': 'Codex Ultra mode is OFF (single-agent / explicit delegation only) — click to turn on (/ultra on)',
      'ultra.aria': 'Codex Ultra multi-agent mode',
      'persistent.label': 'Persistent',
      'persistent.aria': 'Persistent mode',
      'persistent.off.title': 'Keep working on long tasks with a rolling 24-hour budget. Turns off Ultra.',
      'persistent.on.title': 'Persistent is on. Click to turn it off.',
      'mode.failed': 'Failed to switch mode',
    }

    const ZH_DICT = {
      'notice.close': '关闭', 'notice.reply': '发送回复', 'notice.custom': '输入回答',
      'ultra.label': 'Ultra',
      'ultra.on.title': 'Codex Ultra 多智能体主动协作已开启 — 点击关闭（/ultra off）',
      'ultra.off.title': 'Codex Ultra 多智能体主动协作已关闭 — 点击开启（/ultra on）',
      'ultra.aria': 'Codex Ultra 多智能体模式开关',
      'persistent.label': 'Persistent',
      'persistent.aria': 'Persistent 持续执行模式',
      'persistent.off.title': '持续跟进长任务，使用 24 小时滚动预算。开启后会关闭 Ultra。',
      'persistent.on.title': 'Persistent 持续执行已开启，点击关闭。',
      'mode.failed': '切换模式失败',
    }

    function LightningIcon() {
      return h(
        'svg',
        {
          className: 'codexUltra_icon',
          viewBox: '0 0 16 16',
          fill: 'none',
          'aria-hidden': 'true',
        },
        h('path', {
          d: 'M8.8 1.5L3.2 9.1h4.1l-.7 5.4 6.2-7.6H8.7l.1-5.4z',
          stroke: 'currentColor',
          strokeWidth: '1.35',
          strokeLinejoin: 'round',
        }),
      )
    }

    function AsyncNotice({ notice, sessionId, reply, removed, translate }) {
      const storageKey = 'dsh:codex:notice:' + sessionId
      const [hidden, setHidden] = React.useState(() => {
        try { return localStorage.getItem(storageKey) === notice.id } catch { return false }
      })
      const [answers, setAnswers] = React.useState({})
      const [sending, setSending] = React.useState(false)
      const [error, setError] = React.useState('')
      const inflight = React.useRef(false)
      const questions = notice.questions ?? []
      function close() {
        try { localStorage.setItem(storageKey, notice.id) } catch {}
        setHidden(true)
      }
      async function submit() {
        if (inflight.current || removed) return
        inflight.current = true
        setSending(true)
        setError('')
        try {
          const text = questions.map((q, i) => q.title + '\n' + answers[i].trim()).join('\n\n')
          await reply(text)
          close()
        } catch (err) {
          setError(err.message ?? String(err))
        } finally {
          inflight.current = false
          setSending(false)
        }
      }
      if (hidden) return null
      return h('span', {
        role: 'status', className: 'codexNotice',
        style: {
          position: 'absolute', bottom: 'calc(100% + 8px)', left: 0, zIndex: 5,
          width: 'min(340px, 65vw)', maxHeight: '40vh', overflow: 'auto',
          padding: '12px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
          background: 'var(--dsw-alias-bg-l1, Canvas)', color: 'var(--dsw-alias-label-primary, CanvasText)',
          border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '8px',
        },
      }, h('button', { type: 'button', style: { float: 'right' }, 'aria-label': translate('notice.close'),
        onClick: close }, '×'),
      questions.length === 0 ? notice.text : questions.map((q, i) =>
        h('span', { key: i, style: { display: 'block', marginBottom: '8px' } },
          h('strong', { style: { display: 'block' } }, q.title),
          ...(q.options ?? []).map((label, j) => h('button', {
            key: j, type: 'button', className: 'codexUltra_btn', disabled: removed || sending,
            'aria-pressed': answers[i] === label,
            style: { margin: '5px 4px 4px 0', height: 'auto', padding: '4px 8px' },
            onClick: () => setAnswers(prev => ({ ...prev, [i]: label })),
          }, label)),
          h('input', { 'aria-label': q.title, value: answers[i] ?? '', disabled: removed || sending,
            style: { display: 'block', width: '100%', boxSizing: 'border-box', marginTop: '4px' },
            placeholder: translate('notice.custom'), onKeyDown: e => {
              e.stopPropagation()
              if (e.key === 'Enter') e.preventDefault()
            },
            onChange: e => { const value = e.target.value; setAnswers(prev => ({ ...prev, [i]: value })) },
          }))),
      questions.length > 0 && h('button', { type: 'button', className: 'codexUltra_btn', onClick: submit,
        disabled: removed || sending || questions.some((_, i) => !answers[i]?.trim()) }, translate('notice.reply')),
      error && h('span', { role: 'alert' }, error))
    }

    function PersistentIcon() {
      return h('svg', { className: 'codexUltra_icon', viewBox: '0 0 16 16', 'aria-hidden': true,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' },
        h('path', { d: 'M8 8C6 5.5 5.2 4.5 3.7 4.5a3.5 3.5 0 0 0 0 7C6.6 11.5 9.4 4.5 12.3 4.5a3.5 3.5 0 0 1 0 7C10.8 11.5 10 10.5 8 8Z' }))
    }

    function CodexModeControls(props) {
      const { useProjection, useSession, toggleMode, t } = props
      const agentPreset = useProjection('agentPreset')
      const modeState = useProjection('codexUltra')
      const selection = useProjection('modelSelection')
      const model = selection?.next?.model ?? selection?.lastUsed?.model ?? ''
      const showPersistent = /^gpt-6\.3-astra(?:-|$)/i.test(model)
      const notice = useProjection('codexAsyncNotice')
      const subagent = useSession ? useSession((s) => s.subagent) : null
      const removed = useSession ? useSession((s) => s.removed) : false

      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(null)
      const mountedRef = React.useRef(true)

      React.useEffect(() => {
        mountedRef.current = true
        return () => {
          mountedRef.current = false
        }
      }, [])

      // Strictly render ONLY when the current session's preset is `"codex"` (and not a child subagent view)!
      if (agentPreset !== 'codex' || subagent !== null) {
        return null
      }

      const isPending = Boolean(modeState?.pending) || busy
      async function onToggle(name, active) {
        if (isPending || removed) return
        setBusy(true)
        setError(null)
        try {
          const result = await toggleMode(name, !active)
          if (mountedRef.current && result) setError(result)
        } catch (err) {
          if (mountedRef.current) setError(err instanceof Error ? err.message : String(err))
        } finally {
          if (mountedRef.current) setBusy(false)
        }
      }

      const translate = typeof t === 'function' ? t : (k) => EN_DICT[k] || k

      function modeSwitch(name, active, Icon) {
        return h('button', {
          type: 'button',
          role: 'switch',
          'aria-checked': active,
          'aria-label': translate(name + '.aria'),
          title: translate(name + (active ? '.on.title' : '.off.title')),
          className: 'codexUltra_btn',
          disabled: isPending || removed,
          onMouseDown: e => e.preventDefault(),
          onClick: () => onToggle(name, active),
        },
        h(Icon, null),
        h('span', { className: 'codexUltra_label' }, translate(name + '.label')),
        h('span', { className: 'codexUltra_dot', 'aria-hidden': 'true' }))
      }

      return h(
        'span',
        { className: 'codexUltra_wrap', style: { position: 'relative' } },
        notice && h(AsyncNotice, { key: props.noticeSessionId + ':' + notice.id, notice,
          sessionId: props.noticeSessionId, reply: props.replyToNotice, removed, translate }),
        modeSwitch('ultra', Boolean(modeState?.active), LightningIcon),
        showPersistent && modeSwitch('persistent', Boolean(modeState?.persistent), PersistentIcon),
        error !== null
          ? h(
              'span',
              {
                className: 'codexUltra_err',
                role: 'status',
                title: error,
              },
              translate('mode.failed'),
            )
          : null,
      )
    }

    return {
      inject: ['slots', 'locale', 'remote', 'remote.commands', 'remote.session'],
      apply(ctx) {
        ctx.effect(() => {
          if (typeof document === 'undefined') return () => {}
          let styleEl = document.querySelector(
            'style[data-plugin-css=' + JSON.stringify(STYLE_TAG_ID) + ']',
          )
          let created = false
          if (styleEl === null) {
            styleEl = document.createElement('style')
            styleEl.dataset.plugin = '@local/dsh-codex-mode'
            styleEl.dataset.pluginCss = STYLE_TAG_ID
            styleEl.textContent = CSS
            document.head.appendChild(styleEl)
            created = true
          }
          return () => {
            if (created && styleEl && styleEl.parentNode) {
              styleEl.parentNode.removeChild(styleEl)
            }
          }
        }, 'codex-mode: ultra toggle styles')

        ctx.effect(() => {
          const offEn = ctx.locale.register(LOCALE_NS, 'en', EN_DICT)
          const offZh = ctx.locale.register(LOCALE_NS, 'zh', ZH_DICT)
          return () => {
            if (typeof offEn === 'function') offEn()
            if (typeof offZh === 'function') offZh()
          }
        }, 'codex-mode: ultra toggle locales')

        const tBound = ctx.locale.bind(LOCALE_NS)

        ctx.slots.inject('conversation.input.left', () =>
          ctx.slots.register(
            {
              name: 'conversation.input.left',
              id: 'codex-ultra-toggle',
              order: 10,
              label: () => tBound('ultra.label'),
              locale: LOCALE_NS,
              inject: (sessionId) => ({
                noticeSessionId: sessionId,
                replyToNotice: async text => {
                  const request = { requestId: crypto.randomUUID(), sessionId, content: [{ type: 'text', text }] }
                  let result = await ctx.remote.session.prompt({ ...request, mode: 'steer' })
                  if (!result.ok && result.error.code === 'session/steer-unavailable') {
                    result = await ctx.remote.session.prompt({ ...request, mode: 'queue' })
                  }
                  if (!result.ok) throw new Error(result.error.message)
                },
                toggleMode: async (name, nextActive) => {
                  const cmdLine = '/' + name + (nextActive ? ' on' : ' off')
                  const res = await ctx.remote.commands.execute(sessionId, cmdLine, [])
                  if (!res.ok) {
                    return res.error.message + ' (' + res.error.code + ')'
                  }
                  if (res.value === undefined) {
                    return 'Command unavailable in this session'
                  }
                  if (res.value.result && res.value.result.kind === 'error') {
                    return res.value.result.text
                  }
                  return null
                },
              }),
            },
            CodexModeControls,
          ),
        )
      },
    }
  },
})
