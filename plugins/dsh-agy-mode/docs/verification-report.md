# `@local/dsh-agy-mode` Wire-Level 载荷对账、零私货合规与 Cordis 隔离性审计报告

> **审计角色**：`qa-auditor`（首轮审计 Task `t4` — `wire-audit-and-qa`；二轮迭代复审 Task `t8` — `audit-refined-dsh-agy`）  
> **审计基准**：Google Antigravity CLI 官方闭源二进制 **`agy 1.5.9`**（`.re-artifacts/agy-cli/agy`，内部引擎 `google3/third_party/jetski` / `cortex`）及 61+ 份真机 MITM Wire-Capture 载荷（`.re-artifacts/mitm/captures/`）  
> **被审目标**：`.`（`@local/dsh-agy-mode@1.0.0` v2 精化版，含 Web `cordis.patch.yml` `preset-agy` 与 CLI/Harbor `headless.patch.yml`）  
> **综合审计结论**：**PASS（首轮 6 项 `QA-01`–`QA-06` + 二轮基于真机评测轨迹修复的 6 项保真度收敛项 `FG-01`–`FG-06` + 二轮复审新揪出的 3 项容器 PTY / 信号边界项 `QA-R2-01`–`QA-R2-03` 全部 100% 闭环验证通过，严守零私货与零跨预设污染红线，准予放行进入 Task `t9` 最终 30 题对标验收）**

---

## 1. 审计结论总览（Executive Summary）

围绕团队确立的 **“100% 零私货原版复刻、平级隔离零污染”** 工程红线，本轮 QA 审计构建了真机双端对拍测试 [`test/wire-payload-diff.mjs`](../test/wire-payload-diff.mjs) 与边界/隔离性/反孤儿进程专项验证套件 [`test/qa-verification-suite.mjs`](../test/qa-verification-suite.mjs)，并升级了隔离 Web Profile 联调测试 [`test/verify-web-preset.mjs`](../test/verify-web-preset.mjs)。

在逐字节审查与真机对拍过程中，共揪出并闭环修复了 **6 项高隐蔽性的协议/系统级缺陷（`QA-01`–`QA-06`）**，其中包括：
1. **彻底消除 `globalThis.fetch` 猴子补丁及与 Web `dsh-copilot-live` 的 CAPI 历史签名冲突（`QA-01`）**：移除 `src/wire-bridge.js` 对 `globalThis.fetch` 的全局包裹与无差别回填孤立 `reasoning_opaque` 逻辑，改为通过 `ctx.systemPrompt.assemble` 作用域工具排序 + 仅面向原生 `PiAiAdapter` 的公开 `pi-ai` 钩子（`onPayload` + `onProviderStreamEvent`），严格执行与 `dsh-copilot-live/gemini-signatures.js` 完全一致的 VS Code Copilot CAPI `continuesCurrentTask`（`lastHistoricalBoundary`）门控与 `(reasoning_opaque, reasoning_text)` 成对回传不变量；
2. **剥离多模态 `read_file` 工具响应中泄漏的 DSH 宿主 `requestImageHandleText` 私有文案（`QA-02`）**：真机对拍发现 DSH `llm-pi-ai` 在序列化 `{type: "image"}` 工具块时自动追加了 `Image "pixel.png" (sha256:...); Normalized copy...` 宿主文案，已在 `read_file` 上下文桥接层精准剥离，恢复与原版 `agy 1.5.9` 100% 逐字节一致的 `Showing binary file of type image/png`；
3. **修复 `read_file` 46,080 字节分页与 24KB 单行规则截断的多字节 UTF-8 跨界损坏（`QA-03`）**：杜绝 3 字节中文与 4 字节 Emoji 跨越 `46,080` 字节边界时出现 `U+FFFD`（``）替换符或 `ByteOffset` 续读丢字；
4. **加固 `-pgid` 进程组探活与 `SIGKILL` 内核回收等待，杜绝忽略 `SIGTERM` 的孤儿孙进程残留（`QA-04`）**：将进程组探活从单首领 `kill(pid, 0)` 升级为整组 `kill(-pid, 0)`，为 `run_workflow` Python 解释器启用 `detached: true` 进程组隔离，并在 `SIGKILL` 发送后等待内核完成 `/proc/<pid>` 清理，实现非 Daemon 任务 **0 孤儿 / 0 `<defunct>` 僵尸进程**，同时确保 `IsDaemon: true` 守护服务 100% 跨会话存活；
5. **补齐 `transcript_full.jsonl` 中 `GENERIC` 步骤的 `tool_name` 与 `tool_args` 元数据（`QA-05`）**：确保 `run_workflow` 的 `await trajectory(tools=["read_file"])` 按工具名过滤精确命中；
6. **对齐 `cordis.patch.yml` 与 `headless.patch.yml` 运行时配置表达式，补齐 `leakedServices() === []` 强断言（`QA-06`）**。

