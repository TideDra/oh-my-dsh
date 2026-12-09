# DSH Creator vs OpenAI Codex CLI vs Google Antigravity (`agy`)：三大 Harness 范式深度对比与 `@local/dsh-agy-mode` 1:1 原版复刻设计

> **撰写角色**：`harness-engineer`（Task `t3` — `implement-dsh-agy-mode`）  
> **权威规格依据**：
> - [`docs/agy-reverse-analysis.md`](./agy-reverse-analysis.md)：Google Antigravity CLI (`agy 1.5.9`, 内部引擎 `jetski/cortex`) 静态解包与 61 份真机 MITM Wire-Capture 逐字节规格书
> - [`docs/benchmark-and-dsh-mapping.md`](./benchmark-and-dsh-mapping.md)：FrontierHarness v1.1（26,040 Trials）全量诊断与本地 `gemini-4-hydrogen` 双向无损评测桥接架构
> - **最高工程红线**：**100% 忠实复刻原版 Google Antigravity (`agy 1.5.9`) 的全部提示词、工具契约、返回值格式与内部状态机，严禁掺入任何自创提示词私货、跨范式混搭工具或针对评测题的特判刷分逻辑！**

---

## 1. 背景：三种软件工程 Agent Harness 演化范式的碰撞

在当代代码与系统工程智能体（Coding & Systems Agent）领域，底层大模型能力固然决定上限，但包裹在模型外层的 **Agent Harness（系统提示词结构、工具原语粒度、终端/进程生命周期、上下文缓存拓扑与多智能体调度状态机）** 直接决定了模型推理预算能否高效转化为真实的工程闭环。

通过对 **DeepSeek Harness Creator (`preset-cordis`)**、**OpenAI Codex CLI (`codex-rs 0.164.0`)** 与 **Google Antigravity CLI (`agy 1.4.6` / `1.5.9`)** 三套生产级系统的源码与 Wire 级抓包剖析，可以清晰识别出三条截然不同、各自高度自洽并与自家旗舰模型后训练分布深度共演化的设计路线：

1. **DSH Creator (`preset-cordis`) —— “Cordis 插件化全能内省工作台”**：
   - 面向 Web GUI 与 Harness 自身插件生态构建，提供 **25+ 细粒度专有工具**（独立 `read`/`write`/`edit`/`glob`/`grep`、无状态 `bash` + `job_*`、阻塞式 `exit_plan_mode`、`todo_write`、`goal`、`schedule_*`、`subagent`/`workflow`、`cordis_inspect_*`、`present` 等），通过 20 余段模块化 `systemPrompt.section` 拼装行为约束。
2. **OpenAI Codex CLI (`0.164.0`) —— “Unix 终端中心主义与补丁原子化极简 SWE”**：
   - 彻底砍掉独立的 `read`/`write`/`edit`/`glob`/`grep`/`ls`，在通用 Direct 模式下仅保留 **5 个正交核心原语**（`exec_command` + `write_stdin` 统一 PTY/管道会话池、V4A 无行号四级模糊匹配 `apply_patch`、`view_image`、可选 `update_plan`），在 GPT-6 原生路由下进一步收敛为 `CodeModeOnly`（`exec` + `wait`），辅以高密度软件工程自治准则与增量差分的 `WorldState` 注入。
3. **Google Antigravity (`agy 1.5.9`, `jetski/cortex`) —— “Gemini 4 原生 XML 结构化契约 + 响应式异步唤醒（Reactive Wakeup）引擎”**：
   - 走了极具辨识度的 **“精选双轨制 + 零轮询事件驱动”** 第三条道路：
     - 一方面像 Codex 一样在现代版本（`1.5.9`）中**果断清除了旧版 SDK 的独立搜索工具**（`grep_search`/`find_by_name`/`list_dir` 全部移除，统一交由 `run_command` 执行 `rg`/`find`）；
     - 另一方面又**没有**把文件读写合并进 Shell 或复杂 Diff 补丁，而是针对 Gemini 百万上下文与视觉编码器量身打造了带 **`800 行 / 46,080 字节` 双阈值精确分页与 `ByteOffset` 续读的多模态 `read_file`**、**带默认防误覆盖锁与 `Append` 模式的 `write_file`**，以及**允许多处精确命中一次性全量替换的 `edit_file`**；
     - 更独特的是其 **Reactive Wakeup（响应式无轮询唤醒）状态机**：无论是耗时超 `WaitMsBeforeAsync` 自动后台化的 `run_command`、一次性/Cron `schedule` 定时器，还是后台运行的 `invoke_subagent`，全部通过 `<SYSTEM_MESSAGE>` 事件异步唤醒空闲模型，并在 `run_command` 原生提供显式 **`IsDaemon: boolean`** 参数区分“完成需唤醒并随会话回收的后台作业”与“跨会话持久常驻的守护服务”。

在 FrontierHarness v1.1 公开评测中，由于参评的 5 个模型全为非 Gemini 开源权重模型，且 `deepseek-v4.1-flash-1017` 单一模型在同源生态下领先 `agy` 6.05pp，掩盖了 `agy` 的真实架构优势：事实上，**在 GLM-5.3 (+2.82pp) 与 GLM-5.3-Flash (+1.61pp) 上 `agy` 均正面击败 DSH Creator；在 30 道高区分度工程题上 `agy` 整体领先 Creator（53.67% vs 53.00%，超时率低 3.0pp，科学计算流水线 +10.0pp、测试修复闭环 +8.0pp、常驻守护进程 +6.2pp），且凭借 100% 静态锁定的 XML `systemInstruction` 取得了全部 21 个 Harness 中排名第 1 的 Prompt Cache 命中率（95.6%）**。随着 `agy 1.5.9` 正式补齐 `gemini-4-hydrogen-xhigh` 原生支持、Headless `IsDaemon` 守护进程存活与 `thoughtSignature` 跨轮保持，将其 1:1 无损复刻入 DSH 并在同源 `gemini-4-hydrogen` 模型上对标验证，具备极高的工程与研究价值。

