# @local/dsh-agy-compat

Integrates DSH host tools and prompts with the Antigravity preset.

## What It Does

Only when a session is running in the `agy` preset (`targetPreset: 'agy'`):

1. **Search and MCP**
   - Hide AGY's native `search_web` only while the agent can see a host `web_search` tool. Restore the native tool when the host tool disappears.
   - Forward host `mcp:*` prompt sections for all MCP servers.
2. **AgentTeams (`preferAgentTeams: true`)**:
   - When Host mounts `agent_teams_*` tools, hides `agy`'s built-in `swarm` tool and strips `native_swarm/SKILL.md` & `swarm_monitor/SKILL.md` from `<skills>`.
   - Forwards Host `agent-teams:usage` into `agy`'s `complete: true` system prompt assembly.
3. **Schedule tools**. With `enableDshSchedule` enabled, only root sessions receive the four DSH Schedule tools. Changing a blank session's preset releases the outgoing mount before the incoming plugin registers its tools. This also applies when Auto selects a new preset after a model change. Update both Compat plugins when using both modes.
4. **Zero Cross-Preset Leakage**:
   - Other presets (`standard`, `cordis`, `codex`, etc.) are 100% untouched.
