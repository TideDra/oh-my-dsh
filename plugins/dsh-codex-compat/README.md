# @local/dsh-codex-compat

Compatibility bridge plugin for [`@local/dsh-codex-mode`](../dsh-codex-mode) in DSH Web/Desktop.

Keeps `@local/dsh-codex-mode` as a clean 1:1 OpenAI Codex CLI replica while bridging DSH built-in tools into the isolated `codex` preset.

## Native collaboration

With the default `disableAgentTeams: true`, Codex roots and subagents cannot call
`agent_teams_*` tools or receive AgentTeams protocol sections. Native Codex tools
remain available. Use `/ultra on` for proactive delegation. Ultra stays off by
default and the plugin respects the session's Ultra and Persistent settings.

This policy applies only to the `codex` preset. Choose a different preset for
AgentTeams members, or set `disableAgentTeams: false` to restore Teams in Codex.
Existing conversation history is preserved.

## Currently Supported DSH Built-in Tools

- **DSH Schedule Tools** (`@deepseek-ai/dsh-tool-schedule`):
  - Mounts `schedule_create`, `schedule_list`, `schedule_view`, and `schedule_edit` on root `codex` preset sessions (both `CodeModeOnly` and `Direct` models).
  - Subagents do not receive schedule tools.
  - Appends DSH schedule usage guidance into `codex`'s `complete: true` system prompt assembly.
  - Leaves `standard`, `agy`, and other presets untouched.

A manual preset change or an Auto model change in a blank session releases the outgoing Schedule mount before the incoming plugin registers its tools. Update both Compat plugins when using both modes. Each can still run independently.

## Installation

```bash
dsh plugin --profile web add link:/home/gongrui/projects/dsh-plugins/dsh-codex-compat
```

## Testing

```bash
npm test
```
