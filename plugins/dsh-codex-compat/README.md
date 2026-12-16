# @local/dsh-codex-compat

Compatibility bridge plugin for [`@local/dsh-codex-mode`](../../dsh-codex-mode) in DSH Web/Desktop.

Keeps `@local/dsh-codex-mode` as a clean 1:1 OpenAI Codex CLI replica while bridging DSH built-in tools into the isolated `codex` preset.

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
