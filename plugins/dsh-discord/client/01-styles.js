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