---

## 2. 九大核心维度全景对比：DSH Creator vs Codex CLI vs Antigravity (`agy 1.5.9`)

### 2.1 全景架构对比矩阵

| 评估维度 | DSH Creator (`preset-cordis`) | OpenAI Codex CLI (`0.164.0`) | Google Antigravity (`agy 1.5.9`) | 三种范式的机制权衡与工程启示 |
| :--- | :--- | :--- | :--- | :--- |
| **1. 工具集规模与拓扑边界** | **25+ 工具**：文件(4) + 搜索(2) + 命令/后台(5) + 规划/目标/日程(9) + 问答/呈现(2) + 子智能体/工作流(6) + 网络/技能(3) + Cordis 自省(4) | **Direct 5 工具**（`exec_command`, `write_stdin`, `apply_patch`, `view_image`, `update_plan`）+ 协作 6 工具；GPT-6 下收敛为 `exec` + `wait` | **严格固定的 14 工具**：`read_file`, `run_command`, `manage_task`, `send_message`, `schedule`, `invoke_subagent`, `define_subagent`, `manage_subagents`, `write_file`, `edit_file`, `search_web`, `run_workflow`, `swarm`, `ask_question` | Creator 工具重叠度最高（如搜索、规划各有 3 套）；Codex 极致依赖 Shell 与补丁；`agy 1.5.9` 砍掉独立搜索但保留专用文件读写与显式异步原语，契合 Gemini 工具调用习惯 |
| **2. 文件读取与多模态观测** | `read(file_path, offset, limit=2000)` + 独立 `read_image(file_path)` | 无独立读文件工具（走 `exec_command` 执行 `sed`/`nl`/`rg`）+ 独立 `view_image(path)` | 单一统一原语 **`read_file(Path, StartLine?, EndLine?, ByteOffset?)`**：强制绝对路径，单次硬上限 **`800 行` 或 `46,080 字节`**，`1: ` 行号前缀，原生兼管文本与图片多模态内联 | `agy` 的双上限（行数 + 45KiB 字节窗口 + `ByteOffset` 精确续读）彻底免疫单行超长 minified JSON/日志撑爆上下文，且单工具统一处理文本与图像 |
| **3. 代码创建与编辑原语** | `write`（无条件全量覆写，要求先读）+ `edit`（精确唯一匹配，默认 `replace_all=false` 多处命中即报错） | 单一 **`apply_patch`**（V4A 无行号补丁协议 + 4 级渐进空白/标点模糊匹配，单次跨多文件原子更新） | **`write_file(Path, Content, Overwrite?, Append?, ArtifactMetadata?)`**（默认防误覆盖报错，支持原生 `Append`）+ **`edit_file(Path, Target, Replacement)`**（精确字符匹配，**多处出现时一次性全部替换**并返回 `+A/-D` 统计） | Creator `edit` 遇重复模式报错需补 `replace_all`；Codex `apply_patch` 跨文件重构最强但非 Codex 训练模型易写错补丁头；`agy` `edit_file` 极简直观且 `write_file` 防误覆盖锁避免意外冲掉已有源码 |
| **4. 终端命令、REPL 交互与常驻守护进程** | 一次性无状态 `bash`（`stdin="ignore"`，不可交互）+ 独立 `job_output`/`job_list`/`job_kill`；**进程退出时 `dsh-subprocess-local` 连坐强杀所有托管子进程** | **`exec_command` + `write_stdin`**：`tty: true/false` 双栈持久会话池；空输入轮询强制 `>= 5000ms`；脱离管道的后台服务不被连坐清场 | **`run_command(CommandLine, toolSummary, WaitMsBeforeAsync, IsDaemon?)` + `manage_task(Action: list\|status\|send_input\|kill)`**：每次新 bash 会话，超 `500–10000ms` 自动转后台写 `.log` 并异步唤醒；**`IsDaemon: true` 显式声明常驻守护进程跨退出存活** | `agy` 用单一布尔值 `IsDaemon` 优雅解决了“遗留测试孤儿进程需 `-pgid` 清场”与“评测要求后台 Server 常驻存活”的根本矛盾，且用 Reactive Wakeup 取代 `write_stdin` 轮询 |
| **5. System Prompt 结构与 KV Cache 保鲜** | 泛化 1 句人设 + 20+ 段工具规则与 Web GUI 说明；每步注入动态时间/目录 `<system-reminder>` | 单块高密度自治 SWE Markdown（按模型家族路由）；环境状态走首轮 + 增量 diff `WorldState` 用户消息 | **10/11 段零空行静态 XML `systemInstruction`**（`<identity>`, `<artifacts>`, `<conversation_transcript>`, `<guidelines>`, `<communication_style>`, `<slash_commands>`, `<messaging>`, `<subagents>`, `<skills>`, `[<user_rules>]`, `<user_information>`）；动态时间全部置入用户轮 `<USER_REQUEST>` + `<ADDITIONAL_METADATA>` | `agy` 在会话全生命周期保证 `systemInstruction` 与 `tools` **100% 零字节变动**，且在 Gemini 4 配置下显式关闭 `<EPHEMERAL_MESSAGE>` 启发式提醒，创下 **95.6%** 全场最高缓存命中率 |
| **6. 规则（Rules）与技能（Skills）注入** | `dsh-agent-instructions`（64KB）+ `<available_skills>` 目录摘要 + 专用 `skill(name)` 加载工具 | 层级 `AGENTS.override.md` / `AGENTS.md`（32KB）拼入首轮指令，技能内联路径 | CWD 向仓库根扫描去重 `AGENTS.md` / `GEMINI.md` / `.agents/rules/*.md`（单文件 24KB / 总预算 20k tokens）渲染 `<user_rules><RULE[path]>...`；`<skills>` 直接列出 `SKILL.md` 绝对路径由 `read_file` 读取 | `agy` 省去了单独的 `skill` / `lookup_skill` 工具调用协议开销，模型直接用最熟悉的 `read_file` 读取 `SKILL.md` 及同目录 `scripts/`、`references/` |
| **7. 超长输出截断与轨迹自省** | `bash` 保留尾部 64KB + `spill-policy`（12.5k tokens 头尾落盘）+ 表面 `tool-result-pruner`（8,192 chars） | 1 MiB `HeadTailBuffer` + 单步 `10,000 tokens`（~40KB）50% Head / 50% Tail 对称截断 | 全局非 `read_file` 工具严格执行 **`10,240 字节` 头尾对称截断**（导语 + ~4.9KB Head + `<truncated X of Y bytes...>` + ~4.9KB Tail），完整输出落盘 `brain/<id>/.system_generated/steps/<step>/output.txt`；同步维护紧凑 `transcript.jsonl` 与无损 `transcript_full.jsonl` | `agy` 的 10KB 紧凑预算大幅降低长程任务的上下文膨胀速度，同时保留尾部报错摘要与 `file://.../output.txt` 全量文件指针，并允许模型自省自身历史 JSONL 轨迹 |
| **8. 多智能体与工作流编排** | `subagent` / `subagent_fork` + `send_message` / `list_agents` / `interrupt_agent` + JS DSL `workflow` | 树状路径寻址 `spawn_agent` / `send_message` / `followup_task` / `wait_agent` / `interrupt_agent` / `list_agents` + `/ultra` 主动并发开关 | 三层原生协同：(1) `invoke_subagent`（内置 `self` / 6 工具只读 `research` / `image-generator`）+ `define_subagent` + `manage_subagents` + `send_message`；(2) Python 异步编排脚本 `run_workflow`；(3) 共享看板多 Worker 协作 `swarm` | `agy` 子智能体严禁靠普通文本隐式返回，强制通过 `send_message(Recipient=<parent_uuid>)` 投递 `<SYSTEM_MESSAGE>` 触发父会话 Reactive Wakeup，契约边界极为清晰 |
| **9. 上下文压缩与推理档位控制** | `compaction-basic`（默认 80% 窗口触发，保留 16% 尾部） | 95% 窗口触发，独立 `SUMMARIZATION_PROMPT` + `SUMMARY_PREFIX` 交接 | **Checkpointer 双阶段同模型压缩**：复用相同 `systemInstruction` 前缀发送 7 节结构化 `<summary>` 提示词（无工具，`maxOutputTokens: 16384`），随后用含最近 10 条 `# User Requests` + `# Previous Session Summary` + `# Conversation Logs` 的 `<CONTEXT_SUMMARY>` 重建历史；`gemini-4-hydrogen` 默认 `65536` 输出 + `thinkingLevel: "XHIGH"` + 跨轮保留 `thought` 与 `thoughtSignature` | `agy` 在 `<CONTEXT_SUMMARY>` 中保留最近 10 条原始用户请求 + `transcript.jsonl` 文件路径，解决了摘要压缩后丢失原始验收细节的痛点 |

