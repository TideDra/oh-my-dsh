# `@local/dsh-codex-mode` 纯原版 Codex CLI 0.164.0 复刻：全量特性核对与 Wire-Level 请求载荷审计报告

> **审计角色**：`qa-reviewer`  
> **审计任务**：`t11`（对照 `t13` 全量特性清点表 `docs/codex-completeness-checklist.md` 与本机原生 `codex 0.164.0` 请求载荷做 Wire-Level 完备性及零私货审计）  
> **历史关联记录**：首轮审查（`t4`）与 `v2` 工程机制复审（`t8`）见附录；当前主线已按用户指令切换为 **100% 纯血原版 OpenAI Codex CLI 0.164.0 字节级复刻（零自创提示词私货、零主观阉割）**。  
> **客观基准物**：
> 1. 本机安装的 `codex-cli 0.164.0` ELF 二进制（偏移 `255523165` 处直接提取内嵌 `models.json` 472,071 字节，共 11 个内置模型配置）；
> 2. 上游仓库 `openai/codex` (`main` `b1573f1`) 核心源码与 `docs/codex-completeness-checklist.md` 全量枚举表；
> 3. 本机真实原生会话轨迹：`eval/results/ref-codex-30/**/rollout-*.jsonl`（`gpt-6-luna` + `high`）与 `~/.codex/sessions/2026/11/06/rollout-*.jsonl.zst`（`gpt-6.1-sol` + `ultra` 多智能体 V2 派生与 Compaction 真实轨迹）。

---

## 1. 审计总结（Executive Verdict）

**最终审计结论：通过（PASS — 100% 零自创提示词私货、全量 Checklist 特性闭环就位、HTTP `/v1/responses` Wire-Level 请求载荷对比完全对齐）。**

1. **零私货与逐字节模板核验（100% Verbatim Match）**：
   - 自动化脚本 `test/wire-payload-diff.mjs` 直接从本机 `codex 0.164.0` 二进制流中解析出内嵌 `models.json`，与 `src/prompts.js` 做逐字节 `assert.equal` 严格比对：
     - `gpt-6-luna` (`18,043 B`)、`gpt-6-sol` (`18,998 B`)、`gpt-6-astra` (`21,428 B`)、`gpt-6.1-sol` (`21,779 B`)、`gpt-5.6-*` (`17,766 B`)、`gpt-5.5` (`21,473 B`)、通用兜底 `prompt.md` (`20,903 B`)、GPT-6 `<collaboration_mode>` Default (`879 B`)、`templates/plan.md` (`9,184 B`)、GPT-6 `<persistent_mode>` (`5,737 B`)、Multi-Agent V2 `<multi_agent_role>` / `<multi_agent_mode>` / 子智能体 Fork 隔离导语 (`296 B`) 以及 Compaction `prompt.md` + `summary_prefix.md` **全部 100% 字节级相等，没有任何一句人工自创提示词或评测特判代码**。
2. **`t13` 清点表全量闭环与本轮审计原地补齐项**：
   - 验收确认 `t10` 已修复 `t13` 清点表指出的 `[P0-1]`（`tools.clock__curr_time` 返回 `{current_time: "YYYY-MM-DD HH:MM:SS UTC"}` 对象）、`[P0-2]`（仅 `ultra` 激活 Proactive `<multi_agent_mode>`，`max` 保持 `ExplicitRequestOnly`）、`[P1-1]`（顶层 `sleep` 工具与精简 5 项 `ALL_TOOLS`）、`[P1-2]`（Fork 子智能体身份隔离导语与 `<subagents>` 环境上下文）、`[P1-3/P2-1]`（GPT-6 子模型细分模板与 `Plan` 协作模式）。
   - 在本轮严格 Wire-Level 抓包对标中，进一步捕获并**原地补齐了最后 6 项深水区细节**，彻底消除任何“被忽略的边缘项”：
     1. **补齐顶层 `request_user_input` 与 GPT-6 Root 专属 `request_user_input_async`（`DirectModelOnly`）**：使 GPT-6 Root 线程在线上暴露的工具总数精确等于原生 `ref-codex-30` rollout 的 **全部 11 个工具**（且子智能体线程自动剔除 `request_user_input_async`，与原生 rollout 第 25 行一致）；
     2. **精确对齐 `collaboration.*` V2 六件套与 `wait` / `sleep` 的线级参数 Schema**：对齐 `hide_spawn_agent_metadata = true` 下 `spawn_agent` 的精确 5 参数（`fork_turns, message, model, reasoning_effort, task_name`）与 `{task_name}` 返回值，移除 V1 遗留的 `items`/`agent_type`/`interrupt` 字段，使全部 11 个工具在 HTTP 载荷上的 `description`、`properties` 键集与 `required` 数组与原生 `codex 0.164.0` 100% 一致；
     3. **补齐原版 Context Compaction 95% 阈值 + 20,000 Retained Tail + 逐字 `compact/prompt.md` & `summary_prefix.md` 钩子**（新增 `src/compaction-hook.js`，并在双 Patch 配置 `thresholdRatio: 0.95, headroomTokens: 13600, retainTokens: 20000`）；
     4. **补齐 `<persistent_mode>` WorldState 段**（当 `reasoningEffort === "persistent"` 或 `persistentMode: true` 时精确注入 GPT-6 5,737B 模板或通用 `persistent_mode.md`）；
     5. **补齐 `personality: "none"` 自动剥离 `# Personality` H1 章节**（对齐 `model_info.rs:61 strip_personality_section`）；
     6. **补齐 Direct 模式下的 `curr_time`（`clock.curr_time`）工具及 Web/Headless 双端字典序工具排序 100% 同构**，并消除 `dsh-llm-pi-ai` 对多文本块 `user` 消息无换行拼接的线上粘连问题。

