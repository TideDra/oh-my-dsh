# DeepSeek Harness Creator (`preset-cordis`) vs OpenAI Codex CLI：架构对比与 DSH Codex 模式精确映射设计

> **撰写角色**：`harness-engineer`  
> **参考调研基线**：
> - [`docs/dsh-creator-analysis.md`](./dsh-creator-analysis.md)：FrontierHarness v1.0 & v1.1（26,040 Trials）全量评测诊断与 DSH `0.2.2-rc.1` 架构剖析
> - [`docs/codex-cli-analysis.md`](./codex-cli-analysis.md)：OpenAI Codex CLI（`openai/codex` `d659419`）`codex-rs` 核心源码剖析

---

## 1. 背景与问题定义：为什么 Codex CLI 在 FrontierHarness 上领先 DSH Creator +5.00pp？

在 FrontierHarness v1.1 的 5 模型 × 62 题 × 4 采样（共 26,040 个有效 Trial）评测中，**OpenAI Codex CLI (`0.164.0`) 以 61.13% 总通过率（排名 #2）、7.2% 超时率（全场最低）和 $708.44 总成本**，全面领先 **DSH Creator (`preset-cordis`, 56.13%, 排名 #17, 超时率 12.8%, 成本 $865.20)** 达 **+5.00 个百分点**（首轮 Attempt 1 领先 **+5.48pp**，在 `tb21` 经典工程题集上领先 **+7.5pp**，在中等难度 `medium` 主战场上更是拉开 **+11.7pp** 的差距）。

更关键的内生对照证据来自 DSH 家族内部：工具面最精简、唯一使用持久终端且屏蔽了繁杂元提示词的 `deepseek-minimal`（57.42%，排名 #13），反而击败了工具最全的 `deepseek-creator`（56.13%）与 `deepseek-standard`（55.00%）。这证明 **DSH 的底层循环（`dsh-agent-loop`）与 KV Cache 增量机制（缓存命中率 95.5%）本身非常扎实，真正的性能鸿沟源于上层 Harness 组合（Tool Surface、代码编辑原语、进程生命周期模型与软件工程 System Prompt 纪律）的工程取舍差异**。

本文档从六个正交维度对 DSH Creator (`preset-cordis`) 与 OpenAI Codex CLI 进行系统性源码级对比，并给出 `@local/dsh-codex-mode`（同时支持 Web GUI `preset-codex` 与 CLI `dsh headless --patch` 100% 同构运行）的精确架构映射方案。

---

## 2. 六大核心维度深度对比

### 2.1 全景对比矩阵

