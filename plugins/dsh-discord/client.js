window.__ModuleLoader__.load({
  id: '@local/dsh-discord',
  factory(require) {
    const React = require('react');
    const ReactDOM = require('react-dom');
    const {
      createElement: h,
      Component,
      Fragment,
      useCallback,
      useEffect,
      useLayoutEffect,
      useMemo,
      useRef,
      useState,
      useSyncExternalStore,
    } = React;

    // ===== 01-styles.js =====
const STYLE_ID = 'dsh-discord-styles';
const STYLES = `
/* ===== Authentic Discord Palette (Light + Ash/Onyx Dark) ===== */
.dsh-dc-root {
  --dc-bg-sidebar: #f2f3f5;
  --dc-bg-userbar: #ebedef;
  --dc-bg-chat: #ffffff;
  --dc-bg-composer: #ebedef;
  --dc-bg-input-inset: #e3e5e8;
  --dc-bg-elevated: #ffffff;
  --dc-bg-code: #f2f3f5;
  --dc-bg-hover: rgba(6, 6, 7, 0.055);
  --dc-bg-active: rgba(6, 6, 7, 0.09);
  --dc-bg-msg-hover: rgba(6, 6, 7, 0.024);
  --dc-border: rgba(6, 6, 7, 0.085);
  --dc-border-strong: rgba(6, 6, 7, 0.16);
  --dc-text-primary: #313338;
  --dc-text-strong: #060607;
  --dc-text-muted: #5c5e66;
  --dc-text-faint: #80848e;
  --dc-icon: #4e5058;
  --dc-icon-hover: #060607;
  --dc-blurple: #5865f2;
  --dc-blurple-hover: #4752c4;
  --dc-mention-bg: rgba(88, 101, 242, 0.14);
  --dc-mention-fg: #4752c4;
  --dc-intro-circle: #e3e5e8;
  --dc-spine: #b5bac1;
  --dc-scrollbar: rgba(6, 6, 7, 0.18);

  position: fixed;
  inset: 0;
  z-index: 880;
  display: flex;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  pointer-events: auto;
  background: var(--dc-bg-chat);
  color: var(--dc-text-primary);
  font-family: "gg sans", "Noto Sans", "Helvetica Neue", Helvetica, Arial, sans-serif;
  -webkit-font-smoothing: antialiased;
  box-sizing: border-box;
}
body[data-ds-dark-theme] .dsh-dc-root {
  --dc-bg-sidebar: #121214;
  --dc-bg-userbar: #0e0e10;
  --dc-bg-chat: #1a1a1e;
  --dc-bg-composer: #222327;
  --dc-bg-input-inset: #111214;
  --dc-bg-elevated: #232428;
  --dc-bg-code: #111214;
  --dc-bg-hover: rgba(255, 255, 255, 0.055);
  --dc-bg-active: rgba(255, 255, 255, 0.095);
  --dc-bg-msg-hover: rgba(255, 255, 255, 0.025);
  --dc-border: rgba(255, 255, 255, 0.07);
  --dc-border-strong: rgba(255, 255, 255, 0.13);
  --dc-text-primary: #dbdee1;
  --dc-text-strong: #f2f3f5;
  --dc-text-muted: #949ba4;
  --dc-text-faint: #72767d;
  --dc-icon: #949ba4;
  --dc-icon-hover: #f2f3f5;
  --dc-mention-bg: rgba(88, 101, 242, 0.24);
  --dc-mention-fg: #c9cdfb;
  --dc-intro-circle: #2b2d31;
  --dc-spine: #4e5058;
  --dc-scrollbar: rgba(255, 255, 255, 0.16);
}
.dsh-dc-root *, .dsh-dc-root *::before, .dsh-dc-root *::after {
  box-sizing: border-box;
}
.dsh-dc-root ::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}
.dsh-dc-root ::-webkit-scrollbar-track {
  background: transparent;
}
.dsh-dc-root ::-webkit-scrollbar-thumb {
  background: var(--dc-scrollbar);
  border-radius: 999px;
}
.dsh-dc-shell-cols {
  display: flex;
  flex: 1 1 0;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  position: relative;
}

/* ===== Left Sidebar (Authentic 248px Discord Channel Column) ===== */
.dsh-dc-left {
  width: 248px;
  min-width: 220px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  background: var(--dc-bg-sidebar);
  border-right: 1px solid var(--dc-border);
  overflow: hidden;
}
.dsh-dc-left[data-hidden="true"] {
  display: none;
}
.dsh-dc-brand {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 48px;
  padding: 0 12px 0 14px;
  border-bottom: 1px solid var(--dc-border);
  flex-shrink: 0;
}
.dsh-dc-brand-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.dsh-dc-brand-badge {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  background: var(--dc-blurple);
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.dsh-dc-brand-title {
  font-size: 15px;
  font-weight: 700;
  color: var(--dc-text-strong);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dsh-dc-brand-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}
.dsh-dc-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: var(--dc-icon);
  cursor: pointer;
  padding: 0;
  flex-shrink: 0;
  transition: background-color 100ms ease, color 100ms ease;
}
.dsh-dc-icon-btn:hover {
  background: var(--dc-bg-hover);
  color: var(--dc-icon-hover);
}
.dsh-dc-left-scroll {
  flex: 1 1 0;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 8px 14px;
}
.dsh-dc-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 4px 4px 6px;
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.03em;
  color: var(--dc-text-muted);
  user-select: none;
}
.dsh-dc-section-head:hover {
  color: var(--dc-text-primary);
}
.dsh-dc-channel-row {
  position: relative;
  width: 100%;
  height: 34px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 8px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--dc-text-muted);
  text-align: left;
  cursor: pointer;
  margin-bottom: 1px;
  transition: background-color 90ms ease, color 90ms ease;
}
.dsh-dc-channel-row:hover {
  background: var(--dc-bg-hover);
  color: var(--dc-text-primary);
}
.dsh-dc-channel-row[data-active="true"] {
  background: var(--dc-bg-active);
  color: var(--dc-text-strong);
}
.dsh-dc-channel-row[data-unread="true"] {
  color: var(--dc-text-strong);
  font-weight: 600;
}
.dsh-dc-channel-hash {
  color: var(--dc-text-faint);
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}
.dsh-dc-channel-row[data-active="true"] .dsh-dc-channel-hash,
.dsh-dc-channel-row:hover .dsh-dc-channel-hash {
  color: var(--dc-text-muted);
}
.dsh-dc-channel-name {
  flex: 1 1 0;
  min-width: 0;
  font-size: 14px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dsh-dc-channel-row[data-active="true"] .dsh-dc-channel-name {
  font-weight: 600;
}
.dsh-dc-channel-hover-act {
  display: none;
  align-items: center;
  color: var(--dc-icon);
  flex-shrink: 0;
}
.dsh-dc-channel-row:hover .dsh-dc-channel-hover-act,
.dsh-dc-channel-row[data-active="true"] .dsh-dc-channel-hover-act {
  display: inline-flex;
}
.dsh-dc-unread {
  min-width: 17px;
  height: 17px;
  padding: 0 5px;
  border-radius: 999px;
  background: #da373c;
  color: #fff;
  font-size: 11px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.dsh-dc-typing-dot-mini {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #23a55a;
  animation: dshDcPulse 1.1s infinite;
  flex-shrink: 0;
}
.dsh-dc-friends-divider {
  margin: 12px 6px 6px;
  border-top: 1px solid var(--dc-border);
}
.dsh-dc-search-wrap {
  position: relative;
  display: flex;
  align-items: center;
  margin: 4px 2px 8px;
}
.dsh-dc-search-icon {
  position: absolute;
  left: 8px;
  color: var(--dc-text-faint);
  pointer-events: none;
  display: inline-flex;
}
.dsh-dc-search {
  width: 100%;
  height: 28px;
  padding: 0 24px 0 26px;
  border-radius: 6px;
  border: 1px solid var(--dc-border);
  background: var(--dc-bg-input-inset);
  color: var(--dc-text-primary);
  font-size: 12.5px;
  outline: none;
}
.dsh-dc-search::placeholder {
  color: var(--dc-text-faint);
}
.dsh-dc-search:focus {
  border-color: var(--dc-border-strong);
}
.dsh-dc-search-clear {
  position: absolute;
  right: 4px;
  width: 18px;
  height: 18px;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--dc-text-muted);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
}
.dsh-dc-ws-group {
  margin-bottom: 8px;
}
.dsh-dc-ws-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 4px 4px 3px 6px;
  border-radius: 4px;
  cursor: pointer;
  user-select: none;
  color: var(--dc-text-muted);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.dsh-dc-ws-head:hover {
  color: var(--dc-text-primary);
}
.dsh-dc-ws-head-left {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  flex: 1 1 0;
}
.dsh-dc-ws-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dsh-dc-friend-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 5px 8px;
  border-radius: 6px;
  cursor: pointer;
  margin-bottom: 1px;
  color: var(--dc-text-muted);
  transition: background-color 90ms ease, color 90ms ease;
}
.dsh-dc-friend-row:hover {
  background: var(--dc-bg-hover);
  color: var(--dc-text-primary);
}
.dsh-dc-friend-row[data-active="true"] {
  background: var(--dc-bg-active);
  color: var(--dc-text-strong);
}
.dsh-dc-row-text {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.dsh-dc-row-title {
  font-size: 13.5px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dsh-dc-friend-row[data-active="true"] .dsh-dc-row-title {
  font-weight: 600;
  color: var(--dc-text-strong);
}
.dsh-dc-row-sub {
  font-size: 11.5px;
  color: var(--dc-text-faint);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dsh-dc-friend-actions {
  display: none;
  align-items: center;
  gap: 1px;
  flex-shrink: 0;
}
.dsh-dc-friend-row:hover .dsh-dc-friend-actions {
  display: inline-flex;
}
.dsh-dc-in-group-tag {
  font-size: 10px;
  font-weight: 600;
  padding: 0 4px;
  border-radius: 3px;
  background: var(--dc-mention-bg);
  color: var(--dc-mention-fg);
  flex-shrink: 0;
}
.dsh-dc-avatar-wrap {
  position: relative;
  display: inline-flex;
  flex-shrink: 0;
}
.dsh-dc-status-dot {
  position: absolute;
  right: -2px;
  bottom: -2px;
  width: 11px;
  height: 11px;
  border-radius: 50%;
  border: 2.5px solid var(--dc-bg-sidebar);
  background: #80848e;
}
.dsh-dc-status-dot[data-status="online"] { background: #23a55a; }
.dsh-dc-status-dot[data-status="running"] { background: #f0b232; animation: dshDcPulse 1.2s infinite; }

/* Bottom User Bar (Classic Discord Footer Panel) */
.dsh-dc-userbar {
  height: 52px;
  padding: 0 8px 0 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  background: var(--dc-bg-userbar);
  border-top: 1px solid var(--dc-border);
  flex-shrink: 0;
}
.dsh-dc-userbar-me {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}
.dsh-dc-userbar-name {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--dc-text-strong);
  line-height: 1.2;
}
.dsh-dc-userbar-status {
  font-size: 11px;
  color: var(--dc-text-muted);
  line-height: 1.2;
}
.dsh-dc-userbar-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}
.dsh-dc-exit-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--dc-border-strong);
  background: transparent;
  color: var(--dc-text-primary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}
.dsh-dc-exit-btn:hover {
  background: var(--dc-bg-hover);
}

/* ===== Main Chat Area (Full-Width Discord Canvas) ===== */
.dsh-dc-center {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: var(--dc-bg-chat);
  overflow: hidden;
  position: relative;
}
.dsh-dc-chat-header {
  height: 48px;
  padding: 0 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  border-bottom: 1px solid var(--dc-border);
  background: var(--dc-bg-chat);
  flex-shrink: 0;
  z-index: 10;
}
.dsh-dc-chat-header-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 0;
}
.dsh-dc-header-hash {
  color: var(--dc-text-faint);
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}
.dsh-dc-header-name {
  font-size: 15px;
  font-weight: 700;
  color: var(--dc-text-strong);
  white-space: nowrap;
  flex-shrink: 0;
}
.dsh-dc-header-sep {
  width: 1px;
  height: 18px;
  background: var(--dc-border-strong);
  margin: 0 4px;
  flex-shrink: 0;
}
.dsh-dc-header-topic {
  font-size: 13px;
  color: var(--dc-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}
.dsh-dc-chat-header-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.dsh-dc-header-search-wrap {
  position: relative;
  display: flex;
  align-items: center;
  width: 180px;
  margin-left: 4px;
}
.dsh-dc-header-search {
  width: 100%;
  height: 26px;
  padding: 0 24px 0 9px;
  border-radius: 5px;
  border: 1px solid var(--dc-border);
  background: var(--dc-bg-input-inset);
  color: var(--dc-text-primary);
  font-size: 12.5px;
  outline: none;
  transition: width 160ms ease, border-color 120ms ease;
}
.dsh-dc-header-search:focus {
  border-color: var(--dc-border-strong);
}
.dsh-dc-header-search-icon {
  position: absolute;
  right: 7px;
  color: var(--dc-text-faint);
  pointer-events: none;
  display: inline-flex;
}
.dsh-dc-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 20px;
  padding: 0 7px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 500;
  background: var(--dc-bg-hover);
  color: var(--dc-text-muted);
  white-space: nowrap;
  flex-shrink: 0;
}
.dsh-dc-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 12px;
  border-radius: 6px;
  border: 1px solid var(--dc-border-strong);
  background: transparent;
  color: var(--dc-text-primary);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 100ms ease;
}
.dsh-dc-btn:hover:not(:disabled) {
  background: var(--dc-bg-hover);
}
.dsh-dc-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.dsh-dc-btn-primary {
  background: var(--dc-blurple);
  border-color: transparent;
  color: #fff;
}
.dsh-dc-btn-primary:hover:not(:disabled) {
  background: var(--dc-blurple-hover);
}
.dsh-dc-btn-danger {
  border-color: rgba(218, 55, 60, 0.45);
  color: #da373c;
}
.dsh-dc-btn-danger:hover:not(:disabled) {
  background: rgba(218, 55, 60, 0.12);
}

/* ===== Authentic Full-Width Message Feed ===== */
.dsh-dc-messages {
  flex: 1 1 0;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 16px 0 18px;
  display: block;
}
.dsh-dc-channel-intro {
  padding: 20px 24px 18px 20px;
  margin-bottom: 4px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}
.dsh-dc-channel-intro-circle {
  width: 68px;
  height: 68px;
  border-radius: 50%;
  background: var(--dc-intro-circle);
  color: var(--dc-text-strong);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 4px;
}
.dsh-dc-channel-intro-title {
  font-size: 30px;
  font-weight: 800;
  color: var(--dc-text-strong);
  letter-spacing: -0.02em;
  line-height: 1.2;
}
.dsh-dc-channel-intro-sub {
  font-size: 14px;
  color: var(--dc-text-muted);
  line-height: 1.45;
}
.dsh-dc-date-sep {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 18px 16px 8px;
  color: var(--dc-text-faint);
  font-size: 12px;
  font-weight: 600;
  user-select: none;
}
.dsh-dc-date-sep::before,
.dsh-dc-date-sep::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--dc-border);
}
.dsh-dc-sys-msg {
  padding: 6px 20px 6px 72px;
  font-size: 13px;
  color: var(--dc-text-muted);
  display: flex;
  align-items: center;
  gap: 8px;
}
.dsh-dc-msg {
  position: relative;
  display: block;
  flex-shrink: 0;
  padding: 4px 48px 4px 72px;
  margin-top: 16px;
  min-height: 44px;
  transition: background-color 70ms ease;
}
.dsh-dc-msg[data-compact="true"] {
  margin-top: 0;
  min-height: 22px;
}
.dsh-dc-msg:hover {
  background: var(--dc-bg-msg-hover);
}
.dsh-dc-msg-avatar {
  position: absolute;
  left: 16px;
  top: 2px;
  cursor: pointer;
}
.dsh-dc-msg[data-has-reply="true"] .dsh-dc-msg-avatar {
  top: 24px;
}
.dsh-dc-msg-compact-time {
  position: absolute;
  left: 0;
  top: 4px;
  width: 60px;
  text-align: right;
  font-size: 10.5px;
  color: var(--dc-text-faint);
  opacity: 0;
  user-select: none;
  font-variant-numeric: tabular-nums;
}
.dsh-dc-msg:hover .dsh-dc-msg-compact-time {
  opacity: 1;
}

/* Authentic Discord Curved Reply Spine */
.dsh-dc-reply-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 5px;
  height: 20px;
  margin-bottom: 3px;
  font-size: 13px;
  color: var(--dc-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dsh-dc-reply-row::before {
  content: '';
  position: absolute;
  left: -37px;
  top: 9px;
  width: 31px;
  height: 12px;
  border-top: 2px solid var(--dc-spine);
  border-left: 2px solid var(--dc-spine);
  border-top-left-radius: 6px;
  pointer-events: none;
}
.dsh-dc-reply-author {
  font-weight: 600;
  color: var(--dc-text-primary);
  opacity: 0.85;
}
.dsh-dc-reply-snippet {
  overflow: hidden;
  text-overflow: ellipsis;
  opacity: 0.78;
}

.dsh-dc-msg-head {
  display: flex;
  align-items: center;
  gap: 6px;
  line-height: 22px;
  margin-bottom: 2px;
}
.dsh-dc-msg-author {
  font-size: 15px;
  font-weight: 600;
  cursor: pointer;
}
.dsh-dc-msg-author:hover {
  text-decoration: underline;
}
/* Iconic Discord "✓ APP" Blurple Badge */
.dsh-dc-app-badge {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 16px;
  padding: 0 4.5px;
  border-radius: 4px;
  background: var(--dc-blurple);
  color: #fff;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.02em;
  line-height: 1;
}
.dsh-dc-msg-time {
  font-size: 12px;
  color: var(--dc-text-faint);
  margin-left: 2px;
  font-variant-numeric: tabular-nums;
}
.dsh-dc-msg-content {
  font-size: 15px;
  line-height: 1.45;
  color: var(--dc-text-primary);
  white-space: pre-wrap;
  word-break: break-word;
}
.dsh-dc-msg-content code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 13px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--dc-bg-code);
  border: 1px solid var(--dc-border);
}
.dsh-dc-code-block {
  margin: 6px 0;
  max-width: 780px;
  border-radius: 6px;
  overflow: hidden;
  border: 1px solid var(--dc-border);
  background: var(--dc-bg-code);
}
.dsh-dc-code-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 10px;
  border-bottom: 1px solid var(--dc-border);
  font-size: 11px;
  font-weight: 600;
  color: var(--dc-text-muted);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.dsh-dc-code-pre {
  margin: 0;
  padding: 10px 12px;
  overflow-x: auto;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 13px;
  line-height: 1.45;
  white-space: pre;
}
.dsh-dc-quote-line {
  display: block;
  padding: 1px 10px;
  margin: 2px 0;
  border-left: 3px solid var(--dc-spine);
  color: var(--dc-text-muted);
}
.dsh-dc-mention {
  display: inline;
  padding: 0 3px;
  border-radius: 4px;
  background: var(--dc-mention-bg);
  color: var(--dc-mention-fg);
  font-weight: 500;
}
.dsh-dc-msg-actions {
  position: absolute;
  top: -14px;
  right: 16px;
  display: none;
  align-items: center;
  gap: 1px;
  padding: 2px;
  border-radius: 6px;
  background: var(--dc-bg-elevated);
  border: 1px solid var(--dc-border-strong);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.22);
  z-index: 5;
}
.dsh-dc-msg:hover .dsh-dc-msg-actions {
  display: inline-flex;
}

/* ===== Authentic Single-Bar Discord Composer ===== */
.dsh-dc-composer-outer {
  padding: 0 16px 0;
  flex-shrink: 0;
  position: relative;
}
.dsh-dc-reply-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 14px;
  border-radius: 8px 8px 0 0;
  background: var(--dc-bg-sidebar);
  border: 1px solid var(--dc-border);
  border-bottom: none;
  font-size: 12.5px;
  color: var(--dc-text-muted);
}
.dsh-dc-composer-bar {
  display: flex;
  align-items: flex-end;
  gap: 10px;
  min-height: 44px;
  padding: 6px 10px 6px 12px;
  border-radius: 8px;
  background: var(--dc-bg-composer);
  border: 1px solid var(--dc-border);
}
.dsh-dc-composer-bar[data-has-reply="true"] {
  border-radius: 0 0 8px 8px;
}
.dsh-dc-composer-plus {
  width: 24px;
  height: 24px;
  margin-bottom: 4px;
  border-radius: 50%;
  border: none;
  background: var(--dc-icon);
  color: var(--dc-bg-composer);
  font-size: 14px;
  font-weight: 800;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 100ms ease;
}
.dsh-dc-composer-plus:hover {
  background: var(--dc-icon-hover);
}
.dsh-dc-textarea {
  flex: 1 1 0;
  min-height: 30px;
  max-height: 180px;
  resize: none;
  border: none;
  outline: none;
  background: transparent;
  color: var(--dc-text-primary);
  font-family: inherit;
  font-size: 15px;
  line-height: 1.45;
  padding: 4px 0;
}
.dsh-dc-textarea::placeholder {
  color: var(--dc-text-faint);
}
.dsh-dc-send-icon-btn {
  width: 32px;
  height: 32px;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: var(--dc-blurple);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 100ms ease, opacity 100ms ease;
}
.dsh-dc-send-icon-btn:hover:not(:disabled) {
  background: var(--dc-bg-hover);
}
.dsh-dc-send-icon-btn:disabled {
  color: var(--dc-text-faint);
  opacity: 0.45;
  cursor: default;
}
.dsh-dc-typing {
  height: 24px;
  padding: 0 18px;
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  color: var(--dc-text-muted);
  flex-shrink: 0;
}
.dsh-dc-typing-dots {
  display: inline-flex;
  gap: 3px;
}
.dsh-dc-typing-dots span {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--dc-text-muted);
  animation: dshDcPulse 1.1s infinite ease-in-out;
}
.dsh-dc-typing-dots span:nth-child(2) { animation-delay: 0.16s; }
.dsh-dc-typing-dots span:nth-child(3) { animation-delay: 0.32s; }
@keyframes dshDcPulse {
  0%, 80%, 100% { opacity: 0.3; transform: scale(0.8); }
  40% { opacity: 1; transform: scale(1.1); }
}
.dsh-dc-mention-menu {
  position: absolute;
  left: 16px;
  right: 16px;
  bottom: calc(100% + 6px);
  max-height: 240px;
  overflow-y: auto;
  border-radius: 8px;
  background: var(--dc-bg-elevated);
  border: 1px solid var(--dc-border-strong);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3);
  padding: 6px;
  z-index: 30;
}
.dsh-dc-mention-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--dc-text-primary);
  text-align: left;
  cursor: pointer;
}
.dsh-dc-mention-item[data-selected="true"],
.dsh-dc-mention-item:hover {
  background: var(--dc-bg-active);
}

/* ===== Responsive ===== */
.dsh-dc-drawer-backdrop {
  position: absolute;
  inset: 0;
  z-index: 40;
  background: rgba(0, 0, 0, 0.5);
}
@media (max-width: 780px) {
  .dsh-dc-left[data-drawer="true"] {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    z-index: 50;
    width: min(280px, 84vw);
    box-shadow: 8px 0 28px rgba(0, 0, 0, 0.4);
  }
  .dsh-dc-header-search-wrap {
    display: none;
  }
}

/* ===== DM Container & Home ===== */
.dsh-dc-dm-container {
  flex: 1 1 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--dsw-alias-bg-base, var(--dc-bg-chat));
}
.dsh-dc-dm-chat-view {
  flex: 1 0 auto;
  min-height: auto;
  display: flex;
  flex-direction: column;
}
.dsh-dc-home {
  flex: 1 1 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 32px 24px;
  text-align: center;
}
.dsh-dc-home-card {
  max-width: 480px;
  width: 100%;
  padding: 28px;
  border-radius: 12px;
  background: var(--dc-bg-sidebar);
  border: 1px solid var(--dc-border);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}

/* ===== Modals (Clean Discord Dialog Style) ===== */
.dsh-dc-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1300;
  background: rgba(0, 0, 0, 0.65);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 18px;
  pointer-events: auto;
}
.dsh-dc-modal {
  width: 100%;
  max-width: 480px;
  max-height: 84vh;
  display: flex;
  flex-direction: column;
  background: var(--dc-bg-elevated, var(--dsw-alias-bg-overlay, #232428));
  color: var(--dc-text-primary, var(--dsw-alias-label-primary, #f2f3f5));
  border: 1px solid var(--dc-border-strong, rgba(128,128,128,0.25));
  border-radius: 10px;
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.45);
  overflow: hidden;
}
.dsh-dc-modal-head {
  padding: 16px 18px;
  border-bottom: 1px solid var(--dc-border, rgba(128,128,128,0.16));
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 16px;
  font-weight: 700;
  color: var(--dc-text-strong, inherit);
}
.dsh-dc-modal-body {
  padding: 16px 18px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.dsh-dc-modal-foot {
  padding: 12px 18px;
  background: var(--dc-bg-sidebar, rgba(0,0,0,0.08));
  border-top: 1px solid var(--dc-border, rgba(128,128,128,0.16));
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}
.dsh-dc-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.dsh-dc-label {
  font-size: 11.5px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.02em;
  color: var(--dc-text-muted, #949ba4);
}
.dsh-dc-input, .dsh-dc-select {
  width: 100%;
  padding: 9px 11px;
  border-radius: 6px;
  border: 1px solid var(--dc-border-strong, rgba(128,128,128,0.28));
  background: var(--dc-bg-input-inset, rgba(0,0,0,0.16));
  color: var(--dc-text-primary, inherit);
  font-size: 14px;
  outline: none;
}
.dsh-dc-input:focus, .dsh-dc-select:focus {
  border-color: var(--dc-blurple, #5865f2);
}
.dsh-dc-member-picker {
  max-height: 240px;
  overflow-y: auto;
  border: 1px solid var(--dc-border, rgba(128,128,128,0.2));
  border-radius: 6px;
  padding: 6px;
  background: var(--dc-bg-input-inset, rgba(0,0,0,0.12));
}
.dsh-dc-pick-row {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 6px 8px;
  border-radius: 5px;
  cursor: pointer;
}
.dsh-dc-pick-row:hover {
  background: var(--dc-bg-hover, rgba(128,128,128,0.14));
}
.dsh-dc-swatches {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.dsh-dc-swatch {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  border: 2px solid transparent;
  cursor: pointer;
}
.dsh-dc-swatch[data-selected="true"] {
  border-color: #fff;
  box-shadow: 0 0 0 2px #5865f2;
}

/* ===== Toast & Native Context Menu ===== */
.dsh-dc-toast {
  position: fixed;
  bottom: 24px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 1500;
  padding: 8px 16px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-overlay, #1e1f22);
  color: var(--dsw-alias-label-primary, #f2f3f5);
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.28));
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3);
  font-size: 13px;
  pointer-events: none;
}
.dsh-dc-ctx-menu-item {
  width: 100%;
  min-height: 36px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border: none;
  border-radius: var(--dsw-radius-md, 8px);
  background: transparent;
  color: var(--dsw-alias-label-primary, inherit);
  font-family: inherit;
  font-size: 13px;
  line-height: 1.4;
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 100ms ease;
}
.dsh-dc-ctx-menu-item:hover,
.dsh-dc-ctx-menu-item:focus-visible {
  background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.06));
  outline: none;
}
.dsh-dc-ctx-menu-item:active {
  background: var(--dsw-alias-interactive-bg-active, rgba(0, 0, 0, 0.1));
}
.dsh-dc-ctx-menu-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  color: #5865f2;
}
.dsh-dc-empty-friends {
  padding: 14px 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--dc-text-muted);
}
`;

function installStyles() {
  if (typeof document === 'undefined') return () => {};
  let el = document.getElementById(STYLE_ID);
  if (!el) {
    el = document.createElement('style');
    el.id = STYLE_ID;
    (document.head || document.documentElement).appendChild(el);
  }
  el.textContent = STYLES;
  return () => {
    const cur = document.getElementById(STYLE_ID);
    if (cur) cur.remove();
  };
}



    // ===== 02-store.js =====
const PLUGIN_ID = 'dsh-discord';
const PANEL_ID = 'dsh-discord';
const API_PREFIX = '/api/local/dsh-discord';
const SIDECHAT_CACHE_KEY = 'dsh-sidechat:registry-cache:v1';
const RECENT_DM_KEY = 'dsh-discord:recent-dms:v1';
const MAX_CLIENT_MESSAGES = 1000;
const NOOP = () => {};

const CLIENT_AVATAR_COLORS = [
  '#5865F2', '#57F287', '#FEE75C', '#EB459E',
  '#ED4245', '#3BA55D', '#FAA61A', '#00AFF4',
  '#9B59B6', '#E67E22', '#1ABC9C', '#E91E63',
  '#3498DB', '#F1C40F', '#FF6B6B', '#7289DA',
];

const CLIENT_AVATAR_STYLES = ['bot', 'cat', 'fox', 'owl', 'orbit', 'gem'];

async function apiRequest(path, options) {
  const res = await fetch(`${API_PREFIX}${path}`, {
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      ...(options?.headers || {}),
    },
    ...options,
  });
  const data = await res.json().catch(() => ({ ok: false }));
  if (!res.ok) {
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  return data;
}

function readSidechatHiddenIds() {
  try {
    const raw = localStorage.getItem(SIDECHAT_CACHE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return new Set(Object.keys(parsed));
    }
  } catch {}
  return new Set();
}

function loadRecentDms() {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_DM_KEY) || '[]');
    if (Array.isArray(parsed)) return parsed.filter((x) => typeof x === 'string' && x).slice(0, 20);
  } catch {}
  return [];
}