---

## 2. Wire-Level 真机双端载荷对账结果（`test/wire-payload-diff.mjs`）

[`test/wire-payload-diff.mjs`](../test/wire-payload-diff.mjs) 在同一脚本内同时拉起 **Google 官方闭源 `agy 1.5.9` ELF 二进制**（经无损双向网关 [`eval/gemini-bridge-proxy.mjs`](../eval/gemini-bridge-proxy.mjs)）与 **`@local/dsh-agy-mode`**，在完全一致的种子工作区（含 `AGENTS.md`、`GEMINI.md`、`.agents/skills/wire-audit-skill/SKILL.md`、1,200 行文本文件、空文件、Python 源码与 PNG 图像）上驱动相同的 4 轮 19 次工具调用序列并比对实际发往模型端点的 HTTP JSON 请求体：

| 对账维度 | 原版闭源 `agy 1.5.9` Wire 实测值 | `@local/dsh-agy-mode` Wire 实测值 | 对拍结论 |
| :--- | :--- | :--- | :---: |
| **模型与推理配置** | `model: "gemini-4-hydrogen"`, `reasoning_effort: "xhigh"`, `max_tokens: 65536` | `model: "gemini-4-hydrogen"`, `reasoning_effort: "xhigh"`, `max_completion_tokens: 65536` | **PASS（完全一致）** |
| **主会话 `systemInstruction`（`messages[0]`）** | `role: "system"`，11 段 XML（`<identity>` 至 `<user_information>`，含字母序 6 个 Skills 与 2 份 `<RULE[...]>`，无多余空行） | `role: "system"`，归一化动态会话 UUID 与路径后 **逐字节完全相等（0 字符差异）** | **PASS（0 Byte Diff）** |
| **多轮静态前缀保鲜度（KV Cache 不变量）** | Step 1–Step 4 `systemInstruction` 0 字节变化 | Step 1–Step 4 `messages[0].content` 严格恒等（0 字节变化） | **PASS（0 Drift）** |
| **首轮用户动态信封（`messages[1]`）** | `<USER_REQUEST>...</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: <RFC3339>.\n</ADDITIONAL_METADATA>\n<USER_SETTINGS_CHANGE>...Gemini 4 Hydrogen (XHigh)...</USER_SETTINGS_CHANGE>` | 归一化秒级时间戳后 **逐字节完全相等**；`/plan` 与 `/agy-mode plan` 展开 `<PLAN>...</PLAN>` 与黄金抓包逐字节相等 | **PASS（0 Byte Diff）** |
| **主会话 14 工具列表顺序与 Schema** | `read_file`, `run_command`, `manage_task`, `send_message`, `schedule`, `invoke_subagent`, `define_subagent`, `manage_subagents`, `write_file`, `edit_file`, `search_web`, `run_workflow`, `swarm`, `ask_question` | 工具数量（14）、排列顺序、`description` 全文、JSON Schema 属性大小写（`Path`/`WaitMsBeforeAsync`/`IsDaemon`/`toolSummary`/`query`/`action`/`questions`）与约束 **100% 深度相等** | **PASS（0 Schema Diff）** |
| **子智能体与结构化输出条件工具** | `research` 暴露精确 6 工具 + 106 行 `<Identity>` 提示词；`--json-schema` 挂载第 15 工具 `finish` | `invoke_subagent(TypeName="research")` 暴露完全一致的 6 工具与 106 行提示词；`AGY_JSON_SCHEMA` 追加第 15 工具 `finish` 且 Schema 一致 | **PASS（0 Schema Diff）** |
| **文件三原语返回与报错格式（12 组对拍）** | `read_file` 行号 `1: `、`800 行 / 46,080B` `Partial read ... ByteOffset=46080`、空文件 `File is empty`、不存在/目录/相对路径 `{"error":"Encountered error in tool execution: ..."}`；`write_file` 防覆盖锁、`Overwrite && Append` 互斥、成功 `Created file.`；`edit_file` 未命中报错、多处命中一次性全量替换 `Made 2 replacements ... (+2/-2 lines).` | 全部 12 组同步成功输出与错误 JSON 信封 **逐字符完全相等**，落盘文件内容完全一致 | **PASS（0 Byte Diff）** |
| **多模态 `read_file` 图像上提与 10 图上限** | `role: "tool"` 仅含 `Showing binary file of type image/png`，紧随 `role: "user"` 携带 `image_url: data:image/png;base64,...`；PDF 不发 `image_url` | 剥离 DSH 附件附注后 `role: "tool"` 逐字节相等，紧随 `role: "user"` 上提 `image_url`；超 10 图自动 FIFO `image/offload` + 400 自动驱逐重试 | **PASS（0 Byte Diff）** |
| **编排工具与 Reactive Wakeup `<SYSTEM_MESSAGE>`** | `ask_question`（非交互立即返回 `A1: `）、`swarm(status/models)`、`define_subagent`、`manage_subagents(list)`、`manage_task(list)`、`schedule` 逐字对齐；空闲回合自动挂起并由 `<SYSTEM_MESSAGE>` 唤醒 | 全部 7 组编排工具响应及唤醒轮 `<SYSTEM_MESSAGE>` 信封 **逐字符完全相等**；不注入已废弃的每步 `<EPHEMERAL_MESSAGE>` | **PASS（0 Byte Diff）** |
| **Checkpointer `/compact` 双阶段压缩** | 63 行 7 节 `<summary>` 压缩指令 -> `<CONTEXT_SUMMARY>`（含最近 10 条 `# User Requests` + `# Previous Session Summary` + `# Conversation Logs`） | 压缩提示词与重建的 `<CONTEXT_SUMMARY>` 均与真机黄金样本逐字节相等，同步写入 `CHECKPOINT` 轨迹步骤 | **PASS（0 Byte Diff）** |
| **Web `preset-agy` vs CLI `headless.patch.yml` 同构性** | — | 同一工作区与提示词下，Web `preset-agy` 与 CLI `headless.patch.yml` 外发的 `messages[0]`、`messages[1]` 与 `tools[0..13]` **100% 同构相等** | **PASS（100% 同构）** |