| 评估维度 | DSH Creator (`preset-cordis`) | OpenAI Codex CLI (`codex-rs` Direct Mode) | 评测影响与认知/执行代价 | DSH Codex 模式 (`@local/dsh-codex-mode`) 精确映射设计 |
| :--- | :--- | :--- | :--- | :--- |
| **1. 工具表面复杂度与认知负荷** | **22+ 个工具**：`read`, `read_image`, `write`, `edit`, `glob`, `grep`, `bash`, `working_directory`, `job_output`, `job_list`, `job_kill`, `todo_write`, `ask_user_question`, `exit_plan_mode`, `create_goal`, `get_goal`, `update_goal`, `schedule_*`(4), `subagent`, `subagent_fork`, `workflow`, `send_message`, `list_agents`, `interrupt_agent`, `list_subagent_models`, `web_search`, `web_fetch`, `skill`, `present`, `cordis_inspect_*`(2), `plugin_manager`, `plugin_market` | **5 个正交核心工具**（默认会话）：`exec_command`, `write_stdin`, `apply_patch`, `view_image`, `update_plan`（子智能体按需启用，MCP 默认 BM25 `tool_search` 延迟加载） | Creator 每轮携带数千 Token 冗余工具 Schema；模型在 `grep`/`glob`/`read` 与 `bash rg` 之间摇摆，甚至误调 `ask_user_question`、`exit_plan_mode` 或 Web 专属元工具 | **收敛至 5 个正交核心工具**：`exec_command`、`write_stdin`、`apply_patch`、`view_image`、`update_plan`；在 Web Preset 不挂载冗余插件，在 Headless Overlay 显式禁用 `dsh-base` 的 16 个非核心工具行，并用 `ctx.tools.restrict()` 屏蔽宿主残留的 `working_directory` |
| **2. 代码编辑原语** | `applyPatch: false`（硬编码关闭！），仅暴露精确字面量匹配的 `edit(file_path, old_string, new_string)` 与全文件覆写的 `write(file_path, content)` | 唯一编辑原语 **`apply_patch`**：无行号 V4A 补丁协议（`*** Begin Patch` / `Add` / `Delete` / `Update` / `Move to` / `@@ context`）+ **4 级递进模糊行匹配 `seek_sequence`** + 终端 `apply_patch <<'EOF'` 自动拦截 | 单点 `edit` 遇缩进/空白微差即报错重试，跨文件修改需串行拆成十余步，导致 `wal-recovery-ordering`、`pytorch-model-cli` 输出 Token 翻倍并超时 | 开启内置 `@deepseek-ai/dsh-tool-fs` 的 `applyPatch: true`（复用已移植的 Codex `rust-v0.158.0` 四级模糊匹配器），关闭 `read`/`write`/`edit`/`readImage`；在 `exec_command` 内置 `apply_patch` heredoc 兼容拦截器，保持 `fs-observation-policy` 关闭 |
| **3. 命令执行与进程生命周期模型** | 无状态一次性 `bash`（每次新起进程组，默认 60s 超时）+ 独立 `job_output`/`job_list`/`job_kill`；**致命机制：`dsh-subprocess-local` 在进程退出时对所有托管子进程强制执行 `SIGTERM -> SIGKILL` 清场**；无交互式 stdin/PTY | **Unified Exec (`exec_command` + `write_stdin`)**：单会话池统一快命令与慢进程/REPL；支持 `tty: true` 真实 `node-pty` 交互与信号控制；空轮询强制 `>= 5000ms` 防忙等；守护服务可脱离会话存活 | 在 `hf-model-inference` (-70pp)、`kv-store-grpc` (-60pp)、`pypi-server` (-55pp) 中，Agent 启动的后台服务在 `dsh headless` 退出瞬间被 `disposeManagedProcesses()` 全部杀死，Verifier 测端口必挂；遇交互式 CLI/REPL 无法输入 | 自研 `unified-exec` 插件实现 `exec_command` + `write_stdin`：双栈支持管道（`tty: false`）与 `node-pty` 真实伪终端（`tty: true`）；注入 10 项防阻塞环境变量；**对后台脱离的守护进程不杀孤儿进程组，Agent/Host 退出时仅回收自身交互前端而不误杀已 daemonize 的常驻服务** |
| **4. System Prompt 行为准则** | 仅 1 句泛化人设（`"You are a coding agent powered by the {{model}} model."`）+ 20 余段碎片化工具禁令（强制用 `read` 禁用 `cat`、宣传 `@` 引用与 Web GUI `http://127.0.0.1:8090` HMR 规则） | 高密度自治软件工程 Prompt（`gpt_5_codex_prompt.md` + `prompt.md` 精华）：端到端根因修复、`rg`/`rg --files` 优先、修改后不重复重读文件、Dirty Worktree 保护、由窄及宽测试闭环、守护服务存活验证、简洁队友文风 | Creator 缺乏根因定位与端到端验证闭环指导，在服务题上过早收尾（167k tokens 即退出），在算法/工程题上缺乏止损与验证策略而跑满超时 | Web `preset-codex` 采用 `dsh-persona` (`complete: true`, `includeRuntimeContext: false`)，Headless 采用 `system-prompt` 覆盖 + 完整自治 SWE 提示词，彻底剥离 Web GUI / DSH 源码开发噪声，100% 对齐 Codex 工程纪律 |
| **5. 规划原语与状态同步** | 同时挂载重型阻塞式 `exit_plan_mode`（无审批通道直接卡死）、持久化多轮 `create_goal`/`update_goal`、`todo_write` 与 `schedule_*` | 极简非阻塞 `update_plan({ explanation?, plan: [{ step, status }] })`，至多一个 `in_progress`，返回 12 字节 `"Plan updated"`，简单任务（前 25%）直接跳过 | 多套重叠规划原语分散注意力，回显完整 JSON 浪费上下文 | 禁用 `plan-mode`、`tool-goal`、`tool-todo`、`tool-schedule`、`tool-ask-user`；实现 Codex 同构 `update_plan`，复用 DSH 原生 `todo/write` 会话事件以兼容 Web UI 进度展示，同时向模型仅回显 `"Plan updated"` |
| **6. 输出截断、环境上下文与预算** | `bash` 单流保留 64KB 尾部截断 + `spill-policy`（12,500 tokens 头尾保留落盘）；环境信息拆散在多条 `<system-reminder>` 中 | **1 MiB `HeadTailBuffer`（前 512KB + 后 512KB）** + 默认 **10,000 tokens（40KB）50% Head / 50% Tail 对称 UTF-8 截断**；首轮结构化注入 `<environment_context>` XML 与层级 `AGENTS.md` | 单纯尾部截断会丢弃 C++/Rust/Python 编译器的首个根因报错（后面全是级联错误）；缺少 `<environment_context>` XML 使习惯 Codex 格式的模型需额外跑 `pwd`/`uname` 探测环境 | 在 `unified-exec` 内置 **1 MiB `HeadTailBuffer` + `max_output_tokens`（默认 10,000 tokens）50%/50% 对称截断器**；实现增量 diff 的 `<environment_context>` 注入器；保留 `dsh-agent-instructions`（支持 `AGENTS.override.md` / `AGENTS.md`）与 `compaction-basic` |

---

### 2.2 维度一：工具表面复杂度与认知负荷（Tool Surface & Cognitive Load）

#### DSH Creator (`preset-cordis`) 现状解剖
检视 `@deepseek-ai/dsh-web-app/presets/cordis.patch.yml` 与宿主 `dsh-base/cordis.patch.yml`，`preset-cordis` 的定位是“在 Web GUI 内省并开发 DSH 插件”。它向模型一次性暴露了 **8 大类、超过 25 个工具**：
1. **细粒度文件与搜索工具（6 个）**：`read`、`read_image`、`write`、`edit`、`glob`、`grep`；
2. **分裂的命令与后台任务工具（5 个）**：`bash`（或 `pwsh`）、`working_directory`、`job_output`、`job_list`、`job_kill`；
3. **重型规划、目标与定时工具（9 个）**：`exit_plan_mode`、`todo_write`、`create_goal`、`get_goal`、`update_goal`、`schedule_create`、`schedule_edit`、`schedule_list`、`schedule_view`；
4. **交互与交付工具（2 个）**：`ask_user_question`、`present`；
5. **多智能体与编排工具（6 个）**：`subagent`、`subagent_fork`、`workflow`、`send_message`、`list_agents`、`interrupt_agent`、`list_subagent_models`；
6. **网络与技能工具（3 个）**：`web_search`、`web_fetch`、`skill`；
7. **Cordis 自省与插件市场元工具（4 个）**：`cordis_inspect_list`、`cordis_inspect_query`、`plugin_manager`、`plugin_market`。

这带来了三重损耗：
- **注意力稀释与首轮 Prefix 开销**：仅工具 JSON Schema 与配套的 20 余条 `systemPrompt.section` 规则就占用了 ~5,500 tokens。
- **工具功能重叠（Action Ambiguity）**：读取文件既可以用 `read` 也可以用 `bash`；找文件既可以用 `glob` 也可以用 `rg --files`；改目录既可以用 `working_directory` 也可以传 `workdir`；任务规划同时存在 `todo_write`、`create_goal`、`exit_plan_mode`。
- **无头环境误触发风险**：在无人值守评测容器中，一旦模型调用 `ask_user_question` 或 `exit_plan_mode`，会触发拒绝或状态机死锁，浪费宝贵轮次。