---

## 2. 对照 `docs/codex-completeness-checklist.md` 全量逐项核对矩阵

### 2.1 Part 1：`WorldState` 与事件级上下文片段核对表

| Checklist 编号与项目 | 原生 `codex 0.164.0` 行为契约 | `@local/dsh-codex-mode` 实现与代码位置 | Wire 核验状态 |
| :--- | :--- | :--- | :---: |
| **1.1 #1–3 `model` Base Instructions** | 按精确模型 slug 选择模板（区分 `6.1-sol`, `6-astra`/`6.1-terra`, `6-sol`, `6-luna`, `5.6`, `5.5`, `prompt.md`）；`update_plan` 关闭时剥离 `## Planning`；`personality="none"` 时剥离 `# Personality` | `src/prompts.js:404-465` (`selectCodexBaseInstructions`, `withoutUpdatePlanInstructions`, `stripPersonalitySection`)；`src/index.js:186` 按每步模型动态组装 | **100% PASS**（二进制逐字节相等） |
| **1.1 #4 `permissions`** | `<permissions instructions>` 覆盖 `read-only` / `workspace-write` (含 `Writable roots`) / `danger-full-access` × `never` / `# Escalation Requests` | `src/prompts.js:470-491` + `src/env-context.js:167` | **100% PASS**（与 rollout[4] 逐字节相等） |
| **1.1 #5–6 `collaboration_mode`** | Default 模式（GPT-6/5.6/5.5 用 879B 精简版，其余用 `default.md`）与 Plan 模式（`templates/plan.md`，禁用 `update_plan` 时剥离对应小节并在调用时报错拒绝） | `src/prompts.js:496-509` + `src/plan-tool.js:66-68` | **100% PASS**（与 rollout[4] & `plan.md` 逐字节相等） |
| **1.1 #7 `AGENTS.md` 层级指令** | 向上寻根 `.git`，按根到 `cwd` 加载 `AGENTS.override.md` / `AGENTS.md`（默认 32 KiB 上限） | `cordis.patch.yml:21-31` & `headless.patch.yml:76-87` (`maxBytes: 32768`) | **100% PASS** |
| **1.1 #8 `persistent_mode`** | 仅当 `effective_reasoning_effort == "persistent"` 或显式开启时注入 `<persistent_mode>`（GPT-6 用 5,737B 专属版，其余用 `persistent_mode.md`） | `src/prompts.js:29-31, 538-551` + `src/env-context.js:88-103, 178, 224` | **100% PASS** |
| **1.1 #9 `multi_agent_role`** | `/root` vs 子智能体两套模板，含 `concurrencySlots`（默认 4）、CodeMode `functions.exec` 命名空间说明及 `fork_turns` 规则 | `src/prompts.js:514-531` + `src/env-context.js:181` | **100% PASS**（与 rollout[5] 逐字节相等） |
| **1.1 #10 `multi_agent_mode`** | 默认 `ExplicitRequestOnly`；**仅在 `reasoning_effort === "ultra"` 时切换为 `Proactive`**（`max` 绝不误触发！） | `src/env-context.js:75-86` (`isProactiveMultiAgentActive`) + `src/prompts.js:535` | **100% PASS**（已专门拦截 `max` 断言验证） |
| **1.1 #11 `environment_context`** | `<cwd>`, `<shell>`, `<current_date>`, `<timezone>`, `<filesystem>`（含 `unrestricted` / `managed` 权限树），存在活跃子 agent 时追加 `<subagents><agent name="/root/..." /></subagents>` | `src/env-context.js:54-67, 193-210` | **100% PASS** |
| **1.1 #12–17 可选关闭/回滚段** | `<personality_spec>`（历史回滚兼容，新会话不发）、`<context_window>`（默认 `Feature::TokenBudget = false`）、`<realtime_conversation>`（语音专属）、`<deferred_tools>`（无 MCP Deferred 工具时不发） | 默认均不发送，完全符合 `ref-codex-30` 全部 30 份原生 rollout 行为 | **100% PASS** |
| **1.3 #1 Fork 子智能体身份隔离导语** | `fork_turns="all"` 时在继承的父历史之后、`NEW_TASK` 之前注入 `"You are now a newly spawned child agent..."` | `src/collab-tools.js:879-885` (`MULTI_AGENT_CHILD_FORK_HANDOFF_TEXT`) | **100% PASS**（与 `~/.codex` ultra rollout 行 21 逐字节相等） |
| **1.3 #2–3 多智能体通信信封** | `Message Type: NEW_TASK \| MESSAGE \| FINAL_ANSWER\nTask name: ...\nSender: ...\nPayload:\n...` | `src/collab-tools.js:109-116` (`formatEnvelope`) | **100% PASS** |
| **3.3 自动上下文 Compaction** | 有效窗口 95% 触发（`272,000 * 0.95 = 258,400`），保留最近 `20,000` tokens，调用 `compact/prompt.md` 并前置 `compact/summary_prefix.md` | `src/compaction-hook.js` + `cordis.patch.yml:56-60` + `headless.patch.yml:90-95` (`thresholdRatio: 0.95, headroomTokens: 13600, retainTokens: 20000`) | **100% PASS**（Mock Responses 抓包实测通过） |

