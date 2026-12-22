<p align="center">
  <img src="docs/banner.svg" width="100%" alt="oh-my-dsh · DeepSeek Harness">
</p>

<div align="center">

**A collection of plugins for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)**

[简体中文](README.md) · **English**

</div>

## Presets and tools

| Plugin | What it does |
| --- | --- |
| [dsh-auto-mode](plugins/dsh-auto-mode) | Route Gemini to Antigravity, GPT to Codex and other models to Standard. The preset locks on the first turn. |
| [dsh-codex-mode](plugins/dsh-codex-mode) | Use Codex tool orchestration and subagents. Ultra is off by default. |
| [dsh-agy-mode](plugins/dsh-agy-mode) | Switch between Antigravity Auto and Plan, or work through requirements with `/grill-me`. |
| [dsh-codex-compat](plugins/dsh-codex-compat) | Give root Codex sessions access to DSH schedules. |
| [dsh-agy-compat](plugins/dsh-agy-compat) | Connect Antigravity to host search, MCP prompts, AgentTeams and schedules. |
| [dsh-agy-progress](plugins/dsh-agy-progress) | Prompt Antigravity to share progress during long tasks. |
| [dsh-creator-command](plugins/dsh-creator-command) | Load Creator skills and tools on demand with `/creator`. |

## Sessions and workspaces

| Plugin | What it does |
| --- | --- |
| [dsh-sidechat](plugins/dsh-sidechat) | Ask about selected text and bring useful replies back before closing the side chat. |
| [dsh-archive-manager](plugins/dsh-archive-manager) | Search archived messages, move sessions or fork from a completed turn into another workspace. |
| [dsh-git-worktrees](plugins/dsh-git-worktrees) | Manage Git worktrees in the Web UI to give parallel tasks separate working directories. |
| [dsh-temp-session-workspace](plugins/dsh-temp-session-workspace) | Create isolated workspaces for quick sessions and clean them up on expiry. |
| [session-title-all-prompts-config](plugins/session-title-all-prompts-config) | Generate titles from multiple prompts and unpin forked session titles. |
| [fork-to-workspace](plugins/fork-to-workspace) | Legacy standalone fork action. Choose Archive Manager for new installs. |

## Collaboration and integrations

| Plugin | What it does |
| --- | --- |
| [dsh-agent-teams-enhance](plugins/dsh-agent-teams-enhance) | Assign presets and coordination tools per team member. Requires `@nanmicoder/dsh-agent-teams`. |
| [dsh-discord](plugins/dsh-discord) | Organize agent DMs, group chats and @mentions by workspace. |
| [dsh-copilot-live](plugins/dsh-copilot-live) | Reuse Copilot sign-in to sync models, capabilities and pricing. Native search depends on the model and endpoint. |
| [dsh-openviking-enhance](plugins/dsh-openviking-enhance) | Inspect memory recall, diffs and diagnostics in OpenViking Studio. |
| [dsh-port-forward](plugins/dsh-port-forward) | Open a local service link to authorize HTTP and WebSocket forwarding and preview the page in the sidebar. |

## Performance and networking

| Plugin | What it does |
| --- | --- |
| [dsh-session-history-cache](plugins/dsh-session-history-cache) | Cache recent sessions on the client to retain scroll position and loaded history. |
| [dsh-session-wire-slim](plugins/dsh-session-wire-slim) | Trim replay data and stream chunks sent to the browser while preserving logs on disk. |
| [dsh-http1-pool](plugins/dsh-http1-pool) | Route outbound Node.js fetch requests through isolated HTTP/1.1 keep-alive pools. |