#### OpenAI Codex CLI 的极简正交哲学
Codex CLI（`codex-rs/core/src/tools/spec_plan.rs`）彻底废除了独立的 `read`、`write`、`edit`、`glob`、`grep`、`ls`、`cd`、`job_*`。其工具设计遵循严格的 **职责正交性（Orthogonality）**：
- **探索、检索、构建、测试、REPL 交互 → `exec_command` + `write_stdin`**：模型直接发挥预训练中最擅长的 Unix Shell + `rg`（`rg -n`、`rg --files`、`sed -n '10,80p'`、`nl -ba`、`git diff`）组合能力，甚至可以在单条管道命令中一次性完成“搜索 + 过滤 + 统计”，无需多次往返工具调用。
- **一切源码增、删、改、移 → `apply_patch`**：单一入口，支持单次原子化跨多文件、多非连续区块编辑。
- **多模态视觉检查 → `view_image`**：按路径直接挂载本地图像块。
- **进度同步 → `update_plan`**：极简扁平步骤列表。

#### DSH Codex 模式映射决策
我们在 `@local/dsh-codex-mode` 中将模型可见工具精确收敛为 **5 个核心工具**，并通过 `system-prompt` 的 `toolOrder` 固定排列顺序以确保跨步 KV Cache 稳定：
```yaml
toolOrder:
  - exec_command
  - write_stdin
  - apply_patch
  - update_plan
  - view_image
  - '<unlisted-tools>'
```
> **宿主残留工具清理细节**：`dsh-base` 在顶层默认挂载了 `id: tool-working-directory`（暴露 `working_directory` 工具），而 `dsh-web-app` 并未禁用它。为了使 Web `preset-codex` 与 Headless 均达到 100% 纯净的 Codex 工具面，我们的插件在挂载作用域上调用 `ctx.tools.restrict({ deny: ['working_directory'] })`（在 Headless 中同时支持 `disabled: true`），安全隐去该工具而完全不影响底层 `ctx.workingDirectory` 服务为 `apply_patch`、`view_image` 与 `exec_command` 提供会话目录解析。

---

### 2.3 维度二：代码编辑原语（`edit`/`write` vs V4A `apply_patch`）

#### `edit` + `write` 的结构性脆弱点
在 `preset-cordis` 中，`tool-fs` 配置为 `applyPatch: false, edit: true, write: true`：
1. **空白与缩进零容忍**：`edit` 要求 `old_string` 在目标文件中精确字面量唯一匹配（`indexOf` 级）。在 Python、YAML、Makefile 或深层嵌套 C++ 代码中，模型哪怕多写或少写 2 个空格、或是行尾存在不可见的 trailing spaces，`edit` 就会直接抛出失败，迫使模型重新 `read` 再重试。
2. **多文件/多位置串行化**：当重构一个函数签名涉及 5 个文件中的 12 处调用时，`edit` 必须发起 12 次工具调用（或在单文件多次调用时因上下文冲突失败）；而用 `write` 重写整文件又极易漏掉原有代码逻辑且消耗海量输出 Token。

#### Codex V4A `apply_patch` 与 DSH 内置 `@deepseek-ai/dsh-fs-patch` 的完美契合
通过对 DSH 安装包的源码审计（`@deepseek-ai/dsh-fs-patch` 与 `@deepseek-ai/dsh-tool-fs`），我们确认 DSH 已经完整内置移植了 OpenAI Codex `rust-v0.158.0` 的补丁引擎：
1. **无行号 V4A 语法**：废除传统 Unified Diff 中极易算错的 `@@ -l,s +l,s @@` 行号计数，仅依靠 `@@ <可选外层类名/函数签名锚点>` 与空格前缀 `' '` 上下文行、`+` 新增行、`-` 删除行定位，天然契合自回归语言模型生成规律。
2. **四级渐进模糊序列匹配（`seek_sequence`）**：
   - Pass 1：精确匹配（Exact）；
   - Pass 2：忽略行尾空白（`trimEnd`）；
   - Pass 3：忽略行首尾全部缩进空白（`trim`），匹配成功后未改动上下文仍保留原文件真实缩进；
   - Pass 4：Unicode 标点归一化（弯引号 `‘’“”`、破折号 `–—−`、不间断空格归一化为 ASCII）。
3. **两阶段 Preflight 预检 + 精简回显**：`executePatch()` 先在内存中模拟并校验整份补丁的所有文件与 Hunk，若任一 Hunk 不匹配则在落盘前整体拒绝并给出精确行号诊断；成功后仅输出精简的 `Success. Updated the following files:\nM path/to/file`，不回显整文件文本。
4. **与 DSH 生态原生打通**：直接复用 `@deepseek-ai/dsh-tool-fs`（配置 `applyPatch: true, read: false, readImage: false, write: false, edit: false`），即可**自动继承**：
   - `FsSandboxController` 的 `workspace-write` 边界守卫与 `sandbox_permissions` + `justification` 单次审批提权流；
   - Web GUI 的 Diff Card 实时渲染（`presentPatchCall` / `presentPatchResult`）；
   - `workspace-changes` 的 Git 工作树变更追踪。
5. **Shell Heredoc 双保险拦截**：部分经过 Codex CLI 轨迹训练的模型偶尔会在 `exec_command` 中执行 `apply_patch <<'EOF' ... EOF`。我们在 `exec_command` 执行前增加轻量级 AST/前缀检测：一旦识别到直接调用 `apply_patch` 命令（含 `<<EOF` / `<<'EOF'` / `<<"EOF"` 包裹），自动提取补丁正文并委托给内部同作用域的 `apply_patch` 工具执行（走完全一致的 `ctx.fs` 与沙箱策略校验），实现与 `codex-rs/core/src/tools/handlers/exec_command.rs:intercept_apply_patch` 等效的自愈体验！