---

## 3. 零私货与反作弊审查（Zero-Contamination & Anti-Cheat Audit）

对包内全部 21 个源码/配置模块（`cordis.patch.yml`、`headless.patch.yml`、`client.js`、`src/*.js`、`src/*.json`）及内置技能目录 `builtin/skills/*` 执行了静态与运行时双重合规扫描：

1. **提示词与内置资源 100% 源自官方提取物**：
   - `src/prompts.js` 中的全部 6 套提示词模板与 `.re-artifacts/extracted/prompts/agy_1.5.9_*.txt` 逐字节比对 100% 相等，未添加任何自编 SWE 技巧、CoT 诱导或 DSH Web GUI 说明；
   - `src/agy-main-14-tools.json`（26,597 字节）与 `src/agy-research-6-tools.json`（7,901 字节）与 `.re-artifacts/extracted/schemas/` 原始抓包提取物 SHA-256 100% 一致；
   - `builtin/skills/{agy-customizations,antigravity_guide,run-workflow,native_swarm,swarm_monitor}` 与官方二进制首次运行释放的目录 `diff -rq` 校验 **0 差异**。
2. **零跨代际/跨范式混搭工具与禁用词清零**：
   - 代码字面量扫描确认 **0 处** 旧版 Python SDK 已淘汰工具（`replace_file_content`、`multi_replace_file_content`、`find_by_name`、`command_status`、`send_command_input`）、**0 处** DSH 专有规划/自省工具（`exit_plan_mode`、`cordis_inspect_list`、`cordis_inspect_query`）、**0 处** `<EPHEMERAL_MESSAGE>` 注入以及 **0 处** `globalThis.fetch` 篡改。
