# OpenAI Codex CLI (`codex-rs` & `0.164.0` 二进制) 全量特性地毯式清点与 `@local/dsh-codex-mode` 完备性差距核对表

> **审计基准（双重交叉印证）**：
> 1. **最新上游源码**：`https://github.com/openai/codex` (`main` 分支 `b1573f1`，遍历 `codex-rs/core/src/context/world_state/`、`codex-rs/core/src/session/`、`codex-rs/core/src/tools/`、`codex-rs/models-manager/`、`codex-rs/prompts/`、`codex-rs/ext/*` 全树）。
> 2. **本机真实二进制与轨迹**：本机安装的 `codex-cli 0.164.0`（直接从 294MB ELF 二进制偏移 `255523165` 处完整提取内嵌 `models.json` 471,547 字节）、`~/.codex/sessions/2026/**` 共 40 份日常真实会话 rollout（含 `gpt-6.1-sol` + `ultra` 多智能体 V2 派生记录）以及 `eval/results/ref-codex-30/**/rollout-*.jsonl` 共 30 份评测原生 rollout。
> 3. **当前待审实现**：`@local/dsh-codex-mode`（`cordis.patch.yml`、`headless.patch.yml` 及 `src/*.js` 最新在途版本）。

---

## 目录

1. [Part 1：`WorldState` 与上下文注入片段全量枚举表（22 个 `WorldStateSection` + 全部事件性片段）](#part-1worldstate-与上下文注入片段全量枚举表)
   - 1.1 `codex-rs/core/src/context/world_state/` 核心状态段全集（17 个）
   - 1.2 `codex-rs/ext/*` 扩展注入的 `WorldStateSectionContribution` 与 Thread Context（5 个）
   - 1.3 非 `WorldState` 持久快照的事件型 / 轮次边界上下文片段全集（12 个）
   - 1.4 真实 Rollout 首轮与子智能体 Fork 注入线序实证
2. [Part 2：`spec_plan.rs` 与 `handlers/` 全量工具注册表及 `ToolMode` 三维矩阵](#part-2spec_planrs-与-handlers-全量工具注册表及-toolmode-三维矩阵)
   - 2.1 `Direct` vs `CodeMode` vs `CodeModeOnly` 全量工具暴露矩阵（31 个工具源）
   - 2.2 `functions` 命名空间与 Code Mode (`exec` + `wait`) 精确契约
   - 2.3 `collaboration` 命名空间（Multi-Agent V2 vs V1 全细节对比）
   - 2.4 `clock` 命名空间（`clock.sleep` vs `clock.curr_time`）精确暴露规则
   - 2.5 `web_search`、`tool_search` 与 MCP 延迟加载规则
3. [Part 3：`models.json` 全模型家族差异化策略矩阵（12 个内置条目 + Fallback + GPT-5-Codex 历史模板）](#part-3modelsjson-全模型家族差异化策略矩阵)
   - 3.1 全模型属性精确对照总表
   - 3.2 `ReasoningEffort` 全档位语义与请求级映射规则（`none`/`minimal`/`low`/`medium`/`high`/`xhigh`/`max`/`ultra`/`persistent`）
   - 3.3 自动上下文 Compaction 精确阈值公式与全套 Prompt 原文
4. [Part 4：对照当前 `@local/dsh-codex-mode` (`src/`) 逐项完备性与 Wire-Level 差距核对表](#part-4对照当前-localdsh-codex-mode-src-逐项完备性与-wire-level-差距核对表)
   - 4.1 逐项状态总表（Implemented / Partial / Missing）
   - 4.2 发现的关键偏差（Bugs / Wire Mismatches）与精确修复清单

---

## Part 1：`WorldState` 与上下文注入片段全量枚举表

在 `codex-rs/core/src/session/world_state.rs` (`Session::build_world_state_for_step`) 中，Codex 在每个采样步构建 `WorldState`，与会话历史中的 `WorldStateSnapshot` 做哈希/结构化 Diff，仅将新增或变更的片段注入上下文。

### 1.1 `codex-rs/core/src/context/world_state/` 核心状态段全集（共 17 个文件/Section）

| # | WorldState ID | 源码文件 & 结构体 | Wire Role & ContentItemKind | 包裹标签 / 标记 | Placement | 精确触发条件（模型属性 / `reasoning_effort` / Config / Feature） | 原文模板出处 |
| :- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `model` (Incremental 模式首帧) | `world_state/model.rs` (`ModelInstructionsState::for_incremental_tools`) + `context/base_instructions.rs` (`BaseInstructionsFragment`) | `developer` / `model.base_instructions` | 无标签（裸文本） | `Prefix` | 当 `incremental_tools == true`（`Feature::IncrementalTools` 默认 `true` 且 `use_responses_lite == true` 或启用增量工具窗口）且历史中尚无 `model` 快照时，将模型 `base_instructions` 作为首条 `developer` 消息写入历史（替代 API 顶层 `instructions` 字段以配合增量缓存）。非增量窗口则直接走 API 顶层 `Prompt.base_instructions`。若 `config.personality == Some(Personality::None)` 且未设置自定义 `base_instructions`，`strip_personality_section` 自动剥离 `# Personality` 顶级章节。 | `models.json` `model_messages.instructions_template`；未知模型回退至 `models-manager/prompt.md` |
| 2 | `model` (中途切换模型 — 普通窗口) | `world_state/model.rs` + `context/model_switch_instructions.rs` (`ModelSwitchInstructions`) | `developer` / `model_switch.instructions` | `<model_switch>\n...\n</model_switch>` | `Standalone` | `incremental_tools == false` 且当前 step 的 `model_info.slug != previous_model` 且新模型 `instructions` 非空。正文固定前缀：`The user was previously using a different model. Please continue the conversation according to the following instructions:\n\n{new_instructions}`。 | `core/src/context/model_switch_instructions.rs:37-40` |
| 3 | `model` (中途切换模型/指令 — 增量窗口) | `world_state/model.rs` + `context/model_instructions.rs` (`ModelInstructions`) | `developer` / `model.instructions` | `<model_instructions>\n...\n</model_instructions>` | `Standalone` | `incremental_tools == true` 且 (`model_changed && !suppress_model_change_announcements` 或 `instructions_hash` 改变)。输出 `The current model is {model}.` 及 `The following instructions replace the previous base instructions:\n\n{instructions}`（清空时输出 `The previous base instructions no longer apply. No replacement base instructions are active.`）。 | `core/src/context/model_instructions.rs:8-52` |
| 4 | `top_level_tools` | `world_state/top_level_tools.rs` (`TopLevelToolsState`) | `ResponseItem::AdditionalTools` + `developer` (`tools.incremental_update` / `tools.removed_definition`) | 无外层 XML 标签（增量提示语 + `additional_tools` 协议项） | 首帧 `Prefix`，后续 `Standalone` | 仅当 `incremental_tools == true` 时挂载。首帧发送 `additional_tools` 声明全量直接可见工具命名空间（`functions`, `clock`, `collaboration` 等）；后续步骤若工具集合或 `functions.exec` 内部嵌套工具定义变化，先发一条 `developer` 提示（`"This is an incremental tools update..."` 或移除通知 `"The following tools are no longer available..."`），再发增量 `additional_tools`。 | `prompts/src/model_messages/incremental_tools.rs:31-59` |
| 5 | `context_window` | `context/token_budget_context.rs` (`TokenBudgetContext`) | `developer` / `token_budget.context_window`（或 `agent.thread_hint` 工具输出） | `<context_window>\n...\n</context_window>` | 首帧随新窗口注入，变更时 `Standalone` | **仅当 `Feature::TokenBudget` 开启**（`Stage::UnderDevelopment`，默认 `false`；`models.json` 中 `token_budget.enabled` 亦默认 `false`）时激活！输出 `Agent name: /root\nFirst context window id: ...\nCurrent context window id: ...\n[Previous context window id: ...]`。 | `core/src/context/token_budget_context.rs:43-87` |
| 6 | `context_window_guidance` | `world_state/context_window_guidance.rs` (`ContextWindowGuidanceState`) | `developer` / `token_budget.context_window_guidance` | `<context_window_guidance>\n...\n</context_window_guidance>` | `Mergeable` | `turn_context.token_budget()` 存在且 `guidance_message` 非空（仅在 `Feature::TokenBudget` 开启时非空；`models.json` 中预设文案为 `"For tasks that may span context windows, use notes to maintain continuity across context windows..."`）。 | `core/src/context/world_state/context_window_guidance.rs` + `models.json` `token_budget.guidance_message` |
| 7 | `agents_md` | `world_state/agents_md.rs` (`AgentsMdState`) + `context/user_instructions.rs` (`UserInstructions`) | **`user`** / `agents_md.instructions` | `# AGENTS.md instructions[ for {dir}]\n\n<INSTRUCTIONS>\n...\n</INSTRUCTIONS>` | `Mergeable` | 项目受信任（`!active_project.is_untrusted()`）且 `project_doc_max_bytes > 0`（默认 `32768`），存在全局 `$CODEX_HOME/AGENTS.md` 或从 `.git` 项目根到 `cwd` 沿途的 `AGENTS.override.md` > `AGENTS.md` > `project_doc_fallback_filenames`。为空时完全不发送（`0.164.0` 的 `ref-codex-30` 容器内无 `AGENTS.md`，故 `world_state.agents_md = {}` 且不产生消息）。目录切换导致内容改变时冠以 `These AGENTS.md instructions replace all previously provided AGENTS.md instructions.`。 | `core/src/agents_md.rs` + `world_state/agents_md.rs:11-13` |
| 8 | `permissions` | `world_state/permissions.rs` (`PermissionsState`) + `prompts/src/permissions_instructions.rs` | `developer` / `permissions.instructions`（仅前缀新增时为 `permissions.approved_command_prefix_saved`） | `<permissions instructions>\n...\n</permissions instructions>` | `Mergeable` | `config.include_permissions_instructions == true`（`defaults.toml` 默认为 `true`）。根据：① `sandbox_mode` (`read-only` / `workspace-write` / `danger-full-access`) + `network_access` (`enabled` / `restricted`)；② `approval_policy` (`never` / `on-request` / `unless-trusted` / `granular`)；③ `approvals_reviewer` (`auto_review` 时追加审查说明)；④ `Feature::ExecPermissionApprovals`（切换为 `with_additional_permissions` 优先模板）与 `Feature::RequestPermissionsTool`（追加 `# request_permissions Tool` 说明）；⑤ `writable_roots` / `denied_reads` 及已保存 `exec_policy` 白名单前缀组合渲染。若仅新增了批准的命令前缀，只发轻量级增量提示而不重发整段。 | `prompts/templates/permissions/sandbox_mode/*.md` + `approval_policy/*.md` + `models.json` `model_messages.approvals` |
| 9 | `approved_command_prefixes` | `world_state/compact_permissions.rs` (`CompactPermissionsState`) | `developer` / `permissions.approved_command_prefix_saved` | 无 XML 标签（标题 `# Approved Command Prefixes`） | `Mergeable` | 仅当 `config.include_permissions_instructions == false` 时挂载，用于在隐藏完整权限说明时仍通知新保存的命令前缀白名单。 | `core/src/context/approved_command_prefix_saved.rs` |
| 10 | `collaboration_mode` | `world_state/collaboration_mode.rs` (`CollaborationModeState`) | `developer` / `collaboration_mode.instructions` | `<collaboration_mode>...</collaboration_mode>` | `Mergeable` | `config.include_collaboration_mode_instructions == true`（`defaults.toml` 默认为 `true`）。按当前 `CollaborationMode` (`ModeKind::Default` 或 `ModeKind::Plan`) 选择模板：优先取 `models.json` `model_messages.collaboration_modes.{default\|plan}` 覆盖文本（**注意：GPT-6 全系覆盖了 `default` 879 字节版本，删去了末尾两句纯文本单问句限制；而 `plan` 为 `null` 统一使用内置 `templates/plan.md`**），若无目录覆盖则用 `collaboration-mode-templates/templates/{default\|plan}.md`。若 `!config.update_plan_enabled`，对内置模板调用 `without_update_plan_instructions` 自动剥离 `update_plan` 相关段落（注：`plan.md` 中的 `## Plan Mode vs update_plan tool` 会被剥离！）。 | `collaboration-mode-templates/templates/default.md`、`plan.md` 及 `models.json` |
| 11 | `persistent_mode` | `world_state/persistent_mode.rs` (`PersistentModeState`) | `developer` / `persistent_mode.instructions` | `<persistent_mode>\n...\n</persistent_mode>` | `Mergeable` | 非基础内部会话且 `features.persistent_execution_enabled(effective_reasoning_effort)` 为真——即 **显式开启 `Feature::PersistentExecution`（默认 `false`），或 `effective_reasoning_effort == ReasoningEffort::Persistent`**！注意：`low`/`medium`/`high`/`xhigh`/`max`/`ultra` 默认均**不触发** `<persistent_mode>`（在 `ref-codex-30` 与本机 `ultra` rollout 中 snapshot 均为 `{"instructions": null}`）。开启时注入 `## Proactivity` 持续跟进规则，并根据 `send_user_message_async` 可用性替换 `{{ approval_request_channel }}`。 | `prompts/templates/persistent_mode.md` 及 GPT-6 `models.json` `persistent_instructions` (5,737 字节扩展版) |
| 12 | `environments` | `world_state/environment.rs` (`EnvironmentsState`) + `context/environment_context.rs` | **`user`** / `environments.environment_context` | `<environment_context>\n...\n</environment_context>` | `Mergeable` (`Environment`) | `config.include_environment_context == true`（`defaults.toml` 默认为 `true`）。单本地环境渲染 `<cwd>`, `<shell>`, (`<shell_version>` 仅当 `Feature::PowerShellShellVersion` + PowerShell), (`<current_date>` 与 `<timezone>` 当 `include_environment_context_time == true`), (`<network enabled="true"><allowed>...</allowed><denied>...</denied></network>` 仅当配置了域名规则), `<filesystem><workspace_roots>...</workspace_roots><permission_profile ...>...</permission_profile></filesystem>`, (`<subagents>\n    <agent name="/root/..." />\n  </subagents>` 仅在 Multi-Agent V2 Host 模式下存在活跃子智能体时注入，最多 8 个 / 1024 字节)。注意：**`<environment_context>` 内不包含 `approval_policy` 或 `sandbox_mode` 文本标签**，这两者在现代 Codex 中已全部移入 `<permissions instructions>` + `<filesystem>`！ | `core/src/context/world_state/environment.rs` & `environment_context.rs` |
| 13 | `environments_instructions` | `world_state/environments_instructions.rs` (`EnvironmentsInstructionsState`) | `developer` / `environments.instructions` | `<environments_instructions>\n...\n</environments_instructions>` | `Mergeable` | `include_environment_context && features.enabled(Feature::DeferredExecutor)`（`DeferredExecutor` 为 `UnderDevelopment`，默认 `false`）。用于在远端容器环境异步启动（`status="starting"`）时指导模型何时调用 `wait_for_environment`。 | `core/src/context/environments_instructions.rs:32-38` |
| 14 | `apps_instructions` | `world_state/apps_instructions.rs` (`AppsInstructionsState`) | `developer` / `apps.instructions` | `<apps_instructions>...</apps_instructions>` 或 `<catalog_apps_instructions>...</catalog_apps_instructions>` | `Mergeable` | `config.include_apps_instructions && turn_context.apps_enabled()` 且存在已启用可访问的 App Connector (`mcp__codex_apps__*`) **且 `model_info.include_apps_usage_instructions == true`**（注意：GPT-5.6 与 GPT-6 全系已将 Apps 用法直接写入 `base_instructions`，故其 `include_apps_usage_instructions = false`，仅 `gpt-5.5` 为 `true`！）。 | `prompts/src/model_messages/apps.rs` |
| 15 | `plugins_instructions` | `world_state/plugins_instructions.rs` (`PluginsInstructionsState`) | `developer` / `plugins.usage_instructions` | `<plugins_instructions>\n## Plugins\n...\n</plugins_instructions>` | `Mergeable` | `Feature::Plugins` 开启（默认 `true`）且加载了至少一个含能力（skills/mcp/apps）的插件，**且 (`model_info.include_plugin_usage_instructions == true` 或 catalog 提供了覆盖)**（GPT-5.6/GPT-6 中 `include_plugin_usage_instructions = false`）。 | `prompts/src/model_messages/plugins.rs` |
| 16 | `realtime` | `world_state/realtime.rs` (`RealtimeState`) | `developer` / `realtime.start_instructions` 或 `realtime.end_instructions` | `<realtime_conversation>...</realtime_conversation>` | `Mergeable` | 仅当语音实时会话 `realtime_active()` 状态为 `true`（或从 `true` 切回 `false`）时注入。常规 CLI / Headless / Web 文本会话恒不触发。 | `prompts/templates/realtime/realtime_start.md`, `realtime_end.md` |
| 17 | `tools` (Deferred 命名空间摘要) | `world_state/tools.rs` (`ToolsState`) | `developer` / `tools.deferred_namespaces` | `<tools>\nDeferred tool namespaces:\n- ns: desc\n</tools>` | `Mergeable` | `Feature::DeferredToolWorldState` 开启（Stable，默认 `true`），且当前 `tool_router` 存在 `tool_search` 可检索的延迟加载工具命名空间（例如 MCP Server 工具，或支持 `tool_search` 且处于 `Direct` 模式下的 `multi_agent_v1`）。上限 4 KiB，每条描述上限 250 字符。当没有 Deferred 工具时完全不输出！ | `core/src/context/world_state/tools.rs` |
| 18 | `command_sessions` | `world_state/command_sessions.rs` (`CommandSessionsState` / `DisabledCommandSessionsState`) | `developer` / `exec.command_sessions` | `<command_sessions>\n...\n</command_sessions>` | `Mergeable` | **仅当 `Feature::CommandSessionsWorldState` 开启**（`Stage::UnderDevelopment`，默认 `false`；在 `0.164.0` 二进制中尚未合入该 tag）时启用，最多展示 16 个运行中/已退出待收集的 `unified_exec` 会话 ID。 | `core/src/context/world_state/command_sessions.rs:124-149` |
| 19 | `multi_agent_usage_hint` (输出 `<multi_agent_role>`) | `world_state/multi_agent_usage_hint.rs` (`MultiAgentUsageHintState`) + `prompts/src/multi_agent_instructions.rs` (`MultiAgentRoleInstructions`) | `developer` / `multi_agent.role_instructions`（无标签配置时为 `multi_agent.usage_hint`） | `<multi_agent_role>...</multi_agent_role>` | **`Standalone`**（独立一条 developer 消息，不与 skills/permissions 合并！） | **仅当 `turn_context.multi_agent_version == MultiAgentVersion::V2`**（由 `model_info.multi_agent_version == "v2"` 或 `Feature::MultiAgentV2` 激活；GPT-6 全系与 `gpt-5.6-sol`/`terra` 默认即为 `v2`）且 `!disable_native_tools`。根据会话身份自动切换：<br>• **主智能体 (`Cli`/`VSCode`/`Exec` 等)**：使用 `root` 模板（`You are /root, the primary agent...`，邮件类型 `MESSAGE \| FINAL_ANSWER`）；<br>• **子智能体 (`SubAgent(ThreadSpawn)`)**：使用 `subagent` 模板（`You are an agent in a team...`，邮件类型 `NEW_TASK \| MESSAGE \| FINAL_ANSWER`）。<br>尾部动态拼装三段：① `DEFAULT_MULTI_AGENT_V2_SHARED_USAGE_HINT_TEXT`（说明协作工具不在 `functions.exec` 的 `tools.*` 内，以及共享同一目录/文件系统）；② `wait_agent` 分钟级等待提示；③ 并发槽位数（`There are {max_concurrency} available concurrency slots...`，默认 `4`）；④ `expose_model_overrides` 为真时的 `fork_turns` 与 `model`/`reasoning_effort` 互斥提示。 | `prompts/src/model_messages/multi_agent.rs` + `prompts/src/multi_agent_instructions.rs` + `models.json` `model_messages.multi_agent.role` |
| 20 | `multi_agent_mode` | `world_state/multi_agent_mode.rs` (`MultiAgentModeState`) + `session/multi_agents.rs` (`effective_multi_agent_mode`) | `developer` / `multi_agent.mode_instructions` | `<multi_agent_mode>...</multi_agent_mode>` | `Mergeable`（位于 Standalone `multi_agent_role` 之后，故在首帧也单独成条） | **仅当 `turn_context.multi_agent_version == MultiAgentVersion::V2`** 时激活！**精确档位触发条件（见 `core/src/session/multi_agents.rs:104`）**：<br>• **`effective_reasoning_effort() == Some(ReasoningEffort::Ultra)`**（或显式配置 `multi_agent_mode_hint_text`） → `MultiAgentMode::Proactive`：`"Proactive multi-agent delegation is active. Any earlier developer instruction requiring an explicit user request before spawning sub-agents no longer applies... If at any point you can parallelize work by delegating tasks to another agent (no matter if you are root or subagent), you should do so using collaboration tools if it could save time or improve quality."`<br>• **所有非 `ultra` 档位（`none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`）** → `MultiAgentMode::ExplicitRequestOnly`：`"Any earlier instruction enabling proactive multi-agent delegation no longer applies. Do not spawn sub-agents unless the user or applicable AGENTS.md/skill instructions explicitly ask for sub-agents, delegation, or parallel agent work."` | `prompts/src/model_messages/multi_agent.rs:46-47` |
| 21 | `model_catalog` | `world_state/model_catalog.rs` (`ModelCatalogState`) | `developer` / `multi_agent.model_catalog` | `<model_catalog>\n...\n</model_catalog>` | `Mergeable` | 仅当 `Feature::SpawnAgentModelCatalog` 开启（`UnderDevelopment`，默认 `false`）且暴露 `spawn_agent` 模型覆盖时激活，将可选模型列表从 `spawn_agent` 工具描述移入增量上下文（上限 1,000 字节，最多 5 个模型）。默认关闭时，可选模型直接渲染在 `spawn_agent` 工具 `description` 顶部。 | `core/src/context/world_state/model_catalog.rs` |
| 22 | `managed_developer_instructions` | `world_state/managed_developer_instructions.rs` (`ManagedDeveloperInstructionsState`) | `developer` / `managed_config.developer_instructions` | `<managed_developer_instructions>\n...\n</managed_developer_instructions>` | `Standalone` | 企业/管理员在 `requirements.toml` 中配置了非空的 `additional_developer_instructions`（上限 10,000 tokens）时注入。 | `core/src/context/world_state/managed_developer_instructions.rs` |

> **关于 `<personality_spec>` 的重要考古澄清**：
> 在 `codex-rs/core/src/event_mapping.rs:53` 与 `0.164.0` 二进制字符串表中出现的 `<personality_spec>`，经查证 `core/tests/suite/personality.rs` 与 `features/src/lib.rs:792`（`"personality" => Stage::Removed`），是**早期版本动态切换 Friendly / Pragmatic 人格时的历史遗留标签**（现仅保留用于历史回滚/快照识别）。在 `0.164.0` 与最新主干中，人格直接烘焙在各模型的 `base_instructions` `# Personality` 章节中；当 `config.personality = "none"` 时，由 `models-manager/src/model_info.rs:61` (`strip_personality_section`) 在构建基础指令时直接将该 H1 章节静默剔除，不再发送 `<personality_spec>` 消息！

---

### 1.2 `codex-rs/ext/*` 扩展注入的 `WorldStateSectionContribution` 与 Thread Context（5 个）

| # | WorldState ID / 槽位 | 所在扩展 Crate | Role & 标签 | 默认开关与精确触发条件 | 原文结构摘要 |
| :- | :--- | :--- | :--- | :--- | :--- |
| E1 | `skills` / `host_skills` / `cloud_skills` / `orchestrator_skills` | `codex-rs/ext/skills` (`world_state.rs`, `render.rs`) | `developer` / `<skills_instructions>\n## Skills\n...\n</skills_instructions>` | 默认开启（`config.include_skill_instructions == true`）。扫描 `$CODEX_HOME/skills/.system`（内置 `imagegen`, `openai-docs`, `review-agent`, `skill-creator`, `skill-installer`）、用户技能与项目 `.agents/skills` / `.codex/skills`。预算为 `context_window` 的 **2%**（上限 10,000 tokens），使用 `r0 = /path` 根路径别名压缩。注意：当 `model_info.include_skills_usage_instructions == false`（GPT-5.6/GPT-6）时，仅渲染技能目录列表（`### Available skills`），不重复渲染 `### How to use skills` 长篇教程（因已在 `base_instructions` `# Using skills` 中包含）！ | `ext/skills/src/catalog_prompt.rs` & `render.rs` |
| E2 | `git_attribution` | `codex-rs/ext/git-attribution` (`world_state.rs`) | `developer` / `<git_attribution>\n...\n</git_attribution>` | 由配置 `disable_commit_attribution` 控制（默认不禁用时仅在启用该扩展的配置层注入；`ref-codex-30` 中 `git_attribution = false` 不注入；启用时要求 Commit 末尾加 `Co-authored-by: Codex <noreply@openai.com>`，PR 正文加 `Generated with [Codex](https://openai.com/codex/).`）。 | `ext/git-attribution/src/world_state.rs:18-29` |
| E3 | `memories.read_instructions` | `codex-rs/ext/memories` (`extension.rs`) | `developer` / `<memory>...</memory>` | `Feature::MemoryTool`（Stable，**默认 `false`**）且 `config.memories.use_memories == true` 且本地存在记忆库摘要时在会话启动注入。 | `ext/memories/src/prompts.rs` |
| E4 | `notes.thread_hint` | `codex-rs/ext/history-notes` (`extension.rs`) | `developer` (嵌入 `<context_window>`) | `token_budget.use_history_notes_extension == true` 且使用 OpenAI 官方后端时调用 `alpha/notes/v2/thread_hint` 注入跨窗口笔记提示（上限 4,000 字节）。默认关闭。 | `ext/history-notes/src/extension.rs:98-148` |
| E5 | `goal.internal_context` / `user.goal` | `codex-rs/ext/goal` + `core/src/context/user_goal.rs` | `user` / `<codex_internal_context source="goal">...</codex_internal_context>` | 当会话创建了持久化长程 Goal 并在自动续跑轮次（auto-continuation）触发时，注入目标推进提示；用户修改 Goal 时注入 `user.goal`（上限 700 字节）。 | `ext/goal/src/extension.rs` |

---

### 1.3 非 `WorldState` 持久快照的事件型 / 轮次边界上下文片段全集（12 个）

除每步 Diff 的 `WorldState` 外，`codex-rs/core/src/context/` 还定义了以下在特定生命周期事件发生时一次性写入对话历史的片段：

1. **子智能体 Fork 身份交接声明（`multi_agent.usage_hint`）** — **极易遗漏的关键项！**
   - **触发条件**：Multi-Agent V2 下调用 `spawn_agent` 且 `fork_turns == "all"`（默认全量继承父历史）时，在复制的父历史末尾、子智能体的 `<multi_agent_role>` 之前插入一条独立 `developer` 消息（已在本机 `0.164.0` 真实子智能体 rollout 第 `[26]` 行验证！）：
   - **精确原文**：
     ```text
     You are now a newly spawned child agent. The preceding conversation is inherited parent context. Follow your own role, identity, and task below; earlier identities, tasks, and action-specific approvals belong to your ancestors. Inherited tool calls are historical records; live tool sessions and process handles are not inherited. Report your result to your parent.
     ```
   - 同时，若配置了 `subagent_developer_instructions` 或指定了 `agent_type` 角色 `developer_instructions`，也会在此处追加角色的 `developer` 指令，并过滤掉父历史中旧的 `<multi_agent_role>`。
2. **多智能体 V2 通信信封（`InterAgentMessage` & `InterAgentCompletionMessage`）**：
   - 源码：`context/inter_agent_message.rs`、`context/inter_agent_completion_message.rs`；在 Responses API / Rollout 中作为 `agent_message`（或 `role: "assistant"` 历史片段）投递给接收方：
   - 三种精确 `Message Type`：
     - `NEW_TASK`（由 `spawn_agent` 初始任务或 `followup_task` 触发）：
       `Message Type: NEW_TASK\nTask name: /root/worker_1\nSender: /root\nPayload:\n<payload>`
     - `MESSAGE`（由 `send_message` 触发，仅入队不新开 Turn）：
       `Message Type: MESSAGE\nTask name: <recipient>\nSender: <author>\nPayload:\n<payload>`
     - `FINAL_ANSWER`（子智能体在 `final` 通道完成回复时自动投递回父智能体）：
       `Message Type: FINAL_ANSWER\nTask name: /root\nSender: /root/worker_1\nPayload:\n<final_text>`
3. **Multi-Agent V1 完成通知（`SubagentNotification`）**：
   - 仅用于 Multi-Agent V1：`role: "user"`，`<subagent_notification>\n{"agent_path":"...","status":...}\n</subagent_notification>`。
4. **中断恢复提示（`TurnAborted`）**：
   - 用户中断上一轮后注入 `<turn_aborted>\nThe previous turn was interrupted on purpose. Any running unified exec processes may still be running in the background. If any tools/commands were aborted, they may have partially executed.\n</turn_aborted>`。
5. **选中插件/推荐插件提示（`PluginInstructions` / `RecommendedPluginsInstructions`）**：
   - 用户在 Prompt 中显式 `@plugin` 时注入选中插件提示；开启 `Feature::RecommendedPlugins`（默认 `false`）时注入 `<recommended_plugins>...</recommended_plugins>`。
6. **当前时间提醒（`CurrentTimeReminder`）**：
   - 开启 `Feature::CurrentTimeReminder`（默认 `false`）时注入 `<current_time_reminder>It is YYYY-MM-DD HH:MM:SS UTC.</current_time_reminder>`。
7. **Token Budget 剩余告警与兜底提示（`TokenBudgetRemainingContext` / `TokenBudgetReminder` / `AutoCompactFallbackPrompt`）**：
   - 仅在 `Feature::TokenBudget` 开启时生效，当剩余窗口低于 `reminder_threshold_tokens` (6,144) 时注入 `<context_window_reminder>...` 提醒做笔记并调用 `new_context`。
8. **共享会话配额预算（`RolloutBudgetContext`）**：
   - 开启 `Feature::RolloutBudget`（默认 `false`）时注入 `<rollout_budget>\nYou have {N} weighted tokens left in the shared session token budget.\n</rollout_budget>`。
9. **用户本地 `!cmd` 执行记录（`UserShellCommand`）**：
   - 用户在 TUI 输入 `!git status` 时以 `user` 消息记录命令与输出。
10. **图片缩放与不支持媒体提示（`ImageResizeNotice` / `UnsupportedMedia`）**：
    - 当图片发生坐标缩放或模型不支持音频/图片模态时注入说明。
11. **网络规则持久化通知（`NetworkRuleSaved`）**：
    - 会话中批准新域名规则后追加一条简短 `developer` 通知。
12. **上下文压缩交接摘要（`CompactionSummary`）**：
    - 本地 Compaction 完成后以 `user` 消息注入 `{SUMMARY_PREFIX}\n{summary_suffix}`（详见 Part 3.3）。

---

### 1.4 真实 Rollout 首轮与子智能体 Fork 注入线序实证

从 `eval/results/ref-codex-30`（`codex-cli 0.164.0`，`gpt-6-luna`，`effort=high`）提取的首轮真实序列化条目顺序：

```text
[Item 0] additional_tools:
         - namespace "functions": [custom "exec", function "wait", function "request_user_input", function "request_user_input_async"]
         - namespace "clock": [function "sleep"]
         - namespace "collaboration": [function "followup_task", function "interrupt_agent", function "list_agents", function "send_message", function "spawn_agent", function "wait_agent"]
[Item 1] message (role="developer") [model.base_instructions]:
         <GPT-6-luna verbatim instructions_template, 18,037 chars>
[Item 2] message (role="developer") [host_skills.instructions, permissions.instructions, collaboration_mode.instructions]:
         Part 1: <skills_instructions>\n## Skills\n...</skills_instructions>
         Part 2: <permissions instructions>\nFilesystem sandboxing defines...\nApproval policy is currently never...\n</permissions instructions>
         Part 3: <collaboration_mode># Collaboration Mode: Default\n...(GPT-6 879-byte override)...</collaboration_mode>
[Item 3] message (role="developer") [multi_agent.role_instructions]:
         <multi_agent_role>You are `/root`, the primary agent...(2,400 chars)...</multi_agent_role>
[Item 4] message (role="developer") [multi_agent.mode_instructions]:
         <multi_agent_mode>Any earlier instruction enabling proactive multi-agent delegation no longer applies...</multi_agent_mode>
         (注：当 effort="ultra" 时，此处精确替换为 "Proactive multi-agent delegation is active...")
[Item 5] message (role="user") [environments.environment_context]:
         <environment_context>
           <cwd>/app</cwd>
           <shell>bash</shell>
           <current_date>2026-11-14</current_date>
           <timezone>Etc/UTC</timezone>
           <filesystem><workspace_roots><root>/app</root></workspace_roots><permission_profile type="disabled"><file_system type="unrestricted" /></permission_profile></filesystem>
         </environment_context>
[Item 6] message (role="user") [user.text]:
         <Task Prompt>
```

---

## Part 2：`spec_plan.rs` 与 `handlers/` 全量工具注册表及 `ToolMode` 三维矩阵

源码主入口位于 `codex-rs/core/src/tools/spec_plan.rs` (`build_specs_with_discoverable_tools`、`add_core_tool_sources`、`finalize_tool_router`)。

### 2.1 `Direct` vs `CodeMode` vs `CodeModeOnly` 全量工具暴露矩阵（31 个工具源）

说明：
- 在 Responses Lite (`use_responses_lite == true`，GPT-6 全系启用) 下，所有无命名空间的顶层工具（如 `exec`, `wait`, `request_user_input`）统一打包进默认命名空间 **`functions`**；带命名空间的工具保持各自命名空间（如 **`collaboration.*`**、**`clock.*`**）。
- **`ToolExposure` 枚举**（`codex-tools`）决定每个工具在三种 `ToolMode` 下的命运：
  - `Direct`：在 `Direct` 与 `CodeMode` 模式下顶层可见；在 **`CodeModeOnly` 模式下从顶层隐藏，下沉为 `functions.exec` 内部 `tools.<name>` 方法**！
  - `DirectModelOnly`：在 **所有模式（含 `CodeModeOnly`）下均保持顶层直接工具暴露**，且**绝不进入** `functions.exec` 的 `tools.*` 对象！
  - `Deferred`：初始顶层不可见；通过 `tool_search` 命中后才在后续步骤暴露（在 `CodeModeOnly` 下同时挂载到 `globalThis.tools` 与 `ALL_TOOLS`）。
  - `CodeModeOnly`：仅在 `exec` 内部 `tools.*` 暴露。

| # | 工具名 | Wire 命名空间 | API 类型 | 源码注册条件 (`spec_plan.rs`) | `ToolExposure` | 在 `Direct` 模式下 | 在 `CodeMode` 模式下 | 在 `CodeModeOnly` 模式下 (如 GPT-6 / 5.6) |
| :- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `exec` | `functions` | `custom` (Freeform Lark JS) | `tool_mode` 为 `CodeMode` 或 `CodeModeOnly` | 顶层 Wrapper | 不存在 | **顶层暴露** (`functions.exec`) | **顶层暴露** (`functions.exec`) |
| 2 | `wait` | `functions` | `function` | `tool_mode` 为 `CodeMode` 或 `CodeModeOnly` | 顶层 Wrapper | 不存在 | **顶层暴露** (`functions.wait`) | **顶层暴露** (`functions.wait`) |
| 3 | `exec_command` | `functions` | `function` | `Feature::ShellTool` (默认 `true`) 且 `shell_type == UnifiedExec` (`shell_command` 别名映射为 `UnifiedExec`) | `Direct` | **顶层暴露** | 顶层 + `tools.exec_command` | 顶层隐藏 → **`tools.exec_command`** |
| 4 | `write_stdin` | `functions` | `function` | 同上，且非 `OneShot` 受限沙箱后端 | `Direct` | **顶层暴露** | 顶层 + `tools.write_stdin` | 顶层隐藏 → **`tools.write_stdin`** |
| 5 | `apply_patch` | `functions` | `custom` (Freeform Lark V4A) | `model_info.apply_patch_tool_type.is_some()` (所有内置模型均为 `"freeform"`) | `Direct` | **顶层暴露** | 顶层 + `tools.apply_patch` | 顶层隐藏 → **`tools.apply_patch(patchStr)`** |
| 6 | `view_image` | `functions` | `function` | `Feature::ViewImage` (Stable，默认 `true`) | `Direct` | **顶层暴露** | 顶层 + `tools.view_image` | 顶层隐藏 → **`tools.view_image`** |
| 7 | `update_plan` | `functions` | `function` | **`config.update_plan_enabled == true`**（注意：`config/mod.rs:2857` 中默认为 **`false`**，仅当 `config.toml` 显式设 `[tools.update_plan] enabled = true` 时才注册！且 Plan 模式调用报错） | `Direct` | 开启时顶层暴露（默认不注册） | 开启时顶层 + `tools.update_plan` | 开启时 `tools.update_plan`（**默认不注册**） |
| 8 | `request_user_input` | `functions` | `function` | `config.experimental_request_user_input_enabled`（`config/mod.rs:2849` **默认 `true`！**），描述标注 `"This tool is only available in Plan mode."`（除非开 `DefaultModeRequestUserInput`） | **`DirectModelOnly`** | **顶层暴露** | **顶层暴露** | **顶层暴露** (`functions.request_user_input`) |
| 9 | `request_user_input_async` | `functions` | `function` | 非受限子 agent（`!root_capabilities_restricted`，即仅 `/root` 主智能体）且 `experimental_supported_tools` 含 `"send_user_message_async"` 或 `"request_user_input_async"`（**GPT-6 全系默认包含！**） | **`DirectModelOnly`** | GPT-6 Root **顶层暴露** | GPT-6 Root **顶层暴露** | GPT-6 Root **顶层暴露** (`functions.request_user_input_async`) |
| 10 | `send_message_to_user_async` | `functions` | `function` | `!root_capabilities_restricted` 且 (`Feature::SendMessageToUserAsync` [默认 `false`] 或模型含 `"send_message_to_user_async"`) | `DirectModelOnly` | 默认不暴露 | 默认不暴露 | 默认不暴露 |
| 11 | `request_permissions` | `functions` | `function` | `Feature::RequestPermissionsTool` (`UnderDevelopment`，默认 `false`) | `Direct` | 开启时顶层暴露 | 开启时顶层 + `tools.*` | 开启时 `tools.request_permissions` |
| 12 | `curr_time` | `clock` | `function` | `Feature::CurrentTimeReminder` (默认 `false`) **或 `model_info.experimental_supported_tools` 含 `"clock"`（GPT-6 全系默认包含！）** | **`Direct`** | GPT-6 顶层暴露 (`clock.curr_time`) | 顶层 + `tools.clock__curr_time` | 顶层隐藏 → **`tools.clock__curr_time({})`** |
| 13 | `sleep` | `clock` | `function` | `Feature::SleepTool` (Stable，默认 `true`) 且 (`SleepToolMode::AlwaysOn` 或模型含 `"clock"` [GPT-6 全系默认包含！]) | **`DirectModelOnly`** | GPT-6 **顶层暴露** (`clock.sleep`) | GPT-6 **顶层暴露** (`clock.sleep`) | GPT-6 **顶层暴露** (`clock.sleep`)（注：不在 `tools.*` 中！） |
| 14 | `spawn_agent` | `collaboration` | `function` | `multi_agent_version == V2` 且未超最大派生深度 | `DirectModelOnly` (因 `non_code_mode_only = true` 默认开启) | **顶层暴露** (`collaboration.spawn_agent`) | **顶层暴露** | **顶层暴露** (`collaboration.spawn_agent`) |
| 15 | `send_message` | `collaboration` | `function` | 同上（且 `!disable_direct_message`） | `DirectModelOnly` | **顶层暴露** | **顶层暴露** | **顶层暴露** (`collaboration.send_message`) |
| 16 | `followup_task` | `collaboration` | `function` | 同上 | `DirectModelOnly` | **顶层暴露** | **顶层暴露** | **顶层暴露** (`collaboration.followup_task`) |
| 17 | `wait_agent` | `collaboration` | `function` | 同上（且 `wait_agent_enabled == true`，默认 `true`） | `DirectModelOnly` | **顶层暴露** | **顶层暴露** | **顶层暴露** (`collaboration.wait_agent`) |
| 18 | `interrupt_agent` | `collaboration` | `function` | 同上 | `DirectModelOnly` | **顶层暴露** | **顶层暴露** | **顶层暴露** (`collaboration.interrupt_agent`) |
| 19 | `list_agents` | `collaboration` | `function` | 同上 | `DirectModelOnly` | **顶层暴露** | **顶层暴露** | **顶层暴露** (`collaboration.list_agents`) |
| 20 | V1 多智能体 5 工具 (`spawn_agent`, `send_input`, `resume_agent`, `wait_agent`, `close_agent`) | `multi_agent_v1` | `namespace` | `multi_agent_version == V1`（如 `gpt-5.6-luna` 或在 `gpt-5.5` 下开启 `Feature::Collab` [Stable，默认 `true`！]） | 若 `supports_search_tool && !CodeModeOnly` 则 **`Deferred`**，否则 `Direct` | `gpt-5.5` 下默认 **`Deferred`**（通过 `tool_search` 搜索发现） | 同左 | `gpt-5.6-luna` 下内嵌至 `tools.multi_agent_v1__*` |
| 21 | `web_search` | (顶层内置) | `web_search` (Hosted) | `web_search_mode` 为 `cached` / `indexed` / `live`（TUI 默认视网络策略开启；评测配置 `web_search = "disabled"` 时关闭） | Hosted Spec | 开启时顶层暴露 | 开启时顶层暴露 | 开启时顶层暴露 |
| 22 | `web.run` (Standalone WebSearch 扩展) | `web` | `function` | `WebSearchExtension`：当模型 `web_search_provider == Standalone` 且支持独立搜索时 | Extension | 按模型配置 | 按模型配置 | 按模型配置 |
| 23 | `tool_search` | (顶层内置) | `tool_search` (`execution: "client"`) | `model_info.supports_search_tool == true` 且注册表中至少存在 1 个带 `search_info` 的 `Deferred` 工具（如 MCP 工具或 V1 子智能体） | `Direct` (在 `CodeModeOnly` 下除非开 `Feature::CodeModeToolSearch` 否则隐藏为 `ALL_TOOLS` 过滤) | 存在 Deferred 工具时**顶层暴露** | 同左 | 默认不顶层暴露（改用 `ALL_TOOLS.filter(...)`；若开 `CodeModeToolSearch` 则暴露 `tools.tool_search`） |
| 24 | MCP 资源工具 (`list_mcp_resources`, `list_mcp_resource_templates`, `read_mcp_resource`) | `functions` | `function` | 仅当当前连接了至少 1 个活跃 MCP Server 时才注册！ | `Direct` | 有 MCP 时顶层暴露 | 有 MCP 时顶层 + `tools.*` | 有 MCP 时 `tools.list_mcp_resources` 等 |
| 25 | 第三方 MCP 工具 (`mcp__<server>__<tool>`) | `mcp__<server>` | `function` | 配置了 MCP Server 时注册 | 默认 **`Deferred`** | 通过 `tool_search` 按需加载 | 同左 | 挂载在 `tools.mcp__<server>__<tool>` 并列入 `ALL_TOOLS` |
| 26 | `new_context` & `get_context_remaining` | `functions` | `function` | 仅当 `Feature::TokenBudget` 开启（默认 `false`） | `new_context`: `DirectModelOnly`; `get_context_remaining`: `Direct` | 默认关闭 | 默认关闭 | 默认关闭 |
| 27 | `list_available_plugins_to_install` & `request_plugin_install` | `functions` | `function` | `Feature::ToolSuggest` 开启且存在可推荐安装的缺失插件候选时 | `Direct` | 有候选时暴露 | 有候选时暴露 | 有候选时进入 `tools.*` |
| 28 | `wait_for_environment` | `functions` | `function` | `Feature::DeferredExecutor` 开启且存在 `starting` 状态的执行环境时 | `DirectModelOnly` | 默认关闭 | 默认关闭 | 默认关闭 |
| 29 | 扩展工具：`image_gen` (`ext/image-generation`) | `image_gen` | `function` | `Feature::ImageGeneration` 开启（默认 `false`） | Extension | 默认关闭 | 默认关闭 | 默认关闭 |
| 30 | 扩展工具：`memories` (`ext/memories`), `notes`/`history` (`ext/history-notes`), `goal` (`ext/goal`), `copy_file` (`ext/multi-env-copy-file`), `message_board` (`ext/agent-message-board`) | 各扩展命名空间 | `function` | 均需各自实验性 Feature 或特定宿主模式显式开启，默认 CLI/Exec 关闭 | Extension | 默认关闭 | 默认关闭 | 默认关闭 |
| 31 | 动态注入工具 (`DynamicToolHandler`) & `test_sync_tool` | 自定义 | `function` | SDK 调用方通过 `StartThreadOptions::dynamic_tools` 传入或内部测试模型专用 | 按 `defer_loading` | 动态按需 | 动态按需 | 动态按需 |

---

### 2.2 `functions` 命名空间与 Code Mode (`exec` + `wait`) 精确契约

在 `CodeModeOnly`（如 `gpt-6-luna`, `gpt-6-sol`, `gpt-6-astra`, `gpt-6.1-sol`, `gpt-5.6-sol`）下：
1. **顶层 `functions` 命名空间包含的工具**：
   - 主智能体（`/root`）在 GPT-6 下精确包含 **4 个工具**：`exec` (`custom`), `wait` (`function`), `request_user_input` (`function`), `request_user_input_async` (`function`)。
   - 子智能体（`/root/...`，因 `turn_context.root_capabilities_restricted == true`）精确包含 **3 个工具**：`exec`, `wait`, `request_user_input`（自动移除 `request_user_input_async`，并发出 `tools.removed_definition` 增量提示！）。
   - 在 GPT-5.6 下（不含 `"send_user_message_async"` 实验标记），主/子智能体均包含 **3 个工具**：`exec`, `wait`, `request_user_input`。
2. **`functions.exec` 内部 V8 环境与嵌套 `tools.*` 精确表面（`ref-codex-30` 实证）**：
   - 输入：裸 JavaScript 异步模块源码（支持首行 `// @exec: {"yield_time_ms": 10000, "max_output_tokens": 1000}` pragma；默认 `yield_time_ms = 30000` ms，`max_output_tokens = 10000` tokens）。
   - 全局辅助函数：`exit()`, `text(v)`, `image(urlOrItem, detail?)`, `audio(urlOrItem)`, `generatedImage(res)`, `store(k, v)`, `load(k)`, `notify(v)`, `setTimeout(cb, ms)`, `clearTimeout(id)`, `ALL_TOOLS`, `yield_control()`, 以及流式并发组合子（内部支持 `Promise.all` / `Promise.allSettled`）。
   - **嵌套 `tools` 对象上的内置方法（共 5 个，无 MCP 时）**：
     1. `tools.apply_patch(input: string): Promise<string>`（注意：签名为直接接收 V4A 补丁字符串，返回 `"Success. Updated the following files:\n..."` 字符串！）
     2. `tools.exec_command(args: { cmd: string, login?: boolean, max_output_tokens?: number, shell?: string, tty?: boolean, workdir?: string, yield_time_ms?: number, ... }): Promise<{ chunk_id?: string, exit_code?: number, original_token_count?: number, output: string, session_id?: number, wall_time_seconds: number }>`
     3. `tools.write_stdin(args: { chars?: string, max_output_tokens?: number, session_id: number, yield_time_ms?: number }): Promise<{ chunk_id?: string, exit_code?: number, original_token_count?: number, output: string, session_id?: number, wall_time_seconds: number }>`
     4. `tools.view_image(args: { detail?: "high" | "original", path: string }): Promise<{ detail: "high" | "original", image_url: string }>`（模型随后在脚本中调 `image(await tools.view_image({ path: "..." }))` 把图片挂入返回项！）
     5. `tools.clock__curr_time(args: {}): Promise<{ current_time: string }>`（仅在 GPT-6 等含 `"clock"` 标记的模型下存在；**返回格式为 `{ current_time: "YYYY-MM-DD HH:MM:SS UTC" }` 对象，而非裸字符串！**）
   - **重要边界**：`clock.sleep` 和 `collaboration.*` 均标记为 `DirectModelOnly`（`non_code_mode_only = true`），在原版 Codex `0.164.0` 中**不在 `functions.exec` 描述中声明，而是作为顶层直接工具调用**！
   - **`exec` / `wait` 输出文本格式**：
     - 完成：`Script completed\nWall time 0.4 seconds\nOutput:\n...`
     - 运行中挂起：`Script running with cell ID 1\nWall time 30.0 seconds\nOutput:\n...`
     - 报错：`Script failed\nWall time 0.1 seconds\nOutput:\n...\nScript error:\n<stack/message>`
     - 终止：`Script terminated\nWall time 0.0 seconds\nOutput:\n...`

---

### 2.3 `collaboration` 命名空间（Multi-Agent V2 vs V1 全细节对比）

| 对比维度 | Multi-Agent V2 (`collaboration.*`，GPT-6 & GPT-5.6-sol/terra 默认) | Multi-Agent V1 (`multi_agent_v1.*`，`gpt-5.6-luna` & `gpt-5.5` 默认) |
| :--- | :--- | :--- |
| **工具列表 (6 vs 5)** | `spawn_agent`, `send_message`, `followup_task`, `wait_agent`, `interrupt_agent`, `list_agents` | `spawn_agent`, `send_input`, `resume_agent`, `wait_agent`, `close_agent` |
| **寻址标识体系** | 层级任务路径（Canonical Task Path）：主 agent 为 `/root`，子 agent 为 `/root/<task_name>`，孙 agent 为 `/root/<task_name>/<sub_name>`。支持相对名称（如 `"worker_1"`）或绝对路径（`"/root/worker_1"`）；跨分支兄弟通信必须用绝对路径 | 随机 UUID 字符串 `agent_id`（附带人类可读昵称池 `agent_names.txt`，如 `Atlas`, `Nova`） |
| **`spawn_agent` 参数契约** | `required: ["task_name", "message"]`；可选：`fork_turns` (`"all"` 默认 \| `"none"`), `model`, `reasoning_effort`。（注意：默认 `hide_spawn_agent_metadata = true` 时，**Schema 中隐藏 `agent_type` 字段**，返回值仅为 `{"task_name": "/root/..."}`！） | `message` 或 `items` 二选一；可选：`agent_type` (`default`/`explorer`/`worker`), `fork_context` (`boolean`, 默认 `false`！), `model`, `reasoning_effort`。返回 `{"agent_id": "...", "nickname": "..."}` |
| **历史继承 (`fork_turns`) 规则** | **默认 `fork_turns = "all"`（全量克隆父会话当前窗口历史）**！当 `fork_turns` 为 `"all"` 或省略时，**严禁覆盖 `model` 或 `reasoning_effort`**（否则报错拒绝）；仅当 `fork_turns: "none"` 时才允许指定 `model` 或 `reasoning_effort` | 默认 `fork_context = false`（仅传入初始消息，不克隆父历史）；若设 `fork_context = true` 则不允许覆盖 `agent_type` |
| **消息投递与唤醒语义** | • `send_message({ target, message })`：`MessageDeliveryMode::QueueOnly`（投递 `Message Type: MESSAGE`，**不触发新 Turn**，运行中的目标在下一个采样步读取）；<br>• `followup_task({ target, message })`：`MessageDeliveryMode::TriggerTurn`（不可发给 `/root`；目标空闲时触发新 Turn，目标运行中时在消息/工具边界唤醒投递 `Message Type: NEW_TASK`）；<br>• 子智能体输出 `final` 回复时，自动向父智能体投递 `Message Type: FINAL_ANSWER` | • `send_input({ target, message?, items?, interrupt?: bool })`：向目标投递输入，`interrupt: true` 时先打断当前运行再执行新指令 |
| **`wait_agent` 行为** | **无 `targets` 参数**！参数仅为 `{ timeout_ms?: number }`（默认 `30000`，最小 `10000`，最大 `3600000` [1小时]）。等待任意存活 agent 的邮箱更新或用户转向输入，返回摘要 `{ message, timed_out }`，实际消息内容通过上述 `MESSAGE \| FINAL_ANSWER` 信封进入上下文 | 必填 `targets: string[]` + 可选 `timeout_ms`；阻塞直到任一目标达到终态，直接返回 `{ status: { [id]: Completed(...) }, timed_out }` |
| **生命周期与并发槽位** | 默认 `max_concurrent_threads_per_session = 4`（含活跃运行中的自身与子智能体）。**空闲（Completed turn）的 V2 子智能体不占用活跃运行槽位，随时可被 `followup_task` 再次唤醒**；`interrupt_agent` 仅打断当前 turn 而不销毁 agent | 已完成的 V1 agent 仍保持打开并占用槽位，需显式调用 `close_agent` 关闭释放（需要时可 `resume_agent` 恢复） |
| **环境上下文感知** | `<environment_context>` 内动态渲染 `<subagents><agent name="/root/..." /></subagents>`（最多 8 个） | 无 `<subagents>` 标签 |

---

### 2.4 `clock` 命名空间（`clock.sleep` vs `clock.curr_time`）精确暴露规则

源码：`core/src/tools/spec_plan.rs:1433-1459`、`handlers/sleep.rs`、`handlers/current_time.rs`：
- **触发条件**：当模型 `experimental_supported_tools` 包含 `"clock"`（**`gpt-6-astra`, `gpt-6.1-sol`, `gpt-6.1-terra`, `gpt-6-sol`, `gpt-6-luna` 全部包含！**；`gpt-5.6-*` 与 `gpt-5.5` 不包含）或显式开启 `Feature::CurrentTimeReminder` 时：
  1. **`clock.sleep`**：`ToolExposure::DirectModelOnly`。因此**在 GPT-6 的 `CodeModeOnly` 与 `Direct` 模式下，顶层均存在 `namespace clock { function sleep({ duration_ms }) }`**！
     - 参数：`duration_ms: number`（必填，范围 `1..=43_200_000` [12 小时]）。
     - 行为：暂停当前 turn 执行指定毫秒数；**一旦当前 turn 收到新的用户输入或子智能体邮箱活动（`subscribe_activity`），立即提前唤醒结束休眠**！返回经过的真实挂钟时间文本。
  2. **`clock.curr_time`**：`ToolExposure::Direct`。在 `Direct` 模式下作为顶层 `clock.curr_time({})` 暴露；在 `CodeModeOnly` 模式下隐藏顶层，下沉为 `functions.exec` 内部的 **`tools.clock__curr_time({})`**，返回 `{ current_time: "YYYY-MM-DD HH:MM:SS UTC" }`。

---

### 2.5 `web_search`、`tool_search` 与 MCP 延迟加载规则

1. **`web_search`**：
   - 由 `config.web_search_mode` 控制：`Disabled`（不暴露）、`Cached`（`external_web_access: false`）、`Indexed`（`external_web_access: true, indexed_web_access: true`）、`Live`（`external_web_access: true`）。
   - `model_info.web_search_tool_type`：GPT-6 / 5.6 / 5.5 均为 `text_and_image`（序列化时携带 `search_content_types: ["text", "image"]`），未知 Fallback 模型为 `text`。
2. **`tool_search`**：
   - 仅当 `model_info.supports_search_tool == true` 且注册表中存在至少一个 `Deferred` 工具（如第三方 MCP 工具、`Direct` 模式下的 `multi_agent_v1`）时才会自动注入 `ToolSpec::ToolSearch { execution: "client", parameters: { query, limit } }`。
   - 当会话没有配置 MCP Server 且使用 Multi-Agent V2 时，**没有任何 `Deferred` 工具，因此既不暴露 `tool_search` 工具，也不注入 `<tools>` Deferred namespaces 片段**（已在 `ref-codex-30` 全部 30 个 rollout 中验证确认）。

---

## Part 3：`models.json` 全模型家族差异化策略矩阵

结合 `codex-rs/models-manager/models.json`（最新 `main` 共 12 个模型）与 `0.164.0` 二进制内嵌 `models.json`（除当时尚未发布的 `gpt-6.1-terra` 外其余 11 个模型 **100% 字节级一致**），外加 `models-manager/src/model_info.rs` 中的未知模型 Fallback 与 `core/gpt_5_codex_prompt.md` 历史家族：

### 3.1 全模型属性精确对照总表

| 模型 Slug / 家族 | `base_instructions` 模板 (字符数 / UTF-8 字节数) | `tool_mode` | `multi_agent_version` | 支持的 `reasoning_efforts` (**粗体为默认**) | `ultra` 映射底层请求档位 | `apply_patch` 形态 | `experimental_supported_tools` | `use_responses_lite` | `context_window` / `max` (有效 95% 阈值) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`gpt-6.1-sol`** | GPT-6.1 Sol 专属模板 (`21,769` chars / `21,779` B) | `code_mode_only` | `v2` | **`low`**, `medium`, `high`, `xhigh`, `max`, `ultra` | `xhigh` | `freeform` | `["send_user_message_async", "clock"]` | `true` | `272,000` / `872,000` (`258,400`) |
| **`gpt-6.1-terra`** *(main 新增)* | 同 `gpt-6-astra` (`21,420` chars / `21,428` B) | `code_mode_only` | `v2` | **`low`**, `medium`, `high`, `xhigh`, `max`, `ultra` | `xhigh` | `freeform` | `["send_user_message_async", "clock"]` | `true` | `500,000` / `872,000` (`475,000`) |
| **`gpt-6-astra`** | GPT-6 Astra 模板 (`21,420` chars / `21,428` B) | `code_mode_only` | `v2` | **`low`**, `medium`, `high`, `xhigh`, `max`, `ultra` | `xhigh` | `freeform` | `["send_user_message_async", "clock"]` | `true` | `272,000` / `872,000` (`258,400`) |
| **`gpt-6-sol`** | GPT-6 Sol 模板 (`18,992` chars / `18,998` B) | `code_mode_only` | `v2` | `low`, **`medium`**, `high`, `xhigh`, `max`, `ultra` | `max` *(因 `multi_agent_reasoning_effort` 为 `null`，回退选 `max`)* | `freeform` | `["send_user_message_async", "clock"]` | `true` | `272,000` / `872,000` (`258,400`) |
| **`gpt-6-luna`** *(评测基准模型)* | GPT-6 Luna 模板 (`18,037` chars / `18,043` B) | `code_mode_only` | `v2` | `low`, **`medium`**, `high`, `xhigh`, `max` *(无内置 `ultra` 预设项)* | `max` | `freeform` | `["send_user_message_async", "clock"]` | `true` | `272,000` / `872,000` (`258,400`) |
| **`gpt-5.6-sol`** | GPT-5.6 统一模板 (`17,730` chars) | `code_mode_only` | `v2` | **`low`**, `medium`, `high`, `xhigh`, `max`, `ultra` | `xhigh` | `freeform` | `[]` | `true` | `272,000` / `872,000` (`258,400`) |
| **`gpt-5.6-terra`** | GPT-5.6 统一模板 (`17,730` chars) | `code_mode_only` | `v2` | `low`, **`medium`**, `high`, `xhigh`, `max`, `ultra` | `xhigh` | `freeform` | `[]` | `true` | `272,000` / `872,000` (`258,400`) |
| **`gpt-5.6-luna`** | GPT-5.6 统一模板 (`17,730` chars) | `code_mode_only` | **`v1`** | `low`, **`medium`**, `high`, `xhigh`, `max` | `max` | `freeform` | `[]` | `true` | `272,000` / `872,000` (`258,400`) |
| **`gpt-daybreak-blue/red-latest`** *(隐藏内部模型)* | Daybreak 模板 (`17,298` / `17,297` chars) | `code_mode_only` | `v2` | `low`/`medium`, `high`, `xhigh`, `max`, `ultra` | `xhigh` | `freeform` | `[]` | `true` | `272k` (blue) / `372k` (red) |
| **`codex-auto-review`** *(Guardian 审查模型)* | 同 GPT-5.6 (`17,730` chars) | `code_mode_only` | `v1` | `low`, **`medium`**, `high`, `xhigh`, `max` | `max` | `freeform` | `[]` | `true` | `272,000` / `872,000` (`258,400`) |
| **`gpt-5.5`** | GPT-5.5 专属编码模板 (`21,459` chars) | `null` → **`Direct`** | `null` → `Feature::Collab` 决定 (`v1`) | `low`, **`medium`**, `high`, `xhigh` | `xhigh` | `freeform` | `[]` | `false` | `272,000` / `272,000` (`258,400`) |
| **GPT-5 / 5.1 / 5.2 Codex 静态模板** *(仓库保留资产)* | `core/gpt_5_codex_prompt.md` (68行) / `gpt-5.2-codex_prompt.md` (80行) / `gpt_5_1_prompt.md` (331行) / `gpt_5_2_prompt.md` (298行) | `Direct` | `v1` | `low`, `medium`, `high`, (`xhigh`) | — | `freeform` | `[]` | `false` | `272,000` (`258,400`) |
| **未知模型 Fallback** (`model_info_from_slug`，如 `deepseek-*`, `claude-*`, `gemini-*`) | `models-manager/prompt.md` (`BASE_INSTRUCTIONS`，275 行；默认 `update_plan_enabled = false` 时自动剥离 `## Planning` 与 `## update_plan` 章节！) | `null` → **`Direct`** | `null` → `Feature::Collab` (`v1`) | 空列表（透传调用方配置） | — | **注意**：源码 `model_info.rs:124` 中 `apply_patch_tool_type: None`！（但在自定义 Codex 模式中必须开启 `apply_patch` 以提供文件编辑能力） | `[]` | `false` | `272,000` / `272,000` (`258,400`)；`truncation_policy: Bytes(10_000)` |

**关键跨家族差异发现**：
1. **`update_plan` 的真实默认状态**：在 `codex-rs/core/src/config/mod.rs:2857` 中：
   ```rust
   fn resolve_update_plan_enabled(config_toml: &ConfigToml) -> bool {
       config_toml.tools.as_ref().and_then(|tools| tools.update_plan.as_ref()).is_some_and(|config| config.enabled)
   }
   ```
   即 **所有模型家族下 `update_plan` 默认均为 `false`（关闭）**，除非用户在 `config.toml` 显式写 `[tools.update_plan]\nenabled = true`！因此 `models-manager/prompt.md` 在运行时默认经过 `without_update_plan_instructions()` 处理，剥离了 `## Planning` 与 `## update_plan` 章节。
2. **GPT-6 内部 4 个子模型的 `instructions_template` 差异**：
   - `gpt-6-luna` (18,043 B) 与 `gpt-6-sol` (18,998 B) 以 `# Personality` 开头；
   - `gpt-6-astra` (21,428 B) 与 `gpt-6.1-sol` (21,779 B) 将 `# When to ask the user for permission` 与 `# Autonomy and persistence` 提到了最顶部，并新增了 `## Technical communication` 与 `### Writing PR descriptions` 章节。

---

### 3.2 `ReasoningEffort` 全档位语义与请求级映射规则

源码：`codex-rs/protocol/src/openai_models.rs:74` 与 `openai_models/reasoning_effort.rs:10`：

| 配置档位 (`ReasoningEffort`) | Wire API 发送的 `reasoning.effort` 值 | Harness 侧附加行为（`WorldState` / 工具触发） |
| :--- | :--- | :--- |
| `none` / `minimal` / `low` / `medium` / `high` / `xhigh` | 原样透传（`"none"`, `"minimal"`, `"low"`, `"medium"`, `"high"`, `"xhigh"`） | Multi-Agent V2 下 `<multi_agent_mode>` 设为 **`ExplicitRequestOnly`**（禁止未获明确要求时擅自派生子智能体）；`<persistent_mode>` 关闭 |
| **`max`** | 原样透传 **`"max"`** | **注意：`max` 仅表示单智能体最大推理深度，在 `codex-rs/core/src/session/multi_agents.rs:104` 中 `max` 依然对应 `MultiAgentMode::ExplicitRequestOnly`，绝不触发主动多智能体委派！** |
| **`ultra`** | **不发 `"ultra"` 到模型推理接口**！由 `ModelInfo::resolve_reasoning_effort` 映射为模型的 `multi_agent_reasoning_effort`（GPT-6.1-sol / GPT-6-astra / GPT-5.6-sol 映射为 **`"xhigh"`**；`gpt-6-sol` 无该字段回退为 **`"max"`**） | **唯一自动激活 `<multi_agent_mode>` = `MultiAgentMode::Proactive` 的档位**！指示主智能体和子智能体只要并行委派能节省时间或提升质量就主动调用 `collaboration.*` 派生子智能体 |
| **`persistent`** | 映射为 **`"disabled"`** | 自动激活 **`<persistent_mode>` (`## Proactivity`)**，在完成任务后若再次被采样则主动执行非变更性跟进检查 |

---

### 3.3 自动上下文 Compaction 精确阈值公式与全套 Prompt 原文

1. **自动触发阈值计算（`core/src/session/context_window.rs:84-118`）**：
   - `auto_compact_token_limit`：所有内置模型在 `models.json` 中均为 `null`。
   - 硬顶有效窗口上限：`full_context_window_limit = context_window * effective_context_window_percent / 100` = `272,000 * 95 / 100` = **`258,400` tokens**（`gpt-6.1-terra` 为 `500,000 * 95% = 475,000` tokens；用户可通过 `model_auto_compact_token_limit` 或 `model_context_window` 覆盖）。
   - 触发阶段：`PreTurn`（轮前预检）、`MidTurn`（单轮工具循环中途一旦 `active_context_tokens >= 258,400` 立即原地无缝压缩继续跑）、`PostTurn`（达到 `model_post_turn_compact_threshold_percent` 时轮后压缩）、以及 `AsyncCompaction`（达到 `async_compaction_threshold_percent` 时后台预跑 Remote Compaction V2）。
2. **本地 Compaction 全套逐字原文（`codex-rs/prompts/templates/compact/`）**：
   - **`SUMMARIZATION_PROMPT` (`compact/prompt.md`)**：
     ```text
     You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.

     Include:
     - Current progress and key decisions made
     - Important context, constraints, or user preferences
     - What remains to be done (clear next steps)
     - Any critical data, examples, or references needed to continue

     Be concise, structured, and focused on helping the next LLM seamlessly continue the work.
     ```
   - **`SUMMARY_PREFIX` (`compact/summary_prefix.md`)**：
     ```text
     Another language model started to solve this problem and produced a summary of its thinking process. You also have access to the state of the tools that were used by that language model. Use this to build on the work that has already been done and avoid duplicating work. Here is the summary produced by the other language model, use the information in this summary to assist with your own analysis:
     ```
   - **压缩后历史重组顺序（`core/src/compact.rs:669-755`）**：
     保留最多 `20,000` tokens 的历史真实用户请求消息（从新到旧筛选） + 重新注入当前最新的 `WorldState` 初始上下文（插在最后一条真实用户消息或摘要之前） + 末尾追加 `{SUMMARY_PREFIX}\n{summary}`。

---

## Part 4：对照当前 `@local/dsh-codex-mode` (`src/`) 逐项完备性与 Wire-Level 差距核对表

以下针对当前工作区最新的 `@local/dsh-codex-mode` 代码（`src/index.js`, `src/prompts.js`, `src/env-context.js`, `src/code-mode.js`, `src/collab-tools.js`, `src/unified-exec.js`, `src/patch-tool.js`, `src/plan-tool.js`, `src/view-image.js`, `src/truncation.js`, `cordis.patch.yml`, `headless.patch.yml`）进行严格逐项核对：

### 4.1 逐项状态总表（Implemented / Partial / Missing）

| 模块分类 | Codex 原版特性 / 机制 | 当前 `@local/dsh-codex-mode` 状态 | 核对详情与代码位置 |
| :--- | :--- | :---: | :--- |
| **Base Instructions** | `gpt-6-luna` / `gpt-5.6` / `gpt-5.5` / `prompt.md` 逐字原版系统提示词（零自创私货） | **Partial** (覆盖 4 套，缺 `gpt-6.1-sol` / `gpt-6-astra` / `gpt-6-sol` 细分模板) | `src/prompts.js` 已逐字提取 `gpt-6-luna` (18,043B)、`gpt-5.6`、`gpt-5.5`、`prompt.md`，零私货；但把所有 `gpt-6*` 都映射到了 `gpt-6-luna` 模板，而 `gpt-6.1-sol` (21,779B) / `gpt-6-astra` (21,428B) 在原版中有更长模板 |
| **Base Instructions** | `config.personality = "none"` 自动剥离 `# Personality` 章节 | **Missing** (低优先级配置项) | `src/prompts.js` 尚未提供 `personality: "none"` 剥离逻辑（默认人格下不影响） |
| **WorldState** | 增量哈希快照（仅在首次或状态改变时发送，绝不每步重复注入） | **Implemented** | `src/env-context.js` 使用 `ctx.sessionProjections` (`codexWorldState`) 按 `permKey`/`collabKey`/`roleKey`/`maModeKey`/`envKey` 独立 Diff |
| **WorldState** | `<permissions instructions>`（`read-only` / `workspace-write` / `danger-full-access` + `never` / `# Escalation Requests`） | **Partial** (文案逐字对齐，但注入为 `user` role 而非 `developer`) | `src/prompts.js:420` 文本逐字对齐；受限于 DSH `agent/pre-step` 消息注入接口，`src/env-context.js:269` 使用 `createUserMessage` 发送所有 WorldState 增量块（`<environment_context>` 原版就是 `user`，其余 4 段原版为 `developer`） |
| **WorldState** | `<collaboration_mode>` **Default** 模式（区分 GPT-6 879B 覆盖版与通用版） | **Implemented** | `src/prompts.js:17-19, 446` 已精确区分 GPT-6 879B 覆盖版与 `default.md` 通用版 |
| **WorldState** | `<collaboration_mode>` **Plan** 模式（`templates/plan.md` + 禁写拦截 + `<proposed_plan>`） | **Missing** | `src/prompts.js` 与 `src/env-context.js:169` 硬编码 `mode: 'default'`，未包含 `templates/plan.md` 模板，且 `src/plan-tool.js` 未在 Plan 模式下拒绝 `update_plan` |
| **WorldState** | `<multi_agent_role>`（区分 `/root` 与子 agent 模板、并发槽位、`fork_turns` 说明、`CodeMode` 说明） | **Implemented** | `src/prompts.js:23-28, 458` 逐字对齐，支持 `isSubagent`、`concurrencySlots` 与 `isCodeMode` 切换 |
| **WorldState** | `<multi_agent_mode>`（`ExplicitRequestOnly` vs **`ultra` 触发 `Proactive`**） | **Partial (含 1 处触发条件 Bug！)** | 文案 100% 逐字对齐；**但 `src/env-context.js:84-89` 错误地把 `max` 也写进了 `proactiveMultiAgent` 判断（`envEffort === 'max' \|\| selEffort === 'max'`）**！原版 `codex-rs/core/src/session/multi_agents.rs:104` **只有 `ultra` 才开启 Proactive**，`max` 必须是 `ExplicitRequestOnly`！ |
| **WorldState** | 子智能体 `fork_turns="all"` 时的独立交接提示（`"You are now a newly spawned child agent..."`） | **Missing** | 原版在全量 Fork 父历史末尾注入该段关键身份隔离提示（见 Part 1.3 第 1 项），防止子智能体把父历史里的 `/root` 身份和旧任务当成自己的；当前 `src/collab-tools.js` 仅把 `NEW_TASK` 作为 prompt 传入，未注入该身份隔离提示 |
| **WorldState** | `<environment_context>`（`<cwd>`, `<shell>`, `<current_date>`, `<timezone>`, `<filesystem>`, `<subagents>`） | **Partial** (缺 `<subagents>` 活跃列表与可选 `<network>`) | `<cwd>`, `<shell>`, `<current_date>`, `<timezone>`, `<filesystem>` 已逐字节对齐 `ref-codex-30`；当存在活跃子智能体时，尚未在 `<environment_context>` 内渲染 `<subagents><agent name="/root/..." /></subagents>` |
| **WorldState** | `AGENTS.override.md` > `AGENTS.md` 向上寻根聚合（32 KiB 预算） | **Implemented** | `cordis.patch.yml` 与 `headless.patch.yml` 配置 `@deepseek-ai/dsh-agent-instructions` (`maxBytes: 32768`, `AGENTS.override.md` > `AGENTS.md`) |
| **WorldState** | `<skills_instructions>` Skills 列表注入 | **Partial** (`headless.patch.yml` 禁用了 `skill-filesystem`) | Web 端默认继承宿主 skills，但 `headless.patch.yml:28-31` 设了 `skill-filesystem: disabled: true`（在容器无本地 skill 时无影响，若需支持仓库 `.agents/skills` 则需留意） |
| **WorldState** | `<persistent_mode>` (`## Proactivity`) | **Missing** (按需特性) | 仅在 `reasoning_effort == "persistent"` 或显式开启 `Feature::PersistentExecution` 时才应激活（常规 `low`~`ultra` 均不激活）；若需完备支持可补入模板并按 `effort === "persistent"` 门控 |
| **WorldState** | `<model_switch>` 中途模型切换指令刷新 | **Partial** | `src/index.js:161` 动态按每步 `modelId` 渲染系统提示词（直接更新顶层 system prompt，虽未追加 `<model_switch>` 历史消息但保证了当前模型指令生效） |
| **WorldState** | `<context_window>` / `<context_window_guidance>` (`Feature::TokenBudget`) | **N/A (原版默认关闭)** | 原版 `Feature::TokenBudget` 为 `UnderDevelopment` 且 `models.json` 中 `enabled: false`，常规与评测均不启用 |
| **Tool Surface (`CodeModeOnly`)** | `functions.exec` + `functions.wait` JavaScript 编排运行时 | **Partial (含 2 处嵌套工具契约偏差！)** | `src/code-mode.js` 实现了完整的 VM 沙箱、`// @exec:` pragma、`cell_id` 后台挂起与 `wait`、`text`/`image`/`store`/`load`/`exit`/`yield_control`/`as_settled`；**但存在两处与 `VERBATIM_EXEC_DESCRIPTION` 冲突的细节偏差（见下方 4.2 节）** |
| **Tool Surface (`Clock`)** | 顶层 `clock.sleep` 工具（GPT-6 默认 `DirectModelOnly` 暴露）与嵌套 `tools.clock__curr_time` | **Partial / Mismatch** | ① 原版 GPT-6 在顶层暴露 `sleep`（`duration_ms: 1..=43200000`，新输入/邮箱更新提前唤醒），**并未在顶层注册 `sleep` 工具**，反而把它塞进了 `code-mode.js:807` 的 `tools.sleep` 且硬截断在 `30_000` ms！<br>② `tools.clock__curr_time` 在 `VERBATIM_EXEC_DESCRIPTION` 中声明返回 **`{ current_time: "YYYY-MM-DD HH:MM:SS UTC" }` 对象**，但 `src/code-mode.js:805` 却返回了**本地时区 ISO 字符串**！ |
| **Tool Surface (`Interactive`)** | `request_user_input`（Plan 模式提问）与 `request_user_input_async`（GPT-6 Root 异步提问） | **Missing** | `src/prompts.js` 提取了这两个工具的 Schema，但 `src/index.js` 未注册对应的工具处理器；同时 `<collaboration_mode>` 提到了 `Use the request_user_input tool only when it is listed in the available tools for this turn`（因写了 `only when listed` 不会报错，但在交互模式下缺失该工具） |
| **Tool Surface (`Collaboration`)** | Multi-Agent V2 六件套：`spawn_agent`, `send_message`, `followup_task`, `wait_agent`, `interrupt_agent`, `list_agents` | **Implemented (含 2 处参数/并发细节可加固)** | `src/collab-tools.js` 已完整实现 `/root/...` 路径解析、`NEW_TASK`/`MESSAGE`/`FINAL_ANSWER` 信封、`fork_turns` 校验与 `wait_agent` 邮箱唤醒；**但 `spawn_agent` 的 `reasoning_effort` enum 漏了 `'max'` 和 `'ultra'`，且未强制 `concurrencySlots` 上限与 `ultra` -> `xhigh`/`max` 请求档位降级映射** |
| **Tool Surface (`Direct`)** | `exec_command` + `write_stdin` (Unified Exec PTY/Pipe 会话池、10 项防卡死环境变量、`apply_patch` heredoc 拦截) | **Implemented** | `src/unified-exec.js` 完整对齐 64 进程池、`UNIFIED_EXEC_ENV`、Bundled `rg` PATH 注入、50ms 孤儿管道宽限、空轮询 `>=5000ms` 下限及 `apply_patch` heredoc 拦截 |
| **Tool Surface (`Direct`)** | `apply_patch`（V4A 语法、4 级模糊匹配、`use_default`/`require_escalated` 沙箱兼容） | **Implemented** | `src/patch-tool.js` 完整对齐 V4A 增删改移、4 级模糊匹配与 `A/M/D` 精简输出（因通用 LLM 接口限制采用 `{ input: string }` Function 包装，并在 `code-mode.js` 中支持直接传字符串 `tools.apply_patch("...")`） |
| **Tool Surface (`Direct`)** | `update_plan`（单序列 `pending`/`in_progress`/`completed`，返回 `"Plan updated"`） | **Partial (默认开关差异)** | `src/plan-tool.js` 功能对齐；注意在原版 Codex 中 `update_plan` 默认关闭（仅 `[tools.update_plan] enabled = true` 开启），当前在 `Direct` 模式下默认开启，但 `selectCodexBaseInstructions` 对 `gpt-5.5` 未剥离或匹配对应说明 |
| **Tool Surface (`Direct`)** | `view_image`（本地图片模态校验与附件加载） | **Implemented** | `src/view-image.js` 与 `code-mode.js:nestedViewImage` 均已对齐 |
| **Truncation & Compaction** | 1 MiB `HeadTailBuffer` + 10,000 tokens (40KB) 50%/50% 对称头尾截断 + Compaction | **Partial** (截断已 100% 对齐；Compaction 沿用 DSH 内置 `dsh-compaction-basic`) | `src/truncation.js` 与 `tool-result-pruner` (`thresholdChars: 44000, headChars: 20000, tailChars: 20000`) 已完全对齐；Compaction 目前使用 `@deepseek-ai/dsh-compaction-basic` 默认提示词而非 Codex 的 `SUMMARIZATION_PROMPT` + `SUMMARY_PREFIX` |

---

### 4.2 发现的关键偏差（Bugs / Wire Mismatches）与精确修复清单

为了确保 `t10` / `t11` 达到 **100% 原汁原味、零契约冲突**，以下按严重度列出本次地毯式清点抓出的具体代码级问题（已同步发送给 `harness-engineer` 与 `qa-reviewer`）：

#### [P0-1] `src/code-mode.js:805` — `tools.clock__curr_time` 返回类型与 `exec` 描述中的 TypeScript 声明冲突！
- **现状**：`VERBATIM_EXEC_DESCRIPTION`（提取自原生 `ref-codex-30`）末尾明确告诉模型：
  ```ts
  declare const tools: { clock__curr_time(args: {}): Promise<{
    // Current UTC time formatted as YYYY-MM-DD HH:MM:SS UTC.
    current_time: string;
  }>; };
  ```
  但 `src/code-mode.js:805` 写成了 `toolsObj.clock__curr_time = async () => formatLocalIsoWithOffset(new Date())`（返回了裸 `string` 且不是 UTC 格式），同时 `VERBATIM_ALL_TOOLS` 第 70 行描述也写成了旧的 ISO-8601 描述。若模型写 `(await tools.clock__curr_time({})).current_time` 会直接拿到 `undefined`！
- **原版源码依据**：`codex-rs/core/src/tools/handlers/current_time.rs:43-47` (`json!({ "current_time": "YYYY-MM-DD HH:MM:SS UTC" })`)。
- **修复方法**：改为返回 `{ current_time: new Date().toISOString().slice(0, 19).replace('T', ' ') + ' UTC' }`，并将 `VERBATIM_ALL_TOOLS` 中 `clock__curr_time` 的 `description` 更新为 `'Return the current time in UTC.'`。

#### [P0-2] `src/env-context.js:84-89` — `isProactiveMultiAgentActive` 错误地将 `max` 档位也开启了主动多智能体委派！
- **现状**：`src/env-context.js:85-89` 判断 `envEffort === 'ultra' || envEffort === 'max' || selEffort === 'ultra' || selEffort === 'max'`。
- **原版源码依据**：`codex-rs/core/src/session/multi_agents.rs:104`：
  ```rust
  if settings.effective_reasoning_effort() == Some(ReasoningEffort::Ultra) {
      (multi_agent_messages.proactive, MultiAgentMode::Proactive)
  } else {
      (multi_agent_messages.explicit, MultiAgentMode::ExplicitRequestOnly)
  }
  ```
  在 Codex 中，`max` 是单智能体最高推理强度（明确要求 `ExplicitRequestOnly`，不主动拆子 agent），**唯有 `ultra` 才是主动多智能体档位**！此外，当用户以 `ultra` 启动会话时，底层发往 LLM API 的 `reasoning.effort` 必须归一化为 `xhigh`（或 `max`），否则上游 Responses API 若不认识 `"ultra"` 会报 400 参数错误（见 `codex-rs/protocol/src/openai_models/reasoning_effort.rs:12`）！

#### [P1-1] `clock.sleep` 顶层工具缺失（被误放进 `exec` 内部且上限被砍到 30 秒）
- **现状**：原生 Codex `0.164.0` 在 GPT-6 下将 `sleep` 作为顶层 `DirectModelOnly` 工具注册（`duration_ms` 范围 `1..=43200000` [12 小时]，当有子智能体邮箱消息或新用户输入到达时立即提前结束休眠返回真实耗时），而**不在** `exec` 的 `VERBATIM_ALL_TOOLS` 里。当前 `src/code-mode.js` 未注册顶层 `sleep` 工具，只在 `tools.sleep` 里放了一个上限 30s 的 `setTimeout`。
- **修复方法**：按 `codex-rs/core/src/tools/handlers/sleep.rs` 注册顶层 `sleep` 工具（参数 `duration_ms: 1..=43200000`，监听 `mailboxWaiters` 与 `exec.signal` 实现消息到达提前唤醒），保留 `tools.sleep` 仅作防御性兼容但从 `VERBATIM_ALL_TOOLS` 移除非原版项。

#### [P1-2] `src/collab-tools.js` 子智能体派生与参数细节偏差
1. **`spawn_agent` 参数 Schema 与原版 V2 (`hide_spawn_agent_metadata = true`) 的差异**：
   - `src/collab-tools.js:197` 中 `reasoning_effort` 的 `enum` 写成了 `['none', 'minimal', 'low', 'medium', 'high', 'xhigh']`，**漏掉了 `'max'` 和 `'ultra'`**（而 `spawn_agent` 的原版描述第 307 行明明写着 `Reasoning efforts: low (default), medium, high, xhigh, max, ultra`）！若模型传 `reasoning_effort: "max"` 或 `"ultra"` 会直接被工具参数 Schema 校验拦截报错！应改为无硬编码窄 enum（同原版 `prompts.js:325` `{ type: "string" }`）或补全 `'max'`, `'ultra'` 并在内部将 `'ultra'` 归一化为 `'xhigh'` + 激活子 agent 的 `proactiveMultiAgent`。
2. **全量 Fork (`fork_turns = "all"`) 缺少子智能体身份切换隔离消息**：
   - 原版在复制父会话历史后，会注入一条独立提示：`"You are now a newly spawned child agent. The preceding conversation is inherited parent context. Follow your own role, identity, and task below; earlier identities, tasks, and action-specific approvals belong to your ancestors. Inherited tool calls are historical records; live tool sessions and process handles are not inherited. Report your result to your parent."`（见本机 `0.164.0` 子 agent rollout 第 `[26]` 行）。建议在 `spawn_agent` 使用 `fork` provider 时将此段原版导语置于 `NEW_TASK` 信封之前，防止子 agent 混淆父会话的 `/root` 身份。
3. **活跃子智能体 `<subagents>` 环境展示与并发槽位限制**：
   - `src/env-context.js` 可从协作注册表读取当前活跃子智能体路径，在非空时于 `<environment_context>` 末尾渲染 `  <subagents>\n    <agent name="/root/..." />\n  </subagents>`（最多 8 个），并在 `spawn_agent` 中检查当前运行中 agent 数量不超过 `concurrencySlots`（默认 4）。

#### [P1-3] GPT-6 子模型家族 Base Instructions 精确路由
- **现状**：`src/prompts.js` 目前只存了 `gpt-6-luna` 的 18,043 字节模板作为 `GPT_6_BASE_INSTRUCTIONS`。虽然对 `gpt-6-luna` 100% 字节级一致，但如果用户切换到本机日常使用的 `gpt-6.1-sol` (21,779B)、`gpt-6-astra` (21,428B) 或 `gpt-6-sol` (18,998B)，则会拿到 `gpt-6-luna` 的裁剪版模板。
- **修复建议**：从 `/tmp/codex-0.164.0-models.json`（或 `codex-rs/models-manager/models.json`）补齐 `GPT_6_1_SOL_BASE_INSTRUCTIONS`、`GPT_6_ASTRA_BASE_INSTRUCTIONS`、`GPT_6_SOL_BASE_INSTRUCTIONS`，在 `selectCodexBaseInstructions(modelId)` 中按精确前缀匹配。

#### [P2-1] Plan 协作模式模板（`templates/plan.md`）与 `request_user_input` / `request_user_input_async`
- 若需在 Web UI / CLI 支持完整协作模式矩阵，可在 `src/prompts.js` 补入原版 `codex-rs/collaboration-mode-templates/templates/plan.md` 原文，支持通过 `config.collaborationMode = "default" | "plan"` 切换，并在 `plan` 模式下拦截 `update_plan` 返回原版错误 `"update_plan is a TODO/checklist tool and is not allowed in Plan mode"`；同时按需桥接 DSH 的 `askUserQuestion` 服务暴露 `request_user_input` / `request_user_input_async`。