---

### 2.2 关键差异深潜一：为什么 `agy 1.5.9` 选择“无 `grep`/`glob` + 强约束三文件工具”？

对比早期 `google-antigravity` Python SDK（`0.1.9` 的 18 工具 / `0.1.23` 的 22 工具，包含 `view_file`、`replace_file_content`、`multi_replace_file_content`、`list_dir`、`find_by_name`、`grep_search`）与最新 **`agy 1.5.9` CLI 的 14 工具**，可以清楚看到 Google DeepMind `jetski/cortex` 团队在真实工程基准上的演进结论：
1. **搜索工具全面退位给 `run_command`**：结构化的 `grep_search` 与 `find_by_name` 参数受限（无法组合管道、正则排除、统计行数或 `git log -S`），模型往往调了两次受限搜索工具后还是改调 `run_command("rg -n ...")`。`agy 1.5.9` 直接删除了这批冗余工具，消除了选择摇摆。
2. **文件读写绝不退化为纯 Shell，且参数与错误文案高度防呆**：
   - `read_file` 强制校验绝对路径（相对路径立即返回 `"Encountered error in tool execution: declaring permissions: failed to parse path: <Path> must be an absolute path: path is not absolute"`），输出带 `Created At` / `Completed At` 时间戳与 `Showing lines X-Y of Z\n1: ...`，超 `46,080` 字节时精确提示下一次调用所需的 `StartLine`、`EndLine` 与 `ByteOffset=46080`。这解释了为何在 `large-scale-text-editing` 题上 `agy` 超时数为 **0**（90% 通过率，领先 DSH Creator +15pp）。
   - `write_file` 在未显式指定 `Overwrite: true` 或 `Append: true` 时拒绝覆盖已有文件，从工具契约层阻止了大模型把局部修改误写成覆盖整文件的灾难性退化。
   - `edit_file` 移除了旧版 SDK 中极易算错行号的 `StartLine`/`EndLine` 与复杂的 `ReplacementChunks` 数组，收敛为 `(Path, Target, Replacement)` 三元组，并规定 **`Target` 多次出现时全部替换**，返回 `Made K replacement(s) in <Path> starting at line <L> (+A/-D lines).`，一次调用即可完成同文件内多处同名符号或重复逻辑的同步更新。