function saveRecentDms(list) {
  try {
    localStorage.setItem(RECENT_DM_KEY, JSON.stringify(list.slice(0, 20)));
  } catch {}
}

/**
 * C-M06: Single source of truth for group unreadCount derived from monotonic userReadSeq.
 */
function computeGroupUnread(messages, userReadSeq) {
  if (!Array.isArray(messages) || messages.length === 0) return 0;
  const readSeq = Number.isInteger(userReadSeq) ? userReadSeq : 0;
  let count = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m || m.seq <= readSeq) break;
    if (m.senderType !== 'user' && m.senderType !== 'system') count += 1;
  }
  return count;
}

function normalizeClientGroup(rawGroup, prevGroup) {
  const msgs = Array.isArray(rawGroup?.messages)
    ? rawGroup.messages.slice(-MAX_CLIENT_MESSAGES)
    : [];
  const userReadSeq = Math.max(
    Number.isInteger(prevGroup?.userReadSeq) ? prevGroup.userReadSeq : 0,
    Number.isInteger(rawGroup?.userReadSeq) ? rawGroup.userReadSeq : 0
  );
  return {
    ...rawGroup,
    messages: msgs,
    userReadSeq,
    unreadCount: computeGroupUnread(msgs, userReadSeq),
  };
}

function createDiscordClientStore() {
  let state = {
    active: false,
    connected: false,
    revision: -1,
    friends: [],
    personas: {},
    groups: {},
    preferences: { hideGroupTurnsInDm: true },
    activity: {},
    view: { kind: 'home', id: null },
    recentDms: loadRecentDms(),
    groupDrafts: {}, // C-H03: per-groupId { text, replyTo }
    toast: null,
  };
  let toastTimer = null;
  let sse = null;
  let reconnectTimer = null;
  let disposed = false;
  const markReadTimers = new Map(); // groupId -> { timer, seq }
  const listeners = new Set();

  const notify = () => {
    for (const fn of [...listeners]) fn();
  };

  const setState = (updater) => {
    const next = typeof updater === 'function' ? updater(state) : { ...state, ...updater };
    if (next === state) return;
    state = next;
    notify();
  };

  /**
   * C-M06: Debounced durable mark-read so viewing a group always advances Host userReadSeq.
   */
  const scheduleMarkRead = (groupId, seq) => {
    if (!groupId || !Number.isInteger(seq) || seq <= 0 || disposed) return;
    const existing = markReadTimers.get(groupId);
    if (existing) {
      existing.seq = Math.max(existing.seq, seq);
      return;
    }
    const entry = {
      seq,
      timer: setTimeout(() => {
        markReadTimers.delete(groupId);
        if (disposed) return;
        void apiRequest('/groups/mark-read', {
          method: 'POST',
          body: JSON.stringify({ groupId, seq: entry.seq }),
        }).catch(() => {});
      }, 160),
    };
    markReadTimers.set(groupId, entry);
  };

  /**
   * C-M05: Enforce server monotonic revision barrier on full snapshots so a slow
   * GET /state or createGroup response can NEVER roll back newer SSE updates.
   */
  const applyServerSnapshot = (snap) => {
    if (!snap || typeof snap !== 'object') return;
    const incomingRev = Number.isInteger(snap.revision) ? snap.revision : 0;
    setState((cur) => {
      if (cur.revision >= 0 && incomingRev < cur.revision) {
        return cur;
      }
      const nextGroups = {};
      if (snap.groups && typeof snap.groups === 'object') {
        for (const [gid, g] of Object.entries(snap.groups)) {
          nextGroups[gid] = normalizeClientGroup(g, cur.groups[gid]);
        }
      }
      return {
        ...cur,
        connected: true,
        revision: Math.max(cur.revision, incomingRev),
        friends: Array.isArray(snap.friends) ? snap.friends : cur.friends,
        personas: snap.personas && typeof snap.personas === 'object' ? snap.personas : cur.personas,
        groups: snap.groups && typeof snap.groups === 'object' ? nextGroups : cur.groups,
        preferences: snap.preferences && typeof snap.preferences === 'object'
          ? { ...cur.preferences, ...snap.preferences }
          : cur.preferences,
        activity: snap.activity && typeof snap.activity === 'object' ? snap.activity : cur.activity,
      };
    });
  };

  const syncFromServer = async () => {
    try {
      const data = await apiRequest('/state', { method: 'GET' });
      if (data?.ok) applyServerSnapshot(data);
    } catch (err) {
      console.warn('[dsh-discord] syncFromServer failed:', err);
    }
  };

  const connectSse = () => {
    if (disposed || typeof EventSource === 'undefined') return;
    if (sse) {
      try { sse.close(); } catch {}
      sse = null;
    }
    const es = new EventSource(`${API_PREFIX}/events`, { withCredentials: true });
    sse = es;

    es.addEventListener('state', (ev) => {
      try { applyServerSnapshot(JSON.parse(ev.data)); } catch {}
    });

    es.addEventListener('friend_added', (ev) => {
      try {
        const d = JSON.parse(ev.data);
        setState((cur) => ({
          ...cur,
          revision: Number.isInteger(d.revision) ? Math.max(cur.revision, d.revision) : cur.revision,
          friends: Array.isArray(d.friends)
            ? d.friends
            : d.sessionId && !cur.friends.includes(d.sessionId)
              ? [...cur.friends, d.sessionId]
              : cur.friends,
          personas: d.persona?.sessionId
            ? { ...cur.personas, [d.persona.sessionId]: d.persona }
            : cur.personas,
        }));
      } catch {}
    });

    es.addEventListener('friend_removed', (ev) => {
      try {
        const d = JSON.parse(ev.data);
        setState((cur) => {
          const nextFriends = Array.isArray(d.friends)
            ? d.friends
            : cur.friends.filter((id) => id !== d.sessionId);
          const nextView =
            cur.view.kind === 'dm' && cur.view.id === d.sessionId
              ? { kind: 'home', id: null }
              : cur.view;
          return {
            ...cur,
            revision: Number.isInteger(d.revision) ? Math.max(cur.revision, d.revision) : cur.revision,
            friends: nextFriends,
            view: nextView,
          };
        });
      } catch {}
    });

    es.addEventListener('personas_synced', (ev) => {
      try {
        const d = JSON.parse(ev.data);
        if (d?.personas) {
          setState((cur) => ({
            ...cur,
            revision: Number.isInteger(d.revision) ? Math.max(cur.revision, d.revision) : cur.revision,
            personas: { ...cur.personas, ...d.personas },
          }));
        }
      } catch {}
    });

    es.addEventListener('persona_updated', (ev) => {
      try {
        const d = JSON.parse(ev.data);
        if (d?.persona?.sessionId) {
          setState((cur) => ({
            ...cur,
            revision: Number.isInteger(d.revision) ? Math.max(cur.revision, d.revision) : cur.revision,
            personas: { ...cur.personas, [d.persona.sessionId]: d.persona },
          }));
        }
      } catch {}
    });

    es.addEventListener('group_updated', (ev) => {
      try {
        const d = JSON.parse(ev.data);
        if (d?.group?.id) {
          setState((cur) => ({
            ...cur,
            revision: Number.isInteger(d.revision) ? Math.max(cur.revision, d.revision) : cur.revision,
            groups: {
              ...cur.groups,
              [d.group.id]: normalizeClientGroup(d.group, cur.groups[d.group.id]),
            },
          }));
        }
      } catch {}
    });

    es.addEventListener('group_deleted', (ev) => {
      try {
        const d = JSON.parse(ev.data);
        if (!d?.groupId) return;
        setState((cur) => {
          const nextGroups = { ...cur.groups };
          delete nextGroups[d.groupId];
          const nextDrafts = { ...cur.groupDrafts };
          delete nextDrafts[d.groupId];
          const nextView =
            cur.view.kind === 'group' && cur.view.id === d.groupId
              ? { kind: 'home', id: null }
              : cur.view;
          return {
            ...cur,
            revision: Number.isInteger(d.revision) ? Math.max(cur.revision, d.revision) : cur.revision,
            groups: nextGroups,
            groupDrafts: nextDrafts,
            view: nextView,
          };
        });
      } catch {}
    });

    es.addEventListener('message', (ev) => {
      try {
        const d = JSON.parse(ev.data);
        if (!d?.groupId || !d?.message) return;
        let shouldMarkSeq = 0;
        setState((cur) => {
          const g = cur.groups[d.groupId];
          if (!g) return cur;
          const exists = g.messages?.some((m) => m.id === d.message.id || m.seq === d.message.seq);
          let nextMessages = exists ? g.messages : [...(g.messages || []), d.message];
          // C-M07: Enforce same 1000-message retention bound as Host
          if (nextMessages.length > MAX_CLIENT_MESSAGES) {
            nextMessages = nextMessages.slice(-MAX_CLIENT_MESSAGES);
          }
          const isViewingThis = cur.active && cur.view.kind === 'group' && cur.view.id === d.groupId;
          let nextReadSeq = Math.max(
            Number.isInteger(g.userReadSeq) ? g.userReadSeq : 0,
            Number.isInteger(d.userReadSeq) ? d.userReadSeq : 0
          );
          if (isViewingThis && Number.isInteger(d.message.seq) && d.message.seq > nextReadSeq) {
            nextReadSeq = d.message.seq;
            shouldMarkSeq = d.message.seq;
          }
          return {
            ...cur,
            revision: Number.isInteger(d.revision) ? Math.max(cur.revision, d.revision) : cur.revision,
            groups: {
              ...cur.groups,
              [d.groupId]: {
                ...g,
                messages: nextMessages,
                updatedAt: d.message.createdAt || Date.now(),
                autoChainCount: typeof d.autoChainCount === 'number' ? d.autoChainCount : g.autoChainCount,
                userReadSeq: nextReadSeq,
                unreadCount: computeGroupUnread(nextMessages, nextReadSeq),
              },
            },
          };
        });
        if (shouldMarkSeq > 0) {
          scheduleMarkRead(d.groupId, shouldMarkSeq);
        }
      } catch {}
    });

    es.addEventListener('read_updated', (ev) => {
      try {
        const d = JSON.parse(ev.data);
        if (!d?.groupId) return;
        setState((cur) => {
          const g = cur.groups[d.groupId];
          if (!g) return cur;
          // C-M06: Monotonic readSeq update — never wipe out messages with seq > d.seq
          const nextReadSeq = Math.max(
            Number.isInteger(g.userReadSeq) ? g.userReadSeq : 0,
            Number.isInteger(d.seq) ? d.seq : 0
          );
          return {
            ...cur,
            revision: Number.isInteger(d.revision) ? Math.max(cur.revision, d.revision) : cur.revision,
            groups: {
              ...cur.groups,
              [d.groupId]: {
                ...g,
                userReadSeq: nextReadSeq,
                unreadCount: computeGroupUnread(g.messages, nextReadSeq),
              },
            },
          };
        });
      } catch {}
    });

    es.addEventListener('preferences_updated', (ev) => {
      try {
        const d = JSON.parse(ev.data);
        if (d?.preferences) {
          setState((cur) => ({
            ...cur,
            revision: Number.isInteger(d.revision) ? Math.max(cur.revision, d.revision) : cur.revision,
            preferences: { ...cur.preferences, ...d.preferences },
          }));
        }
      } catch {}
    });

    es.addEventListener('activity', (ev) => {
      try {
        const d = JSON.parse(ev.data);
        if (d?.activity) {
          setState((cur) => ({ ...cur, activity: d.activity }));
        }
      } catch {}
    });

    es.onerror = () => {
      try { es.close(); } catch {}
      if (sse === es) sse = null;
      if (!disposed && !reconnectTimer) {
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          connectSse();
        }, 2500);
      }
    };
  };

  const ensuredIds = new Set();
  let ensureTimer = null;
  let pendingEnsure = new Set();

  const ensurePersonas = (sessionIds) => {
    let added = false;
    for (const sid of sessionIds) {
      if (!sid || ensuredIds.has(sid) || state.personas[sid]) continue;
      pendingEnsure.add(sid);
      added = true;
    }
    if (!added || ensureTimer) return;
    ensureTimer = setTimeout(() => {
      ensureTimer = null;
      const batch = [...pendingEnsure];
      pendingEnsure.clear();
      if (batch.length === 0) return;
      for (const sid of batch) ensuredIds.add(sid);
      void apiRequest('/personas/ensure', {
        method: 'POST',
        body: JSON.stringify({ sessionIds: batch }),
      })
        .then((res) => {
          if (res?.ok && res.personas) {
            setState((cur) => ({
              ...cur,
              revision: Number.isInteger(res.revision) ? Math.max(cur.revision, res.revision) : cur.revision,
              personas: { ...cur.personas, ...res.personas },
            }));
          }
        })
        .catch(() => {
          for (const sid of batch) ensuredIds.delete(sid);
        });
    }, 120);
  };

  return {
    getSnapshot: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    start() {
      disposed = false;
      void syncFromServer();
      connectSse();
    },
    dispose() {
      disposed = true;
      if (sse) {
        try { sse.close(); } catch {}
        sse = null;
      }
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (ensureTimer) {
        clearTimeout(ensureTimer);
        ensureTimer = null;
      }
      if (toastTimer) {
        clearTimeout(toastTimer);
        toastTimer = null;
      }
      for (const entry of markReadTimers.values()) {
        clearTimeout(entry.timer);
      }
      markReadTimers.clear();
      listeners.clear();
    },
    setActive(active) {
      if (state.active === active) return;
      setState((cur) => ({ ...cur, active }));
      if (active && state.view.kind === 'group' && state.view.id) {
        const g = state.groups[state.view.id];
        const latestSeq = g?.messages?.length ? g.messages[g.messages.length - 1].seq : 0;
        if (latestSeq > (g?.userReadSeq ?? 0)) {
          scheduleMarkRead(state.view.id, latestSeq);
        }
      }
    },
    openGroup(groupId) {
      let seqToMark = 0;
      setState((cur) => {
        const g = cur.groups[groupId];
        if (!g) return { ...cur, view: { kind: 'group', id: groupId } };
        const latestSeq = g.messages?.length ? g.messages[g.messages.length - 1].seq : 0;
        const nextReadSeq = Math.max(g.userReadSeq ?? 0, latestSeq);
        if (nextReadSeq > (g.userReadSeq ?? 0)) seqToMark = nextReadSeq;
        return {
          ...cur,
          view: { kind: 'group', id: groupId },
          groups: {
            ...cur.groups,
            [groupId]: {
              ...g,
              userReadSeq: nextReadSeq,
              unreadCount: computeGroupUnread(g.messages, nextReadSeq),
            },
          },
        };
      });
      if (seqToMark > 0) scheduleMarkRead(groupId, seqToMark);
    },
    openDm(sessionId) {
      const nextRecent = [sessionId, ...state.recentDms.filter((id) => id !== sessionId)].slice(0, 20);
      saveRecentDms(nextRecent);
      setState((cur) => ({
        ...cur,
        view: { kind: 'dm', id: sessionId },
        recentDms: nextRecent,
      }));
    },
    openHome() {
      setState((cur) => ({ ...cur, view: { kind: 'home', id: null } }));
    },
    // C-H03 & C-H04: Per-group draft state management
    setGroupDraft(groupId, patch) {
      if (!groupId) return;
      setState((cur) => {
        const prev = cur.groupDrafts[groupId] || { text: '', replyTo: null };
        const next = {
          text: patch.text !== undefined ? patch.text : prev.text,
          replyTo: patch.replyTo !== undefined ? patch.replyTo : prev.replyTo,
        };
        if (next.text === prev.text && next.replyTo === prev.replyTo) return cur;
        return {
          ...cur,
          groupDrafts: { ...cur.groupDrafts, [groupId]: next },
        };
      });
    },
    restoreGroupDraftIfEmpty(groupId, text, replyTo) {
      if (!groupId) return;
      setState((cur) => {
        const prev = cur.groupDrafts[groupId] || { text: '', replyTo: null };
        if (prev.text && prev.text.trim()) return cur; // Do NOT clobber newer draft user typed
        return {
          ...cur,
          groupDrafts: {
            ...cur.groupDrafts,
            [groupId]: { text, replyTo: prev.replyTo ?? replyTo ?? null },
          },
        };
      });
    },
    showToast(text, durationMs = 2600) {
      setState((cur) => ({ ...cur, toast: text }));
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        toastTimer = null;
        setState((cur) => ({ ...cur, toast: null }));
      }, durationMs);
    },
    ensurePersonas,
    syncFromServer,
    scheduleMarkRead,
    async addFriend(sessionId, patch = {}) {
      const res = await apiRequest('/friends/add', {
        method: 'POST',
        body: JSON.stringify({ sessionId, ...patch }),
      });
      setState((cur) => ({
        ...cur,
        revision: Number.isInteger(res.revision) ? Math.max(cur.revision, res.revision) : cur.revision,
        friends: Array.isArray(res.friends)
          ? res.friends
          : cur.friends.includes(sessionId)
            ? cur.friends
            : [...cur.friends, sessionId],
        personas: res.persona?.sessionId
          ? { ...cur.personas, [res.persona.sessionId]: res.persona }
          : cur.personas,
      }));
      return res;
    },
    async removeFriend(sessionId) {
      const res = await apiRequest('/friends/remove', {
        method: 'POST',
        body: JSON.stringify({ sessionId }),
      });
      setState((cur) => ({
        ...cur,
        revision: Number.isInteger(res.revision) ? Math.max(cur.revision, res.revision) : cur.revision,
        friends: Array.isArray(res.friends)
          ? res.friends
          : cur.friends.filter((id) => id !== sessionId),
        view: cur.view.kind === 'dm' && cur.view.id === sessionId ? { kind: 'home', id: null } : cur.view,
      }));
      return res;
    },
    async updatePersona(sessionId, patch) {
      const res = await apiRequest('/personas/update', {
        method: 'POST',
        body: JSON.stringify({ sessionId, ...patch }),
      });
      if (res?.persona) {
        setState((cur) => ({
          ...cur,
          revision: Number.isInteger(res.revision) ? Math.max(cur.revision, res.revision) : cur.revision,
          personas: { ...cur.personas, [sessionId]: res.persona },
        }));
      }
      return res?.persona;
    },
    async createGroup(payload) {
      const res = await apiRequest('/groups/create', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (res?.state) applyServerSnapshot(res.state);
      if (res?.group?.id) {
        this.openGroup(res.group.id);
      }
      return res?.group;
    },
    async updateGroup(groupId, patch) {
      const res = await apiRequest('/groups/update', {
        method: 'POST',
        body: JSON.stringify({ groupId, ...patch }),
      });
      return res?.group;
    },
    async deleteGroup(groupId) {
      await apiRequest('/groups/delete', {
        method: 'POST',
        body: JSON.stringify({ groupId }),
      });
    },
    async modifyMembers(groupId, action, sessionIds) {
      const res = await apiRequest('/groups/members', {
        method: 'POST',
        body: JSON.stringify({ groupId, action, sessionIds }),
      });
      return res;
    },
    async sendGroupMessage(groupId, content, mentions, replyToSeq) {
      const res = await apiRequest('/groups/send', {
        method: 'POST',
        body: JSON.stringify({
          groupId,
          content,
          mentions,
          ...(typeof replyToSeq === 'number' ? { replyToSeq } : {}),
        }),
      });
      return res;
    },
    async setHideGroupTurnsInDm(hideGroupTurnsInDm) {
      const res = await apiRequest('/preferences', {
        method: 'POST',
        body: JSON.stringify({ hideGroupTurnsInDm }),
      });
      if (res?.preferences) {
        setState((cur) => ({
          ...cur,
          revision: Number.isInteger(res.revision) ? Math.max(cur.revision, res.revision) : cur.revision,
          preferences: { ...cur.preferences, ...res.preferences },
        }));
      }
    },
  };
}



    // ===== 03-avatars-icons.js =====
