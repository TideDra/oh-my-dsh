# oh-my-dsh

A unified monorepo of custom plugins, presets, compatibility bridges, and UI/runtime enhancements for **DeepSeek Harness (DSH)**.

## Directory Structure

```text
oh-my-dsh/
├── README.md
├── .gitignore
└── plugins/
    ├── dsh-agent-teams-enhance/
    ├── dsh-agy-compat/
    ├── dsh-agy-mode/
    ├── ...
    └── session-title-all-prompts-config/
```

## Plugins

### Agent Presets & Modes
| Directory | Package | Description |
| --- | --- | --- |
| [`plugins/dsh-agy-mode`](plugins/dsh-agy-mode) | `@local/dsh-agy-mode` | Google Antigravity CLI agent preset for DSH |
| [`plugins/dsh-agy-compat`](plugins/dsh-agy-compat) | `@local/dsh-agy-compat` | Compatibility bridge mounting Host Exa MCP and AgentTeams into Antigravity mode |
| [`plugins/dsh-agy-progress`](plugins/dsh-agy-progress) | `@local/dsh-agy-progress` | Proactive mid-task progress commentary nudger for Antigravity mode |
| [`plugins/dsh-codex-mode`](plugins/dsh-codex-mode) | `@local/dsh-codex-mode` | OpenAI Codex CLI agent preset for DSH with CodeMode, Direct tools, and Ultra toggle |
| [`plugins/dsh-codex-compat`](plugins/dsh-codex-compat) | `@local/dsh-codex-compat` | Compatibility bridge mounting DSH built-in Schedule tools into Codex mode |
| [`plugins/dsh-auto-mode`](plugins/dsh-auto-mode) | `@local/dsh-auto-mode` | Auto agent preset selecting Antigravity (Gemini), Codex (GPT), or Standard mode by model |
| [`plugins/dsh-creator-command`](plugins/dsh-creator-command) | `@local/dsh-creator-command` | Adds the `/creator` slash command to dynamically equip Creator skills and tools |

### Multi-Agent, Workspace & Collaboration
| Directory | Package | Description |
| --- | --- | --- |
| [`plugins/dsh-agent-teams-enhance`](plugins/dsh-agent-teams-enhance) | `@local/dsh-agent-teams-enhance` | Per-member `agentPreset` selection and automatic tool/prompt mounting for AgentTeams |
| [`plugins/dsh-archive-manager`](plugins/dsh-archive-manager) | `@local/dsh-archive-manager` | Archive, search and move sessions, or fork a whole conversation or a completed turn into another workspace |
| [`plugins/dsh-discord`](plugins/dsh-discord) | `@local/dsh-discord` | Discord-style multi-agent DMs and group chats with `@mentions` grouped by workspace |
| [`plugins/dsh-git-worktrees`](plugins/dsh-git-worktrees) | `@local/dsh-git-worktrees` | Isolate parallel agent sessions by Git worktree with Web UI management |
| [`plugins/dsh-sidechat`](plugins/dsh-sidechat) | `@local/dsh-sidechat` | Server-tracked side chat with text-selection Q&A and reflow to main conversation |
| [`plugins/dsh-temp-session-workspace`](plugins/dsh-temp-session-workspace) | `@local/dsh-temp-session-workspace` | Isolated temporary workspaces for quick sessions with auto-cleanup and expiration |
| [`plugins/fork-to-workspace`](plugins/fork-to-workspace) | `@local/fork-to-workspace` | Legacy standalone bundle. Workspace forking is included in `@local/dsh-archive-manager` |

### Integrations, Memory & Web UI
| Directory | Package | Description |
| --- | --- | --- |
| [`plugins/dsh-copilot-live`](plugins/dsh-copilot-live) | `@local/dsh-copilot-live` | Synchronize account-scoped GitHub Copilot models, capabilities, and prices from live API |
| [`plugins/dsh-exa-mcp`](plugins/dsh-exa-mcp) | `@local/exa-mcp` | Exa MCP server integration bundle |
| [`plugins/dsh-openviking-enhance`](plugins/dsh-openviking-enhance) | `dsh-openviking-enhance` | OpenViking Web GUI enhancements (Studio panel, recall tab, diff browser, Memory Doctor) |
| [`plugins/dsh-port-forward`](plugins/dsh-port-forward) | `@local/dsh-port-forward` | Auth-gated on-demand HTTP/WebSocket port forwarding and right-sidebar preview |
| [`plugins/session-title-all-prompts-config`](plugins/session-title-all-prompts-config) | `@local/session-title-all-prompts-config` | Configure all-prompts session title generation (4096-token budget) and unpin fork titles |

### Performance & Networking
| Directory | Package | Description |
| --- | --- | --- |
| [`plugins/dsh-http1-pool`](plugins/dsh-http1-pool) | `@local/dsh-http1-pool` | Force outbound Node/undici fetch requests onto isolated HTTP/1.1 keep-alive pools |
| [`plugins/dsh-session-history-cache`](plugins/dsh-session-history-cache) | `@local/dsh-session-history-cache` | LRU cache retaining recently visited session histories for instant switching in Web UI |
| [`plugins/dsh-session-wire-slim`](plugins/dsh-session-wire-slim) | `@local/dsh-session-wire-slim` | Host-side session wire slimming (strips unrendered replay payloads and compacts stream chunks) |