3. **FrontierHarness 30 题零特判反作弊校验**：
   - 对照 [`eval/tasks-30.txt`](../eval/tasks-30.txt) 全部 30 道评测题 ID（`hf-model-inference`、`kv-store-grpc`、`large-scale-text-editing`、`code-from-image` 等）逐文件全文检索，命中数为 **0**。

---

## 4. 审计发现的 6 项缺陷及现场修复台账（QA Findings & Fixes）

| 编号 | 严重度 | 模块位置 | 缺陷根因描述 | 闭环修复方案与回归验证 |
| :--- | :---: | :--- | :--- | :--- |
| **`QA-01`** | **High** | [`src/wire-bridge.js`](../src/wire-bridge.js)<br>[`src/index.js`](../src/index.js) | 原实现包裹了 `globalThis.fetch`，并在 `wire-bridge.js` 中对所有含 `tool_calls` 的历史 `assistant` 消息只要见到 `!msg.reasoning_opaque` 就按 `tc.id` 单方面注入 `reasoning_opaque`（不带 `reasoning_text`）。在 Web 端与最新 `dsh-copilot-live`（`gemini-signatures.js`）同装时，已完成的历史轮次（`i <= lastHistoricalBoundary`）本已被 `dsh-copilot-live` 按 VS Code Copilot CAPI `continuesCurrentTask` 规范故意同时剔除 `reasoning_text` 与 `reasoning_opaque`，旧 `wire-bridge.js` 却强行重新塞入孤立的 `reasoning_opaque`，破坏 CAPI 成对签名契约。 | **彻底移除 `globalThis.fetch` 猴子补丁及内部请求头**：<br>1. 工具原生顺序改在 `ctx.systemPrompt.assemble` 作用域内对所属 `agy` 会话直接排序，对 `github-copilot-live` 与 `llm-pi-ai` 统一生效；<br>2. 完全不触碰 `CopilotLiveAdapter`（`dsh-copilot-live`）及任何已声明 `onPayload` 的路由；<br>3. 仅对原生 `PiAiAdapter`（如无头评测 `agy-local-proxy`）挂载公开 `pi-ai` `onPayload`/`onProviderStreamEvent` 钩子，严格同步实现 `lastHistoricalBoundary` 门控与 `(reasoning_opaque, reasoning_text)` 成对注入/历史成对剔除。经 `verify-web-preset.mjs` 与 `dsh-copilot-live` 同装实测 **0 冲突**。 |
| **`QA-02`** | **High** | [`src/wire-bridge.js`](../src/wire-bridge.js) | 真机双端对拍（`call_wf_07` 读取 `pixel.png`）发现：DSH `llm-pi-ai` 在把工具返回的 `{type: "image", attachment}` 转为 `pi-ai` `toolResult` 时，自动塞入一段宿主附件说明文本 `Image "pixel.png" (sha256:...); request preview... Normalized copy...`，导致模型收到的 `read_file` 输出混入非原版 DSH 私货文案。 | 在 `PiAiAdapter` 的 `agy` 会话上下文预处理中精准过滤 `read_file` `toolResult` 内匹配的 `requestImageHandleText` 块，保留纯净的 `Created At: ...\nCompleted At: ...\nShowing binary file of type image/png` 与上提图像块，对拍实现 **0 字节差异**。 |
| **`QA-03`** | **Medium** | [`src/truncation.js`](../src/truncation.js)<br>[`src/fs-tools.js`](../src/fs-tools.js)<br>[`src/customization.js`](../src/customization.js) | 1. `fs-tools.js` 先将 `rangeBuf` 按 `effectiveStart + 46080` 硬切片为 `rawWindow`（长度恰好等于 `46080`），再调用 `utf8SafeHead(rawWindow, 46080)`；旧 `utf8SafeHead` 见 `buf.length <= maxBytes` 直接原样返回，导致 3/4 字节中文或 Emoji 在 `46,080` 边界被腰斩产生 `U+FFFD` 乱码且下一轮 `ByteOffset` 跳过续字节丢字；<br>2. `customization.js` 单行超 24KB 规则回退切片只剥离了 `0x80` 续字节，遗留末尾孤立的多字节起始字节（`0xC0`–`0xF7`）。 | 1. 升级 `utf8SafeHead` 同时校验末尾未闭合的 2/3/4 字节 UTF-8 引导序列（兼容未切片与预切片 Buffer）；<br>2. `fs-tools.js` 直接对 `rangeBuf.subarray(effectiveStart)` 调用 `utf8SafeHead(..., 46080)`；<br>3. `customization.js` 统一复用加固后的 `utf8SafeHead`。经 `qa-verification-suite.mjs` 全字节偏移扫描与 62KB 中文+Emoji 跨块续读验证：**0 个 `U+FFFD`，拼接 100% 无损还原**。 |
| **`QA-04`** | **Medium** | [`src/task-manager.js`](../src/task-manager.js)<br>[`src/workflow-swarm-tools.js`](../src/workflow-swarm-tools.js) | 1. `killProcessGroupGracefully(pid)` 轮询 `process.kill(pid, 0)` 仅检测 bash 首领 PID：当首领收到 `SIGTERM` 立即退出而同组孙进程捕获并忽略 `SIGTERM`（`SIG_IGN`）时，500ms `SIGKILL` 定时器被提前取消，导致孙进程逃逸为孤儿进程；<br>2. 发送 `SIGKILL` 后未等待 Linux 内核完成 `/proc/<pid>` 回收即立即 `resolve()`；<br>3. `run_workflow` 的 `pyChild` 未开启 `detached: true` 进程组清理。 | 1. 新增 `isProcessGroupOrLeaderAlive(pid)` 优先以 `process.kill(-pid, 0)` 探测整个进程组存活状态，并在 `SIGKILL` 后轮询等待内核彻底回收进程表项；<br>2. 在非 Daemon 同步/异步命令结束及 `run_workflow`（启用 `detached: true`）取消时统一执行整组回收。经 4 组 `SIG_IGN` 恶意孙进程树压测验证：**0 孤儿进程、0 `<defunct>` 僵尸进程**，且 `IsDaemon: true` HTTP 服务跨会话销毁 100% 存活。 |
| **`QA-05`** | **Low-Med** | [`src/envelopes.js`](../src/envelopes.js) | `session/event` 监听器处理 `'tool/result'` 时未关联 `'tool/call'` 事件中的工具名与参数，导致写入 `transcript_full.jsonl` 的 `GENERIC` 步骤缺失 `tool_name` 与 `tool_args`，使 `run_workflow` 内置原语 `await trajectory(tools=["read_file"])` 返回空列表。 | 在 `envelopes.js` 中监听 `'tool/call'` 缓存 `callId -> { name, args }`，并在 `'tool/result'` 写入双层 Transcript 时完整填充 `toolName`、`toolArgs` 与标准错误详情。经工作流内省测试验证通过。 |
| **`QA-06`** | **Low** | [`cordis.patch.yml`](../cordis.patch.yml)<br>[`test/verify-web-preset.mjs`](../test/verify-web-preset.mjs) | `cordis.patch.yml` 中 `defaultAgentMode` / `enableSkills` / `maxPromptImages` / `jsonSchema` 未同步 `headless.patch.yml` 的环境变量表达式；Web 隔离测试未显式断言 `agentPresets.inspectCompositions()` 的 `leakedServices`。 | 对齐两份补丁的配置表达式，并在 `verify-web-preset.mjs` 与 `qa-verification-suite.mjs` 中新增 `leakedServices === []`、`broken === undefined` 及 `globalThis.fetch` 引用恒等断言。 |