---

### 2.3 关键差异深潜二：Reactive Wakeup 状态机与 `IsDaemon` 进程组隔离

对比三种范式的异步执行模型：
- **DSH Creator**：前台 `bash` 超时自动转后台 `job_id`，或显式 `run_in_background: true`，随后由模型自行安排独立工作并在需要时调用 `job_output(wait: true)`；但在 CLI 退出时所有受管进程被统一回收，导致常驻服务题失分严重。
- **Codex CLI**：调用方在 `exec_command(yield_time_ms)` 与 `write_stdin(session_id, chars="", yield_time_ms>=5000)` 之间由模型主动拉取（Pull-based），适合 REPL 紧密交互，但长耗时编译/测试仍需多次 `write_stdin` 轮询步骤。
- **Google Antigravity (`agy 1.5.9`)**：采用彻底的 **Push-based Reactive Wakeup（事件推送唤醒）** + **显式 `IsDaemon` 生命周期二分法**：
  1. 当 `run_command` 在 `WaitMsBeforeAsync`（`500`–`10000` ms）内未退出时，立即转入后台分配 `<convId>/task-<N>`，持续将输出写入 `brain/<convId>/.system_generated/tasks/task-<N>.log`，并返回无时间戳头的后台句柄提示；
  2. 模型若无其他并行工作，直接不调任何工具结束当前回合（进入零 Token 消耗的挂起等待态）；
  3. **若 `IsDaemon: false`（默认）**：一旦后台进程退出，系统自动构造如下 `role: "user"` 的 `<SYSTEM_MESSAGE>` 唤醒下一轮推理：
     ```xml
     The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.

     <SYSTEM_MESSAGE>
     [Message] timestamp=2026-11-16T08:26:55Z sender=<conv_uuid>/task-<N> priority=MESSAGE_PRIORITY_HIGH content=Task id "<conv_uuid>/task-<N>" finished with result:
     Command exited with code 0.

     Command output:
     ...
     Log: file://<appDataDir>/brain/<conv_uuid>/.system_generated/tasks/task-<N>.log
     </SYSTEM_MESSAGE>
     ```
     且当任务被 `manage_task(Action="kill")` 取消或会话最终销毁时，系统对其独立进程组执行 `-pgid` 信号清理，绝不遗留孤儿进程；
  4. **若 `IsDaemon: true`**：专门用于后台常驻服务器/守护进程。它既不会阻塞当前回合或 Headless CLI 退出，也不会在会话销毁时被发送 `SIGTERM`/`SIGKILL`（子进程独立进程组 `detached: true` + `unref()` + 父端释放管道引用），从而在容器评测验收阶段 100% 存活。

---

### 2.4 关键差异深潜三：Prompt Cache 极致优化与动态信封分离

`agy` 在 FrontierHarness 全部 21 套 Harness 中拿下 **95.6% 最高缓存命中率** 的核心秘诀在于严格的 **“静态前缀零可变性”** 工程纪律：
- **静态层（`systemInstruction` + `tools`）**：`<identity>` 至 `<user_information>`（包括会话启动时固定的 `Conversation ID`、`Artifact Directory Path`、已排序的 `Available skills` 与 CWD 祖先链 `<user_rules>`）在整个多轮长对话中 **一字不改**（甚至连子目录文件读取也不动态篡改 `systemInstruction`）。
- **动态层（全部后置到 `role: "user"` 消息体）**：
  - 用户输入包裹在 `<USER_REQUEST>\n...\n</USER_REQUEST>` 中；
  - 当前秒级时间写入同条消息尾部的 `<ADDITIONAL_METADATA>\nThe current local time is: <RFC3339>.\n</ADDITIONAL_METADATA>`；
  - 首轮（或切换模型后首轮）附带 `<USER_SETTINGS_CHANGE>` 说明当前模型人类可读名称（如 `Gemini 4 Hydrogen (XHigh)`）；
  - `/plan` 等斜杠命令在同一 `<ADDITIONAL_METADATA>` 内展开 `<PLAN>...</PLAN>` 规划指引；
  - 异步完成事件统一走 `<SYSTEM_MESSAGE>`，且针对 Gemini 4 模型关闭了每步插入 `<EPHEMERAL_MESSAGE>` 的旧启发式开关。

---

## 3. `@local/dsh-agy-mode` 零私货 1:1 架构设计

### 3.1 平级零侵入 Cordis 拓扑（Web `preset-agy` 与 CLI `headless.patch.yml` 100% 同构）

遵循 DSH Cordis 预设与插件开发规范，`@local/dsh-agy-mode` 在根包 `./` 下同时提供 **Web/Desktop 平级预设补丁 (`cordis.patch.yml`)** 与 **CLI/Harbor 评测无头补丁 (`headless.patch.yml`)**，二者共享完全一致的核心引擎 `./src/index.js`：

