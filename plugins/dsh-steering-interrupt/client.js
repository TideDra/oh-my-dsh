window.__ModuleLoader__.load({
  id: '@local/dsh-steering-interrupt',
  factory(require) {
    const React = require('react')
    const { createPortal } = require('react-dom')
    const h = React.createElement
    const ns = 'steering-interrupt'

    function Interrupt({ call, interrupt, messageId, t, multiple }) {
      const [status, setStatus] = React.useState('idle')
      const label = t('stop') + (multiple ? ' · ' + call.name + ' #' + call.seq : '')
      return h('button', {
        type: 'button', title: t('hint') + ' · ' + call.name,
        disabled: status === 'busy', 'data-steering-interrupt': call.name,
        style: {
          color: 'var(--dsw-alias-label-secondary)', background: 'var(--dsw-alias-bg-layer-2)',
          border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 6, padding: '4px 9px',
          fontSize: 12, cursor: status === 'busy' ? 'wait' : 'pointer',
        },
        async onClick() {
          setStatus('busy')
          try {
            if (await interrupt(call.seq, messageId)) return
          } catch {}
          setStatus('failed')
        },
      }, status === 'busy' ? t('stopping') : status === 'failed' ? t('retry') : label)
    }

    // DSH 0.2.3-alpha.4 omits user-actions on pending rows. Use the scoped
    // conversation as a mount boundary and portal only to pending bubbles.
    function Bubbles({ messages, calls, interrupt, t }) {
      const anchor = React.useRef(null)
      const [rows, setRows] = React.useState([])
      React.useEffect(() => {
        const root = anchor.current?.closest('[data-conversation-content]')
        if (!root) return
        const refresh = () => {
          const next = Array.from(root.querySelectorAll('[data-chat-flow] [data-pending-steering]'))
            .filter(row => row.closest('[data-conversation-content]') === root)
          setRows(old => old.length === next.length && old.every((r, i) => r === next[i]) ? old : next)
        }
        refresh()
        const observer = new MutationObserver(refresh)
        observer.observe(root, { childList: true, subtree: true })
        return () => observer.disconnect()
      }, [])
      // Optimistic echoes can precede inbox admission. Wait for matching rows.
      return h(React.Fragment, null, h('span', { hidden: true, ref: anchor }),
        rows.length === messages.length && rows.map((row, i) => createPortal(
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 4 } },
            calls.map(call => h(Interrupt, {
              key: call.seq, call, interrupt, messageId: messages[i].id, t, multiple: calls.length > 1,
            }))), row, messages[i].id)))
    }

    function PendingActions({ useProjection, interrupt, t }) {
      const calls = useProjection('steeringCalls')
      const inbox = useProjection('inbox')
      const messages = inbox?.['next-step']?.filter(m => m.source.kind === 'user')
      if (!messages?.length || !calls?.length) return null
      return h(Bubbles, { calls, messages, interrupt, t })
    }

    return {
      inject: ['slots', 'locale', 'remote', 'remote.commands'],
      apply(ctx) {
        ctx.effect(() => {
          const en = ctx.locale.register(ns, 'en', {
            stop: 'Interrupt command', hint: 'Request cancellation of this tool call',
            stopping: 'Interrupting…', retry: 'Interrupt failed. Retry',
          })
          const zh = ctx.locale.register(ns, 'zh', {
            stop: '中断当前命令', hint: '请求取消这次工具调用',
            stopping: '正在中断…', retry: '中断失败，点击重试',
          })
          return () => { en?.(); zh?.() }
        })
        ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
          name: 'conversation.input.overlay', id: ns, locale: ns,
          inject: sessionId => ({
            async interrupt(seq, id) {
              const res = await ctx.remote.commands.execute(sessionId, '/interrupt-tool ' + seq + ' ' + id, [])
              return res.ok && res.value?.result?.kind === 'success'
            },
          }),
        }, PendingActions))
      },
    }
  },
})
