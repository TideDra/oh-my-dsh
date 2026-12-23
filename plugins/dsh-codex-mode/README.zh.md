# dsh-codex-mode

[English](./README.md) | 简体中文

面向 **DeepSeek Harness (DSH)** 的 **OpenAI Codex CLI (`codex-rs` `rust-v0.177.4`) 适配预设包**。同时提供 Web / Desktop 独立预设模式（`preset-codex`）与 配套的 CLI 无头覆盖补丁（`headless.patch.yml`）。

安装本插件包后，只会在 DSH 中新增一个与 `Standard`、`Creator` 平级隔离的 **`Codex`** 模式——**完全不改动全局模型下拉框，也不影响任何原有预设模式的行为**。

维护范围为 `gpt-6.1-sol`、`gpt-6.1-terra` 和 `gpt-6.3-astra`。以下旧版评测只作历史记录。Ultra 在这三个型号上使用 `xhigh`，GPT‑6.3 的 Persistent 使用 `disabled` 和独立的任务预算。WebSocket 连接、重试与回退由 DSH 的模型提供商负责。

[1.1.1 协议对照结果与复跑方法](docs/wire-recheck-1.1.1.md)

Responses 适配器在首轮和续请求中均保留顶层 `tools` 中的原生 `web_search`。本地函数按原有逻辑编入 `additional_tools` 命名空间。是否启用联网搜索由提供商控制。

Host 兼容入口会在热加载后升级已有 Codex 会话仍持有的共享传输层。原生搜索保留在请求顶层，本地工具继续使用原有命名空间，取消和历史处理保持由预设负责。

---

## 核心特性

- 在 `workspace-write` 模式下，`.git` 继承工作区权限。实际沙箱权限由 DSH 执行。
- **按模型自动路由双工具形态（`CodeModeOnly` & `Direct`）**：
  - **GPT-6.1 / GPT-6.3 系列（`CodeModeOnly`）**：复刻原版 `exec` 异步 JS 编排沙箱 + `wait` + `sleep` + `request_user_input*`，内部挂载 `tools.exec_command`、`tools.write_stdin`、`tools.apply_patch`、`tools.view_image`、`tools.clock__curr_time`，支持单步内 `Promise.all` 并发读写与批量验证。
  - **其他通用模型（`Direct` 模式）**：针对 DeepSeek、Claude、Gemini 等模型自动路由至正交精简的直接工具集（`exec_command`、`write_stdin`、`apply_patch`、`view_image`）与原版 `prompt.md`。
- **完整 Multi-Agent V2 (`collaboration.*`) + 专属 `Ultra` 开关（默认关闭）**：
  - 完整复刻 `spawn_agent`（支持 `fork_turns: "all" | "none"` 共享前缀 KV Cache 与二级子委托）、`send_message`、`followup_task`（冷恢复续派）、`wait_agent`（父子/兄弟对称双向唤醒）、`interrupt_agent`、`list_agents`，并实现与 `codex-rs` 一致的 **Step 边界非阻塞自动排空邮箱（`agent/pre-step`）**，彻底消除盲目状态轮询。
  - 在输入框左下角工具栏提供 **`Codex` 模式专属的 `⚡ Ultra` 胶囊开关**（切回 `Standard`/`Creator` 自动隐藏）：**默认关闭（OFF）**，支持随时点击按钮或通过 `/ultra [on|off|status]` 动态切换主动多智能体协作模式。
- **Unified Exec 统一终端会话池与反孤儿进程保证（`exec_command` + `write_stdin`）**：
  - 同时支持管道（`tty: false`）与 `node-pty` 真实伪终端交互（`tty: true`），自动注入 10 项防卡死环境变量（`UNIFIED_EXEC_ENV`）与内置 `@vscode/ripgrep` (`rg`) 兜底；采用独立进程组并在销毁时严格执行 `killpg` 整组回收，**零僵尸进程、零宿主机孤儿泄漏**。
- **无行号 V4A 四级模糊匹配补丁（`apply_patch`）**：
  - 直接驱动 DSH 内置的 `@deepseek-ai/dsh-fs-patch` 四级递进模糊行匹配与多文件原子预检，并自动兼容拦截终端 `apply_patch <<'EOF'` 调用。
- **高缓存命中增量 `WorldState` 与双层对称截断**：
  - 采用 Codex 原版模型家族指令模板与增量哈希 Diff 的五段 `WorldState`（Prompt Cache 命中率稳定 `>90%`）；
  - 1 MiB `HeadTailBuffer`（前 512 KiB + 后 512 KiB）+ 10,000 tokens 50%/50% 头尾对称截断，配合 Codex 原版 90% 自动上下文压缩提示词。
  - Copilot 自动压缩按可用输入预算的 90% 触发。预算取模型总窗口减去模型最大输出，再与目录提供的最大输入（若有）取较小值。单次请求降低输出上限不会扩大该预算。

---

## FrontierHarness 30 道高区分度题目实测跑分