```mermaid
flowchart TD
    subgraph WebProfile["DSH Web / Desktop Profile (cordis.patch.yml)"]
        PStd["preset-standard (完全不受影响)"]
        PCor["preset-cordis / Creator (完全不受影响)"]
        PCod["preset-codex (完全不受影响)"]
        PAgy["preset-agy (显示名: Antigravity, order: 6)"]
        IsoGroup["cordis:group (isolate: compaction, toolResultPruner)"]
        PAgy --> IsoGroup
        IsoGroup --> EngineWeb["@local/dsh-agy-mode/preset (./src/index.js)"]
    end

    subgraph HeadlessCLI["DSH Headless CLI / Harbor Eval (headless.patch.yml)"]
        DisBase["禁用全部 dsh-base 非 agy 原生工具 / agent-instructions / repeat-tool-reminder / session-title-llm"]
        SysClean["dsh-system-prompt: includeHarnessIdentity=false, includeRuntimeContext=false, toolOrder=[14 agy tools]"]
        EngineCLI["./src/index.js (与 Web preset-agy 100% 同构)"]
        DisBase --> EngineCLI
        SysClean --> EngineCLI
    end
```

**严格隔离保证（Zero Cross-Preset Pollution）**：
1. **不新增也不篡改任何全局下拉菜单项或全局模型配置**：不修改宿主 `llm-pi-ai` 或其他预设的推理档位列表；
2. **作用域工具完全纯净**：
   - 在 `preset-agy` 内，不挂载任何 DSH 原生工具插件（不挂载 `tool-bash`、`tool-fs`、`tool-fs-search`、`tool-jobs`、`tool-skill`、`plan-mode`、`tool-subagent*`、`tool-workflow`、`tool-todo`、`tool-goal`、`tool-web`、`agent-instructions`、`time-context`），并通过 `ctx.tools.restrict` 精确屏蔽宿主全局继承的 `working_directory`（及非显式开启时的全局残留工具）；
   - 在 `headless.patch.yml` 中，显式将 `dsh-base` 默认开启的全部非 `agy` 工具行、`agent-instructions`、`repeat-tool-reminder`、`session-title-llm`、`fs-observation-policy` 设为 `disabled: true`；
   - 两个入口最终向模型暴露的 `tools` 列表 **严格锁定为原版 `agy 1.5.9` 的 14 个工具，且排列顺序、名称、描述与 JSON Schema 逐字节一致**。
3. **不注册泄漏到父上下文的自定义 Cordis Service**：`compaction` 与 `toolResultPruner` 在 `preset-agy` 中使用 `isolate: { compaction: true, toolResultPruner: true }` 隔离；所有会话级运行态（后台任务表、自定义子智能体表、异步 `<SYSTEM_MESSAGE>` 队列、`brain/<convId>` 轨迹写入器）按 `sessionId` 弱引用/显式生命周期管理，在 `agent/disposed` 时干净回收非 Daemon 进程组与定时器，确保切换到 `standard` / `cordis` / `codex` 时 **0 服务泄漏、0 钩子污染**。

---

### 3.2 模块划分与逐字节复刻映射表

包内源码结构清晰解耦为以下模块（全部位于 `src/`，直接消费 `.re-artifacts/extracted/` 提取的逐字节真值数据）：