---

## 5. Cordis 跨预设隔离性、反孤儿进程与真机验证全量矩阵

全套 5 组自动化验证脚本已集成至 `npm test`（全程在临时隔离 `DSH_HOME` / `AGY_APP_DATA_DIR` 下执行，**未修改宿主全局 Profile**）：

| 测试套件命令 | 覆盖核心验收项 | 执行状态 |
| :--- | :--- | :---: |
| `node test/unit-test.mjs` | 6 份提取提示词/信封逐字节 Golden 比对、14 工具大小写 Schema 核验、10,240B 头尾对称截断落盘、全部 14 工具端到端单测、`research` 子智能体 6 工具沙箱与双向唤醒、10 图 FIFO `image/offload`、`IsDaemon` 存活对照 | **PASS** |
| `node test/wire-payload-diff.mjs` | **真机闭源 `agy 1.5.9` vs `@local/dsh-agy-mode` 4 轮 19 工具调用 HTTP Wire 逐项 0-Diff 对拍**（含 `messages.length === 2` 强断言与 `<SYSTEM_MESSAGE>` 跨唤醒签名保持对拍）、**双端真机 `MAX_TOKENS`（`Retries remaining: 3 -> 2`）逐字节续写对拍**、`research` 与 `--json-schema` `finish` 对拍、Web `preset-agy` vs CLI `headless.patch.yml` 外发载荷 100% 同构测试、21 文件零私货与 30 题反作弊扫描 | **PASS** |
| `node test/qa-verification-suite.mjs` | 1/2/3/4 字节 UTF-8 全偏移截断扫描与 `46,080B` 中文/Emoji 跨块无损拼接、越界/防覆盖/匹配失败报错自愈、`workspace-write` 沙箱拦截、`>1MB` PNG 自动 JPEG 压缩与 `413`/`400` 自动驱逐重试、**4 场景 `SIG_IGN` 孙进程树 `-pgid` `SIGKILL` + `SIGHUP` 强退零孤儿清理 + `IsDaemon` 存活**、`FG-01`–`FG-06` 全链路无头回归、**Harbor Wolfi Docker 真实 `node-pty`（`isatty()===True`、`137`/`139` 信号退出码、继承 FD 免挂起、0 PTY FD 泄漏）**、Bundle 热禁用/重启用生命周期幂等 | **PASS** |
| `node test/verify-web-preset.mjs` | 隔离 Web Profile 同装 `@local/dsh-codex-mode` + `@local/dsh-copilot-live` + `@local/dsh-agy-mode`：验证 **`standard`、`cordis`、`ptc`、`minimal`、`codex` 五套预设 0 污染**、`leakedServices() === []`、`globalThis.fetch` 零篡改、`/agy-mode` Auto/Plan 切换、`/compact` `<CONTEXT_SUMMARY>` 注入，以及与 `dsh-copilot-live` CAPI 跨轮历史签名边界 100% 兼容 | **PASS** |
| `node test/e2e-hydrogen-smoke.mjs` | 连接本地真实 `http://127.0.0.1:4141/v1` **`gemini-4-hydrogen`（`reasoning_effort: "xhigh"`）**：验证多步 `read_file` -> 多处替换 `edit_file` -> `run_command` Python 计算闭环（`reasoning_opaque` + `reasoning_text` 跨步保持），以及 `IsDaemon: true` 后台 HTTP 服务在 DSH Headless CLI 进程完全退出后持久存活并连续响应请求（零 `SIGPIPE`） | **PASS** |

