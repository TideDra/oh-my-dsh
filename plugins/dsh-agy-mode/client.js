window.__ModuleLoader__.load({
  id: '@local/dsh-agy-mode',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const LOCALE_NS = 'agy-mode-ui'
    const STYLE_TAG_ID = '@local/dsh-agy-mode/client.css'
    const AGY_ENVELOPE_PREFIX_NODE = 'agy-envelope-prefix'
    const AGY_ENVELOPE_SUFFIX_NODE = 'agy-envelope-suffix'
    const OPEN_TAG_RE = /<USER_REQUEST>\r?\n/
    const TAIL_ENVELOPE_RE =
      /\r?\n<\/USER_REQUEST>\r?\n<ADDITIONAL_METADATA>\r?\n(?:(?!\r?\n<\/USER_REQUEST>\r?\n<ADDITIONAL_METADATA>\r?\n)[\s\S])*?\r?\n<\/ADDITIONAL_METADATA>(?:\r?\n<USER_SETTINGS_CHANGE>\r?\n[\s\S]*?\r?\n<\/USER_SETTINGS_CHANGE>)?\s*$/

    /**
     * Parse an exact Antigravity `<USER_REQUEST>` + `<ADDITIONAL_METADATA>` (+ optional
     * `<USER_SETTINGS_CHANGE>`) wire envelope (supporting both `\n` and `\r\n` as well as
     * any leading plugin prefixes) so Web Chat bubbles, Copy actions, and Queue previews
     * display ONLY the clean human prompt while the outbound wire message stays 100% intact.
     */
    function parseAgyUserEnvelopeSpans(text) {
      if (typeof text !== 'string' || !text.includes('<USER_REQUEST>')) {
        return null
      }
      const openMatch = OPEN_TAG_RE.exec(text)
      if (!openMatch) {
        return null
      }
      const prefixStart = openMatch.index
      const prefixEnd = prefixStart + openMatch[0].length
      const afterOpen = text.slice(prefixEnd)
      const tailMatch = TAIL_ENVELOPE_RE.exec(afterOpen)
      if (!tailMatch) {
        return null
      }
      return {
        prefixStart,
        prefixEnd,
        suffixStart: prefixEnd + tailMatch.index,
        totalEnd: text.length,
      }
    }

    function unwrapAgyEnvelopeText(text) {
      const spans = parseAgyUserEnvelopeSpans(text)
      if (!spans) return text
      return text.slice(0, spans.prefixStart) + text.slice(spans.prefixEnd, spans.suffixStart)
    }

    const agyEnvelopePrefixRule = {
      id: AGY_ENVELOPE_PREFIX_NODE,
      order: -10,
      match(text, from) {
        const spans = parseAgyUserEnvelopeSpans(text)
        if (!spans || spans.prefixStart < from || spans.prefixEnd <= spans.prefixStart) {
          return undefined
        }
        return {
          id: AGY_ENVELOPE_PREFIX_NODE,
          start: spans.prefixStart,
          end: spans.prefixEnd,
          data: {},
        }
      },
    }

    const agyEnvelopeSuffixRule = {
      id: AGY_ENVELOPE_SUFFIX_NODE,
      order: -9,
      match(text, from) {
        const spans = parseAgyUserEnvelopeSpans(text)
        if (!spans || spans.suffixStart < from || spans.totalEnd <= spans.suffixStart) {
          return undefined
        }
        return {
          id: AGY_ENVELOPE_SUFFIX_NODE,
          start: spans.suffixStart,
          end: spans.totalEnd,
          data: {},
        }
      },
    }

    function EmptyEnvelopeNode() {
      return null
    }

    const CSS = [
      '.agyMode_wrap { display: inline-flex; align-items: center; gap: 6px; }',
      '.agyMode_btn {',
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
      '.agyMode_btn[aria-checked="true"] {',
      '  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 38%, transparent);',
      '  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent);',
      '  color: var(--dsw-alias-brand-primary);',
      '}',
      '@media (hover: hover) {',
      '  .agyMode_btn:hover:not(:disabled) {',
      '    background: var(--dsw-alias-bg-layer-2);',
      '    color: var(--dsw-alias-label-primary);',
      '  }',
      '  .agyMode_btn[aria-checked="true"]:hover:not(:disabled) {',
      '    background: color-mix(in srgb, var(--dsw-alias-brand-primary) 18%, transparent);',
      '    color: var(--dsw-alias-brand-primary);',
      '  }',
      '}',
      '.agyMode_btn:focus-visible {',
      '  outline: 2px solid var(--dsw-alias-brand-primary);',
      '  outline-offset: 2px;',
      '}',
      '.agyMode_btn:disabled { opacity: 0.55; cursor: default; }',
      '.agyMode_icon { width: 13px; height: 13px; flex: none; display: block; }',
      '.agyMode_dot {',
      '  width: 6px;',
      '  height: 6px;',
      '  border-radius: 999px;',
      '  flex: none;',
      '  background: var(--dsw-alias-state-idle-primary);',
      '}',
      '.agyMode_btn[aria-checked="true"] .agyMode_dot {',
      '  background: var(--dsw-alias-brand-primary);',
      '}',
      '@container (width <= 460px) {',
      '  .agyMode_label { display: none; }',
      '}',
      '.agyMode_err { color: var(--dsw-alias-state-error-primary); font-size: 12px; line-height: 18px; }',
      '.agySteps_dock {',
      '  margin: 0 0 6px 0;',
      '  border-radius: 10px;',
      '  border: 1px solid var(--dsw-alias-border-l1);',
      '  background: var(--dsw-alias-bg-layer-1);',
      '  overflow: hidden;',
      '  font-size: 12.5px;',
      '  line-height: 18px;',
      '}',
      '.agySteps_header {',
      '  width: 100%;',
      '  display: flex;',
      '  align-items: center;',
      '  gap: 8px;',
      '  padding: 6px 10px;',
      '  border: 0;',
      '  background: transparent;',
      '  color: var(--dsw-alias-label-primary);',
      '  font: inherit;',
      '  font-weight: 500;',
      '  text-align: left;',
      '  cursor: pointer;',
      '}',
      '@media (hover: hover) {',
      '  .agySteps_header:hover { background: var(--dsw-alias-bg-layer-2); }',
      '}',
      '.agySteps_summary { color: var(--dsw-alias-label-secondary); font-weight: 500; }',
      '.agySteps_meta { color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); font-weight: 400; }',
      '.agySteps_activeTitle {',
      '  flex: 1;',
      '  min-width: 0;',
      '  overflow: hidden;',
      '  text-overflow: ellipsis;',
      '  white-space: nowrap;',
      '  color: var(--dsw-alias-label-primary);',
      '  font-weight: 400;',
      '}',
      '.agySteps_chevron { margin-left: auto; color: var(--dsw-alias-label-secondary); flex: none; font-size: 11px; }',
      '.agySteps_list {',
      '  list-style: none;',
      '  margin: 0;',
      '  padding: 2px 10px 8px 10px;',
      '  display: flex;',
      '  flex-direction: column;',
      '  gap: 3px;',
      '  border-top: 1px solid color-mix(in srgb, var(--dsw-alias-border-l1) 60%, transparent);',
      '}',
      '.agySteps_item { display: flex; align-items: baseline; gap: 7px; color: var(--dsw-alias-label-primary); }',
      '.agySteps_item[data-status="in_progress"] { font-weight: 500; }',
      '.agySteps_item[data-status="done"] { color: var(--dsw-alias-label-secondary); }',
      '.agySteps_item[data-status="skipped"] { color: var(--dsw-alias-label-secondary); text-decoration: line-through; opacity: 0.78; }',
      '.agySteps_item[data-status="failed"] { color: var(--dsw-alias-state-error-primary); }',
      '.agySteps_item[data-status="pending"] { color: var(--dsw-alias-label-secondary); }',
      '.agySteps_glyph { width: 14px; flex: none; text-align: center; font-size: 12px; line-height: 16px; }',
      '.agySteps_item[data-status="in_progress"] .agySteps_glyph { color: var(--dsw-alias-brand-primary); }',
      '.agySteps_item[data-status="done"] .agySteps_glyph { color: var(--dsw-alias-state-success-primary, #16a34a); }',
      '.agySteps_item[data-status="failed"] .agySteps_glyph { color: var(--dsw-alias-state-error-primary); }',
      '.agySteps_ellipsis { padding-left: 2px; color: var(--dsw-alias-label-secondary); opacity: 0.75; font-size: 11.5px; }',
      '.agySteps_title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
    ].join('\n')

    const EN_DICT = {
      'mode.auto': 'AGY Auto',
      'mode.plan': 'AGY Plan',
      'mode.plan.title': 'Antigravity Planning Mode is ON (--mode plan / <PLAN> artifact mode) — click to switch to Auto mode',
      'mode.auto.title': 'Antigravity Auto Mode is active (--mode auto) — click to switch to Planning mode',
      'mode.aria': 'Antigravity agent mode (Auto / Plan)',
      'mode.failed': 'Failed to switch Antigravity mode',
      'steps.aria': 'Current execution steps',
      'steps.count': '{done}/{total} steps',
      'steps.skipped': '{count} skipped',
      'steps.failed': '{count} failed',
      'steps.earlier': '⋮ {count} earlier',
      'steps.more': '⋮ {count} more',
      'steps.status.pending': 'Pending',
      'steps.status.in_progress': 'In progress',
      'steps.status.done': 'Done',
      'steps.status.skipped': 'Skipped',
      'steps.status.failed': 'Failed',
    }

    const ZH_DICT = {
      'mode.auto': 'AGY 自动',
      'mode.plan': 'AGY 规划',
      'mode.plan.title': 'Antigravity 规划模式已开启（展开原版 <PLAN> Artifact 规划指令）— 点击切回自动模式',
      'mode.auto.title': 'Antigravity 自动执行模式（默认 auto）— 点击开启 <PLAN> 规划模式',
      'mode.aria': 'Antigravity 模式切换（自动 / 规划）',
      'mode.failed': '切换 Antigravity 模式失败',
      'steps.aria': '当前执行步骤清单',
      'steps.count': '{done}/{total} 步',
      'steps.skipped': '{count} 跳过',
      'steps.failed': '{count} 失败',
      'steps.earlier': '⋮ 前面还有 {count} 步',
      'steps.more': '⋮ 后面还有 {count} 步',
      'steps.status.pending': '待执行',
      'steps.status.in_progress': '进行中',
      'steps.status.done': '已完成',
      'steps.status.skipped': '已跳过',
      'steps.status.failed': '失败',
    }

    function PrismIcon() {
      return h(
        'svg',
        {
          className: 'agyMode_icon',
          viewBox: '0 0 16 16',
          fill: 'none',
          'aria-hidden': 'true',
        },
        h('path', {
          d: 'M8 2L13.5 12.2H9.8L8 8.7L6.2 12.2H2.5L8 2Z',
          stroke: 'currentColor',
          strokeWidth: '1.35',
          strokeLinejoin: 'round',
        }),
      )
    }

    function AgyModeSwitch(props) {
      const { useProjection, useSession, togglePlanMode, t } = props
      const agentPreset = useProjection('agentPreset')
      const modeState = useProjection('agyAgentMode')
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

      // Strictly render ONLY when the current session's preset is `"agy"` (never on standard/cordis/codex)!
      if (agentPreset !== 'agy' || subagent !== null) {
        return null
      }

      const isPlan = modeState === undefined ? false : modeState.mode === 'plan'
      const isPending = Boolean(modeState && modeState.pending) || busy
      const translate = typeof t === 'function' ? t : (k) => EN_DICT[k] || k

      const onToggle = () => {
        if (isPending || removed) return
        const nextPlan = !isPlan
        setBusy(true)
        setError(null)
        togglePlanMode(nextPlan).then(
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

      return h(
        'span',
        { className: 'agyMode_wrap' },
        h(
          'button',
          {
            type: 'button',
            role: 'switch',
            'aria-checked': isPlan,
            'aria-label': translate('mode.aria'),
            title: isPlan ? translate('mode.plan.title') : translate('mode.auto.title'),
            className: 'agyMode_btn',
            disabled: isPending || removed,
            onMouseDown: (e) => e.preventDefault(),
            onClick: onToggle,
          },
          h(PrismIcon, null),
          h('span', { className: 'agyMode_label' }, translate(isPlan ? 'mode.plan' : 'mode.auto')),
          h('span', { className: 'agyMode_dot', 'aria-hidden': 'true' }),
        ),
        error !== null
          ? h(
              'span',
              {
                className: 'agyMode_err',
                role: 'status',
                title: error,
              },
              translate('mode.failed'),
            )
          : null,
      )
    }

    const MAX_VISIBLE_STEPS = 7

    function formatTemplate(template, params) {
      let out = String(template || '')
      if (!params) return out
      for (const key of Object.keys(params)) {
        out = out.replaceAll('{' + key + '}', String(params[key]))
      }
      return out
    }

    function stepStatusGlyph(status) {
      if (status === 'done') return '✓'
      if (status === 'in_progress') return '●'
      if (status === 'skipped') return '–'
      if (status === 'failed') return '✕'
      return '○'
    }

    function computeStepsWindow(steps) {
      if (steps.length <= MAX_VISIBLE_STEPS) {
        return { start: 0, end: steps.length, earlier: 0, more: 0 }
      }
      let anchor = steps.findIndex((s) => s.status === 'in_progress')
      if (anchor === -1) {
        anchor = steps.findIndex((s) => s.status === 'pending')
      }
      if (anchor === -1) {
        anchor = steps.length - 1
      }
      let start = Math.max(0, anchor - 2)
      let end = Math.min(steps.length, start + MAX_VISIBLE_STEPS)
      if (end - start < MAX_VISIBLE_STEPS) {
        start = Math.max(0, end - MAX_VISIBLE_STEPS)
      }
      return {
        start,
        end,
        earlier: start,
        more: steps.length - end,
      }
    }

    /**
     * Live `update_steps` checklist dock above the composer bar (`agy 1.5.16`):
     * - Strictly rendered ONLY when `agentPreset === 'agy'` (and not a subagent);
     * - Shows `N/M steps` (plus any skipped / failed counts) and an open checklist of up to
     *   7 steps (`⋮ N earlier` / `⋮ N more` on longer lists);
     * - Auto-hides once all steps finish (zero `pending` and zero `in_progress`).
     */
    function AgyStepsDock(props) {
      const { useProjection, useSession, t } = props
      const agentPreset = useProjection('agentPreset')
      const steps = useProjection('agySteps')
      const subagent = useSession ? useSession((s) => s.subagent) : null
      const [collapsed, setCollapsed] = React.useState(false)

      if (agentPreset !== 'agy' || subagent !== null) {
        return null
      }
      if (!Array.isArray(steps) || steps.length === 0) {
        return null
      }

      const hasUnfinished = steps.some(
        (s) => s && (s.status === 'pending' || s.status === 'in_progress'),
      )
      if (!hasUnfinished) {
        return null
      }

      const translate = (key, params) => {
        const raw = typeof t === 'function' ? t(key, params) : EN_DICT[key] || key
        return formatTemplate(raw, params)
      }

      const doneCount = steps.filter((s) => s.status === 'done').length
      const skippedCount = steps.filter((s) => s.status === 'skipped').length
      const failedCount = steps.filter((s) => s.status === 'failed').length
      const activeStep = steps.find((s) => s.status === 'in_progress') || null
      const metaParts = []
      if (skippedCount > 0) metaParts.push(translate('steps.skipped', { count: skippedCount }))
      if (failedCount > 0) metaParts.push(translate('steps.failed', { count: failedCount }))

      const win = computeStepsWindow(steps)
      const visibleSteps = steps.slice(win.start, win.end)

      return h(
        'section',
        {
          className: 'agySteps_dock',
          'data-testid': 'agy-steps-dock',
          'aria-label': translate('steps.aria'),
        },
        h(
          'button',
          {
            type: 'button',
            className: 'agySteps_header',
            'aria-expanded': !collapsed,
            onClick: () => setCollapsed((v) => !v),
          },
          h(
            'span',
            { className: 'agySteps_summary' },
            translate('steps.count', { done: doneCount, total: steps.length }),
          ),
          metaParts.length > 0
            ? h('span', { className: 'agySteps_meta' }, '· ' + metaParts.join(' · '))
            : null,
          collapsed && activeStep
            ? h('span', { className: 'agySteps_activeTitle' }, activeStep.title)
            : null,
          h('span', { className: 'agySteps_chevron', 'aria-hidden': 'true' }, collapsed ? '▸' : '▾'),
        ),
        !collapsed
          ? h(
              'ul',
              { className: 'agySteps_list' },
              win.earlier > 0
                ? h(
                    'li',
                    { className: 'agySteps_ellipsis', key: '__earlier__' },
                    translate('steps.earlier', { count: win.earlier }),
                  )
                : null,
              ...visibleSteps.map((step, idx) =>
                h(
                  'li',
                  {
                    key: String(win.start + idx) + ':' + step.title,
                    className: 'agySteps_item',
                    'data-status': step.status,
                  },
                  h(
                    'span',
                    {
                      className: 'agySteps_glyph',
                      role: 'img',
                      'aria-label': translate('steps.status.' + step.status),
                    },
                    stepStatusGlyph(step.status),
                  ),
                  h('span', { className: 'agySteps_title', title: step.title }, step.title),
                ),
              ),
              win.more > 0
                ? h(
                    'li',
                    { className: 'agySteps_ellipsis', key: '__more__' },
                    translate('steps.more', { count: win.more }),
                  )
                : null,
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
            styleEl.dataset.plugin = '@local/dsh-agy-mode'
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
        }, 'agy-mode: switch styles')

        ctx.effect(() => {
          const offEn = ctx.locale.register(LOCALE_NS, 'en', EN_DICT)
          const offZh = ctx.locale.register(LOCALE_NS, 'zh', ZH_DICT)
          return () => {
            if (typeof offEn === 'function') offEn()
            if (typeof offZh === 'function') offZh()
          }
        }, 'agy-mode: switch locales')

        const tBound = ctx.locale.bind(LOCALE_NS)

        ctx.slots.inject('conversation.input.dock', () =>
          ctx.slots.register(
            {
              name: 'conversation.input.dock',
              id: 'agy-steps',
              order: 0,
              locale: LOCALE_NS,
            },
            AgyStepsDock,
          ),
        )

        ctx.slots.inject('conversation.input.left', () =>
          ctx.slots.register(
            {
              name: 'conversation.input.left',
              id: 'agy-mode-switch',
              order: 11,
              label: () => tBound('mode.auto'),
              locale: LOCALE_NS,
              inject: (sessionId) => ({
                togglePlanMode: async (nextPlan) => {
                  const cmdLine = nextPlan ? '/agy-mode plan' : '/agy-mode auto'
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
            AgyModeSwitch,
          ),
        )

        // Strip `<USER_REQUEST>` / `<ADDITIONAL_METADATA>` / `<USER_SETTINGS_CHANGE>` wire tags
        // from Web UI user bubbles & copy actions (including historical turns), while keeping
        // the exact outbound LLM wire payload 100% byte-identical to `agy 1.5.9`!
        ctx.inject(['uiConversation'], () => {
          const ui = ctx.get('uiConversation')
          if (ui && ui.userText) {
            ctx.slots.inject('conversation.user.text.node', () => {
              const offPrefixNode = ctx.slots.register(
                { name: 'conversation.user.text.node', key: AGY_ENVELOPE_PREFIX_NODE },
                EmptyEnvelopeNode,
              )
              const offSuffixNode = ctx.slots.register(
                { name: 'conversation.user.text.node', key: AGY_ENVELOPE_SUFFIX_NODE },
                EmptyEnvelopeNode,
              )
              const offPrefixRule = ui.userText.register(agyEnvelopePrefixRule)
              const offSuffixRule = ui.userText.register(agyEnvelopeSuffixRule)
              return () => {
                offSuffixRule()
                offPrefixRule()
                offSuffixNode()
                offPrefixNode()
              }
            })
          }

          if (typeof ctx.slots.entries === 'function' && typeof ctx.slots.subscribe === 'function') {
            ctx.slots.inject('conversation.chat.node', () => {
              const patched = new Map()
              const patchUserNodes = () => {
                for (const entry of ctx.slots.entries('conversation.chat.node')) {
                  const k = entry && entry.options ? entry.options.key : undefined
                  if ((k !== 'user' && k !== 'steering') || patched.has(entry)) continue
                  const Original = entry.component
                  function AgyCleanUserBubble(props) {
                    const blocks =
                      props.node && props.node.data && Array.isArray(props.node.data.content)
                        ? props.node.data.content
                        : null
                    if (!blocks) {
                      return h(Original, props)
                    }
                    let changed = false
                    const cleanBlocks = blocks.map((b) => {
                      if (!b || b.type !== 'text' || typeof b.text !== 'string') return b
                      const unwrapped = unwrapAgyEnvelopeText(b.text)
                      if (unwrapped === b.text) return b
                      changed = true
                      return { ...b, text: unwrapped }
                    })
                    if (!changed) return h(Original, props)
                    return h(Original, {
                      ...props,
                      node: {
                        ...props.node,
                        data: {
                          ...props.node.data,
                          content: cleanBlocks,
                        },
                      },
                    })
                  }
                  entry.component = AgyCleanUserBubble
                  patched.set(entry, { original: Original, wrapped: AgyCleanUserBubble })
                }
              }
              patchUserNodes()
              const offSub = ctx.slots.subscribe('conversation.chat.node', patchUserNodes)
              return () => {
                offSub()
                for (const [entry, rec] of patched.entries()) {
                  if (entry.component === rec.wrapped) {
                    entry.component = rec.original
                  }
                }
              }
            })
          }
        })
      },
    }
  },
})