| 模块路径 | 复刻对应的 `agy 1.5.9` 子系统 | 核心工程职责与字节级对齐契约 |
| :--- | :--- | :--- |
| `src/dsh-deps.js` | DSH 运行时跨模式加载桥 | 兼容 Profile `install_bundle` 与容器零安装 `dsh --profile headless --patch ./headless.patch.yml` 双模式解析 `@deepseek-ai/*` 宿主包与内置 `rg` 路径 |
| `src/prompts.js` | `jetski/prompt/template_provider` | 保存从真机抓包提取的逐字节静态模板：主 Agent 10/11 段 XML `systemInstruction`、`research` 子智能体 5 段系统提示词（`<Identity>` + `<user_information>` + `<subagent_reminder>` + `<messaging>` + `<artifacts>`）、`/compact` 7 节摘要提示词、`<CONTEXT_SUMMARY>` 组装器与 `/plan` `<PLAN>` 展开模板 |
| `src/schemas.js` | `cortex/core/tools` Schema 表 | 原封不动导出 `agy_1.5.9_main_14_tools.json`（14 工具精确顺序与大小写 Schema，剥离顶层 `$schema` 元注释以 100% 匹配 `gemini-bridge-proxy.mjs` 发往 `/v1/chat/completions` 的 JSON Schema）、`research` 6 工具子集及可选 `--json-schema` `finish` 工具构造器 |
| `src/customization.js` | `cortex/customizations` + Builtin Skills | 1. 在 `<appDataDir>/builtin/skills/`（默认 `~/.gemini/antigravity-cli/builtin/skills/`，回退包内自带的官方 5 个内置 `SKILL.md` 副本）与项目 `.agents/skills/`、`~/.gemini/config/skills/` 按原版优先级发现 Skills，按名称字母序渲染 `<skills>`；<br>2. 从 CWD 向仓库根扫描去重 `AGENTS.md`、`GEMINI.md` 与 `.agents/rules/*.md`（单文件 `24,000B` 行边界截断，`20,000` tokens 总预算），非空时渲染 `<user_rules><RULE[/abs/path]>...` |
| `src/truncation.js` | `tool-output-max-bytes = 10240` + 时间戳信封 | 实现 `formatAgySuccessOutput(createdAt, completedAt, body)`、エラー JSON 渲染 `{"error":"Encountered error in tool execution: ..."}`（与 `gemini-bridge-proxy` Wire 100% 同构），以及严格 `<= 10,240` 字节的 **Head (~4.9KB) + `<truncated X of Y bytes from the middle of the output>` + Tail (~4.9KB)** UTF-8 安全切分与 `.system_generated/steps/<step>/output.txt` 全量落盘 |
| `src/transcript.js` | `brain/<convId>/.system_generated/logs/` | 实时同步维护会话专属 `Artifact Directory`（`<appDataDir>/brain/<convId>`）下的 `transcript_full.jsonl`（全量）与 `transcript.jsonl`（单字段 `>4096B` / 工具参数 `>2048B` 截断并标记 `truncated_fields`），支持模型按 `<conversation_transcript>` 指引自省以及 `run_workflow` 的 `await trajectory(...)` 查询 |
| `src/envelopes.js` | `cortex/chatconverters` 用户/系统信封 + 10 图窗口保护 | 在 `agent/pre-step` 中：<br>1. 将原始人类输入无损包装为 `<USER_REQUEST>...</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: <RFC3339>.\n</ADDITIONAL_METADATA>`（首轮或切换模型追加 `<USER_SETTINGS_CHANGE>`，检测 `/plan` 自动展开 `<PLAN>`）；<br>2. 排空已就绪的异步 `<SYSTEM_MESSAGE>` 通知队列；<br>3. 主动巡检当前会话表面未卸载图像块总数，超过 `10` 张时自动按 FIFO 记录 `image/offload` 淘汰最早图像，防止 `gemini-4-hydrogen` 触发 `400 too many images`；<br>4. 在 `agent/turn-stopping` 中，若当前仍有运行中的**非 Daemon** 后台命令、非 Daemon `schedule` 定时器或活跃子智能体，挂起回合关闭直至首个 `<SYSTEM_MESSAGE>` 到达并 `agent.steer(...)` 无缝续跑（确保 Headless CLI 与 Web 100% 一致的 Reactive Wakeup！） |
| `src/fs-tools.js` | `read_file` / `write_file` / `edit_file` | 1. `read_file`：强制绝对路径校验、目录/不存在/空文件精确文案、`800 行 / 46,080 字节` 双上限、`1: ` 行号前缀、`ByteOffset` 续读、`image/*` 返回 `Showing binary file of type <mime>` + DSH `image` 内容块（非 `image/*` 如 PDF 仅返回文本信息防 `/chat/completions` 400），并通过 `finalizeContent` 豁免宿主 `spill-policy` 二次截断；<br>2. `write_file`：`Overwrite && Append` 互斥报错、默认防覆盖报错、自动建父目录、统一返回 `Created file.`；<br>3. `edit_file`：不存在/未匹配精确报错、**全部 `K` 处匹配一次性替换**并返回 `Made K replacement(s) in <Path> starting at line <L> (+A/-D lines).` |
| `src/task-manager.js` | `run_command` + `manage_task` + `schedule` | 1. `run_command`：每次在 `Command Working Directory` 启动独立进程组（`detached: true`）全新 `bash -c` 会话，等待 `clamp(WaitMsBeforeAsync, 500, 10000)` ms；同步完成走 10,240B 截断器返回 `Command exited with code N.`；超时转后台分配 `<convId>/task-<N>` 实时写 `.system_generated/tasks/task-<N>.log`；**`IsDaemon: false` 结束时投递 `<SYSTEM_MESSAGE>` 唤醒并在 `kill`/会话退出时 `process.kill(-pgid)` 清理进程组；`IsDaemon: true` 执行 `child.unref()` + 释放父侧管道引用，脱离退出清理清单在容器内持久存活**；<br>2. `manage_task`：完整实现 `list`、`status`、`send_input`、`kill` 四动作精确输出格式；<br>3. `schedule`：支持互斥的 `DurationSeconds` 单次定时器（含 `TimerCondition: "never"\|"any"\|"<senderId>"` 提前自动取消）与 5 段 `CronExpression` 周期调度（含 `MaxIterations`, `ExactTiming`, `IsDaemon`），注册为可被 `manage_task` 查询/取消的后台任务 |
| `src/subagent-tools.js` | `invoke_subagent` / `define_subagent` / `manage_subagents` / `send_message` | 基于 `ctx.agents.create` 在独立子会话（独立 UUID 与 `brain/<childUuid>`）中异步运行子智能体：内置 `self`（继承完整配置 + `<subagent_reminder>`）、`research`（原版 106 行只读系统提示词 + 6 工具集）、`image-generator` 及会话内 `define_subagent` 动态注册类型；支持 `Workspace: "inherit"\|"branch"\|"share"`（Git worktree / 独立克隆目录并在 `kill` 时清理分支工作区）；双向 `send_message` 投递精确 `<SYSTEM_MESSAGE>` 实现父子异步唤醒 |
| `src/workflow-swarm-tools.js` | `run_workflow` / `swarm` / `search_web` / `ask_question` | 1. `run_workflow`：内置真实 Python 3 异步运行时桥（注入 `agent`, `parallel`, `pipeline`, `phase`, `log`, `call_tool`, `trajectory`, `args`, `CONVERSATION_ID`, `STEP_INDEX`, `WORKSPACES`），通过本地 Unix/HTTP IPC 回调宿主工具与带 `finish` Schema 校验的工作流子 Agent，支持 `WaitMsBeforeAsync` 同步返回或后台 `<SYSTEM_MESSAGE>` 完成通知；<br>2. `swarm`：基于会话共享 `board.jsonl` 实现 `status`, `models`, `add`, `model`, `kill`, `title` 动作及 Worker 协同（同时对 Swarm 成员开放看板原语）；<br>3. `search_web`：桥接宿主 `ctx.get("web")?.search` 并优雅处理无外网/未配置凭据容器环境；<br>4. `ask_question`：Web UI 下桥接 `ctx.get("userQuestions")?.ask`，非交互 Headless 下按原版抓包 `p19` 立即返回 `A1: ` 空答案绝不阻塞死锁 |
| `src/compaction-hook.js` | `Checkpointer` / `/compact` | 在隔离的 `ctx.compaction` 实例上覆写 `summarize()`：保持原 `systemInstruction` 发送原版 63 行 7 节压缩提示词（`maxTokens: 16384`，无工具调用），当摘要遇 `max-tokens` 且已产出有效正文时保留截断摘要，提取 `<summary>...</summary>` 并结合会话历史最近 10 条用户原始请求与 `transcript.jsonl` 路径构造逐字节对齐的 `<CONTEXT_SUMMARY>...</CONTEXT_SUMMARY>`，同步追加 `CHECKPOINT` 记录至双层 Transcript |
| `src/wire-bridge.js` | `cortex/chatconverters` + 原生顺序与思维签名桥 | 零 `globalThis.fetch` 篡改：在 `ctx.systemPrompt.assemble` / `refreshContext` 作用域内对 `agy` 会话锁定原生 14 工具顺序并清空宿主 `working-directory:current` 快照（`contexts: []`）；仅对原生 `PiAiAdapter` 挂载公开 `pi-ai` `onPayload` + `onProviderStreamEvent` 钩子，在 `<SYSTEM_MESSAGE>` 异步唤醒轮、纯文本等待轮与 `MAX_TOKENS` 续写轮全程保留 `assistant.reasoning_opaque`（及非空 `reasoning_text`），并剥离多模态 `read_file` 中宿主追加的 `Image "..." (sha256:...)` 附注 |
| `src/ui-entry.js` & `client.js` | Web 端专属会话态标识 | 轻量无侵入 Web Client 模块：仅当当前活跃会话 `agentPreset === "agy"` 时在 Composer 旁展示简洁的 Auto/Plan 切换控件（绝不改动全局模型下拉框或其他任何预设界面），配备中英双语 `locale/{en,zh}.json` 与原创几何反重力棱镜矢量图标 `icon.svg` |

