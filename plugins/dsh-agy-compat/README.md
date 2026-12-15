# @local/dsh-agy-compat

Standalone DSH compatibility plugin that bridges Host-mounted **Exa MCP** (`mcp__exa__*`) and **AgentTeams** (`agent_teams_*`) into the isolated Antigravity (`agy`) preset, keeping `@local/dsh-agy-mode` 100% pure 1:1 Antigravity (`agy 1.5.9`).

## What It Does

Only when a session is running in the `agy` preset (`targetPreset: 'agy'`):

1. **Exa MCP (`preferExaMcp: true`)**:
   - When Host mounts `mcp__exa__*` tools, hides `agy`'s built-in `search_web` tool via `agent.ctx.tools.restrict({ deny: ['search_web'] })`.
   - Forwards Host `mcp:*` prompt sections (including `mcp:exa`) into `agy`'s `complete: true` system prompt assembly.
2. **AgentTeams (`preferAgentTeams: true`)**:
   - When Host mounts `agent_teams_*` tools, hides `agy`'s built-in `swarm` tool and strips `native_swarm/SKILL.md` & `swarm_monitor/SKILL.md` from `<skills>`.
   - Forwards Host `agent-teams:usage` into `agy`'s `complete: true` system prompt assembly.
3. **Schedule tools**. With `enableDshSchedule` enabled, only root sessions receive the four DSH Schedule tools. Changing a blank session's preset releases the outgoing mount before the incoming plugin registers its tools. This also applies when Auto selects a new preset after a model change. Update both Compat plugins when using both modes.
4. **Zero Cross-Preset Leakage**:
   - Other presets (`standard`, `cordis`, `codex`, etc.) are 100% untouched.