function DiscordNavIcon({ size = 18 }) {
  return h(
    'svg',
    {
      width: size,
      height: size,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: '1.8',
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': 'true',
    },
    h('path', { d: 'M8.5 7.5c2.2-.8 4.8-.8 7 0' }),
    h('path', { d: 'M5.2 16.8C4 13.6 4.3 9.7 6 6.8c2-1.3 4-1.8 6-1.8s4 .5 6 1.8c1.7 2.9 2 6.8.8 10-1.8 1.3-3.8 2.1-5.6 2.4l-1.2-2-1.2 2c-1.8-.3-3.8-1.1-5.6-2.4Z' }),
    h('circle', { cx: '9.2', cy: '12.2', r: '1.3', fill: 'currentColor', stroke: 'none' }),
    h('circle', { cx: '14.8', cy: '12.2', r: '1.3', fill: 'currentColor', stroke: 'none' })
  );
}

function PlusIcon({ size = 14 }) {
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2.1', strokeLinecap: 'round', 'aria-hidden': 'true' },
    h('path', { d: 'M12 5v14M5 12h14' })
  );
}

function GearIcon({ size = 14 }) {
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '1.9', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
    h('circle', { cx: '12', cy: '12', r: '3.2' }),
    h('path', { d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z' })
  );
}

function UsersIcon({ size = 14 }) {
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '1.9', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
    h('path', { d: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2' }),
    h('circle', { cx: '9', cy: '7', r: '3.5' }),
    h('path', { d: 'M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a3.5 3.5 0 0 1 0 6.75' })
  );
}

function EditIcon({ size = 13 }) {
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
    h('path', { d: 'M12 20h9M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z' })
  );
}

function ReplyIcon({ size = 13 }) {
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
    h('polyline', { points: '9 17 4 12 9 7' }),
    h('path', { d: 'M20 18v-2a4 4 0 0 0-4-4H4' })
  );
}