---

## 4. 零私货合规自检表（Anti-Contamination Checklist）

为确保评测结果 100% 反映 Google Antigravity (`agy 1.5.9`) 原生架构在 `gemini-4-hydrogen` 上的真实表现，本设计在代码层面执行如下硬性排除标准：

1. **零自创提示词**：`src/prompts.js` 中每一个英文单词、标点、XML 标签大小写（例如主提示词 `<identity>` 小写 vs `research` 子智能体 `<Identity>` 大写、`<artifacts>` 中保留字面量 `<appDataDir>/brain/<conversation-id>` 不提前替换）均直接取自 `.re-artifacts/extracted/prompts/` 真机抓包原文。
2. **零跨范式混搭工具**：不暴露 `apply_patch`、不暴露 `glob`/`grep`/`ls`、不暴露旧版 SDK 废弃的 `view_file`/`replace_file_content`、不暴露 DSH 原生 `todo_write`/`exit_plan_mode`/`cordis_inspect_*`。
3. **零评测题特判**：不包含任何与 FrontierHarness 具体题目名称、端口号、文件路径或测试脚本相关的逻辑；针对 `localhost:4141/v1` `/chat/completions` 的处理仅限于通用多模态协议兼容（`image/*` 走标准 `image` 内容块自动上提 + 原版超大图 JPEG 压缩 + `10` 图 / `4.5MB` 历史 FIFO 卸载、非图像二进制不塞入 `image_url`）。

---

## 5. 首轮 30 题实测回溯与六项零私货保真度精修（Round-1 Fidelity Refinements `FG-01`–`FG-06`）

在 FrontierHarness 30 道高区分度题目首轮受控对标评测（`gemini-4-hydrogen`, `reasoning_effort = xhigh`, `-n 6`，详见 [`eval/results/round1-gap-analysis.md`](../eval/results/round1-gap-analysis.md)）中，`@local/dsh-agy-mode` v1 首轮取得 **70.00% (21/30)** 通过率（大幅超越同配置 DSH Creator 基线 **50.00% [15/30]** 达 **+20.00pp**，21 道共同通过题耗时比几何均值 **`1.032x`**，`edit_file` 报错率 **`0.00%`**）。

通过对 `21/30` 与原版闭源 `agy 1.5.9`（**90.00% [27/30]**）之间 6 道落差题的会话事件流与原版二进制补充 MITM 抓包回溯，我们在 Task `t7` 中精准修正了全部 **6 项纯底层运行时与协议复刻保真度偏差（0 私货提示词、0 题目特判）**：