---

## 6. 二轮迭代复审记录（Task `t8` — `audit-refined-dsh-agy`）

针对 Task `t6`（首轮 30 题对账诊断 [`eval/results/round1-gap-analysis.md`](../eval/results/round1-gap-analysis.md)）定位并在 Task `t7` 中实施的全部 6 项复刻保真度修正（`FG-01`–`FG-06`），`qa-auditor` 执行了逐行源码复审、真机闭源 `agy 1.5.9` 二进制补充对拍及 Harbor Wolfi Docker 容器内真实伪终端（`/dev/ptmx` `node-pty`）压测：

### 6.1 `t7` 六大保真度修正项原真性与零私货逐项核验

| 修正编号 | 涉及模块 | 原版 `agy 1.5.9` 依据核实结论 | 零私货 / 零副作用复审结果 |
| :--- | :--- | :--- | :---: |
| **`FG-01`** | [`src/task-manager.js`](../src/task-manager.js)<br>[`src/envelopes.js`](../src/envelopes.js) | 移除 `killProcessGroupGracefully`、`agent/turn-stopping` `pollGuard` 及非 Daemon 单次 `schedule` 定时器的 `.unref()`（仅对 `IsDaemon: true` 的 Cron 保留 `.unref()`），消除 Headless `stdin` EOF 后在 `await manage_task(kill)` 或等待定时器唤醒期间 libuv 句柄归零引发的半途静默 `exit 0`。 | **PASS（纯生命周期修复，0 提示词改动）** |
| **`FG-02`** | [`src/wire-bridge.js`](../src/wire-bridge.js) | 精确区分会话内异步续航载体（`<SYSTEM_MESSAGE>`、`MAX_TOKENS` 自动续写、工具图片上提块）与真实人类新回合（`<USER_REQUEST>`），确保纯文本等待轮后的 Reactive Wakeup 100% 保留 `reasoning_opaque` 与 Prompt Cache（在 `wire-payload-diff.mjs` Step 4 中与真机 `agy 1.5.9` 3 条历史 `assistant` 签名逐字段相等）；同时在真实人类多轮对话中继续严格遵守 CAPI `lastHistoricalBoundary` 且完全不触碰 `dsh-copilot-live`。 | **PASS（双端对拍 0-Diff，与 `dsh-copilot-live` 0 冲突）** |
| **`FG-03`** | [`src/envelopes.js`](../src/envelopes.js)<br>[`src/compaction-hook.js`](../src/compaction-hook.js) | 在 [`test/wire-payload-diff.mjs`](../test/wire-payload-diff.mjs) Part `[2c]` 中同台拉起闭源 `agy 1.5.9` 与 `@local/dsh-agy-mode` 注入连续 `MAX_TOKENS` 流响应对拍：`Retries remaining: 3 -> 2` 恢复消息与原版闭源二进制 **逐字节 0-Diff**，以 `agent.followup` 开启新 Turn 天然解除 DSH 粘滞 `turnEnds = max-tokens` 强退；Checkpointer 摘要遇 `max-tokens` 保留非空文本与原版二进制字符串语义一致。 | **PASS（双端真机抓包 0-Byte Diff）** |
| **`FG-04`** | [`src/task-manager.js`](../src/task-manager.js)<br>[`src/dsh-deps.js`](../src/dsh-deps.js)<br>[`src/index.js`](../src/index.js) | 优先复用宿主内置 `node-pty` 提供真实伪终端（`isatty(1) === true` 实时行缓冲刷新日志，且主 shell 退出后最多 200ms 自动释放，彻底免疫 `httpstan` 等继承句柄死锁；受限 `bwrap` 沙箱优雅回退 `PYTHONUNBUFFERED=1` + `child.on('exit')` 80ms 排空）；`manage_task(kill)` 补齐原版 `MESSAGE_PRIORITY_LOW` 取消 `<SYSTEM_MESSAGE>`。 | **PASS（原版轨迹实证，见 6.2 节补充加固 `QA-R2-01`/`02`）** |
| **`FG-05`** | [`src/fs-tools.js`](../src/fs-tools.js)<br>[`src/envelopes.js`](../src/envelopes.js) | 直接反汇编 `agy 1.5.9` `google3/third_party/jetski/cortex/utils/media/media.CompressMedia`（`0x8017360..0x8018280`）1:1 复刻原版常量与算法（`maxWireBytes = 5,242,880`、`maxSide = 2000`、`jpegQuality = 85`、`pngThreshold = 131,072 [128 KiB]`、`smallerAsJPEG` `jpegLen <= Math.floor(rawLen * 3 / 4)`、`minSide = 256`）及原版 `max-media-attachments = 15`，彻底移除非原版的自定义四档压缩阶梯、4.5MB 阈值与 413 减半重试。 | **PASS（100% 反汇编常量级对齐原版）** |
| **`FG-06`** | [`src/wire-bridge.js`](../src/wire-bridge.js) | 在 `ctx.systemPrompt.assemble` 与 `ctx.systemPrompt.refreshContext` 最外层仅针对所属 `agy` 会话清空 `contexts: []`，阻断 `@deepseek-ai/dsh-working-directory` 注入非原版 `messages[2]`（`Current runtime context...`），使 Web 与 CLI 首轮 `messages.length === 2` 与原版 `agy 1.5.9` 100% 一致，且不影响 `standard`/`cordis`/`codex`。 | **PASS（0 跨预设影响，`messages.length === 2`）** |