function SendIcon({ size = 15 }) {
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
    h('line', { x1: '22', y1: '2', x2: '11', y2: '13' }),
    h('polygon', { points: '22 2 15 22 11 13 2 9 22 2' })
  );
}

function ExitIcon({ size = 13 }) {
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
    h('path', { d: 'M15 18l-6-6 6-6' })
  );
}

function SearchIcon({ size = 13 }) {
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
    h('circle', { cx: '11', cy: '11', r: '7' }),
    h('path', { d: 'm20 20-3.5-3.5' })
  );
}

function CopyIcon({ size = 13 }) {
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '1.9', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
    h('rect', { x: '9', y: '9', width: '12', height: '12', rx: '2' }),
    h('path', { d: 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' })
  );
}

function CheckIcon({ size = 13 }) {
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2.2', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
    h('polyline', { points: '20 6 9 17 4 12' })
  );
}

function HashIcon({ size = 18 }) {
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2.1', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
    h('line', { x1: '4', y1: '9', x2: '20', y2: '9' }),
    h('line', { x1: '4', y1: '15', x2: '20', y2: '15' }),
    h('line', { x1: '10', y1: '3', x2: '8', y2: '21' }),
    h('line', { x1: '16', y1: '3', x2: '14', y2: '21' })
  );
}