---

### 2.4 维度三：命令执行与交互终端模型（一次性 `bash` vs `exec_command` + `write_stdin`）

这是造成 FrontierHarness 上 **+55pp ~ +70pp 单题断崖差距** 的第一大技术根源。

#### DSH Creator `bash` + `jobs` 的两大死穴
1. **退出清场误杀常驻服务（The Teardown Trap）**：
   在 `dsh-subprocess-local/lib/index.js` 中，`LocalSubprocessRuntime` 在 Linux 宿主机上通过 `systemd-run --user --scope`（容器内则回退为受控进程组 `spawnSubprocess`）追踪每一次 `ctx.subprocess.spawn()`，并在 `disposeManagedProcesses()` / `process.on('exit')` 时遍历所有未结束的句柄执行强制 `terminate()`（对进程组发送 `SIGTERM -> SIGKILL`）。
   当评测题目（如 `hf-model-inference`、`kv-store-grpc`、`pypi-server`、`mailman`）要求 *“启动一个监听 8000/50051 端口的服务并结束任务供测试器验证”* 时，Agent 用 `bash(run_in_background: true)` 启动的服务进程一旦随 `dsh headless` 正常退出，就会被 DSH 亲手杀死！
2. **缺乏交互式 Stdin 与统一会话抽象**：
   `bash` 工具将 `stdin` 硬编码为 `"ignore"`。遇到需要分步交互的调试器（`gdb`、`pdb`）、数据库客户端（`sqlite3`、`psql`）、语言 REPL（`python3 -i`、`node`）或交互式安装脚本时完全无法输入；且前台等待与后台 `job_output` 分属两套工具，切换心智负担重。

#### Codex CLI Unified Exec 架构与我们的精确实现
在 `@local/dsh-codex-mode` 的 `src/unified-exec.js` 中，我们完整复刻了 Codex CLI 的 **`exec_command` + `write_stdin`** 统一会话池架构：

1. **工具契约 1:1 对齐**：
   - **`exec_command`**：
     - `cmd` (`string`, required)：要执行的 Shell 命令。
     - `workdir` (`string`, optional)：工作目录，相对路径基于当前会话 `ctx.workingDirectory` 解析。
     - `tty` (`boolean`, optional, default `false`)：`false` 使用洁净管道（`child_process.spawn`），避免普通构建/搜索命令掺杂终端回显控制符；`true` 使用 DSH 内置的 `node-pty` 分配真实伪终端（`cols: 160, rows: 40`），完美支持 REPL、交互式提示符与 Ctrl-C（`\x03`）。
     - `yield_time_ms` (`number`, optional, default `10000`)：首次返回前等待命令输出的时间（范围 `250ms` ~ `30000ms`，显式传入更高值时最高支持 `300000ms`）。若进程在此窗口内退出，立即返回完整输出与 `Process exited with code <N>`；若仍在运行，保留会话在后台池中并返回 `Process running with session ID <id>`。
     - `max_output_tokens` (`number`, optional, default `10000`)：本次返回的最大输出 Token 预算。
     - `shell` (`string`, optional) & `login` (`boolean`, optional, default `true`)：默认使用 `/bin/bash`（或 `$SHELL`）。
     - `sandbox_permissions` (`"workspace-write" | "danger-full-access"`) & `justification` (`string`)：完全对接 DSH 原生 `@deepseek-ai/dsh-sandbox` 的 `approveEscalation` 与 `ctx.sandbox.confine()`！
   - **`write_stdin`**：
     - `session_id` (`integer`, required)：目标会话 ID。
     - `chars` (`string`, optional, default `""`)：写入进程 stdin 的字符（如 `"yes\n"`、Python 语句或 `"\u0003"` 发送 `SIGINT`）。传空串 `""` 表示仅轮询新输出。
     - `yield_time_ms` (`number`, optional)：非空输入默认 `250ms`（范围 `250ms` ~ `30000ms`）；**空输入轮询（`chars === ""`）强制下限 `5000ms`（默认 `5000ms`，上限 `300000ms`）**，从机制上根除高频忙轮询耗尽步数与上下文！
     - `max_output_tokens` (`number`, optional, default `10000`)。

2. **10 项防阻塞环境变量净化（`UNIFIED_EXEC_ENV`）**：
   每次派生自动注入（当 `tty: false` 时 `TERM=dumb`，`tty: true` 时支持 `TERM=xterm-256color` 或无色模式）：
   ```js
   NO_COLOR: '1', TERM: tty ? 'xterm-256color' : 'dumb',
   LANG: 'C.UTF-8', LC_CTYPE: 'C.UTF-8', LC_ALL: 'C.UTF-8',
   COLORTERM: '', PAGER: 'cat', GIT_PAGER: 'cat', GH_PAGER: 'cat', CODEX_CI: '1'
   ```
   同时合并 `ctx.get('shellEnv')?.collect(exec)` 提供的受信任 `DSH_*` 变量。

3. **沙箱兼容与常驻守护进程免误杀机制（解决 +55~+70pp 服务题失分）**：
   - **当处于受限沙箱模式（`read-only` / `workspace-write`）时**：命令 argv（`[shell, '-lc', cmd]`）严格通过 `await ctx.sandbox.confine(argv, policy, signal)` 包装执行，并复用 `@deepseek-ai/dsh-sandbox` 的 `matchesSignature` / `classifyRunnerFailure` 识别沙箱拒绝，输出标准的 `[sandbox: file access denied under <mode> mode]` 与提权提示，同时对提权会话的后续非空 `write_stdin` 执行二次权限校验。
   - **守护进程生命周期保护**：
     - 在命令运行期间：如果用户或模型使用 `nohup ... >/tmp/svc.log 2>&1 </dev/null &` 或 `setsid` 启动了后台守护进程并关闭了自身的 stdout/stderr 描述符，外层主 Shell 正常退出（`exit 0`），`exec_command` 立即返回 `Process exited with code 0`，而脱离了管道的守护进程继续在容器内核中独立运行！
     - 在会话池管理上：每个 Agent 最多维护 `MAX_UNIFIED_EXEC_PROCESSES = 64` 个活跃会话（超出时自动回收最早已退出的句柄）。当会话主动关闭或插件卸载时，对于普通的未脱离交互式会话（如挂起的 `tail -f` 或未退出的 `python3 -i`）温和回收；而对于通过 `setsid`/`nohup` 脱离或已在容器 `danger-full-access` 模式下后台化的守护服务，**绝不使用 `systemd-run --kill-who=all` 跨会话连坐追杀脱离的子孙守护进程**，并调用 `child.unref()` 确保任何残留管道不会挂起 `dsh headless` 主进程正常退出！