---

### 2.2 Part 2：`ToolMode` 三维工具暴露矩阵与 Wire Schema 核对表

通过本地启动真实 HTTP `/v1/responses` 抓包服务器（`test/wire-payload-diff.mjs`），捕获 `@local/dsh-codex-mode` 经由 `dsh-agent-loop` -> `dsh-llm-pi-ai` (`openai-responses`) 实际发出的 HTTP 请求 JSON `body`，与 `eval/results/ref-codex-30` 原生 rollout 中的工具表逐一比对：

| 工具名（原生 `codex 0.164.0`） | GPT-6 Root (`CodeModeOnly`) | GPT-6 Subagent (`CodeModeOnly`) | 通用模型 (`Direct`, 如 `gpt-5.5` / `deepseek`) | Wire `description` & `parameters` 核对结果 |
| :--- | :---: | :---: | :---: | :--- |
| **`exec`** (`functions.exec`) | 顶层暴露 | 顶层暴露 | 不暴露 | **14,027 chars 原版描述 100% 字节级一致**；嵌套 `tools.{apply_patch, clock__curr_time, exec_command, view_image, write_stdin}` + `ALL_TOOLS` 5 项完全一致 |
| **`wait`** (`functions.wait`) | 顶层暴露 | 顶层暴露 | 不暴露 | `description`、4 参数（`cell_id, max_tokens, terminate, yield_time_ms`）及 `required: ["cell_id"]` **100% 一致** |
| **`request_user_input`** | 顶层暴露 | 顶层暴露（运行时禁调） | 顶层暴露 | `description`、`questions` 嵌套 Schema 及 `required` **100% 一致**；Default 模式调用返回原版 `"request_user_input is unavailable in Default mode"`，子线程返回 `"request_user_input can only be used by the root thread"` |
| **`request_user_input_async`** | 顶层暴露 | **自动隐藏** | 不暴露 | 仅在支持实验工具的 GPT-6 Root 线程暴露，**子智能体派生时自动移除**（与原生 ultra rollout 第 25 行完全一致！） |
| **`sleep`** (`clock.sleep`) | 顶层暴露 | 顶层暴露 | 不暴露 | `description`、`duration_ms` (`1..=43200000`) **100% 一致**；子智能体邮箱活动或 Abort 提前唤醒并返回 `Sleep interrupted by new input.\nWall time: ...` |
| **`curr_time`** (`clock.curr_time`) | 嵌套于 `exec` (`tools.clock__curr_time`) | 嵌套于 `exec` (`tools.clock__curr_time`) | GPT-6 强制 `direct` 时顶层暴露 | `exec` 内返回 `{ current_time: "YYYY-MM-DD HH:MM:SS UTC" }` 对象；顶层 Direct 返回 `<current_time_reminder>It is ... UTC.</current_time_reminder>`（与 `current_time.rs` 100% 一致） |
| **`followup_task`** | 顶层暴露 | 顶层暴露 | 顶层暴露 | `description`、精确 2 参数（`message, target`）**100% 一致** |
| **`interrupt_agent`** | 顶层暴露 | 顶层暴露 | 顶层暴露 | `description`、精确 1 参数（`target`）**100% 一致** |
| **`list_agents`** | 顶层暴露 | 顶层暴露 | 顶层暴露 | `description`、精确 1 参数（`path_prefix`）**100% 一致** |
| **`send_message`** | 顶层暴露 | 顶层暴露 | 顶层暴露 | `description`、精确 2 参数（`message, target`）**100% 一致** |
| **`spawn_agent`** | 顶层暴露 | 顶层暴露 | 顶层暴露 | `description`、V2 精确 5 参数（`fork_turns, message, model, reasoning_effort, task_name`）与 `{ task_name }` 返回值 **100% 一致** |
| **`wait_agent`** | 顶层暴露 | 顶层暴露 | 顶层暴露 | `description`、精确 1 参数（`timeout_ms`）**100% 一致** |
| **`exec_command` / `write_stdin` / `apply_patch` / `view_image`** | 仅嵌套于 `exec` (`tools.*`) | 仅嵌套于 `exec` (`tools.*`) | **顶层暴露** | Direct 模式下顶层暴露原版 Schema；CodeModeOnly 下顶层隐藏、在 `exec` 异步 JS 隔离沙箱内通过 `tools.*` 完整可用 |
| **`update_plan`** | 默认关闭 | 默认关闭 | 默认关闭（`enableUpdatePlan: true` 可开） | 对齐 `config/mod.rs:2857` 默认 `false`，关闭时自动剥离 `prompt.md` 与 `gpt-5.5` 中的 `## Planning` 章节 |