function UserPlusIcon({ size = 15 }) {
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
    h('path', { d: 'M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2' }),
    h('circle', { cx: '8.5', cy: '7', r: '3.5' }),
    h('line', { x1: '20', y1: '8', x2: '20', y2: '14' }),
    h('line', { x1: '23', y1: '11', x2: '17', y2: '11' })
  );
}

function ChevronIcon({ open, size = 12 }) {
  return h(
    'svg',
    {
      width: size,
      height: size,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: '2.2',
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      style: { transform: open ? 'rotate(90deg)' : 'rotate(0deg)', transition: 'transform 120ms ease', flexShrink: 0 },
      'aria-hidden': 'true',
    },
    h('polyline', { points: '9 18 15 12 9 6' })
  );
}

function PersonaAvatar({ persona, size = 34, status = null, isHuman = false }) {
  const color = isHuman ? '#3BA55D' : persona?.avatarColor || '#5865F2';
  const style = isHuman ? 'human' : persona?.avatarStyle || 'bot';
  const label = isHuman ? 'Y' : String(persona?.name || 'A').slice(0, 1).toUpperCase();

  const renderGlyph = () => {
    if (style === 'human') {
      return h(
        Fragment,
        null,
        h('circle', { cx: '20', cy: '15.5', r: '5.5', fill: '#fff' }),
        h('path', { d: 'M9.5 31c1.8-5.5 6.3-8 10.5-8s8.7 2.5 10.5 8', fill: '#fff', fillOpacity: '0.92' })
      );
    }
    if (style === 'cat') {
      return h(
        Fragment,
        null,
        h('path', { d: 'M11 16 L13 9 L18 13 L22 13 L27 9 L29 16 C30 22 26 29 20 29 C14 29 10 22 11 16 Z', fill: '#fff', fillOpacity: '0.92' }),
        h('circle', { cx: '16.5', cy: '19.5', r: '1.8', fill: color }),
        h('circle', { cx: '23.5', cy: '19.5', r: '1.8', fill: color }),
        h('path', { d: 'M18.5 23 L20 24.4 L21.5 23', stroke: color, strokeWidth: '1.6', strokeLinecap: 'round', fill: 'none' })
      );
    }
    if (style === 'fox') {
      return h(
        Fragment,
        null,
        h('polygon', { points: '10,13 15,8 18,15 22,15 25,8 30,13 20,30', fill: '#fff', fillOpacity: '0.92' }),
        h('circle', { cx: '16.5', cy: '19', r: '1.7', fill: color }),
        h('circle', { cx: '23.5', cy: '19', r: '1.7', fill: color }),
        h('circle', { cx: '20', cy: '25.5', r: '1.8', fill: color })
      );
    }
    if (style === 'owl') {
      return h(
        Fragment,
        null,
        h('rect', { x: '11', y: '11', width: '18', height: '19', rx: '9', fill: '#fff', fillOpacity: '0.92' }),
        h('circle', { cx: '16', cy: '19', r: '3.2', fill: color }),
        h('circle', { cx: '24', cy: '19', r: '3.2', fill: color }),
        h('circle', { cx: '16', cy: '19', r: '1.3', fill: '#fff' }),
        h('circle', { cx: '24', cy: '19', r: '1.3', fill: '#fff' }),
        h('polygon', { points: '18.5,23 21.5,23 20,25.8', fill: color })
      );
    }
    if (style === 'orbit') {
      return h(
        Fragment,
        null,
        h('circle', { cx: '20', cy: '20', r: '5.5', fill: '#fff' }),
        h('ellipse', { cx: '20', cy: '20', rx: '13', ry: '5.2', transform: 'rotate(-28 20 20)', stroke: '#fff', strokeWidth: '2.1', fill: 'none', strokeOpacity: '0.9' }),
        h('circle', { cx: '29', cy: '14.5', r: '2.2', fill: '#fff' })
      );
    }
    if (style === 'gem') {
      return h(
        Fragment,
        null,
        h('polygon', { points: '20,8 31,17 20,32 9,17', fill: '#fff', fillOpacity: '0.92' }),
        h('polyline', { points: '9,17 20,20 31,17', stroke: color, strokeWidth: '1.6', fill: 'none' }),
        h('line', { x1: '20', y1: '8', x2: '20', y2: '32', stroke: color, strokeWidth: '1.4', strokeOpacity: '0.7' })
      );
    }
    // default: bot
    return h(
      Fragment,
      null,
      h('line', { x1: '20', y1: '8', x2: '20', y2: '13', stroke: '#fff', strokeWidth: '2.2', strokeLinecap: 'round' }),
      h('circle', { cx: '20', cy: '7.5', r: '2', fill: '#fff' }),
      h('rect', { x: '10', y: '13', width: '20', height: '16', rx: '6', fill: '#fff', fillOpacity: '0.94' }),
      h('circle', { cx: '16', cy: '20.5', r: '2.2', fill: color }),
      h('circle', { cx: '24', cy: '20.5', r: '2.2', fill: color }),
      h('line', { x1: '16.5', y1: '25.3', x2: '23.5', y2: '25.3', stroke: color, strokeWidth: '1.8', strokeLinecap: 'round' })
    );
  };

  return h(
    'span',
    { className: 'dsh-dc-avatar-wrap', style: { width: size, height: size } },
    h(
      'svg',
      {
        width: size,
        height: size,
        viewBox: '0 0 40 40',
        role: 'img',
        'aria-label': persona?.name || label,
        style: { borderRadius: '50%', display: 'block', flexShrink: 0 },
      },
      h('rect', { width: '40', height: '40', rx: '20', fill: color }),
      renderGlyph()
    ),
    status && h('span', { className: 'dsh-dc-status-dot', 'data-status': status })
  );
}



    // ===== 04-dm-and-filter.js =====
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



    // ===== 05-group-chat.js =====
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



    // ===== 06-modals.js =====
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



    // ===== 07-shell-and-entry.js =====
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

  },
});