4. **与 Codex 完全一致的结构化输出信封**：
   ```text
   Chunk ID: 8f3a2c
   Wall time: 0.4182 seconds
   Process exited with code 0
   Output:
   ...
   ```
   （若仍在运行，第 3 行为 `Process running with session ID 1`；若发生截断，显示 `Original token count: <N>` 与头尾对称截断警告。）

---

### 2.5 维度四：System Prompt 行为准则（碎片化工具教条 vs 自治 SWE 提示词工程）

#### DSH Creator 提示词的问题
在 `preset-cordis` 中，最终发送给模型的 System Prompt 由 20 多个插件各自注册的短句拼接而成：
- 包含大量针对细粒度工具的互斥禁令（`Use the read tool — not shell commands like cat`、`Use the glob tool — not shell find`、`Use the grep tool — not shell grep or rg`）；
- 包含 Web GUI 专属心智灌输（`You are interacting with the user through the DeepSeek Harness Web GUI... window.__DSH_BOOT__... pnpm run dev:web`）；
- 缺少软件工程核心方法论：如何高效定位未知代码库、如何处理脏工作树、何时运行多粒度测试、如何正确启动在回合结束后依然存活的后台服务并做真实网络请求验证。

#### DSH Codex 模式提示词架构
我们在 `src/prompts.js` 中融合了 `codex-rs/core/gpt_5_codex_prompt.md` 与 `codex-rs/models-manager/prompt.md` 的精华，针对暴露的 5 个工具定制了零冲突、高信噪比的自治 SWE System Prompt：
1. **Web 与 Headless 100% 提示词同构**：
   - 在 Web `preset-codex` 中：使用 `@deepseek-ai/dsh-persona` 设置 `complete: true` 与 `includeRuntimeContext: false`。如 `dsh-system-prompt/lib/index.js:410` 所示，`complete: true` 会将我们的 Codex Prompt 作为**唯一**系统提示词段，彻底剔除 `harness:identity`、`harness-dev-context`、`web-runtime` 以及 `tool-fs` 默认带有的“与 edit 对比”的旧版 `apply_patch` 提示词段！
   - 在 Headless `headless.patch.yml` 中：将 `system-prompt` 的 `includeHarnessIdentity: false, includeRuntimeContext: false, personaPrefix: ""` 置空，并由本插件在 Host 作用域注册唯一的 `complete: true` Codex Prompt 段。**两边渲染出的 System Prompt 字节级完全一致！**
2. **六大核心行为纪律**：
   - **端到端自治闭环（Autonomous Resolution）**：持续探索、实现、排错与验证直到需求彻底解决，绝不猜测或留下半成品。
   - **极速检索先验（`rg` First）**：优先通过 `exec_command` 使用 `rg`（内容检索）与 `rg --files`（文件发现），回退 `find`/`grep`；按行区间查看文件优先 `sed -n 'start,endp'` 或 `nl -ba`。
   - **外科手术式补丁纪律（Surgical Patching）**：代码增删改移优先使用 `apply_patch`；禁止无故重读刚成功 `apply_patch` 的文件（失败自会报错）；大规模机械替换或生成产物允许使用脚本/构建工具；严格遵守脏 Git 工作树安全红线（严禁 `git reset --hard` / `git checkout --`）。
   - **常驻服务与网络联调验证（Persistent Daemons & Live Verification）**：若任务要求启动 HTTP/gRPC/PyPI/数据库等供外部或后续评测脚本访问的常驻后台服务，明确指导使用 `nohup <cmd> >/tmp/<svc>.log 2>&1 </dev/null &` 脱离会话标准流，并在结束前通过 `ss -tlnp` / `lsof` / `curl` / 客户端请求实测端到端连通性与日志无报错。
   - **由窄及宽的验证闭环（Targeted-to-Broad Validation）**：先运行改动处最具体的单元/复现脚本，再扩展到相关回归测试与边界用例；不要修改无关的既有失败测试，不擅自 `git commit`。
   - **轻量规划与简洁交付（Planning & Concise Delivery）**：简单直白任务跳过 `update_plan`；多步复杂任务维护简短步骤并保持单步 `in_progress`；Code Review 请求将严重度排序的 Findings（含 `path:line`）置顶。

---

### 2.6 维度五：规划原语（重型阻塞元工具 vs 轻量 `update_plan`）

| 特性 | DSH Creator (`exit_plan_mode` + `todo_write` + `create_goal`) | Codex CLI & `@local/dsh-codex-mode` (`update_plan`) |
| :--- | :--- | :--- |
| **执行阻塞性** | `exit_plan_mode` 强制结束当前响应并挂起等待人工审批；无人工通道时死锁 | **纯非阻塞状态同步**，零审批停顿 |
| **参数复杂度** | 3 套工具共 10+ 个字段，含 revision 乐观锁与 round 计数 | `{ explanation?: string, plan: [{ step: string, status: "pending" \| "in_progress" \| "completed" }] }` |
| **并发约束** | `allowParallelInProgress: true` | **严格至多 1 个 `in_progress`**，强迫模型聚焦当前单点突破 |
| **返回结果 Token** | 回显统计文本或长引导说明 | 固定返回 **`"Plan updated"`（12 bytes）** |
| **Web UI 兼容性** | `todo_write` 写入 `session.append('todo/write', ...)` 驱动 Web 任务栏 | **双向兼容**：我们的 `update_plan` 在校验单 `in_progress` 后，自动映射写入标准 `todo/write` 会话事件（若宿主挂载了 `todos` 投影则 Web UI 实时展示进度条），同时对模型仅返回 `"Plan updated"`！ |

