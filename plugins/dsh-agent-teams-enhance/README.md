# `@local/dsh-agent-teams-enhance`

Enhancement plugin for `@nanmicoder/dsh-agent-teams` in DeepSeek Harness:

1. **Per-member `agentPreset` selection**: Adds optional `agentPreset` to `agent_teams_create` (`plan.members[].agentPreset`), `agent_teams_add_member`, and `agent_teams_edit_plan` (`update_member`). Omitting `agentPreset` preserves the default behavior of inheriting the captain's preset.
2. **Automatic AgentTeams capability mounting**: When a member subagent runs under a preset that does not mount AgentTeams by default or uses a `complete: true` system prompt (such as `codex`), this plugin automatically mounts missing member coordination tools (`agent_teams_claim_task`, `agent_teams_update_task`, `agent_teams_send_message`, `agent_teams_status`), keeps captain-only tools restricted, and injects the AgentTeams member prompt.

When `dsh-codex-compat` disables AgentTeams, Codex agents do not receive the member protocol. Use another member preset or set `disableAgentTeams: false` in Codex Compat.
