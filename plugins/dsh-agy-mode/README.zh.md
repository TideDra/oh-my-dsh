# dsh-agy-mode

[English](README.md) · [逻辑对照](docs/agy-1.5.30-logic.md) · [实现核对](docs/agy-1.5.30-source.md) · [逆向核验工具](tools/agy1530/README.md) · [逐题评测](eval/results/agy-1.5.30-logic.md) · [前一轮验收](docs/agy-1.5.30.md)

**Antigravity** 是 DSH 中独立的 Agent 预设。本次以 Google Antigravity CLI **1.5.30** 为参考，在 Linux x64、DSH `0.2.3-alpha.4` 上验证。开发阶段保留包版本 `1.0.1`，用 Git 提交区分实现。

本次复查结合了 Go 函数、行号、接口方法表、字段标签和内嵌 Python 的静态解析，以及双端实际请求。修订覆盖文件编码和边界、工具参数校验、工作流预算、任务取消、Swarm 分工与切模、压缩和回放。完整 Go 源码没有公开，可验证范围与保留的 DSH 差异见[实现核对记录](docs/agy-1.5.30-source.md)。[1.5.31 的变化](docs/analysis/agy-1.5.31-delta.json)单独列出。

最新一轮沿原生停止原因、重试、工具批处理、后台任务和工作流历史的分支与 DSH 实现核对。消息何时交给模型、工具是否执行和文件实际写到哪里都有对应的隔离回归。可生成[离线对照页](tools/agy1530/README.md#reproduce-the-decision-study)查看同一输入下的两侧决策。

## 使用

在本插件目录执行安装命令。命令会修改指定的 DSH Profile。

```bash
dsh plugin --profile web add "$PWD"
```

新建会话后选择 **Antigravity**，模型和推理强度仍在 DSH 原有菜单里配置。默认使用 **AGY Auto**。输入框中的切换按钮和 `/agy-mode plan`、`/agy-mode auto`、`/agy-mode status` 共用会话状态。Plan 会在发给模型的请求里加上原生 `/plan` 前缀和展开内容。标题、搜索、用户气泡保留原始文本。

已配置模型的 Headless 可直接加载同一套实现。

```bash
dsh --profile headless --patch ./headless.patch.yml "检查当前工作区的改动"
```

## 行为与兼容范围

默认主会话按原生顺序声明 15 个工具，含 `update_steps`。结构化输出额外声明 `finish`。Research 使用 6 个原生工具，Swarm worker 单独使用协作指令与共享看板工具。测试核对系统提示、工具定义、模型签名、调用 ID、用户信封、压缩和工具输出。归一化范围和已知差异见[验收说明](docs/agy-1.5.30.md)。

- 认证、模型路由、权限、会话持久化及 Web 问答界面沿用 DSH。预设不安装全局 fetch 拦截器，已有的提供商流式处理仍由提供商负责。
- [兼容插件](../dsh-agy-compat)负责与 Exa、AgentTeams、DSH Skills、Schedule 的集成。[进展提醒](../dsh-agy-progress)独立提供。原生协议对照使用未加扩展的预设。
- 命令与 Python 工作流沿用宿主执行策略。显式守护进程可在 CLI 结束后继续运行。普通任务和临时工作区由所属会话或工作流负责清理。
- 新 Web 及 Desktop 会话默认使用 Profile 下的 `agy/` 目录，兼容原有会话路径及 `AGY_APP_DATA_DIR` 配置。Headless 默认使用 `~/.gemini/antigravity-cli`。测试使用独立临时目录。
- `AGY_CLI_AUTO_COMPACT_OVERRIDE` 支持整数、`800K`、`0.5M` 和 `80%` 等写法。五款已验证 Gemini 的大窗口默认阈值为 512,000 tokens，实际阈值受模型窗口及 DSH 预留空间限制。压缩保持工具调用和结果配对。可通过 `AGY_JSON_SCHEMA` 传入包含本地引用的对象 Schema。搭配 DSH 的 `--json` 使用，从 `finish` 对应的 `tool_result.result` 读取结果。只有工具调用时，普通文本输出可能为空。
- 子模型、搜索和图片生成依赖宿主提供的能力。插件没有内置 Google 图片生成服务，缺少后端时会明确返回错误。

DSH 卸载预设后，已打开的会话及其子会话继续使用原有版本，直至会话关闭。同时使用两种预设时，请一并更新 AGY Mode、AGY Compat 和 Codex Compat。首次从旧版升级时，完整重启一次 Web 后端以清除进程里已有的旧函数引用。

## 隔离验证

在本目录使用 Node 22 及以上、DSH、Python 3、Git。DSH 不在 PATH 时设置 `DSH_RUNTIME_ROOT`。真实 PTY 用例需要 Docker，浏览器验证需要 Playwright 与 Chromium。

```bash
export AGY_BIN=/absolute/path/to/agy-1.5.30
AGY_REQUIRE_NATIVE=1 npm test
npm run test:pty
npm run test:browser
```

在完整仓库中运行 `npm run test:lifecycle`，可在隔离 Web 环境中复测两种预设、两个兼容插件和 Auto。测试覆盖旧会话保留、插件禁用与恢复、切换后的首轮工具列表和本地 `schedule_list` 返回值。

运行 `npm run test:logic` 复查决策、回放和结构化校验。运行 `npm run test:source` 复查工具、工作流、摘要、Swarm 和工件。`npm run test:pty` 需要 Linux x64、Docker、`DSH_RUNTIME_ROOT` 和 `python:3.13-slim-bookworm`，在禁网容器内对比真实 PTY。静态核验只需指定的 CLI 文件和[分析依赖](tools/agy1530/requirements.txt)。

未配置原生二进制时，`npm test` 会标明仅测试 DSH 的部分。`npm run test:native` 强制检查参考版本。浏览器测试可指定 `PLAYWRIGHT_CORE_PATH`、`CHROMIUM_PATH` 和可选的 `SCREENSHOT_DIR`。

`npm run test:smoke`、`npm run test:live-web` 和 `node eval/test-gemini-bridge.mjs` 会使用本地 4141 端口的模型服务。Web 实测在隔离环境加载同仓库的 Copilot 适配器。历史 30 题结果见[旧版报告](docs/benchmark-report.md)，本版 10 题的复跑方式见[评测说明](eval/README.md)。

[MIT](LICENSE)