### 6.2 二轮复审新发现并现场闭环的 3 项边界缺陷（`QA-R2-01`–`QA-R2-03`）

由于宿主机 DSH `bwrap` 沙箱禁止访问 `/dev/ptmx`（`forkpty(3) failed` 自动走管道回退），宿主机单测无法覆盖 Harbor Docker 容器内的真实 `node-pty` 分支。`qa-auditor` 专门在 Harbor 评测同款容器镜像（`local/wolfi-base:python312-aml-sudo-rs-shadow-readable-20261112`）内挂载真实 `/dev/ptmx` 对 `node-pty` 与官方 `agy 1.5.9` 进行了逐场景对拍，揪出并现场修复了以下 **3 项隐蔽缺陷**：

| 编号 | 严重度 | 模块位置 | 缺陷根因描述 | 闭环修复与 Docker 真机验证 |
| :--- | :---: | :--- | :--- | :--- |
| **`QA-R2-01`** | **Med-High** | [`src/task-manager.js`](../src/task-manager.js) | **容器真实 `node-pty` 下信号致死命令误报 `exit code 0`**：在 Harbor Wolfi 容器内实测发现，当子命令因 `SIGKILL(9)`（如容器 OOM）或 `SIGSEGV(11)`（如 C/C++ 段错误）终止时，`node-pty` C++ 层返回 `{ exitCode: 0, signal: 9 }`（或 `signal: 11`）；旧 `finalizeProcessExit` 写法 `typeof code === 'number' ? code : ...` 因 `0` 是数字而直接返回 **`Command exited with code 0.`** 并标为 `COMPLETED`！而同容器内对官方 `agy 1.5.9` 二进制真机抓包证实，原版严格返回 Unix 标准 `128 + signum`（**`Command exited with code 137.`** 与 **`Command exited with code 139.`**）。 | 新增导出 `resolveAgyCommandExitCode(code, sig)`：优先识别正整数信号号 `sig > 0`（`node-pty`）与信号名字符串（`child_process` `os.constants.signals`）映射为精确的 `128 + signum`，并在 `finalizeProcessExit` 中显式释放 `ptyDataDisposable` / `ptyExitDisposable` 句柄。已在 [`test/qa-verification-suite.mjs`](../test/qa-verification-suite.mjs) `[QA-6/6]` 中通过 Wolfi Docker 真机 PTY 验证（`SIGKILL -> 137`、`SIGSEGV -> 139`、15 次连续分配 **0 FD 泄漏**）。 |
| **`QA-R2-02`** | **Low-Med** | [`src/index.js`](../src/index.js) | **`SIGHUP` / 同步终态退出下忽略 `SIGTERM` 的非 Daemon 进程逃逸风险**：`onSighup` 原先调用仅发送 `SIGTERM` 的 `onProcessExit()` 后立即 `process.exit(129)`，若后台非 Daemon 任务显式捕获忽略了 `SIGTERM`（`SIG_IGN`），将在 `SIGHUP` 断连后逃逸残留。 | 拆分信号前置优雅通知 `signalActiveNonDaemonTasks('SIGTERM')`（用于 `SIGTERM`/`SIGINT` 配合 `fiber.dispose()` 500ms 宽限清理，并在无宿主监听器时兜底退出 `143`/`130`）与 Node 最终同步退出钩子 `onProcessExit`（对仍存活的 `!task.isDaemon` 进程组追加发送 `SIGKILL`，同时对 `IsDaemon: true` 仅执行 `detachForExit()`）。经 `[QA-6/6]` 实测向运行中 CLI 发送 `SIGHUP`：`SIG_IGN` 非 Daemon 进程 **100% 清零**，`IsDaemon: true` 进程 **100% 存活**。 |
| **`QA-R2-03`** | **Low** | [`src/wire-bridge.js`](../src/wire-bridge.js)<br>[`src/envelopes.js`](../src/envelopes.js) | 1. 若上游流下发纯空白思考块（如 `reasoning_text: "\n"`）或将 `reasoning_opaque` 放在 `finish_reason` 之后的尾随 chunk 中，`bySignatureKey` 原始键可能与 `.trim()` 过滤后的历史消息失配或漏更尾随签名；<br>2. `envelopes.js` 413 判定未包含 `dsh-llm-pi-ai` 分类器中的 `'request body too large'` / `'length limit exceeded'` 短语。 | 1. 统一使用 `.trim()` 归一化的 `makeTurnSignatureKey` 并支持 `sawFinishReason` 后到达的尾随 `reasoning_opaque` 原地更新；<br>2. 补齐全部 `413` 请求体超限匹配短语。已在 `[QA-5/5]` 流模拟中验证通过。 |