| 编号 | 根因定位与原版 `agy 1.5.9` 真机机制对照 | 零私货精修实现（涉及模块） |
| :--- | :--- | :--- |
| **`FG-01`** | **Headless `await` 路径内定时器 `.unref()` 引发事件循环归零静默退出（`exit 0`）**：`killProcessGroupGracefully`、`turn-stopping` `pollGuard` 与非 Daemon `schedule` 单次定时器被调用 `.unref()`，导致 `stdin` EOF 后最后一个子进程关闭瞬间 Node.js libuv 判定无活跃引用句柄，在 `await manage_task(kill)` 半途直接 `exit 0`。 | [`src/task-manager.js`](../src/task-manager.js)、[`src/envelopes.js`](../src/envelopes.js)：移除 `killProcessGroupGracefully` 内部定时器的 `.unref()`、保留 `turn-stopping` 活跃等待期的 `pollGuard` 引用，并保持非 Daemon 单次 `schedule` 定时器引用直至触发或取消（仅 `IsDaemon: true` Cron 周期任务执行 `.unref()`）。 |
| **`FG-02`** | **会话内 `<SYSTEM_MESSAGE>` 唤醒被误判为 `lastHistoricalBoundary` 且漏存纯文本等待轮 `reasoning_opaque`**：在 Antigravity 响应式唤醒范式下，模型常以无工具调用纯文本回复挂起等待后台通知；旧 `wire-bridge.js` 见后续 `role === "user"`（`<SYSTEM_MESSAGE>`）即清空全部历史 `reasoning_opaque` 导致 KV Cache 腰斩与 `Stream ended without finish_reason`，且在 `reasoning_text === ""` 的纯文本轮漏存 `incomingOpaque`。 | [`src/wire-bridge.js`](../src/wire-bridge.js)：严格区分“开启新任务的真实人类 `<USER_REQUEST>`”与“同一任务内的 `<SYSTEM_MESSAGE>` / `MAX_TOKENS` 续写 / 工具图片上提载体”；按 `(toolCallId)` 与 `(reasoningText, visibleContentText)` 有序桶全量保存每步 `reasoning_opaque`，并在 `reasoningText === ""` 时仅发送 `reasoning_opaque`（不发空串 `reasoning_text: ""`），100% 对齐 `agy 1.5.9` 跨唤醒缓存连续性。 |
| **`FG-03`** | **缺失原版 `FinishReason: MAX_TOKENS` 3 次自动截断续写与 DSH 粘滞 `turnEnds` 重置**：MITM 抓包证实原版 `agy 1.5.9` 遇单步 `MAX_TOKENS` 不报错退出，而是最多自动追加 3 次逐字恢复消息（`Error: Your previous response was cut off because it exceeded the output token limit\nPlease continue from where you left off, keeping your response shorter\nRetries remaining: 3` -> `2` -> `1`）；且 Checkpointer 摘要触顶时保留已有摘要正文。 | [`src/envelopes.js`](../src/envelopes.js)、[`src/compaction-hook.js`](../src/compaction-hook.js)：检测 `assistant/message` 流结束原因为 `max-tokens` 时立即闭合当前受粘滞 `turnEnds` 污染的 Turn，并在 `turn/end` 同步 `followup` 原版逐字节续写提示开启全新 Turn（`turnEnds = null`，正常完成一步后重置计数器回 `3`）；`compaction-hook.js` 在非空摘要触顶时保留截断摘要。 |
| **`FG-04`** | **非 PTY 管道 8KB 块缓冲、`child.on('close')` 孙进程继承 FD 死锁、退出信号清理与取消通知**：纯管道导致 Python/C/R 标准输出块缓冲迟迟不写日志，且后台辅助进程（如 `httpstan`）继承管道 FD 后 `close` 永不触发死锁 `turn-stopping`；此外 `manage_task(kill)` 在原版中会投递 `MESSAGE_PRIORITY_LOW` 取消通知。 | [`src/task-manager.js`](../src/task-manager.js)、[`src/index.js`](../src/index.js)：非 Daemon `run_command` 优先启用 DSH 内置 `node-pty` 真实伪终端（`isatty == true` 实时行缓冲 + shell 退出即刻完成），受限沙箱自动回退 `PYTHONUNBUFFERED=1` 管道并以 `child.on('exit')` + `80ms` 排空窗口取代纯 `close` 等待；`manage_task(kill)` 补齐原版 `MESSAGE_PRIORITY_LOW` 取消 `<SYSTEM_MESSAGE>`（被动在下一步排空、不唤醒空闲会话）；`index.js` 补齐 `SIGTERM`/`SIGINT`/`SIGHUP` 非 Daemon `-pgid` 清理。 |
| **`FG-05`** | **超大图未按原版转码压缩 JPEG 触发 `HTTP 413 Request Entity Too Large`**：对原版 `agy 1.5.9` 喂入 6.22MB 1080p PNG 抓包证实，原版在保持文本返回 `Showing binary file of type image/png` 不变的同时，将大图 `inlineData` 自动压缩转码为 `image/jpeg`。 | [`src/fs-tools.js`](../src/fs-tools.js)、[`src/envelopes.js`](../src/envelopes.js)、[`src/dsh-deps.js`](../src/dsh-deps.js)：复用 DSH 运行时内置 `sharp`，对 `> 512 KiB` 静态光栅图在保持原 `Showing binary file of type <mime>` 文案不变的前提下自动转码压缩为高质量 `image/jpeg`（`<= ~900 KiB`）；同时在 `envelopes.js` 实施 `10 张 / 4.5 MB` 双重历史图片 FIFO `image/offload` 上限与 `HTTP 413` 自动驱逐重试。 |
| **`FG-06`** | **`@deepseek-ai/dsh-working-directory` 在首轮注入 `messages[2]` 宿主 `Current runtime context...`**：`dsh-working-directory` 以 `{ prepend: true }` 往 `system-prompt/assemble` 塞入 `required: true` 的 `working-directory:current` 并在 `refreshContext` 恢复，导致首轮消息数组长度为 `3` 而非原版的 `2`。 | [`src/wire-bridge.js`](../src/wire-bridge.js)：在作用域隔离的 `assemble` 与 `refreshContext` 包装器中对所属 `agy` 会话统一返回 `contexts: []`，实现首轮 `messages.length === 2` 严格 0-Diff。 |