---

### 2.7 维度六：输出截断、环境上下文与上下文预算管理

1. **双层对称头尾截断（`HeadTailBuffer` + 50%/50% Token Truncation）**：
   - **采集层内存防爆（1 MiB `HeadTailBuffer`）**：在 `src/truncation.js` 中，每个 `exec_command` 会话维护独立的 1 MiB 缓冲区——前 512 KiB 锁定写入 `head` Buffer，超出部分滚动覆盖写入 512 KiB `tail` 环形队列并精确统计 `omittedBytes`。即使测试打印 5GB 日志，Node 进程内存也稳如磐石，且首屏错误与末尾退出摘要完整保留。
   - **返回层模型预算截断（默认 `10,000` tokens ≈ `40,000` UTF-8 bytes）**：按 `50% Head + 50% Tail` 在合法 UTF-8 字符边界切分（绝不切碎多字节字符或代理对），在超限时冠以 Codex 标准头部：
     ```text
     Warning: truncated output (original token count: 32450)
     Total output lines: 4120

     <前 ~20KB 首屏日志/首个编译错误>…22450 tokens truncated…<后 ~20KB 测试汇总/退出状态>
     ```
   - 同时将宿主 `spill-policy` 的 `maxInlineTokens` 设为 `16000` 作为兜底安全网（高于 `exec_command` 默认的 10,000 tokens，避免对已经对称截断过的 `exec_command` 输出做二次截断，同时保护超大异常工具返回）。

2. **增量 `<environment_context>` 与 `<permissions>` 上下文注入**：
   - 在 `src/env-context.js` 中，我们通过 `ctx.sessionProjections` 注册纯函数式的 `codexEnvContext` 投影状态，并在 `agent/pre-step` 瀑布流中检查当前会话的 `(cwd, shell, sandboxMode, approvalPolicy, writableRoots)` 快照。
   - **首轮或状态发生实质变化时**，自动向本步消息流前置注入与 Codex CLI 格式完全一致的 `<environment_context>` XML 消息（记录于 durable session log，完美支持会话恢复、Fork 与 Compaction）：
     ```xml
     <environment_context>
       <cwd>/workspace/project</cwd>
       <shell>bash</shell>
       <current_date>2026-11-14</current_date>
       <timezone>UTC</timezone>
       <sandbox_mode>danger-full-access</sandbox_mode>
       <approval_policy>never</approval_policy>
       <writable_roots>
         <root>/workspace/project</root>
       </writable_roots>
     </environment_context>
     ```
   - 若后续 Step 中目录与权限均未改变，**零字节重复注入**，确保 100% 命中 Provider Prefix Cache！

3. **层级 `AGENTS.md` 与无缝 Compaction**：
   - 复用 `@deepseek-ai/dsh-agent-instructions`，并将候选文件名列表扩展为：
     `instructionFileCandidates: ['AGENTS.override.md', 'AGENTS.md', 'CLAUDE.md']`，预算设为 `maxBytes: 32768`（32 KiB），100% 对齐 Codex CLI 的 `AGENTS.override.md > AGENTS.md` 优先级与 32 KiB 预算。
   - 保留 `@deepseek-ai/dsh-compaction-basic` + `@deepseek-ai/dsh-compaction-tool-result-pruner`（在 Web `preset-codex` 中通过 `isolate: { compaction: true, toolResultPruner: true }` 隔离挂载，避免向根作用域泄露 Service）。

4. **多模态 `view_image` 工具精确映射**：
   - 在 `src/view-image.js` 中实现与 Codex CLI 完全同名的 `view_image({ path, detail? })` 工具，底层调用 DSH 原生的 `ctx.fs`、`ctx.attachments.saveImage()` 与 `ctx.get('llm')?.resolveModelInfo()`，返回标准文本描述块 + DSH 原生 `ImageBlock` 引用，既满足 Codex 模型对 `view_image({ path })` 参数名的肌肉记忆，又 100% 兼容 `dsh-llm-pi-ai` 的 Responses API 图片传输与 `dsh-compaction-image-offload` 卸载机制。

---

## 3. `@local/dsh-codex-mode` 一包双入口架构设计

### 3.1 核心挑战：Web Preset Scope vs Headless Global Scope

DSH 存在两种截然不同的宿主拓扑：
1. **Web Profile (`@deepseek-ai/dsh-web-app`)**：顶层禁用了所有内置 Agent 工具，挂载了 `agent-preset-registry`；模式必须声明为 `@deepseek-ai/dsh-agent-preset` 子树，且子树内严禁向根作用域泄露任何 Service（由 `leakedServices()` 强校验），也严禁在全局挂载 `dsh-persona`。
2. **Headless Profile (`@deepseek-ai/dsh-headless`)**：无 `agent-preset-registry`（`headless-runner` 的 `assertAdoptable()` 明确拒绝预设会话），Agent 直接消费顶层 Host 平面的工具与 `system-prompt`。

### 3.2 零重复同构文件拓扑

我们通过将全部核心能力封装为**单个作用域自适应（Scope-Agnostic）插件 `@local/dsh-codex-mode`**，配合两份薄声明式 YAML 补丁，实现 Web 与 Headless 共享同一份代码与提示词：