在 `frontier-harness-eval@v1.1.0` 分层抽样的 30 道高区分度 Linux 工程题上，与原生 `codex-cli 0.164.0` 及 DSH `Creator` 基线同并发受控实测结果如下（详尽逐题报告见 [`docs/benchmark-report.md`](./docs/benchmark-report.md)）：

| 被测系统配置 | 模型与推理档位 | 工具模式 | 30 题通过率 | 单题中位耗时 | 缓存命中率 |
| :--- | :--- | :---: | :---: | :---: | :---: |
| Baseline：DSH `Creator` (`preset-cordis`) | `gpt-6-luna` (`high`) | 35 个混杂工具 | `40.00%` (12/30) | `235.7s` | `95.81%` |
| Reference：原生 `codex-cli 0.164.0` | `gpt-6-luna` (`high`) | `CodeModeOnly` | `50.00%` (15/30) | `239.4s` | `96.10%` |
| **`dsh-codex-mode`（单智能体）** | `gpt-6-luna` (`high`) | `CodeModeOnly` | **`56.67%` (17/30)** | **`224.4s`** | **`97.23%`** |
| Reference：原生 `codex-cli 0.164.0` | `gpt-6.1-sol` (`ultra`) | `CodeModeOnly` | `73.33%` (22/30) | `135.6s` | `95.88%` |
| **`dsh-codex-mode`（Ultra 多智能体 V2）** | `gpt-6.1-sol` (`ultra`) | `CodeModeOnly` | **`83.33%` (25/30)** | **`162.5s`** *(同过题)* | **`95.42%`** |

---

## 安装与使用

### 1. 安装到 DSH Web / Desktop Profile

克隆仓库并通过 `dsh plugin` 安装到 `web` Profile：

```bash
git clone https://github.com/TideDra/dsh-codex-mode.git
dsh plugin --profile web add /path/to/dsh-codex-mode
```

安装完成后：
1. 在 DSH Web 界面新建会话，选择 **`Codex`** 预设模式；
2. 输入框左下角工具栏会显示默认关闭的 **`⚡ Ultra`** 开关，点击即可随时开启或关闭主动多智能体协作（也可输入 `/ultra on`、`/ultra off`、`/ultra status`）。
3. 在 GPT‑6.3 Astra 主会话中，点击 **Persistent** 或输入 `/persistent on`。如果默认模型是 Astra，新会话在发送第一条消息前就会显示按钮。用 `/persistent status` 查询状态，`/persistent off` 关闭。开关按会话保存，默认关闭，与 Ultra 互斥。切换到不支持的模型会关闭 Persistent。

Codex 异步提问使用 DSH 原生询问卡片。可以直接提交预选项、改选或自行输入。模型会继续工作，答复在下一步送达。若任务已经结束，答复会开启新一轮。收起卡片可稍后继续，关闭会放弃整组问题。[查看实测截图与验证步骤](docs/native-questions.md)

### 2. CLI Headless 无头模式单次执行

无需修改全局 Profile，直接通过 `--patch` 挂载同构补丁：

```bash
# 标准单智能体执行
dsh --profile headless --patch ./headless.patch.yml "定位并修复测试失败"

# 开启 Ultra 多智能体主动并行协作
DSH_REASONING_EFFORT=ultra dsh --profile headless --patch ./headless.patch.yml "全面审计并修复并发隐患"
```

Headless 单次任务的主代理结束后，驱动会停止该任务仍在运行的子代理，并最多等待 10 秒回收后代。若答案依赖某个子任务，应在提交最终答复前用 `wait_agent` 等到它返回。Web 会话仍允许子代理跨轮次完成和接收追加任务。

---

## 运行自动化测试套件

确保 `dsh` 在 `PATH` 中（或设置 `DSH_RUNTIME_ROOT` 指向 DSH 安装根目录）：

```bash
npm test
```

另可运行 `npm run test:questions`，用 Chromium 在隔离 Web 环境操作原生询问卡片。依赖和参数见[验证步骤](docs/native-questions.md)。

常规测试覆盖以下项目。
- `test/headless-shutdown.mjs`：隔离命令行退出、子进程组回收、嵌套代理与显式等待。设置 `CODEX_BINARY_PATH` 可同时对照原版 CLI，设置 `DSH_SHUTDOWN_BASELINE` 可对照旧插件目录。
- `test/unit-test.mjs`：对称截断、补丁拦截与原版模板字节级一致性校验
- `test/verify-web-preset.mjs`：隔离 Web Profile 安装、预设隔离性与 `Ultra` 开关切换测试
- `test/qa-verification-suite.mjs`：沙箱拦截、反孤儿 `killpg` 清理与 Multi-Agent V2 多轮冷恢复双向邮箱仿真
- `test/wire-payload-diff.mjs`：真实 `/v1/responses` 请求载荷抓包对账与 Web/Headless 字节级同构核验

---

## 开源协议

[MIT](./LICENSE)
