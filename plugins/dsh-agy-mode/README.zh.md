# dsh-agy-mode

[English](./README.md) | 简体中文

将闭源 **Google Antigravity CLI（`agy` `1.5.9`–`1.5.12`，内部引擎 `jetski/cortex`）** 1:1 零私货原版复刻为 **DeepSeek Harness (DSH)** 平级隔离预设包（`preset-agy`）与同构无头 CLI 补丁（`headless.patch.yml`）。

安装后将在 DSH Web 中新增与 `Standard`、`Creator`、`Codex` 完全平级隔离的 **`Antigravity`** 模式——**不修改全局模型下拉菜单，不污染任何其他预设**。

---

## 核心特性

- **100% 逐字节还原 XML `systemInstruction` 与轮次信封**：
  - 零私货拼装原版 10/11 段 XML 系统提示词（`<identity>`、`<artifacts>`、`<conversation_transcript>`、`<guidelines>`、`<communication_style>`、`<slash_commands>`、`<messaging>`、`<subagents>`、`<skills>`、可选 `<user_rules>` 与 `<user_information>`）。
  - 请求层自动包裹 `<USER_REQUEST>` + `<ADDITIONAL_METADATA>` + 按需 `<USER_SETTINGS_CHANGE>`（Prompt Cache 命中率 >95.6%），同时在 Web 聊天气泡与复制文本中自动剥离底层 XML 标签，保持界面清爽。
  - 仅在选中 `Antigravity` 预设时于输入框左下角渲染专属 **`AGY 自动 / AGY 规划`** 胶囊开关（支持点击切换或 `/agy-mode [auto|plan|status]`）。
- **完整还原 14 个原生工具契约（+ 条件第 15 工具 `finish`）**：
  - 严格保持原版工具顺序与大小写混合的参数 Schema（`read_file`、`run_command`、`manage_task`、`send_message`、`schedule`、`invoke_subagent`、`define_subagent`、`manage_subagents`、`write_file`、`edit_file`、`search_web`、`run_workflow`、`swarm`、`ask_question`，以及 `--json-schema` 下的 `finish`）。
  - **宿主生态智能协同**：当宿主挂载 Exa MCP 时自动隐藏 `search_web` 并透传 `mcp__exa__*`；当宿主挂载 `@nanmicoder/dsh-agent-teams` 时自动隐藏 `swarm` 及其内置技能并启用 `agent_teams_*`，同时完整保留宿主全局工具可用。
- **多模态双上限 `read_file` 与反汇编级 `media.CompressMedia` 对齐**：
  - 支持 `800` 行 / `46,080` 字节双上限 UTF-8 无损 `ByteOffset` 分页读取，并按反汇编常量精确实现多模态图片压缩（`maxWireBytes = 5 MiB`、`maxSide = 2000`、`Q = 85`、`128 KiB` 非透明 PNG 转 JPEG `<= 3/4` 判定）及 `max-media-attachments = 15` 窗口管理。
- **真实 PTY 终端、`IsDaemon: true` 守护进程存活与 `<SYSTEM_MESSAGE>` 响应式唤醒**：
  - `run_command` + `manage_task` 支持 `node-pty` 行缓冲交互与 `128 + signum` 信号退出码、`IsDaemon: true` 内核文件描述符解绑跨会话存活，以及非守护进程 `-pgid` 进程组防孤儿清理。
  - 完整支持后台长命令、`schedule` 定时器、Python 3 异步 `run_workflow` 及子智能体（`self`、6 工具只读 `research`、`image-generator`、自定义子智能体）的 `<SYSTEM_MESSAGE>` 事件唤醒。
- **自动截断续写、空输出自愈与 Checkpointer 上下文压缩**：
  - 还原原版 `MAX_TOKENS` 三次自动续写、空响应 `ERROR_MESSAGE` 自动恢复重试，以及 `10,240` 字节首尾对称截断落盘 + `/compact` Checkpointer 7 段式 `<CONTEXT_SUMMARY>` 压缩与双轨 `transcript.jsonl` 日志。

---

## FrontierHarness 30 题受控评测对标（`gemini-4-hydrogen` `xhigh`）

在同一套 30 道 `frontier-harness-eval@v1.1.0` 高区分度 Linux 工程评测题上（同时间窗、同容器、总并发 `<= 6`，详见 [`docs/benchmark-report.md`](./docs/benchmark-report.md) 与 [`eval/results/r2-variance-verification.md`](./eval/results/r2-variance-verification.md)）：

| 评测配置 | 模型与推理档位 | 30 题总通过率 | 28 道常规工程题通过率 | 单题中位耗时 | 缓存命中率 |
| :--- | :---: | :---: | :---: | :---: | :---: |
| 基线组：DSH `Creator` (`preset-cordis`) | `gemini-4-hydrogen` (`xhigh`) | `50.00%` (15/30) | `53.57%` (15/28) | `815.1s` | `94.08%` |
| 跨预设对照：`dsh-codex-mode` (`Direct`) | `gemini-4-hydrogen` (`xhigh`) | `63.33%` (19/30) | `67.86%` (19/28) | `629.5s` | `91.85%` |
| 官方对照：原版闭源 `agy 1.5.9`（同窗 Run 2） | `gemini-4-hydrogen` (`xhigh`) | `86.67%` (26/30) | **`85.71%` (24/28)** | `517.5s` | `95.75%` |
| **`dsh-agy-mode`（同窗纯正版 Run 2）** | `gemini-4-hydrogen` (`xhigh`) | **`80.00%`–`83.33%`** (24–25/30) | **`85.71%` (24/28，28 题逐题 100% 一致)** | **`486.6s`**（同过题几何比 `0.989x`） | **`95.60%`** |

---

## 安装与使用

### 1. 安装到 DSH Web / Desktop Profile

克隆仓库后通过 `dsh plugin` 安装到 `web` profile：

```bash
git clone https://github.com/TideDra/dsh-agy-mode.git
dsh plugin --profile web add /path/to/dsh-agy-mode
```

*（或直接在 DSH Creator 会话中让智能体通过 `plugin_manager` 安装 `/path/to/dsh-agy-mode`。）*

安装完成后：
1. 如果命令行安装插件时浏览器里已经开着 DSH 网页端，请按一次 **`F5` 刷新页面** 以挂载前端 UI 模块。
2. 在 DSH Web 新建会话，预设选择 **`Antigravity`**（推荐搭配 **`gemini-4-hydrogen`** `xhigh`）。
3. 输入框左下角将显示 **`AGY 自动 / AGY 规划`** 开关，可点击或输入 `/agy-mode plan` / `/agy-mode auto` 随时切换。

### 2. 命令行无头单次运行（Headless CLI）

无需修改任何全局 Profile，直接通过 `--patch` 挂载运行：

```bash
dsh --profile headless --patch ./headless.patch.yml "排查单测失败原因并修复验证"
```

---

## 自动化验证

```bash
npm test
```

---

## 开源协议

[MIT](./LICENSE)