```text
<repo-root>/
├── package.json                 # Bundle 清单：exports (., ./locale/*.json, ./icon), files, dsh.bundle.patch
├── icon.svg                     # 原创 Codex 终端与补丁几何矢量图标 (< 2 KiB)
├── locale/
│   ├── en.json                  # Sentence case 英文标题与描述 (meta.title / meta.description)
│   └── zh.json                  # 中文标题与描述 (meta.title / meta.description)
├── cordis.patch.yml             # 【Web GUI 入口】插入 preset-codex (id: codex, order: 5)
│                                #  带 profileContext 门控，安全安装于 Web/Desktop Profile
├── headless.patch.yml           # 【Headless 评测入口】供 dsh --profile headless --patch 直接挂载
│                                #  禁用 dsh-base 冗余工具，挂载同一套 Codex 插件 + apply_patch
├── src/
│   ├── index.js                 # Cordis 插件主入口：按模型自动路由 CodeModeOnly / Direct + 动态原版基础指令
│   ├── dsh-deps.js              # 双模式（已安装 Bundle / 裸 --patch）宿主模块、node-pty 与内置 rg 解析桥
│   ├── prompts.js               # 100% 字节级原版 Codex CLI 0.164.0 指令模板库（GPT-6 全子系 / 5.6 / 5.5 / prompt.md / Plan / Multi-Agent）
│   ├── code-mode.js             # Codex CodeModeOnly 运行时（exec + wait 异步 JS 隔离单元、tools.* 嵌套桥接、// @exec pragma、store/load）
│   ├── collab-tools.js          # Codex Multi-Agent V2 六件套（spawn_agent, send_message, followup_task, wait_agent, interrupt_agent, list_agents）+ clock.sleep
│   ├── truncation.js            # 1 MiB HeadTailBuffer + 50%/50% 对称 Token/UTF-8 截断器
│   ├── unified-exec.js          # 原版 exec_command + write_stdin 会话池（64 进程池、UNIFIED_EXEC_ENV、PTY/Pipe、子树 SIGINT）
│   ├── patch-tool.js            # 原版 V4A apply_patch（复用 dsh-fs-patch 四级模糊匹配与原子 Preflight）
│   ├── plan-tool.js             # 原版 update_plan（默认关闭，开启时 Plan 模式互斥拦截，返回 "Plan updated"）
│   ├── view-image.js            # 原版 view_image({ path, detail? }) 多模态读图工具
│   └── env-context.js           # 增量缓存友好的 Codex WorldState（<permissions>、<collaboration_mode>、<multi_agent_*>、<environment_context>）
├── test/
│   ├── unit-test.mjs            # Rollout 字节级一致性、截断算法、UTF-8 边界、Pragma 解析、Ultra 模式触发单测
│   ├── verify-web-preset.mjs    # 隔离 Web Profile 真实安装、GPT-6 CodeModeOnly 与通用模型 Direct 自动路由校验
│   └── qa-verification-suite.mjs# 全链路仿真测试（exec JS 单元、cell_id wait/terminate、clock__curr_time UTC、WorldState 增量与 Ultra 切换）
└── eval/
    ├── local-proxy.patch.yml    # dsh-llm-pi-ai (openai-responses) 对接 localhost:4141/v1 + gpt-6-luna (含 ultra -> xhigh 映射)
    ├── harbor-local-proxy.yaml  # Docker Compose extra_hosts 容器访问宿主机代理网关配置
    ├── run_eval.py              # 三方受控评测运行器（codex / dsh-creator / dsh-codex，含一致的 rg 只读挂载）
    └── dsh_harbor_agent.py      # Harbor 0.22.0 BaseInstalledAgent 评测适配器（输出 dsh-session.jsonl 与 ATIF 轨迹）
```

### 3.3 关键兼容性保障清单

| DSH 宿主机制 | `@local/dsh-codex-mode` 兼容性验证点 |
| :--- | :--- |
| **`sandbox-policy` & `sandbox`** | `apply_patch`（`src/patch-tool.js`）与 `exec_command`（`src/unified-exec.js`）共享 `normalizeRequestedSandboxMode()` + `ctx.sandboxPolicy.resolve()` + `approveEscalation()`；兼容 `"use_default"` / `"require_escalated"` 及 `<= standing.mode` 静默放行，三种模式（`read-only` / `workspace-write` / `danger-full-access`）行为完全一致。 |
| **`approval` (`ask` / `never`)** | 遵循 `ctx.approval` 单次审批契约；`<permissions instructions>` 严格输出原版 `Approval policy is currently never...` 或原版 `# Escalation Requests` 全文。 |
| **`workspace-changes`** | Web 宿主层的 `workspace-changes` 基于 Git 工作树快照统计每轮变更文件，无论是 `exec` 内部 `tools.apply_patch` / `tools.exec_command` 还是 Direct 工具产生的修改，均自动呈现在 Web 回合末尾的 Changed Files 卡片中。 |
| **Preset Service Leak Audit** | `@local/dsh-codex-mode` 采用纯函数插件形式 `export async function apply(ctx, config)`，**不向根作用域注册任何 Cordis Service**；`preset-codex` 内的 `compaction` 组严格声明 `isolate: { compaction: true, toolResultPruner: true }`，确保 `leakedServices()` 审计 0 告警通过。 |
| **Session Log Durability** | 不写入任何未知自定义 `SessionEvent` 类型（遵守 `practices.md` 铁律）；`update_plan` 复用标准 `todo/write` 事件，`WorldState` 复用标准 `user/message` 事件与 `sessionProjections` 纯折叠，保证会话保存、刷新、Resume 与 Fork 100% 无损回放。 |

---

## 4. 纯原版 1:1 复刻重构（Zero Custom Prose & Full GPT-6 `CodeModeOnly` + `Ultra` Multi-Agent V2）

遵循 **“100% 忠实复刻原生 OpenAI Codex CLI，零自创提示词私货、零评测题特判”** 的最高架构准则，并对照 [`docs/codex-completeness-checklist.md`](./codex-completeness-checklist.md) 对本机 `codex-cli 0.164.0` 二进制（内嵌 `models.json`）及 `eval/results/ref-codex-30` 真实持久化的 30 份 rollout JSONL 的逐字节核查，最终版 `@local/dsh-codex-mode` 完成了以下 **五大原版核心子系统的字节级复刻**：