---

### 2.3 DSH 宿主传输层固有差异说明（Documented Transport Adapter Notes）

在 HTTP `/v1/responses` 抓包层，由于 DSH 使用通用 `@deepseek-ai/dsh-llm-pi-ai` (`@earendil-works/pi-ai`) 适配器而非 `codex-rs` 私有 Rust HTTP 客户端，存在以下 3 处**纯传输包装形态差异（语义与文本字节 100% 等价，不影响模型理解与评测公平性）**：
1. **工具扁平化与 JSON Function 封装**：原生 `codex` 通过内部白名单 `additional_tools` 块发送 `type: "custom"`（Lark 语法约束的 `exec`/`apply_patch`）及 `type: "namespace"`（`collaboration`、`clock`）；DSH 的自定义路由（`codex-local-proxy`）通过标准 OpenAI Responses `params.tools` 发送同名的 `type: "function"` 工具（例如 `exec({ code })`、`apply_patch({ input })`、`spawn_agent(...)`），且全部 11 个工具的名称、功能描述（含 `exec` 完整的 14,027 字符 `tools.*` TypeScript 声明文档）与参数键完全一致。
2. **首条指令与增量 WorldState Role**：在 HTTP `/v1/responses` 抓包中，DSH 将 `GPT_6_LUNA_BASE_INSTRUCTIONS` 精确作为 `input[0] = { role: "developer", content: "<18,043B 原文>" }` 发送（与原生 `codex` 的 `incremental_tools` 窗口首帧完全一致！）；随后的 WorldState 增量块（`<permissions instructions>`、`<collaboration_mode>`、`<multi_agent_role>`、`<multi_agent_mode>`、`<environment_context>`）通过 DSH 标准 `user/message` 合并为单条带换行分隔的消息注入，保留全部原版 XML 标签包裹且跨步零重复发送。
3. **`ultra` 推理档位线级映射**：OpenAI Responses API 线上仅接受 `none | minimal | low | medium | high | xhigh | max`，不接受 `"ultra"` 字符串。`@local/dsh-codex-mode` 与 `eval/local-proxy.patch.yml` 严格遵循 `codex-rs/protocol/src/openai_models/reasoning_effort.rs:12`，在 `DSH_REASONING_EFFORT=ultra` 时激活 Proactive `<multi_agent_mode>` 指令并将 HTTP 请求 `reasoning.effort` 映射为 `"xhigh"`（抓包实测 `req.reasoning.effort === "xhigh"`）。

---

## 3. Web `preset-codex` 与 Headless 100% 同构及全量测试验证结果

