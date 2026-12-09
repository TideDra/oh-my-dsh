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
      'ultra.label': 'Ultra',
      'ultra.on.title': 'Codex Ultra mode is ON (proactive multi-agent delegation) — click to turn off (/ultra off)',
      'ultra.off.title': 'Codex Ultra mode is OFF (single-agent / explicit delegation only) — click to turn on (/ultra on)',
      'ultra.aria': 'Codex Ultra multi-agent mode',
      'ultra.failed': 'Failed to switch Ultra mode',
    }

    const ZH_DICT = {
      'ultra.label': 'Ultra',
      'ultra.on.title': 'Codex Ultra 多智能体主动协作已开启 — 点击关闭（/ultra off）',
      'ultra.off.title': 'Codex Ultra 多智能体主动协作已关闭 — 点击开启（/ultra on）',
      'ultra.aria': 'Codex Ultra 多智能体模式开关',
      'ultra.failed': '切换 Ultra 模式失败',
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

    function CodexUltraToggle(props) {
      const { useProjection, useSession, toggleUltra, t } = props
      const agentPreset = useProjection('agentPreset')
      const ultraState = useProjection('codexUltra')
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

      // Default to OFF (`false`) on a fresh blank Codex session before the first event is appended!
      const isActive = ultraState === undefined ? false : Boolean(ultraState.active)
      const isPending = Boolean(ultraState && ultraState.pending) || busy

      const onToggle = () => {
        if (isPending || removed) return
        const nextActive = !isActive
        setBusy(true)
        setError(null)
        toggleUltra(nextActive).then(
          (errText) => {
            if (!mountedRef.current) return
            setBusy(false)
            if (errText) setError(errText)
          },
          (err) => {
            if (!mountedRef.current) return
            setBusy(false)
            setError(err instanceof Error ? err.message : String(err))
          },
        )
      }

      const translate = typeof t === 'function' ? t : (k) => EN_DICT[k] || k

      return h(
        'span',
        { className: 'codexUltra_wrap' },
        h(
          'button',
          {
            type: 'button',
            role: 'switch',
            'aria-checked': isActive,
            'aria-label': translate('ultra.aria'),
            title: isActive ? translate('ultra.on.title') : translate('ultra.off.title'),
            className: 'codexUltra_btn',
            disabled: isPending || removed,
            onMouseDown: (e) => e.preventDefault(),
            onClick: onToggle,
          },
          h(LightningIcon, null),
          h('span', { className: 'codexUltra_label' }, translate('ultra.label')),
          h('span', { className: 'codexUltra_dot', 'aria-hidden': 'true' }),
        ),
        error !== null
          ? h(
              'span',
              {
                className: 'codexUltra_err',
                role: 'status',
                title: error,
              },
              translate('ultra.failed'),
            )
          : null,
      )
    }

    return {
      inject: ['slots', 'locale', 'remote', 'remote.commands'],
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
                toggleUltra: async (nextActive) => {
                  const cmdLine = nextActive ? '/ultra on' : '/ultra off'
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
            CodexUltraToggle,
          ),
        )
      },
    }
  },
})