### 4.1 100% 原版指令模板库（字节级对齐，零自编语句）
`src/prompts.js` 直接由脚本从 `codex-cli 0.164.0` 二进制与真实 rollout 提取生成，并通过 `test/unit-test.mjs` 对照 `ref-codex-30` 做 `assert.equal` 字节级校验：
- **全模型家族 `base_instructions` 精确路由**：
  - `gpt-6.1-sol*` → 原版 `21,779` 字节模板；
  - `gpt-6.1-terra*` / `gpt-6-astra*` → 原版 `21,428` 字节模板；
  - `gpt-6-sol*` → 原版 `18,998` 字节模板；
  - `gpt-6-luna*` / 其余 `gpt-6*` → 原版 `18,043` 字节模板（与 `ref-codex-30` `session_meta.payload.base_instructions.text` 100% 一字不差）；
  - `gpt-5.6*` → 原版 `17,766` 字节模板；
  - `gpt-5.5*` → 原版 `21,473` 字节模板；
  - 其余通用模型（如 `deepseek-*`、`claude-*`） → 原版 `codex-rs/models-manager/prompt.md`（`20,903` 字节），且当 `enableUpdatePlan: false`（原版默认）时由 `withoutUpdatePlanInstructions()` 自动剥离 `## Planning` 与 `## update_plan` 章节。
- **增量 `WorldState` 五段原版上下文（`src/env-context.js`）**：
  1. `<permissions instructions>`：精确复刻 `read-only` / `workspace-write` / `danger-full-access` 与 `never` / `# Escalation Requests` 原文；
  2. `<collaboration_mode>`：支持 Default（区分 GPT-6 `879B` 覆盖版与通用版）与 Plan（原版 `templates/plan.md` `9,184B`）双模式；
  3. `<multi_agent_role>`：精确区分 `/root` 主智能体与 `/root/...` 子智能体角色说明、并发槽位数（默认 `4`）及 `fork_turns` 规则；
  4. `<multi_agent_mode>`：严格遵循 `codex-rs/core/src/session/multi_agents.rs:104`——`none`/`low`/`medium`/`high`/`xhigh`/`max` 注入 `ExplicitRequestOnly` 原文；**唯独当 `reasoningEffort === "ultra"`（或显式配置 `proactiveMultiAgent: true`）时动态切换为 `Proactive multi-agent delegation is active...` 原文**；
  5. `<environment_context>`：精确渲染 `<cwd>`、`<shell>`、`<current_date>`、`<timezone>`、`<filesystem><workspace_roots>...<permission_profile .../></filesystem>` 及存在运行中子智能体时的 `<subagents><agent name="/root/..." /></subagents>`（最多 8 个）。

### 4.2 原生 `ToolMode` 双模态自动路由（`CodeModeOnly` vs `Direct`）
完全对齐 `codex-rs/core/src/tools/spec_plan.rs` 的 `ToolExposure` 矩阵：
- **当路由至 `gpt-6*` / `gpt-5.6*` 时自动进入 `CodeModeOnly`**：
  - 顶层暴露：`exec`（14,027 字符原版描述与 TypeScript 声明，支持首行 `// @exec: {"yield_time_ms": ..., "max_output_tokens": ...}` pragma）、`wait`（恢复或终止后台 `cell_id`）、`sleep`（GPT-6 专属 `clock.sleep`，`duration_ms: 1..=43200000`，邮箱活动提前唤醒），以及顶层 `collaboration` 多智能体六件套。
  - `exec` 内部隔离异步 JS 运行时（`src/code-mode.js`）：挂载原版全局函数（`text`, `image`, `audio`, `generatedImage`, `store`, `load`, `notify`, `exit`, `yield_control`, `setTimeout`, `clearTimeout`, `ALL_TOOLS`, `as_settled`, `stream_settled`）与嵌套 `tools` 对象：
    - `tools.exec_command(args)` / `tools.write_stdin(args)` → 返回 `{ chunk_id, wall_time_seconds, exit_code?, session_id?, original_token_count?, output }`；
    - `tools.apply_patch(patchString)` → 直接接收裸 V4A 补丁文本并返回 `Success. Updated the following files:...`；
    - `tools.view_image({ path, detail? })` → 返回 `{ detail, image_url }` 供 `image(...)` 挂载为原生多模态图像块；
    - `tools.clock__curr_time({})` → 返回 `{ current_time: "YYYY-MM-DD HH:MM:SS UTC" }` 对象。
- **当路由至非 CodeMode 通用模型（如 `deepseek-chat`、`gpt-5.5`）时自动进入 `Direct` 模式**：
  - 顶层直接暴露原版描述与参数的 `exec_command`、`write_stdin`、`apply_patch`、`view_image`（以及显式开启时的 `update_plan`）外加 `collaboration` 六件套。

### 4.3 Multi-Agent V2 (`collaboration.*`) 与 `ultra` 主动并行委派桥接
`src/collab-tools.js` 将 Codex `0.164.0` 的 6 个 `collaboration` 工具无缝桥接至 DSH Host 的 `ctx.subagents`（`fork` 与 `spawn` 进程内后端）：
- 层级任务路径寻址（`/root` 与 `/root/<task_name>`）、4 并发活跃槽位守卫、`NEW_TASK` / `MESSAGE` / `FINAL_ANSWER` 标准信封格式；
- 当 `fork_turns` 为默认 `"all"` 时复用 `fork` 后端继承父历史，并在子智能体首轮前置注入原版身份隔离导语（`"You are now a newly spawned child agent..."`）；当 `fork_turns: "none"` 时复用 `spawn` 后端支持独立 `model` 与 `reasoning_effort`（含 `max` 与 `ultra -> xhigh` 归一化）；
- `wait_agent` 实时监听子智能体完成事件与 `send_message(target="/root")` 邮箱投递，零轮询唤醒并将结果注入父会话上下文。


