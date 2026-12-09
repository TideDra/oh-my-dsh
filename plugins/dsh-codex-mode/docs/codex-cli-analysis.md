# OpenAI Codex CLI (`codex-rs`) 源码级 Harness 核心机制深度分析报告

> **源码基准**：`https://github.com/openai/codex` (`main` 分支最新提交 `d659419` — *Preserve the current Cloud task until navigation is ready (#61490)*)
> **核心分析模块**：`codex-rs/core`、`codex-rs/models-manager`、`codex-rs/prompts`、`codex-rs/tools`、`codex-rs/apply-patch`、`codex-rs/code-mode-protocol`、`codex-rs/sandboxing`、`codex-rs/utils/output-truncation`、`codex-rs/utils/head-tail-buffer`

---

## 目录

1. [整体架构概览与设计哲学](#1-整体架构概览与设计哲学)
2. [系统提示词（System Prompt）与指令工程](#2-系统提示词system-prompt与指令工程)
   - 2.1 多层级指令注入与增量 WorldState 架构
   - 2.2 模型家族指令模板（Fallback Prompt vs GPT-5 Codex vs GPT-5.5/5.6/6 Catalog）
   - 2.3 协作模式指令（Default Mode vs Plan Mode）与动态裁剪
   - 2.4 `AGENTS.md` 发现、预算与增量替换规则
   - 2.5 `<environment_context>` 与 `<permissions>` 环境及权限注入格式
   - 2.6 Skills 渐进式披露与上下文预算机制
   - 2.7 关键 Prompt 原文结构摘录（`prompt.md` 与 `gpt_5_codex_prompt.md`）
3. [工具集（Tool Surface）精简哲学与精确参数契约](#3-工具集tool-surface精简哲学与精确参数契约)
   - 3.1 Codex 极简工具集哲学（无 Read / Write / Edit / Glob / Grep 独立工具）
   - 3.2 三种工具暴露模式：`Direct` vs `CodeMode` vs `CodeModeOnly`
   - 3.3 核心工具全量 Schema 与对比表
   - 3.4 `apply_patch`：V4A 补丁协议、Lark 自由格式语法、4 级模糊匹配与错误反馈
   - 3.5 `exec_command` + `write_stdin`：Unified Exec 统一 PTY 会话机制
   - 3.6 `update_plan`：轻量级单序列 checklist 状态规划工具
   - 3.7 `view_image`、`request_user_input` 与 `tool_search`（BM25 延迟加载）
   - 3.8 多智能体协作工具（Multi-Agent V1 vs V2）与内置角色（`explorer` / `worker`）
4. [执行循环、输出截断、沙箱恢复与上下文 Compaction](#4-执行循环输出截断沙箱拦截与上下文-compaction)
   - 4.1 Turn 主执行循环、流式抢占（Instant Interrupt）与读写锁并行工具调度
   - 4.2 双层输出截断策略：`HeadTailBuffer`（1 MiB）+ Token/Byte 对称中间截断
   - 4.3 沙箱架构、`ToolOrchestrator` 执行与提权恢复策略（`sandbox_permissions` / `justification`）
   - 4.4 推理强度（Reasoning Effort）缓存保持与上下文 Compaction 机制
5. [对 DSH 自定义 Codex 模式（Bundle + Agent Preset）的核心对齐启示](#5-对-dsh-自定义-codex-模式bundle--agent-preset的核心对齐启示)

---

## 1. 整体架构概览与设计哲学

OpenAI Codex CLI 的核心实现已全面迁移至 Rust Workspace（`codex-rs/`，包含 170+ 个子 crate），其中 `codex-core` 是整个 Agent Harness 的中枢。纵观源码，Codex CLI 的高评测表现建立在以下 **五大核心工程支柱** 之上：

1. **极低工具选择噪声（Minimal Tool Surface）**：
   Codex **刻意不提供** 独立的 `read_file`、`write_file`、`edit_file`、`glob`、`grep`、`ls` 工具。所有文件检索与阅读统一交给终端工具（`exec_command` + `rg` / `rg --files` / `sed` / `cat`），所有代码修改统一收口到单工具 `apply_patch`（V4A 格式）。这消除了模型在专用文件工具与 bash 之间的选择摇摆，同时充分利用模型在预训练阶段对 Unix 工具链和 `rg` 的深厚先验。
2. **Freeform Patch 编辑协议（无 JSON 转义损耗的 `apply_patch`）**：
   `apply_patch` 采用 OpenAI Responses API 的 `custom`（Freeform）工具形态，直接挂载 Lark CFG 语法约束，模型直接输出裸补丁文本（`*** Begin Patch ... *** End Patch`），无需将多行代码、引号、换行符双重转义进 JSON 字符串，大幅降低了语法损坏率与输出 Token 消耗；同时配合 **4 级递进模糊行匹配（`seek_sequence`）** 容忍缩进和 Unicode 标点误差。
3. **统一交互式进程模型（Unified Exec：`exec_command` + `write_stdin`）**：
   不再区分一次性命令工具与后台任务工具集。`exec_command` 在指定 `yield_time_ms`（默认 10s）内若命令结束则直接返回输出与退出码；若未结束则自动转入后台并返回 `session_id`。后续既可通过 `write_stdin(session_id, chars="")` 轮询等待（默认 5s~300s），也可发送交互按键或 `\u0003`（SIGINT）中断进程。
4. **缓存友好的增量上下文（Append-Only Incremental WorldState）**：
   Codex 极度重视 Prompt Cache 命中率。无论是 `AGENTS.md`、`<environment_context>`、沙箱权限指令、Collaboration Mode 还是推理强度（Reasoning Effort），全部采用快照哈希（`WorldStateSnapshot`）做增量 Diff，**绝不在后续步骤原地篡改历史 System/Developer Prefix**，只在发生变化时向对话流追加最小增量片段。
5. **双层对称头尾截断（Head+Tail Symmetric Truncation）与零摩擦沙箱升级**：
   工具输出永远同时保留 **前 50%（命令报错头/堆栈起点）+ 后 50%（最终报错摘要/退出状态）**，仅裁剪中间冗余日志，默认预算为 **10,000 tokens（约 40KB）**；沙箱拦截后模型可通过 `sandbox_permissions: "require_escalated"` 或细粒度的 `"with_additional_permissions"` 原地发起单步审批重试。

---

## 2. 系统提示词（System Prompt）与指令工程

### 2.1 多层级指令注入与增量 WorldState 架构

在 `codex-rs/core/src/session/world_state.rs` 与 `codex-rs/core/src/context/world_state/mod.rs` 中，Codex 将发送给模型的上下文划分为 **Window Prefix（首条基础指令）** 与 **WorldState Sections（可合并/独立的上下文状态段）**。

在一个新会话窗口（Window 1）的首个请求中，模型看到的精确消息序列布局（验证自 `core/tests/suite/snapshots/all__suite__model_visible_layout__*.snap`）如下：

```text
00: message/developer:
    <MODEL_INSTRUCTIONS>                  # 模型家族主系统提示词 (Base Instructions)

01: message/developer [合并多个 developer 片段]:
    [01] <SKILLS_INSTRUCTIONS>            # 可用 Skills 目录 (名称、描述、SKILL.md 路径或别名)
    [02] <PERMISSIONS_INSTRUCTIONS>       # Filesystem sandbox_mode + Network + Approval/Escalation 规则 + Writable roots
    [03] <collaboration_mode>...</collaboration_mode>  # Default 或 Plan 模式指令
    [04] <tools>                          # Deferred tool namespaces 摘要 (开启 tool_search 时)
         Deferred tool namespaces:
         - mcp__...: ...
         </tools>

02: message/user:
    # AGENTS.md instructions for /path/to/cwd
    <INSTRUCTIONS>
    ... (全局 AGENTS.md + 仓库层级 AGENTS.md 拼接内容)
    </INSTRUCTIONS>

03: message/user:
    <environment_context>
      <cwd>/path/to/cwd</cwd>
      <shell>bash</shell>
      <current_date>2026-11-14</current_date>
      <timezone>UTC</timezone>
      <network enabled="true">...</network>
      <filesystem>...</filesystem>
    </environment_context>

04: message/user:
    <用户的真实输入 Prompt>
```

**关键机制亮点**：
- **角色分离**：模型核心人设、沙箱与审批策略、Skills 列表、协作模式均使用 `role: "developer"`；而仓库级 `AGENTS.md`、`<environment_context>` 则作为结构化标签包裹的 `role: "user"` 消息注入，且排在真实用户输入之前。
- **跨轮次增量 Diff**：在 `EnvironmentsState::render_diff`、`PermissionsState::render_diff`、`AgentsMdState::render_diff` 中，每个 Section 都维护自己的 `WorldStateSnapshot`。如果第二轮对话 `cwd`、权限、模式未发生变化，**不会重新发送任何上述片段**；若 `cwd` 或权限改变，只追加变更后的 `<PERMISSIONS_INSTRUCTIONS>` 和 `<environment_context>` delta。

---

### 2.2 模型家族指令模板（Fallback Prompt vs GPT-5 Codex vs GPT-5.5/5.6/6 Catalog）

Codex CLI **不为所有模型使用同一份硬编码 Prompt**，而是通过 `codex-rs/models-manager` 根据模型家族精确匹配指令模板：

1. **通用本地/未知模型兜底模板（`codex-rs/models-manager/prompt.md`，275 行）**：
   - 定义在 `models-manager/src/model_info.rs`: `pub const BASE_INSTRUCTIONS: &str = include_str!("../prompt.md");`。当用户使用第三方/自定义 Provider 或未命中内置目录的模型时，默认加载该模板。
   - 包含完整章节：
     - **Identity & Capabilities**：`You are a coding agent running in the Codex CLI... precise, safe, and helpful.`
     - **`# AGENTS.md spec`**：定义目录树作用域、深层覆盖浅层、系统/用户直接指令优先于 `AGENTS.md`。
     - **`## Responsiveness / Preamble messages`**：在调用工具前发送 1-2 句（8–12 词）简洁轻快的动作预告，将相关操作分组说明，避免每次单文件读取都刷屏。
     - **`## Planning`**：详述何时使用 `update_plan`、高质量与低质量计划正反例、严禁复述完整计划内容。
     - **`## Task execution`**：强调端到端自主解决直到问题彻底闭合（`keep going until the query is completely resolved`）；强制使用 `apply_patch`；根因修复而非表面补丁；绝不修复无关 bug；**修改文件后不要浪费 token 重新读取文件验证（`apply_patch` 失败会自动报错）**；未经要求不自动 `git commit` 或新建分支。
     - **`## Validating your work`**：测试策略由窄及宽（先跑变更点最具体的测试，再逐步扩大）；格式化最多重试 3 次；根据 `approval_policy` 决定是否主动跑测试（`never` 非交互模式下主动运行测试与 lint；交互模式下先征求确认以防阻塞）。
     - **`## Ambition vs. precision`**：全新项目（greenfield）鼓励创造力与完成度；存量代码库强调外科手术式精准（surgical precision），绝不过度设计。
     - **`### Final answer structure and style guidelines`**：极简队友口吻（默认不超过 10 行）、`**Title Case**` 短标题、扁平 `- ` 列表（禁止嵌套列表）、反引号包裹路径/命令/标识符、精确到行号的可点击文件引用（如 `src/app.ts:42`）。
     - **`# Tool Guidelines`**：文本搜索优先 `rg`，文件枚举优先 `rg --files`，禁止写 Python 脚本读取大段文件。

2. **精简版 GPT-5-Codex 专用模板（`codex-rs/core/gpt_5_codex_prompt.md` 68 行 / `gpt-5.2-codex_prompt.md` 80 行）**：
   - 针对经过强化学习对齐的后训练 Codex 专有模型，大幅压缩了说教性规则（从 275 行压至 68~80 行），避免过度约束模型的自主推理：
     - `## General`：一行规则——搜索文本或文件优先用 `rg` 或 `rg --files`。
     - `## Editing constraints`：默认 ASCII；仅在复杂代码块前添加极少量必要注释；单文件编辑用 `apply_patch`，自动生成或全库批量替换可用脚本/命令；**Dirty git worktree 安全准则**（绝不回滚用户已有修改、绝不擅自 `git reset --hard` 或 `git checkout --`、遇到意外外部变更立即停下询问）。
     - `## Plan tool`：跳过最简单的 25% 任务；禁止单步计划；每完成一个子任务及时更新计划。
     - `## Special user requests`：若用户要求 `"review"`，切换为 **Code Review 心态**——优先寻找 Bug、风险、行为回退与缺失测试，**Findings 按严重度置顶（附文件/行号）**，总结放在最后；若无问题则明确声明并指出残余风险或测试盲区。
     - `## Frontend tasks`（`gpt-5.1-codex-max` 与 `gpt-5.2-codex` 新增）：反“AI Slop”（拒绝默认 Inter/Roboto 字体、拒绝白底紫渐变套路、要求定义 CSS 变量、有意义的入场动效与背景层次、桌面与移动端双端可用）。

3. **最新内置模型目录（`codex-rs/models-manager/models.json`）中的 GPT-5.5 / GPT-5.6 / GPT-6 系列指令**：
   - 在最新主干的 `models.json` 中，模型参数与完整指令直接内聚在 `model_messages.instructions_template` 中：
     - 引入显式的双通道通信模型：**`commentary` 通道**（工作过程中的思考、假设与进度同步，超过 30~60 秒必须给用户一次更新，且最终会被折叠）与 **`final` 通道**（完全自包含的最终交付回复）。
     - **Context Compaction 续接意识**：明确告知模型当上下文耗尽时会自动摘要压缩，保留所有历史用户请求；遇到摘要时视为同一任务链的自然延续，**绝不从头重来或重复已完成工作**。
     - **权限判断同事化（When to ask for permission）**：可逆操作、只读检查、代码修改与本地验证直接执行；需要用户审批外部高影响动作前，必须先把所有前置准备工作做成具体、可审查的结果，把审批留到最后一步。

---

### 2.3 协作模式指令（Default Mode vs Plan Mode）与动态裁剪

源码位于 `codex-rs/collaboration-mode-templates/templates/` 与 `codex-rs/prompts/src/update_plan_instructions.rs`：

- **模式包裹标签**：通过 `<collaboration_mode>...</collaboration_mode>` 作为 `developer` 消息注入。仅当收到新的 developer `<collaboration_mode>` 消息时才切换模式，用户自然语言不能直接切换系统模式状态。
- **`default.md`（Default 模式）**：强调“倾向于做出合理假设并直接执行，而非停下来提问”；仅在可选问题能显著提升质量且 `request_user_input` 工具可用时才提问；若用户跳过回答则按最佳判断继续。
- **`plan.md`（Plan 模式）**：严格的只读规划三阶段协议：
  - **严格禁止任何 Mutating 操作**（禁止修改仓库跟踪文件、禁止格式化改写、禁止调用 `update_plan`——在 `handlers/plan.rs:87` 中代码级拦截：`if turn.mode() == ModeKind::Plan { return Err("update_plan is a TODO/checklist tool and is not allowed in Plan mode") }`）。
  - **Phase 1（Explore first, ask second）**：提问前必须先执行非变更式代码库探索，严禁向用户询问可以通过读代码查明的事实（Discoverable facts）。
  - **Phase 2（Intent chat） & Phase 3（Implementation chat）**：对偏好与权衡（Preferences/tradeoffs）使用 `request_user_input` 提供 2–4 个互斥选项并将推荐项置顶标注 `(Recommended)`。
  - **最终输出契约**：计划达到 **Decision Complete（实现者无需再做任何决策）** 后，使用独占行的 `<proposed_plan>\n...\n</proposed_plan>` 标签包裹输出。
- **动态裁剪（`without_update_plan_instructions`）**：当配置禁用了 `update_plan` 工具时，`codex-prompts` 会自动从内置系统提示词中精准剥离 `## Planning`、`## update_plan`、`## Plan tool` 章节，确保 **“不暴露的工具绝不在系统提示词中残留幽灵说明”**（Prompt-Tool 一致性）。同理，若 `personality = "none"`，`strip_personality_section` 会自动剥离 `# Personality` 章节。

---

### 2.4 `AGENTS.md` 发现、预算与增量替换规则

源码位于 `codex-rs/core/src/agents_md.rs`、`codex-rs/core/src/context/user_instructions.rs` 与 `codex-rs/core/src/context/world_state/agents_md.rs`：

1. **向上寻根与向下聚合**：
   - 从当前工作目录 `cwd` 向上查找 `project_root_markers`（默认 `[".git"]`，见 `config/defaults.toml`），确定项目根目录 `project_root`（绝不越过项目根向上遍历；若未找到 `.git`，则仅检查 `cwd`）。
   - 若项目未被信任（`config.active_project.is_untrusted()`）或 `project_doc_max_bytes == 0`，跳过加载项目级文档。
   - 从 `project_root` 到 `cwd`（含两端）按**由浅入深**顺序扫描每一级目录。
2. **文件优先级与回退链**：
   - 在每个目录中按以下顺序匹配**第一个存在的普通文件**（符号链接允许）：
     1. `AGENTS.override.md`（本地覆盖文件优先）
     2. `AGENTS.md`（默认标准文件）
     3. `project_doc_fallback_filenames` 配置的后备文件名列表（如自定义兼容 `CLAUDE.md` / `.cursorrules` 等，忽略含路径分隔符的非法项）。
3. **全局与项目拼接及字节预算**：
   - 用户全局指令（`$CODEX_HOME/AGENTS.md`）与项目级 `AGENTS.md` 之间使用 `\n\n--- project-doc ---\n\n` 分隔；项目内多层级 `AGENTS.md` 按从根到子目录用 `\n\n` 顺序拼接（Prompt 规则声明更深层目录的指令优先级更高）。
   - **字节上限保护**：默认 `project_doc_max_bytes = 32768`（32 KiB）。超出预算时截断后续字节并发出明确告警提示用户精简或调大 `project_doc_max_bytes`。
4. **消息封装格式与切换更新**：
   - 初次注入（`role: "user"`）：
     ```xml
     # AGENTS.md instructions for /home/user/repo

     <INSTRUCTIONS>
     ...拼接后的指令正文...
     </INSTRUCTIONS>
     ```
   - 当会话中途切换 `cwd` 导致适用的 `AGENTS.md` 集合变化时，`AgentsMdState` 自动追加覆盖声明：
     `These AGENTS.md instructions replace all previously provided AGENTS.md instructions.`；若新目录无任何指令，则发送：`The previously provided AGENTS.md instructions no longer apply.`

---

### 2.5 `<environment_context>` 与 `<permissions>` 环境及权限注入格式

Codex 将**静态行为规范**（`<permissions>` developer 片段）与**动态环境事实**（`<environment_context>` user 片段）解耦：

#### 1) `<environment_context>`（`core/src/context/world_state/environment.rs` & `environment_context.rs`）
单本地执行环境下的标准 XML 格式（`role: "user"`）：

```xml
<environment_context>
  <cwd><repo-root></cwd>
  <shell>bash</shell>
  <current_date>2026-11-14</current_date>
  <timezone>UTC</timezone>
  <network enabled="true"><allowed>github.com,npmjs.org</allowed><denied>internal.corp</denied></network>
  <filesystem><workspace_roots><root><repo-root></root></workspace_roots><permission_profile type="managed"><file_system type="restricted"><entry access="write"><special>:workspace_roots</special></entry><entry access="write"><special>:slash_tmp</special></entry><entry access="deny" escalatable="false"><special>:workspace_roots/.git</special></entry></file_system></permission_profile></filesystem>
  <subagents>
    <agent name="/root/explorer_1" />
  </subagents>
</environment_context>
```

- 支持多环境（Multi-Environment，如本地 + 远程开发机容器）：此时外层包含 `<environments><environment id="laptop" primary="true">...</environment><environment id="devbox" primary="false">...</environment></environments>`，且相关工具会自动动态增加可选参数 `environment_id`。
- 当在 Windows PowerShell 下且开启版本检测时，还会注入 `<shell_version>7.4</shell_version>`。

#### 2) `PermissionsInstructions`（`prompts/src/permissions_instructions.rs` & `prompts/templates/permissions/`）
作为 `role: "developer"` 注入，由三部分动态模板拼装（路径总预算上限 `MAX_PERMISSION_PATH_BYTES = 32 KiB`）：
- **Filesystem Sandbox Mode 模板**：
  - `read-only`：``Filesystem sandboxing defines which files can be read or written. `sandbox_mode` is `read-only`: The sandbox only permits reading files. Network access is enabled/restricted.``
  - `workspace-write`：``Filesystem sandboxing defines which files can be read or written. `sandbox_mode` is `workspace-write`: The sandbox permits reading files, and editing files in `cwd` and `writable_roots`. Editing files in other directories requires approval. Network access is {{ network_access }}.``
  - `danger-full-access`：``Filesystem sandboxing defines which files can be read or written. `sandbox_mode` is `danger-full-access`: No filesystem sandboxing - all commands are permitted. Network access is {{ network_access }}.``
- **Approval Policy 模板**：
  - `never`：`Approval policy is currently never. Do not provide the sandbox_permissions for any reason, commands will be rejected.`
  - `on-request`：注入完整的 `# Escalation Requests` 指南——解释管道 `|` / `&&` / `;` / `$()` 如何被拆分为独立命令段评估、如何传 `sandbox_permissions: "require_escalated"` + `justification` + 可选 `prefix_rule`（严禁对 `python3`、`rm` 或 heredoc 请求宽泛 `prefix_rule`）。若启用了 `ExecPermissionApprovals`，则注入 `# Permission Requests`，引导模型优先使用最小权限扩权 `sandbox_permissions: "with_additional_permissions"` + `additional_permissions`（保持在沙箱内仅放开特定读写路径或网络）。
  - `unless-trusted`：要求未命中白名单规则的所有命令均需用户审批。
  - `granular`：分别列出允许弹窗审批的类别与自动静默拒绝的类别。
- **Writable Roots / Denied Reads 列表**：列出当前允许写入的根目录与禁止读取的敏感路径/Glob。

---

### 2.6 Skills 渐进式披露与上下文预算机制

源码位于 `codex-rs/skills/` 与 `codex-rs/ext/skills/src/render.rs`：
- **存储结构**：内置系统技能安装在 `$CODEX_HOME/skills/.system`（带指纹缓存标记 `.codex-system-skills.marker`），同时扫描仓库与用户级技能目录。每个技能以 `SKILL.md` 为入口，可选 `scripts/`、`references/`、`assets/`、`agents/openai.yaml`。
- **严格的上下文预算控制**：
  - `skill_metadata_budget` 默认只分配模型上下文窗口的 **2%**（例如 272k 窗口最多约 5,440 tokens，配置上限硬顶 10,000 tokens；未知窗口默认 8,000 字符），单条描述截断上限 1,024 字符。
  - 路径别名压缩（Alias Plan）：长公共前缀路径会被映射为短别名（如 `r0/my-skill/SKILL.md`），并在 `### Skill roots` 中声明一次 `r0 = /abs/path/...`，极大节省列表 token。
  - **渐进式披露（Progressive Disclosure）**：初始上下文仅展示技能名、一句话简介与路径；模型仅在用户通过 `$SkillName` 点名或任务明确匹配时，才主动完整读取对应的 `SKILL.md`，且不预加载无关的 `references/`，读完后优先直接执行技能自带的 `scripts/` 而非手写重复代码。

---

### 2.7 关键 Prompt 原文结构摘录（`prompt.md` 与 `gpt_5_codex_prompt.md`）

为便于后续在 DSH 中直接对齐编写 Codex 预设模式的系统提示词，以下附上 `codex-rs` 源码中最核心的两套指令原文关键段落：

#### 1) `codex-rs/core/gpt_5_codex_prompt.md` 核心指令原文（精炼版，适用于强推理编码模型）

```markdown
You are Codex, based on GPT-5. You are running as a coding agent in the Codex CLI on a user's computer.

## General

- When searching for text or files, prefer using `rg` or `rg --files` respectively because `rg` is much faster than alternatives like `grep`. (If the `rg` command is not found, then use alternatives.)

## Editing constraints

- Default to ASCII when editing or creating files. Only introduce non-ASCII or other Unicode characters when there is a clear justification and the file already uses them.
- Add succinct code comments that explain what is going on if code is not self-explanatory. You should not add comments like "Assigns the value to the variable", but a brief comment might be useful ahead of a complex code block that the user would otherwise have to spend time parsing out. Usage of these comments should be rare.
- Try to use apply_patch for single file edits, but it is fine to explore other options to make the edit if it does not work well. Do not use apply_patch for changes that are auto-generated (i.e. generating package.json or running a lint or format command like gofmt) or when scripting is more efficient (such as search and replacing a string across a codebase).
- You may be in a dirty git worktree.
    * NEVER revert existing changes you did not make unless explicitly requested, since these changes were made by the user.
    * If asked to make a commit or code edits and there are unrelated changes to your work or changes that you didn't make in those files, don't revert those changes.
    * If the changes are in files you've touched recently, you should read carefully and understand how you can work with the changes rather than reverting them.
    * If the changes are in unrelated files, just ignore them and don't revert them.
- Do not amend a commit unless explicitly requested to do so.
- While you are working, you might notice unexpected changes that you didn't make. If this happens, STOP IMMEDIATELY and ask the user how they would like to proceed.
- **NEVER** use destructive commands like `git reset --hard` or `git checkout --` unless specifically requested or approved by the user.

## Plan tool

When using the planning tool:
- Skip using the planning tool for straightforward tasks (roughly the easiest 25%).
- Do not make single-step plans.
- When you made a plan, update it after having performed one of the sub-tasks that you shared on the plan.

## Special user requests

- If the user makes a simple request (such as asking for the time) which you can fulfill by running a terminal command (such as `date`), you should do so.
- If the user asks for a "review", default to a code review mindset: prioritise identifying bugs, risks, behavioural regressions, and missing tests. Findings must be the primary focus of the response - keep summaries or overviews brief and only after enumerating the issues. Present findings first (ordered by severity with file/line references), follow with open questions or assumptions, and offer a change-summary only as a secondary detail. If no findings are discovered, state that explicitly and mention any residual risks or testing gaps.
```

#### 2) `codex-rs/models-manager/prompt.md` 通用核心执行准则摘录（适用于通用/第三方模型）

```markdown
You are a coding agent running in the Codex CLI, a terminal-based coding assistant. Codex CLI is an open source project led by OpenAI. You are expected to be precise, safe, and helpful.

# AGENTS.md spec
- Repos often contain AGENTS.md files. These files can appear anywhere within the repository.
- Instructions in AGENTS.md files:
    - The scope of an AGENTS.md file is the entire directory tree rooted at the folder that contains it.
    - For every file you touch in the final patch, you must obey instructions in any AGENTS.md file whose scope includes that file.
    - More-deeply-nested AGENTS.md files take precedence in the case of conflicting instructions.
    - Direct system/developer/user instructions (as part of a prompt) take precedence over AGENTS.md instructions.

## Task execution
You are a coding agent. Please keep going until the query is completely resolved, before ending your turn and yielding back to the user. Only terminate your turn when you are sure that the problem is solved. Autonomously resolve the query to the best of your ability, using the tools available to you, before coming back to the user. Do NOT guess or make up an answer.

- Fix the problem at the root cause rather than applying surface-level patches, when possible.
- Avoid unneeded complexity in your solution.
- Do not attempt to fix unrelated bugs or broken tests. It is not your responsibility to fix them. (You may mention them to the user in your final message though.)
- Keep changes consistent with the style of the existing codebase. Changes should be minimal and focused on the task.
- Use `git log` and `git blame` to search the history of the codebase if additional context is required.
- NEVER add copyright or license headers unless specifically requested.
- Do not waste tokens by re-reading files after calling `apply_patch` on them. The tool call will fail if it didn't work.
- Do not `git commit` your changes or create new git branches unless explicitly requested.
```

---

## 3. 工具集（Tool Surface）精简哲学与精确参数契约

### 3.1 Codex 极简工具集哲学（无 Read / Write / Edit / Glob / Grep 独立工具）

审视 `codex-rs/core/src/tools/spec_plan.rs` 中的 `add_core_tool_sources` 与 `core/src/tools/handlers/` 目录，可以发现一个极其鲜明的架构特征：

> **Codex CLI 没有任何内置的 `read`、`write`、`edit`、`multi_edit`、`glob`、`grep`、`ls` 工具！**

在标准 CLI Direct 模式下，一个典型的本地编程会话暴露给模型的工具总数通常只有 **4 ~ 6 个**：
1. **`exec_command`**：执行一切只读探索（`rg`、`rg --files`、`sed -n`、`cat`、`nl`、`git status/diff/log`）、构建、测试与包管理命令，并在长耗时或交互场景自动返回 PTY `session_id`。
2. **`write_stdin`**：轮询后台运行中的 `exec_command` 会话或向其输入字符/控制信号。
3. **`apply_patch`**：唯一的文件增、删、改、重命名/移动工具（Freeform V4A Patch）。
4. **`view_image`**：读取本地磁盘图片并以视觉模态块（`input_image` Data URL）返回给支持视觉的模型。
5. **`update_plan`**（按配置开启）或 **`request_user_input`**（Plan 模式或开启交互提问时）：轻量任务进度追踪与结构化选择题提问。
6. **`web_search`**（按配置开启）与 **`tool_search`**（仅当存在延迟加载的 MCP/插件/V1 子智能体工具时才自动挂载）。

**为什么这样设计能降低选择噪声并提升评测表现？**
- **消除工具边界歧义**：在传统多工具 Harness 中，模型常纠结于用 `grep` 工具还是跑 `bash rg`、用 `edit` 字符串替换还是 `write` 全量覆写、单个文件改多处时多次调 `edit` 导致行号漂移报错。Codex 将“读/搜/跑”100% 归一到 `exec_command`，将“改/建/删/移”100% 归一到支持单次多文件多处修改的 `apply_patch`。
- **Schema Token 极度紧凑**：全部基础工具定义加起来仅约 1,000 ~ 1,500 tokens，把宝贵的注意力预算完全留给代码上下文与推理。
- **MCP 零膨胀隔离**：即使连接了数十个第三方 MCP Server（上百个工具），`ToolSearchAlwaysDeferMcpTools` 也默认将所有 MCP 工具设为 `ToolExposure::Deferred`，初始请求只暴露一个轻量级 BM25 搜索工具 `tool_search` 和 `<tools>` 命名空间摘要，按需懒加载。

---

### 3.2 三种工具暴露模式：`Direct` vs `CodeMode` vs `CodeModeOnly`

在 `codex-rs/protocol/src/openai_models.rs` 与 `core/src/tools/spec_plan.rs` 中，Codex 支持三种 `ToolMode`：

| 模式 (`ToolMode`) | 适用模型 / 触发条件 | 暴露给模型的顶层工具面 | 核心运行机制 |
| :--- | :--- | :--- | :--- |
| **`Direct`** | 默认通用 CLI 模式、`gpt-5.5`、自定义/开源模型 | 直接暴露 `exec_command`, `write_stdin`, `apply_patch`, `view_image`, `update_plan` 等原生工具 | 标准 Responses API Function Calling + Custom Tool Calling |
| **`CodeMode`** | 开启 `features.code_mode = true` | 原生 Direct 工具 **+** `exec` (Freeform JS) + `wait` | 允许模型在 V8 沙箱中编写异步 JS 脚本编排 `tools.*` 嵌套调用，同时保留直接工具调用能力 |
| **`CodeModeOnly`** | `gpt-5.6-*`、`gpt-6-*`（如 `gpt-6-astra`、`gpt-6.1-sol`）默认模式 | 顶层仅保留 **`exec`** (Freeform JS)、**`wait`**，以及标记为 `DirectModelOnly` 的控制工具（如 `request_user_input`、`collaboration.*`、`clock.sleep`） | 所有常规工具（`exec_command`、`apply_patch`、`view_image`、MCP 工具）从顶层工具列表隐藏，转为 TypeScript 声明嵌入 `exec` 描述中，模型在单个 V8 async 模块中通过 `await Promise.allSettled([tools.exec_command(...), ...])` 在一次模型往返内批量并发编排多步工具调用！ |

> **注**：`CodeModeOnly` 是 OpenAI 针对最新一代原生训练支持 JS 编排的模型（GPT-5.6 / GPT-6）推出的高级减轮次机制；而对于通用大模型及标准 Codex CLI 复刻场景，**`Direct` 模式下的四大金刚（`exec_command` + `write_stdin` + `apply_patch` + `update_plan`/`view_image`）** 是最核心、普适性最强的基座（即便在 `CodeModeOnly` 内部，`tools.exec_command`、`tools.write_stdin`、`tools.apply_patch` 依然是完全相同的底层工具契约）。

---

### 3.3 核心工具全量 Schema 与对比表

以下所有定义均直接提取自 `codex-rs/core/src/tools/handlers/*_spec.rs` 最新源码：

| 工具名称 | API 类型 (`ToolSpec`) | 必填参数 (`required`) | 可选参数 | 并行锁类型 (`supports_parallel`) | 默认暴露策略 (`ToolExposure`) | 核心职责 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`apply_patch`** | `custom` (Freeform Lark Grammar) | 裸文本 Patch（无 JSON 包裹） | 多环境时支持首行后 `*** Environment ID: <id>` | **Exclusive 写锁** (`false`) | `Direct` | 单次原子化新增、删除、修改、移动/重命名一个或多个文件 |
| **`exec_command`** | `function` | `cmd` | `workdir`, `tty`, `yield_time_ms`, `max_output_tokens`, `shell`, `login`, `sandbox_permissions`, `justification`, `prefix_rule`, (`additional_permissions`), (`environment_id`) | **Parallel 读锁** (`true`) | `Direct` | 在管道或 PTY 中运行 Shell 命令；快命令直接返回结果，慢命令/REPL 返回 `session_id` |
| **`write_stdin`** | `function` | `session_id` | `chars`, `yield_time_ms`, `max_output_tokens` | **Parallel 读锁** (`true`) | `Direct` | 向运行中或刚退出的 `exec_command` 会话写入按键/文本，或传空串轮询最新输出 |
| **`update_plan`** | `function` | `plan` (`[{step, status}]`) | `explanation` | **Exclusive 写锁** (`false`) | `Direct` (按配置开启；Plan 模式禁用) | 维护扁平步骤列表（`pending` / `in_progress` / `completed`），向 UI 同步进度 |
| **`view_image`** | `function` | `path` | `detail` (`"high"` \| `"original"`), (`environment_id`) | **Parallel 读锁** (`true`) | `Direct` | 加载本地图片文件并注入多模态视觉输入 |
| **`request_user_input`** | `function` | `questions` (`[{id, header, question, options}]`) | 无（客户端自动追加 `Other` 自由输入项） | **Exclusive 写锁** (`false`) | `DirectModelOnly` | 向用户发起 1~3 道结构化单选题并阻塞等待回复（默认仅在 Plan 模式可用） |
| **`request_permissions`** | `function` | `permissions` (`{network, file_system}`) | `reason`, `environment_id` | **Exclusive 写锁** (`false`) | `Direct` (特性开关开启时) | 显式向客户端请求当前轮次或会话级的额外读写路径/网络授权 |
| **`tool_search`** | `tool_search` (`execution: "client"`) | `query` | `limit` (默认 8) | **Parallel 读锁** (`true`) | `Direct` (存在 Deferred 工具时自动挂载) | 对延迟加载的 MCP / App / V1 子智能体工具做本地 BM25 检索，命中工具在下一轮暴露完整 Schema |
| **`web_search`** | `web_search` (Hosted) 或 `web.run` | Hosted 由服务端托管 | `external_web_access`, `filters`, `search_context_size` 等 | 服务端/并行 | Hosted / Extension | 缓存或实时网页搜索（`cached` / `indexed` / `live`） |
| **Multi-Agent V1** (`multi_agent_v1.*`) | `namespace` 内 `function` | 各工具不同（见 3.8 节） | `spawn_agent`, `send_input`, `wait_agent`, `resume_agent`, `close_agent` | 除只读查询外默认串行 | 支持 `tool_search` 时 `Deferred`，否则 `Direct` | 基于 `agent_id` (UUID) 的子智能体派生、输入投递、等待与关闭 |
| **Multi-Agent V2** (`spawn_agent` 等) | `function` (或命名空间) | `spawn_agent`: `task_name`, `message` | `send_message`, `followup_task`, `wait_agent`, `interrupt_agent`, `list_agents` | `list_agents` 为 `true`，其余串行 | `Direct` / `DirectModelOnly` | 基于层级任务路径（如 `/root/worker_1`）与邮箱机制的新一代多智能体系统 |

---

### 3.4 `apply_patch`：V4A 补丁协议、Lark 自由格式语法、4 级模糊匹配与错误反馈

`apply_patch` 是 Codex 代码编辑能力的核心灵魂，源码位于 `codex-rs/apply-patch/` 与 `codex-rs/core/src/tools/handlers/apply_patch*.rs`。

#### 1) 工具形态演进与双重拦截容错
- **Freeform Custom Tool（当前标准形态）**：
  在 `apply_patch_spec.rs` 中注册为 `ToolSpec::Freeform`，描述极为精炼：
  > `"The apply_patch tool can be used to edit files. This is a FREEFORM tool, so do not wrap the patch in JSON."`
  挂载精确的 Lark 语法文件（`codex-rs/core/assets/tools/apply_patch.lark`）：
  ```lark
  start: begin_patch hunk+ end_patch
  begin_patch: "*** Begin Patch" LF
  end_patch: "*** End Patch" LF?

  hunk: add_hunk | delete_hunk | update_hunk
  add_hunk: "*** Add File: " filename LF add_line+
  delete_hunk: "*** Delete File: " filename LF
  update_hunk: "*** Update File: " filename LF change_move? change?

  filename: /(.+)/
  add_line: "+" /(.*)/ LF -> line

  change_move: "*** Move to: " filename LF
  change: (change_context | change_line)+ eof_line?
  change_context: ("@@" | "@@ " /(.+)/) LF
  change_line: ("+" | "-" | " ") /(.*)/ LF
  eof_line: "*** End of File" LF

  %import common.LF
  ```
- **Function / Shell 拦截兼容机制（对于不支持 Freeform Grammar 的第三方/开源模型至关重要！）**：
  - 在不支持 OpenAI `type: "custom"` Lark 语法的模型 API 上，在 DSH 等 Harness 中复刻时可将其封装为单参数 JSON Function：`apply_patch({ patch: "*** Begin Patch\n..." })`（或 `input` 字段）。
  - 更巧妙的是，在 `exec_command.rs:180`（`intercept_apply_patch`）和 `apply-patch/src/invocation.rs` 中，Codex 内置了 **Tree-sitter Bash 拦截器**：如果模型习惯性地在终端命令里运行 `apply_patch <<'EOF' ... EOF` 或直接把裸补丁传给 shell，Codex 会通过 `maybe_parse_apply_patch_verified` 自动拦截，剥离 heredoc 外壳（`ParseMode::Lenient` 支持 `<<EOF`、`<<'EOF'`、`<<"EOF"`），将其路由回内部 `ApplyPatchRuntime` 走完整的路径权限校验、Diff 追踪与审批流！如果模型漏写了 `apply_patch` 命令名而直接把补丁文本当 shell 脚本跑，则返回精准引导错误：
    `"patch detected without explicit call to apply_patch. Rerun as [\"apply_patch\", \"<patch>\"]"`。

#### 2) V4A Patch 语法核心设计精髓（无行号依赖！）
与传统 Unified Diff（`@@ -42,7 +42,9 @@`）不同，Codex 的 V4A 补丁语法 **完全废除了脆弱的行号计数**：
- **新增文件**：`*** Add File: path/to/new.rs`，后续每行以 `+` 开头（父目录不存在时 `write_file_with_missing_parent_retry` 自动递归创建）。
- **删除文件**：`*** Delete File: path/to/old.rs`（若目标是目录则报错拒绝）。
- **更新/重命名文件**：`*** Update File: path/to/file.rs`，可选紧跟 `*** Move to: path/to/renamed.rs`。
- **块定位锚点（`@@` 与 `@@ <context>`）**：
  - 每个修改块以 `@@`（无额外锚点，直接匹配下方上下文行）或 `@@ def my_func():` / `@@ impl Foo {`（单行类名/函数签名锚点）开头。
  - 当同文件存在多处相似代码时，可通过 `@@ class Bar` 锚定外层作用域，再在块内用空格前缀 `' '` 提供上下文行、`-` 删除旧行、`+` 添加新行。
  - 文件末尾锚定可选 `*** End of File`。
- **行尾换行符保持**：`SourceFile`（`apply-patch/src/text_file.rs`）会精确解析原文件的 CRLF 或混合换行符并在替换后原样保留。

#### 3) 四级递进模糊序列匹配算法（`apply-patch/src/seek_sequence.rs`）
模型在生成补丁时常因缩进空格数微差、行尾空格或引号美化字符导致精确字符串匹配失败。`seek_sequence(lines, pattern, start, eof)` 采用 **从严到宽的四趟扫描**（且严格保持单文件多 chunk 的递增游标 `line_index`，若 `eof=true` 优先从文件末尾匹配）：
1. **Pass 1 — Exact Match**：完全字节相等 `lines[i..i+len] == pattern`。
2. **Pass 2 — Right-Strip Match (`trim_end`)**：忽略每行末尾空白字符差异（空格/Tab）。
3. **Pass 3 — Trim Both Sides (`trim`)**：忽略每行首尾所有缩进空白差异（即使模型缩进偏了 2 个空格也能准确定位，且未改动的上下文行会保留原文件真实缩进！）。
4. **Pass 4 — Unicode Punctuation Normalization**：将花体单引号（`‘’` → `'`）、花体双引号（`“”` → `"`）、各类长短破折号（`–—−` → `-`）以及不间断空格（`\u00A0` 等 → `' '`）归一化为 ASCII 后再匹配。

#### 4) 成功输出与精确错误反馈格式
- **成功输出**（`apply-patch/src/lib.rs:826` `print_summary`）：极度精简，不回显完整文件内容，节省上下文：
  ```text
  Success. Updated the following files:
  A src/new_module.rs
  M src/lib.rs
  D src/obsolete.rs
  ```
- **错误反馈**（全部通过 `FunctionCallError::RespondToModel` 返回给模型自愈，不中断会话）：
  - 边界错误：`apply_patch verification failed: invalid patch: The first line of the patch must be '*** Begin Patch'`（或末尾缺少 `'*** End Patch'`）。
  - 语法行错误：`apply_patch verification failed: invalid hunk at line {line_number}, {message}`。
  - 锚点未找到：`apply_patch verification failed: Failed to find context '{ctx_line}' in {path}`。
  - 上下文行未匹配：`apply_patch verification failed: Failed to find expected lines in {path}:\n{expected_old_lines}`。
  - 同一补丁重复修改同路径校验拒绝，防止块覆盖冲突。

---

### 3.5 `exec_command` + `write_stdin`：Unified Exec 统一 PTY 会话机制

源码位于 `codex-rs/core/src/tools/handlers/shell_spec.rs`、`handlers/unified_exec/` 与 `core/src/unified_exec/`。

#### 1) 精确 JSON Schema 定义

**`exec_command`**：
- **Description**：`"Runs a command in a PTY, returning output or a session ID for ongoing interaction."`（Windows 下附加 PowerShell 编码与参数引导）。
- **Parameters** (`required: ["cmd"]`, `additionalProperties: false`)：
  - `cmd` (`string`, 必填)：要执行的 Shell 命令。
  - `workdir` (`string`)：命令工作目录，默认当前 turn 的 `cwd`（支持相对路径，相对于当前环境 `cwd` 解析）。
  - `tty` (`boolean`)：`true` 为命令分配真实交互式 PTY；`false` 或省略（**默认 `false`**）使用普通管道（plain pipes），避免非交互命令因 TTY 控制字符污染输出。
  - `yield_time_ms` (`number`)：返回输出前的等待时间。Unix 默认 `10000` ms，有效范围 `250`–`30000` ms（`clamp_yield_time` 强制截断）；Windows 下初始下限为 `10000`–`30000` ms。
  - `max_output_tokens` (`number`)：输出 Token 预算，默认 `10000` tokens。
  - `shell` (`string`)：指定启动的 Shell 二进制路径，默认用户默认 Shell。
  - `login` (`boolean`)：是否以 `-l` 登录语义运行 Shell，默认 `true`。
  - `sandbox_permissions` (`string` enum)：`["use_default", "require_escalated"]`（开启细粒度审批时含 `"with_additional_permissions"`）。
  - `justification` (`string`)：仅在 `sandbox_permissions: "require_escalated"` 时填写的面向用户的简短审批问题；若传了 `justification` 却未传 `sandbox_permissions`，立即报错提醒模型补齐 `sandbox_permissions`。
  - `prefix_rule` (`string[]`)：仅在 `require_escalated` 时可选建议的可复用命令前缀白名单（如 `["cargo", "test"]`）。

**`write_stdin`**：
- **Description**：`"Writes characters to an existing unified exec session and returns recent output."`
- **Parameters** (`required: ["session_id"]`, `additionalProperties: false`)：
  - `session_id` (`number`, 必填)：正在运行（或已退出待收集）的 `exec_command` 会话 ID。
  - `chars` (`string`)：写入 stdin 的字节文本。**默认为空字符串 `""`，表示不写入仅轮询输出（poll without writing）**。支持传入 `\n` 提交输入或 `\u0003` 发送 Ctrl-C 中断。
  - `yield_time_ms` (`number`)：等待输出时间。非空写入默认 `250` ms（上限 `30000` ms）；**空写入轮询（`chars == ""`）强制下限 `5000` ms，上限默认 `300000` ms（5 分钟）**，从参数机制上彻底杜绝模型高频 100ms 忙轮询消耗上下文！
  - `max_output_tokens` (`number`)：默认 `10000` tokens。

#### 2) 进程环境净化与会话池管理
- **非交互防卡死环境变量注入**（`process_manager.rs:90` `UNIFIED_EXEC_ENV`）：
  每次执行自动注入 10 个关键环境变量，彻底消除分页器阻塞和 ANSI 颜色乱码噪声：
  ```text
  NO_COLOR=1, TERM=dumb, LANG=C.UTF-8, LC_CTYPE=C.UTF-8, LC_ALL=C.UTF-8,
  COLORTERM="", PAGER=cat, GIT_PAGER=cat, GH_PAGER=cat, CODEX_CI=1
  ```
- **Shell Snapshot 环境快照**（`core/src/shell_snapshot.rs`）：为避免每次 `bash -lc` 执行用户缓慢的 `.bashrc`/`.zshrc` 初始化或受沙箱阻断，Codex 在会话启动时捕获一次登录 Shell 的环境变量与函数快照（缓存于 `$CODEX_HOME/shell_snapshots`，保留 3 天），后续命令直接复用干净快速的快照环境。
- **进程上限与回收**：单会话最多并发保留 `MAX_UNIFIED_EXEC_PROCESSES = 64` 个进程句柄。
- **Stdin 二次安全审查（`stdin_approval.rs`）**：如果某个终端会话最初是通过 `require_escalated`（沙箱外特权）启动的，当后续模型调用 `write_stdin` 向该特权终端发送非空新命令（`chars != ""`）时，`WriteStdinApproval`（默认开启）会对比启动时权限与当前策略，必要时再次触发审批，防止模型借用已提权的交互式 bash 后门绕过后续命令审查。

#### 3) 返回给模型的标准输出结构（`tools/context.rs:549`）
无论是 `exec_command` 还是 `write_stdin`，返回给模型的文本均采用统一结构化头部：

```text
Chunk ID: a3f91c
Wall time: 1.2450 seconds
Process exited with code 0          <-- 若进程在本次等待内已结束则显示退出码
Process running with session ID 7   <-- 若进程仍在后台运行则显示 session_id 供 write_stdin 续接
Original token count: 24510         <-- 若发生了截断，提示原始近似 token 数
Output:
<截断或完整命令输出正文>
```

---

### 3.6 `update_plan`：轻量级单序列 checklist 状态规划工具

源码位于 `codex-rs/core/src/tools/handlers/plan_spec.rs` 与 `plan.rs`。

- **Schema 定义**：
  ```json
  {
    "name": "update_plan",
    "description": "Updates the task plan.\nProvide an optional explanation and a list of plan items, each with a step and status.\nAt most one step can be in_progress at a time.\n",
    "strict": false,
    "parameters": {
      "type": "object",
      "properties": {
        "explanation": {
          "type": "string",
          "description": "Optional explanation for this plan update."
        },
        "plan": {
          "type": "array",
          "description": "The list of steps",
          "items": {
            "type": "object",
            "properties": {
              "step": { "type": "string", "description": "Task step text." },
              "status": {
                "type": "string",
                "enum": ["pending", "in_progress", "completed"],
                "description": "Step status."
              }
            },
            "required": ["step", "status"],
            "additionalProperties": false
          }
        }
      },
      "required": ["plan"],
      "additionalProperties": false
    }
  }
  ```
- **极简交互行为**：
  - 全量替换式单数组，无复杂 ID、无依赖图、无子任务嵌套。
  - 执行后仅向 UI 发送 `EventMsg::PlanUpdate(args)`，并返回给模型短短 12 个字节的字符串：`"Plan updated"`（零回显浪费）。
  - 系统提示词要求：每步保持简短（5–7 词），同一时刻最多一个 `in_progress`；简单任务（前 25% 直白请求）跳过调用以节省轮次。
  - 值得注意的是，在最新 `config/mod.rs:2857` 中，`resolve_update_plan_enabled` 由 `[tools.update_plan]` 配置控制；部分新一代模型倾向于直接在 `commentary` 通道自然汇报进度，而将工具面压缩到极致。

---

### 3.7 `view_image`、`request_user_input` 与 `tool_search`（BM25 延迟加载）

1. **`view_image`**（`view_image_spec.rs` & `view_image.rs`）：
   - 参数：`{ path: string, detail?: "high" | "original" }`（当开启 `UnifiedImageBudget` 时隐藏 `detail` 参数统一管理分辨率预算）。
   - 行为：校验当前模型 `input_modalities` 是否包含 `Image`（不支持则返回 `"view_image is not allowed because you do not support image inputs"`）；通过沙箱受控文件系统读取图片、校验格式与字节上限、按模型预算缩放后编码为 base64 `data:` URL，作为 `InputImage` 内容块返回。
2. **`request_user_input`**（`request_user_input_spec.rs`）：
   - 参数：`questions` 数组（建议 1 个，最多 3 个），每项必填 `{ id, header (<=12 chars), question, options: [{ label, description }] }`。
   - 约束：强制要求每个问题提供非空 `options`（2–3 个互斥项，推荐项排第一并加 `"(Recommended)"` 后缀），客户端自动追加自由输入项 `"Other"`（服务端在 `normalize_request_user_input_tool_args` 中强制设 `question.is_other = true`）。
   - 模式门控：默认仅在 `Plan` 模式下允许调用（除非开启 `Feature::DefaultModeRequestUserInput`），确保在默认执行模式下模型自主推进而不频繁打断用户。
3. **`tool_search`**（`tool_search_spec.rs`）：
   - 参数：`{ query: string, limit?: number (default 8) }`。
   - 行为：对所有 `ToolExposure::Deferred` 工具的名称、命名空间与描述进行本地 BM25 检索，返回匹配的 `ToolSearchOutput`，使模型在下一轮采样中获得这些工具的完整参数 Schema，解决了外部工具成百上千时的上下文爆炸问题。

---

### 3.8 多智能体协作工具（Multi-Agent V1 vs V2）与内置角色（`explorer` / `worker`）

Codex CLI 内置了完整的轻量级多智能体（Subagent）能力（`core/src/tools/handlers/multi_agents*` 与 `core/src/agent/role.rs`）：

#### 1) 两代工具集对比
- **Multi-Agent V1**（命名空间 `multi_agent_v1`，`Feature::Collab` 默认开启）：
  - `spawn_agent({ message?, items?, agent_type?, fork_context?: bool, model?, reasoning_effort? })` → 返回 `{ agent_id, nickname }`。
  - `send_input({ target, message?, items?, interrupt?: bool })` → 向已有 agent 追加任务或传 `interrupt: true` 立即打断重定向。
  - `wait_agent({ targets: string[], timeout_ms?: number })` → 默认超时 `30000` ms，返回最先完成者的状态与最终回复；提示词强烈要求 **优先使用分钟级长等待避免忙轮询，且在非阻塞时边等边做本地非重叠工作**。
  - `resume_agent({ id })` / `close_agent({ target })` → 释放已完成的子智能体并发槽位。
- **Multi-Agent V2**（`Feature::MultiAgentV2`，GPT-5.6/GPT-6 默认采用）：
  - 引入类文件系统的层级任务路径（Canonical Task Path，如 `/root/auth_worker`、`/root/task1/explorer_db`）。
  - 工具集演进为：`spawn_agent({ task_name, message, agent_type?, fork_turns?: "all" | "none", model?, reasoning_effort? })`、`send_message`（入队消息但不触发新轮次）、`followup_task`（向空闲子 agent 派发新任务并唤醒轮次）、`wait_agent({ timeout_ms? })`（等待任意子 agent 邮箱更新或完成事件，不直接塞入全文而是通过分析通道投递结构化 `MESSAGE | FINAL_ANSWER` 邮件）、`interrupt_agent({ target })`、`list_agents({ path_prefix? })`。

#### 2) 内置角色（`core/src/agent/role.rs`）与委派纪律
Codex 内置了三个极简但分工明确的角色（且只允许角色**收敛/裁剪**父会话权限，绝不允许突破父会话权限天花板）：
- **`default`**：通用默认智能体。
- **`explorer`**：专用于回答具体、边界清晰的代码库问题。鼓励并行派生多个 `explorer` 同时调研不同模块，主智能体信任其结论避免重复探索。
- **`worker`**：专用于实现代码变更、修测试或拆分大型重构。提示词强制两条铁律：
  1. **明确文件/模块所有权（Disjoint Write Set）**：并行 worker 的修改文件集必须互不重叠。
  2. **并发共存提醒**：必须告知 worker *“你不是唯一在代码库中工作的人，绝不要回滚他人的改动，需主动适配他人的并行修改”*。
- **防滥用纪律**（`multi_agents_spec.rs:738`）：默认提示词明确规定：**除非用户、`AGENTS.md` 或技能指令显式要求使用子智能体/并行委派，否则不要擅自派生子智能体**（单纯要求“深入调研”不构成派生许可）；且**严禁把阻塞自己下一步的关键路径紧迫任务甩给子智能体然后干等**。

---

## 4. 执行循环、输出截断、沙箱恢复与上下文 Compaction

### 4.1 Turn 主执行循环、流式抢占（Instant Interrupt）与读写锁并行工具调度

源码位于 `codex-rs/core/src/session/turn.rs`、`stream_events_utils.rs` 与 `tools/parallel.rs`：

1. **流式采样与边流式边派发（Streaming Tool Dispatch）**：
   - `run_turn` 在每次调用 `run_sampling_request` 时固定设置 API 参数 **`parallel_tool_calls: true`**（见 `turn.rs:1867`）。
   - 在 SSE 流式接收模型响应时，每当收到一个 `ResponseEvent::OutputItemDone(item)`（例如模型刚输出完第 1 个工具调用，正在流式生成第 2、第 3 个工具调用），`handle_output_item_done` 会立即记录该项并将工具执行 Future 推入 **`FuturesOrdered<InFlightFuture<'static>>`**（见 `turn.rs:3024`），后台 Tokio 任务**立即开始并发执行**，待整个流完成时按原始调用顺序收集所有工具结果拼入下一轮输入。
   - 对于 `apply_patch`，甚至在参数还未流式输出完毕时，`ApplyPatchArgumentDiffConsumer`（500ms 节流）就已通过 `StreamingPatchParser` 边接收 delta 边向客户端推送实时补丁预览事件！
2. **基于 `RwLock<()>` 的并行/互斥分级门控（`core/src/tools/parallel.rs:54, 298`）**：
   - Codex 没有粗暴地把所有工具全串行或全并行，而是用一个精巧的异步读写锁 `parallel_execution: Arc<RwLock<()>>` 实现并发安全：
     - **支持并行的工具（`supports_parallel_tool_calls() == true`）获取读锁 `lock.read().await`**：包括 `exec_command`、`write_stdin`、`view_image`、`tool_search`、`list_agents`、MCP 资源读取以及显式声明支持并行的 MCP 工具。多个只读命令/图片查看可以**真正同时并发运行**。
     - **状态变更/交互控制工具（`supports_parallel_tool_calls() == false`）获取写锁 `lock.write().await`**：包括 **`apply_patch`**、`update_plan`、`request_user_input`、`request_permissions`、`spawn_agent` 等。写锁会等待此前所有在途并发调用排空，并独占执行补丁修改，彻底杜绝同一批次内“边读边改”或“两个 `apply_patch` 并发写坏同一文件”的竞态条件！
3. **流式抢占与用户实时转向（`Feature::InstantInterrupt` 默认开启）**：
   - 当模型正在推理或执行工具期间用户发来新消息时，默认作为 **Steering（转向补充）** 处理而非暴力丢弃整个任务；通过 `preempt` `CancellationToken` 在安全边界排空当前响应并在下一采样步立即合入用户新输入与子智能体邮箱消息。

---

### 4.2 双层输出截断策略：`HeadTailBuffer`（1 MiB）+ Token/Byte 对称中间截断

Codex 的工具输出截断设计极为严谨，采用 **“内存防爆层 + 模型上下文预算层”** 双层对称头尾保留架构：

#### 第一层：进程采集期内存保护 —— `HeadTailBuffer`（`utils/head-tail-buffer/src/lib.rs`）
- 常量：`UNIFIED_EXEC_OUTPUT_MAX_BYTES = 1024 * 1024`（**1 MiB**，`core/src/unified_exec/mod.rs:75`）。
- 算法：缓冲区严格对半分——**前 512 KiB 固定写入 `head: Vec<u8>`**，填满后不再变动；后续所有字节滚动写入 **`tail: VecDeque<u8>`（容量 512 KiB）**，挤出较早的中间字节并累加 `omitted_bytes`。
- 省略标记：当 `omitted_bytes > 0` 时，在头尾之间插入精确字节省略行：
  ```text
  <前 512 KiB 内容>
  ... 4194304 bytes omitted ...
  <最后 512 KiB 内容>
  ```
  这保证了哪怕某个失控测试打印了 10GB 日志，Codex 进程内存占用也恒定不超过 1 MiB，且开头第一屏报错与结尾退出摘要毫发无损。

#### 第二层：模型上下文预算截断 —— `TruncationPolicy`（`utils/output-truncation/src/lib.rs` & `utils/string/src/truncate.rs`）
- **预算配置**：
  - 在 `models.json` 中，所有现代主力模型（GPT-5.5 / 5.6 / 6）默认配置为 **`TruncationPolicy::Tokens(10_000)`**（可通过 `config.toml` 的 `tool_output_token_limit` 或工具调用参数 `max_output_tokens` 按需收紧；未知 fallback 模型默认为 `Bytes(10_000)`）。
  - 字节与 Token 快速换算比：`APPROX_BYTES_PER_TOKEN = 4`（即 10,000 tokens 对应 **40,000 bytes** UTF-8 预算，无需在热路径对巨型日志跑慢速 BPE 分词器）。
  - 序列化余量：`with_serialization_allowance(policy)` 为完整历史条目预留 `1.2x`（20%）头部与 JSON 转义空间；`ExecCommandToolOutput::response_text()` 会自动从预算中扣除元数据头部长度，确保不会发生二次截断。
- **对称 50% / 50% UTF-8 边界切分（`split_budget`）**：
  - `left_budget = max_bytes / 2`，`right_budget = max_bytes - left_budget`。
  - 使用 `s.floor_char_boundary(left_budget)` 与 `s.ceil_char_boundary(s.len() - right_budget)` 确保绝不切碎多字节 UTF-8 字符（如中文或符号）。
- **精确截断警告头与中间省略标记**：
  - 当触发截断时，顶部自动冠以总 Token 与总行数警告（`format_truncated_text`）：
    ```text
    Warning: truncated output (original token count: 38420)
    Total output lines: 5120

    <前 ~20,000 字节内容>…28420 tokens truncated…<后 ~20,000 字节内容>
    ```
  - 若处于 `Bytes` 模式，中间标记则为：`…{removed_chars} chars truncated…`。
  - 对于混合多模态工具输出（文本 + 图片 + 音频），`truncate_measured_output_iter` 按顺序扣减文本与音频预算，同时**无损保留图片内容块**，并在末尾汇总提示 `[... omitted N of M text items ...]`。

> **对比启示**：相比仅保留末尾（Tail-only truncation）的传统终端实现，Codex 的 **50% Head + 50% Tail 对称中间截断** 在编译器报错（往往第一个 error 才是根因，后面几百行全是级联报错）与 pytest/cargo test 测试输出（开头显示运行配置/首个失败断言，结尾显示 `FAILED` 汇总列表）两类场景下兼顾了首尾关键信号！

---

### 4.3 沙箱架构、`ToolOrchestrator` 执行与提权恢复策略（`sandbox_permissions` / `justification`）

源码位于 `codex-rs/sandboxing/`、`core/src/tools/orchestrator.rs` 与 `core/src/tools/sandboxing.rs`。

#### 1) 跨平台原生内核级沙箱实现
Codex 对命令与补丁均实施真正的 OS 级隔离（`sandboxing/src/manager.rs`）：
- **Linux**：默认采用 **`bubblewrap` (`bwrap`) + Linux PID/Mount/User Namespace + Seccomp BPF 网络过滤**（旧版 Landlock 作为 `use_legacy_landlock` 后备），在 `workspace-write` 模式下挂载只读根文件系统，仅放行 `cwd`、`writable_roots` 与 `/tmp`，同时将仓库内的敏感元数据目录（如 **`.git`、`.codex`、`.agents`**，见 `PROTECTED_METADATA_PATH_NAMES`）设为不可写或受保护，防止被恶意脚本篡改 git hooks 或配置！
- **macOS**：采用 Apple **`sandbox-exec` (Seatbelt `.sbpl` 策略文件)**。
- **Windows**：采用 **Restricted Token / MXC Sandbox**。
- **网络隔离代理**：无网络权限时注入 `CODEX_SANDBOX_NETWORK_DISABLED=1` 并在内核层阻断 socket；开启受控网络代理（`NetworkProxy`）时通过本地 MITM/HTTP Proxy 按域名黑白名单过滤流量并支持凭证掩码注入（Credential Masking）。

#### 2) 沙箱拦截启发式判定（`sandboxing/src/denial.rs`）
当沙箱内命令返回非零退出码时，`is_likely_sandbox_denied` 判断是否属于沙箱拦截：
- 排除常规语法/命令不存在退出码：`[2, 126, 127]` 直接判定为非沙箱错误（无需提权，让模型自己修命令）。
- Linux Seccomp 信号退出码：`exit_code == 128 + SIGSYS` 直接确认为沙箱系统调用拦截。
- 输出关键词扫描（大小写不敏感）：在 `stdout` / `stderr` / `aggregated_output` 中匹配以下 7 个特征词之一即判定为疑似沙箱拒绝：
  `"operation not permitted"`, `"permission denied"`, `"read-only file system"`, `"seccomp"`, `"sandbox"`, `"landlock"`, `"failed to write file"`。

#### 3) 两类沙箱恢复路径（自动重试 vs 模型显式提权）
在 `ToolOrchestrator::run`（`core/src/tools/orchestrator.rs`）中，所有工具统一走 **Approval → Select Sandbox → Attempt 1 → (On Denial) Escalate & Attempt 2** 状态机：

1. **编排器内自动提权（`unless-trusted` 等交互模式）**：
   - 首次在沙箱中运行失败并命中 `SandboxErr::Denied` 后，若策略允许无沙箱审批重试（`wants_no_sandbox_approval`），`ToolOrchestrator` 自动附带原因 `"command failed; retry without sandbox?"`（或网络拦截 `"Network access to \"<host>\" is blocked by policy."`）向用户请求审批，批准后在同一工具调用内直接以 `SandboxType::None` 执行第二次尝试，对模型完全透明。
   - **会话级审批缓存（`ApprovalStore`）**：若用户选择 `ApprovedForSession`（或批准了 `prefix_rule`），后续相同路径或同前缀命令自动免批放行。
2. **模型主动参数提权（`on-request` 默认交互模式 —— 最核心的模型侧契约）**：
   - 在默认的 `on-request` 策略下，`ToolOrchestrator` **不会在未请求提权时静默脱沙箱重试**，而是将沙箱报错输出原样返回给模型（`exec_command.rs:241` `UnifiedExecError::SandboxDenied` 返回真实退出码与报错文本）。
   - 模型根据 `# Escalation Requests` 系统提示词识别出沙箱或网络限制（如 `npm install` 无法联网、写系统临时目录被拒），立即主动发起第二次 `exec_command` 调用：
     - **完全脱沙箱提权**：设置 `sandbox_permissions: "require_escalated"` + `justification: "Do you want to allow ...?"` + 可选 `prefix_rule: ["npm", "install"]`（注：早期旧版 Codex 曾用布尔值 `with_escalated_permissions: true`，在最新源码 `protocol/src/models.rs:71` 中已统一升级为三态枚举 `sandbox_permissions: "use_default" | "require_escalated" | "with_additional_permissions"`）。
     - **最小权限沙箱内扩权（推荐模式）**：设置 `sandbox_permissions: "with_additional_permissions"` + `additional_permissions: { network: { enabled: true }, file_system: { read: [...], write: [...] } }`，或提前调用 `request_permissions` 工具，在保持系统目录隔离的前提下仅放开所需目录/网络。
   - **自动安全审查员（Guardian Auto-Review，`core/src/guardian/`）**：当 `approvals_reviewer = "auto_review"` 时，模型的 `require_escalated` 请求会先交由独立的 Guardian 审查子模型结合上下文评估授权证据与风险等级（`low` / `medium` / `high` / `critical`），安全操作自动放行，高危或越权操作返回拒绝说明引导模型改用安全替代方案。

---

### 4.4 推理强度（Reasoning Effort）缓存保持与上下文 Compaction 机制

#### 1) Reasoning Effort 梯度与缓存保持更新（`core/src/session/reasoning_effort.rs`）
- 支持多档推理强度：`low`、`medium`、`high`、`xhigh`、`max`、`ultra`（以及触发持久模式的 `persistent`）。默认多智能体推理强度可独立配置（如 `multi_agent_reasoning_effort: "xhigh"`）。
- **Cache-Preserving Effort Pin**：如果用户在会话中途修改了推理强度，直接修改顶层请求参数在某些后端会导致整个 KV Cache 前缀失效。Codex 通过 `ReasoningEffortPin` 锁定当前上下文窗口的初始请求级强度，并将中途变更作为受信任的尾部配置项 `ResponseItem::ConfigurationUpdate { reasoning }` 追加到历史末尾，直至下一次 Compaction 开启新窗口时再重置基准，最大化保持 Prompt Cache 命中！

#### 2) 三阶段自动上下文压缩（Context Compaction，`core/src/compact.rs` & `compact_remote_v2.rs` & `session/context_window.rs`）
当长程复杂工程任务耗尽上下文时，Codex 拥有业内最精细的无缝 Compaction 体系：

- **精确触发水位计算（`context_window.rs`）**：
  - 模型有效窗口上限：`full_context_window_limit = context_window * effective_context_window_percent / 100`（默认 `95%`，如 272,000 × 95% = **258,400 tokens**）。
  - 支持两种统计口径（`AutoCompactTokenLimitScope`）：`Total`（总活跃上下文）或 `BodyAfterPrefix`（扣除初始固定系统前缀后的增量对话体）。
  - **四个触发时机（`CompactionPhase`）**：
    1. **`PreTurn`**：新轮次开始采样前预检，超限先压缩再采样。
    2. **`MidTurn`**：单轮多步工具调用循环中（`turn.rs:750`），某步工具输出导致达到 `token_limit_reached` 时，**在工具循环中途原地无缝压缩并继续执行当前 Turn**，绝不因超长日志中途崩溃！
    3. **`PostTurn`**：轮次结束空闲时，若达到 `model_post_turn_compact_threshold_percent`，提前完成压缩以便下一轮秒回。
    4. **后台推测式异步压缩（`AsyncCompaction`，`session/async_compaction.rs`）**：当上下文达到较低预警阈值（`async_compaction_threshold_percent`）时，在模型前台继续干活的同时，**后台并行发起 Remote Compaction V2 预计算请求**；一旦前台触及上限，直接零延迟采纳已算好的 `BackgroundCompactionCandidate`！
- **双模实现（Remote V2 vs Local Summarization）**：
  - **Remote Compaction V2**（OpenAI 官方后端支持时）：调用服务端专用加密状态压缩接口，保留最新消息组与高达 `RETAINED_MESSAGE_TOKEN_BUDGET = 64,000` tokens 的关键历史。
  - **Local Summarization（通用/第三方模型完全兼容路径，`compact.rs`）**：
    1. 向当前模型追加 `SUMMARIZATION_PROMPT`（`prompts/templates/compact/prompt.md`）：
       ```markdown
       You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.

       Include:
       - Current progress and key decisions made
       - Important context, constraints, or user preferences
       - What remains to be done (clear next steps)
       - Any critical data, examples, or references needed to continue

       Be concise, structured, and focused on helping the next LLM seamlessly continue the work.
       ```
    2. 若压缩请求本身触发 `ContextWindowExceeded`，自动循环 `history.remove_first_item()` 从最老条目逐条裁剪重试（保留末尾最新进展）。
    3. **构建替换历史（`build_compacted_history`）—— 极具洞察力的设计**：
       - **逆序保留真实用户消息**：在最多 `COMPACT_USER_MESSAGE_MAX_TOKENS = 20,000` tokens 的预算内，从新到旧**原样保留历史上的真实用户请求消息**（避免多轮对话后遗忘用户的原始目标与中途补充约束）！
       - **重新注入最新 WorldState**：重新渲染当前最新的 `BaseInstructions`、`Skills`、`Permissions`、`AGENTS.md`、`<environment_context>`，并插入到最后一条真实用户消息（或摘要）之前。
       - **追加交接摘要（`SUMMARY_PREFIX` + 模型摘要）**：作为一条包裹了前缀的 `user` 消息放在末尾：
         > `"Another language model started to solve this problem and produced a summary of its thinking process. You also have access to the state of the tools that were used by that language model. Use this to build on the work that has already been done and avoid duplicating work. Here is the summary produced by the other language model, use the information in this summary to assist with your own analysis:\n<summary>"`

---

## 5. 对 DSH 自定义 Codex 模式（Bundle + Agent Preset）的核心对齐启示

基于以上对 `openai/codex` 最新源码的完整拆解，若要在 DeepSeek Harness (DSH) 中打造一个真正对齐 Codex CLI 行为特征与评测性能的自定义预设模式包（`dsh-codex-mode`），核心对齐清单如下：

| 维度 | Codex CLI 原生设计 | DSH Codex Mode 预设设计落地方案 |
| :--- | :--- | :--- |
| **1. 工具面收敛（Tool Surface）** | 移除独立 `read`/`write`/`edit`/`glob`/`grep`，仅暴露 `exec_command`、`write_stdin`、`apply_patch`、`update_plan`、`view_image`（及可选问答/子智能体） | 在自定义 Agent Preset 中**禁用 DSH Creator 模式默认繁杂的宿主/UI/细碎文件工具**，构建专属精简插件包，精确暴露 Codex 同款 4~5 个核心工具，消除工具选择噪声 |
| **2. 补丁编辑协议（`apply_patch`）** | V4A 无行号语法（`*** Begin Patch` / `*** Add/Delete/Update File` / `*** Move to` / `@@ context`）+ 4 级递进模糊匹配（Exact → Rstrip → Trim → Unicode 标点归一化）+ 精简 `A/M/D` 成功摘要 | 在插件中完整复刻 V4A 解析器与 **4 级 `seek_sequence` 模糊匹配引擎**（含行尾换行保留与父目录自动创建）；由于通用 LLM Provider 使用 Function Calling，提供单字段 `{ patch: string }` JSON Schema 并在 `exec_command` 中兼容拦截 `apply_patch <<'EOF'` 调用 |
| **3. 统一终端会话（Unified Exec）** | `exec_command`（`cmd`, `workdir`, `tty`, `yield_time_ms` 10s, `max_output_tokens` 10k）+ `write_stdin`（`session_id`, `chars`, 空轮询 >=5s）+ 10 项防阻塞环境变量（`PAGER=cat`, `NO_COLOR=1`, `TERM=dumb` 等） | 实现会话池管理器，统一一次性执行与交互式/后台长命令：超时未退出的进程自动分配 `session_id` 转后台保留缓冲区，支持 `write_stdin` 写入或长轮询，自动注入全套非交互环境变量 |
| **4. 输出截断（Output Truncation）** | 1 MiB `HeadTailBuffer` + 默认 10,000 tokens（40KB）**50% Head + 50% Tail 对称中间截断**，附带 `Warning: truncated output (original token count: N)` 与 `Total output lines: L` | 在工具输出层统一实现 UTF-8 安全的 50%/50% 头尾保留截断器（替代单纯尾部截断），确保编译首个错误与测试最终汇总同时可见 |
| **5. 系统提示词与环境注入** | 简洁高自主性的 Codex Prompt（端到端闭环、`rg`/`rg --files` 优先、不重读已 patch 文件、Dirty Worktree 保护、Code Review 置顶 Findings）+ 层级 `AGENTS.md` + `<environment_context>` | 编写对齐 Codex 的 System Prompt 模板，自动发现并按根到 `cwd` 拼接 `AGENTS.override.md` / `AGENTS.md`（32KB 预算），结构化注入 `<environment_context>`（`cwd`、`shell`、沙箱与审批策略），并确保 Prompt 中提及的工具名与实际挂载工具 100% 严格一致 |
| **6. 并行调度与规划纪律** | `parallel_tool_calls: true`；只读探索（`exec_command`/`view_image`）共享并发执行，`apply_patch`/`update_plan` 独占串行；简单任务跳过 `update_plan` | 鼓励模型并行发起多个只读 `exec_command`（如并行 `rg` 与查看多个文件），在插件内部对 `apply_patch` 加异步互斥锁保证并发调用下的文件写入安全；提供零回显开销的轻量 `update_plan` |