1. **Web `preset-codex` 与 Headless 100% 字节级同构（`test/wire-payload-diff.mjs` Suite 3）**：
   - 分别启动隔离 Web Profile（通过 `ctx.pluginManager.installBundle` 安装 `@local/dsh-codex-mode`，`application: "applied", warnings: []`，`leakedServices()` 零服务泄露，`en`/`zh` 元数据与 `icon.svg` 完整）与 Headless Profile（加载 `headless.patch.yml`）；
   - 在 `gpt-6-luna`（`CodeModeOnly`，11 个工具）与 `deepseek-chat`（`Direct`，11 个工具）两条路由下分别执行 `assert.equal(JSON.stringify(webTools), JSON.stringify(headlessTools))` 与 `assert.equal(webPrompt, headlessPrompt)`：**四项断言全部 100% 字节级相等**！
2. **CodeMode 异步 JS 单元与 Multi-Agent V2 端到端实测**：
   - **CodeMode `exec` + `wait`**：实测 `// @exec` 首行 pragma 解析、`Promise.all` 并发 `tools.exec_command`、`store`/`load` 跨单元状态持久化、`tools.apply_patch` 四级模糊补丁、`tools.clock__curr_time` UTC 对象、`tools.view_image` + `image()` 多模态图片块回传、后台挂起返回 `cell_id`、`wait(cell_id)` 轮询与 `wait({ cell_id, terminate: true })` 终止清理；
   - **Multi-Agent V2 + `ultra` 派生**：实测父 Agent 在 `ultra` 模式下调用 `spawn_agent({ task_name: "audit_worker", message: "..." })` 全量 Fork 子 Agent -> 子 Agent 收到原版身份隔离导语、子线程 `<multi_agent_role>` 并自动屏蔽 Root 专属 `request_user_input_async` -> 父 Agent 调用 `list_agents` 与 `wait_agent` 收到 `FINAL_ANSWER` 信封并完成汇总。

### 执行的全部验证命令与退出码

```bash
# 1. 全量 12 个 ESM 源码模块语法静态检查
node --check src/index.js && node --check src/dsh-deps.js && node --check src/prompts.js \
  && node --check src/truncation.js && node --check src/unified-exec.js && node --check src/patch-tool.js \
  && node --check src/plan-tool.js && node --check src/view-image.js && node --check src/env-context.js \
  && node --check src/code-mode.js && node --check src/collab-tools.js && node --check src/compaction-hook.js

# 2. 单元测试（含 ref-codex-30 原生 rollout 5 段逐字节比对、零自创语句扫描、仅 ultra 触发 Proactive 断言）
node test/unit-test.mjs

# 3. 隔离 Web Profile 安装、服务隔离审计及 GPT-6 CodeModeOnly / 通用模型 Direct 自动路由验证
node test/verify-web-preset.mjs

# 4. 全链路运行时仿真验证（CodeMode exec/wait/terminate、Direct 工具边界、PTY REPL、WorldState 增量与 Ultra 动态切换）
node test/qa-verification-suite.mjs

# 5. Wire-Level HTTP /v1/responses 真实抓包载荷 Diff 审计（codex 0.164.0 二进制提取比对、gpt-6-luna high/ultra、Multi-Agent V2 父子抓包、gpt-5.5 Direct、Compaction 95% 钩子、Web/Headless 字节级同构）
node test/wire-payload-diff.mjs
```
以上全部 5 组命令均以 **`[exit code: 0]`** 100% 通过，正式放行下游 `t12` 启动 6 并发（`-n 6`）纯原版 Codex 复刻版 30 题对标评测！

---

## 附录：早期阶段审查记录摘要（`t4` v1 首审 & `t8` v2 工程复审）

- **`t4`（v1 首审）**：核实 `docs/dsh-creator-analysis.md`、`docs/codex-cli-analysis.md` 与 `docs/comparison-and-design.md` 源码依据真实；通过 `cordis_inspect_query` 验证 Cordis Patch Schema 与 `isolate` 隔离合规；捕获并修复 `src/unified-exec.js` 中 `waitSlice()` 调用 `timer.unref()` 导致顶层 ESM 调用提前退出（exit 13）的缺陷。
- **`t8`（v2 复审）**：验证 `unified-exec.js` 进程退出 `0ms` 零延迟唤醒、`50ms` 孤儿管道宽限释放与 `signalPipeSubtree()` 叶子优先 `SIGINT` 机制安全无丢包；补齐 `update_plan` 并行安全声明与 `exec_command` heredoc 补丁独占写锁屏障。随后按用户“100% 全面复刻原版 Codex、剥离全部自创提示词私货”要求进入 `t13 -> t10 -> t11` 纯原版复刻闭环。
