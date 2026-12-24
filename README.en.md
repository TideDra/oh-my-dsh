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
| [dsh-codex-compat](plugins/dsh-codex-compat) | Enable schedules for root Codex sessions and disable AgentTeams by default to keep native Ultra collaboration. |
| [dsh-agy-compat](plugins/dsh-agy-compat) | Connect Antigravity to host search, MCP prompts, AgentTeams and schedules. |

## Sessions and workspaces

| Plugin | What it does |
| --- | --- |
| [dsh-steering-interrupt](plugins/dsh-steering-interrupt) | Interrupt a running tool from a pending steering bubble while keeping the turn and message intact. |
| [dsh-archive-manager](plugins/dsh-archive-manager) | Search archived messages, move sessions or fork from a completed turn into another workspace. |
| [dsh-git-worktrees](plugins/dsh-git-worktrees) | Manage Git worktrees in the Web UI to give parallel tasks separate working directories. |
| [dsh-temp-session-workspace](plugins/dsh-temp-session-workspace) | Create isolated workspaces for quick sessions and clean them up on expiry. |
| [session-title-all-prompts-config](plugins/session-title-all-prompts-config) | Generate titles from multiple prompts and unpin forked session titles. |

## Collaboration and integrations

| Plugin | What it does |
| --- | --- |
| [dsh-agent-teams-enhance](plugins/dsh-agent-teams-enhance) | Assign presets and coordination tools per team member. Requires `@nanmicoder/dsh-agent-teams`. |
| [dsh-discord](plugins/dsh-discord) | Organize agent DMs, group chats and @mentions by workspace. |
| [dsh-copilot-live](plugins/dsh-copilot-live) | Reuse Copilot sign-in to sync models, capabilities and pricing. Native search depends on the model and endpoint. |
| [dsh-port-forward](plugins/dsh-port-forward) | Open a local service link to authorize HTTP and WebSocket forwarding and preview the page in the sidebar. |

## Performance and networking

| Plugin | What it does |
| --- | --- |
| [dsh-http1-pool](plugins/dsh-http1-pool) | Route outbound Node.js fetch requests through isolated HTTP/1.1 keep-alive pools. |
