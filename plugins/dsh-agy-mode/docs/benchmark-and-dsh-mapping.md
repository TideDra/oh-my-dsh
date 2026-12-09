# FrontierHarness v1.1 Antigravity (`agy` CLI & SDK) 深度诊断、本地 `gemini-4-hydrogen` 无损桥接评测架构与 DSH 复刻映射蓝图

> **撰写角色**：`dsh-eval-architect`（Task `t2` — `analyze-benchmark-and-eval-setup`）  
> **基准数据源与验证环境**：
> - **官方公开榜单数据**：`https://frontierharness.org/api/summary`（62 题静态元数据）& `https://frontierharness.org/api/live`（21 套 Harness × 5 模型 × 62 题 × 4 Attempts = **26,040 个已完成 Trial**，本地归档于 [`eval/.cache/frontierharness-api/`](../eval/.cache/frontierharness-api/)）
> - **Harbor 源码与版本对比**：`harbor 0.22.0` 内置适配器 `antigravity_cli.py`（原面向 `agy 1.1.14`）& `antigravity_sdk.py` / `antigravity_sdk_runner.py`（锁定 `google-antigravity 0.1.9` wheel，最新官方 `0.1.23` wheel）vs 官方最新安装器拉取的 **`agy 1.5.9`**（榜单参评版为 `1.4.6`）
> - **本地受控评测套件**：[`eval/`](../eval/)（目标模型 `gemini-4-hydrogen` @ `http://localhost:4141/v1`，API Key `sk-1234`，`reasoning_effort = xhigh`，全局总并发硬上限 `<= 6`，零重复下载复用 `../dsh-codex-mode/eval/` 数据集与全部预拉取 Docker 镜像）

---

## 目录

1. [FrontierHarness v1.1 榜单 Antigravity 深度诊断](#1-frontierharness-v11-榜单-antigravity-深度诊断)
   - 1.1 榜单参评对象核查：`antigravity-cli` (`1.4.6`) vs `antigravity-sdk`（未上榜）与版本代际演进
   - 1.2 Harbor 内置 `antigravity_cli.py` 与 `antigravity_sdk.py` 源码级机制对比与五大坑点揭示
   - 1.3 全局 21 套 Harness 排行榜：准确率、超时率、耗时与 Token 消耗全景对比
   - 1.4 五大模型分列对标：`antigravity-cli` vs `deepseek-creator` vs `codex`（为何非原生模型上 `agy` 排名偏低？）
   - 1.5 任务类别、难度子集与 30 道高区分度抽样题（8 大工程维度 + 逐题胜负表）深度归因
2. [`./eval/` 本地受控评测基础设施架构](#2-homeuserprojectsdsh-agy-modeeval-本地受控评测基础设施架构)
   - 2.1 零重复下载数据集与预热镜像复用方案
   - 2.2 核心网关：`eval/gemini-bridge-proxy.mjs`（Gemini v1beta REST/SSE <-> OpenAI `/v1/chat/completions` 双向无损流式转换规范）
   - 2.3 实战抓包踩坑与两大关键协议发现（`role: "model"` 工具返回 & 多模态 `image_url` 上提 `role: "user"`）
   - 2.4 三套受控 Harbor Adapter（`agy-native` / `dsh-creator` / `dsh-agy`）与 `<= 6` 并发门禁验证结果
3. [原版 `agy 1.5.9` -> `@local/dsh-agy-mode` 零私货 1:1 架构映射指南（供 `t3`/`t4`）](#3-原版-agy-159---localdsh-agy-mode-零私货-11-架构映射指南供-t3t4)
   - 3.1 Cordis 平级预设隔离架构（Web `preset-agy` + CLI `headless.patch.yml` 100% 同构）
   - 3.2 原版 `agy` 核心子系统与 DSH 组件逐项映射矩阵
   - 3.3 `gemini-4-hydrogen` 在本地 `/v1/chat/completions` 上的三大物理边界注意事项
4. [评测运行与对标汇总标准操作手册（供 `t5`/`t6`/`t9`）](#4-评测运行与对标汇总标准操作手册供-t5t6t9)

---

## 1. FrontierHarness v1.1 榜单 Antigravity 深度诊断

### 1.1 榜单参评对象核查：`antigravity-cli` (`1.4.6`) vs `antigravity-sdk`（未上榜）与版本代际演进

通过对 `https://frontierharness.org/api/summary`、`https://frontierharness.org/api/live` 以及 Harbor `0.22.0` 内置适配器源码的完整交叉核查，首先厘清 `antigravity-cli` 与 `antigravity-sdk` 的精确关系与参评状态：

| 对比维度 | **`antigravity-cli` (`agy` CLI)** | **`antigravity-sdk` (`google-antigravity` Python SDK)** |
| :--- | :--- | :--- |
| **FrontierHarness v1.1 是否参评** | **是（21 个参评 Harness 之一，`id: "antigravity-cli"`）** | **否（未出现在 v1.0 或 v1.1 榜单的参评列表中）** |
| **榜单参评版本 / 当前最新版** | 榜单参评版本：**`1.4.6`**；官方 `install.sh` 当前最新版本：**`1.5.9`** | Harbor `antigravity_sdk_runner.py.lock` 锁定：**`0.1.9`**（2026-07-29）；PyPI 最新 wheel：**`0.1.23`** |
| **底层内核同源性** | 单文件 Go 原生编译二进制（265 MB，内部代号 `jetski` / `cortex`，内嵌完整 Agent Loop、工具执行器、SQLite 轨迹库与 `google-genai-sdk/1.77.0`） | Python Pydantic V2 声明式外壳 + 内置捆绑 **`google/antigravity/bin/localharness`**（129 MB Go 二进制，与 `agy` CLI 共享同一套 `jetski/cortex` 核心引擎，通过本地进程间协议通信） |
| **Harbor 接入命令与认证配置** | `agy --dangerously-skip-permissions --print-timeout 24h --add-dir "$PWD" --model <slug> [--effort <level>] --prompt=<instruction>`；写 `~/.gemini/antigravity-cli/settings.json`（`{"modelProvider": "gemini", "allowNonWorkspaceAccess": true, "experimental": {"skills": true}}`，非内置模型额外写入 `customModelsConfig.customModels`） | `uv run --script /installed-agent/run_agent.py`；构造 `LocalAgentConfig(model=ModelTarget(name=..., endpoint=GeminiAPIEndpoint(api_key=..., options=GeminiModelOptions(thinking_level=...))), policies=[policy.allow_all()])` |
| **默认暴露工具集差异** | **`agy 1.5.9` Headless 默认暴露 14 个工具**：`read_file`, `run_command`（含 `IsDaemon: bool`！）, `manage_task`, `send_message`, `schedule`, `invoke_subagent`, `define_subagent`, `manage_subagents`, `write_file`, `edit_file`, `search_web`, `run_workflow`, `swarm`, `ask_question`（注意：**已彻底移除旧版独立的 `list_directory` / `search_directory` / `find_file`**！） | SDK `CapabilitiesConfig.default()` 默认排除 `ASK_QUESTION` 与已废弃的 `LIST_DIR` / `SEARCH_DIR` / `FIND_FILE`，且 **`RunCommandConfig.enable_daemons` 默认为 `False`**（需显式开启才暴露 `IsDaemon`） |
| **自定义网关能力** | 原生支持环境变量 **`GOOGLE_GEMINI_BASE_URL`** + **`GEMINI_API_KEY`** | `antigravity_sdk_runner.py` 硬编码 `GeminiAPIEndpoint(api_key=api_key)` **未透传 `base_url`**（虽然 SDK `ModelEndpoint` 类本身有 `base_url` 字段） |

**关键代际演进发现（`agy 1.1.x` -> `1.4.6` [榜单] -> `1.5.9` [当前最新]）**：
从 `agy 1.5.9` 内嵌的官方 Changelog 字符串中，我们提取到了解释榜单表现与最新版能力跃迁的关键变更记录：
1. **原生接入 `gemini-4-hydrogen`（含 `xhigh`）与 `gemini-4-carbon`**：`1.5.x` 正式将 `gemini-4-hydrogen-{low,medium,high,xhigh}` 与 `gemini-4-carbon-{low,medium,high}` 加入 `GEMINI_API_KEY` 内置模型目录（`agy models` 可直接列出，无需走 `customModelsConfig`），并将 `--effort` CLI 枚举扩展为 `low|medium|high|xhigh|max`。
2. **修复 Headless `GEMINI_API_KEY` 模式下的后台守护进程存活（Daemon Survival）与默认 5 分钟超时**：Changelog 明确记载：*"Changed the default timeout for headless (`-p` / `--prompt`) runs from 5 minutes to unlimited... and **enabled daemon background commands in headless `GEMINI_API_KEY` sessions so background servers stay running after the turn finishes**."* —— 在早期版本中，`GEMINI_API_KEY` 会话未开启 `IsDaemon` 守护进程保留，导致常驻服务题（如 `hf-model-inference`、`kv-store-grpc`、`pypi-server`）在 Agent 退出时容易被连带回收！
3. **修复 `GEMINI_API_KEY` 多轮思维链与 `thoughtSignature` 丢失 Bug**：Changelog 明确记载：*"Fixed Gemini API (`GEMINI_API_KEY`) sessions dropping model thinking blocks from prior turns on subsequent user messages and failing to propagate thought signatures on text and thought parts."*

---

### 1.2 Harbor 内置 `antigravity_cli.py` 源码级审计与五大基础设施坑点

审计 `~/.local/share/uv/tools/harbor/lib/python3.13/site-packages/harbor/agents/installed/antigravity_cli.py`（共 1,283 行）发现，如果直接用 Harbor 原生 `antigravity-cli` 适配器跑 `gemini-4-hydrogen`（`xhigh`），会立刻触发 **5 个严重问题**（我们已在自定义受控适配器 `eval/dsh_agy_harbor_agent.py:AgyNativeAgent` 中全部修复）：

1. **`_REASONING_EFFORT_CHOICES` 过时拦截 `xhigh`**：Harbor 内置 `antigravity_cli.py` 第 33 行硬编码 `_REASONING_EFFORT_CHOICES = frozenset(("minimal", "low", "medium", "high"))`，传入 `reasoning_effort="xhigh"` 会在 `__init__` 直接抛出 `ValueError`；同时 `_model_is_known()` 未探测 `-xhigh` 后缀。
2. **Step Transcript 解析器丢弃全部 Token 统计（导致 Harbor `result.json` 中 `n_input_tokens = null`）**：`antigravity_cli.py` 第 971 行注释写着 *"Antigravity 1.1.x step transcripts do not expose token or cost data, so the corresponding AgentContext fields remain unknown"* 并直接 `return`！实际上 **`agy 1.5.9` 的 `transcript_full.jsonl` 在每一条 `PLANNER_RESPONSE` 记录上都已经完整写入了 `"input_tokens"`（非缓存新增输入）、`"cache_read_tokens"`（缓存命中输入）与 `"output_tokens"`（可见输出 + 思考 Token 总和）**！这也解释了为什么 FrontierHarness v1.1 `live.json` 中 `antigravity-cli` 有 23 个超时/中断 Trial 的 `input_tokens` 为 `null`。
3. **每个容器重复联网执行 `curl install.sh | bash`（拉取 99MB 压缩包 / 解压 265MB）**：30 题评测若每次现拉将浪费 ~3 GB 流量与大量 `agent_setup` 时间，甚至触发云端限流。通过只读挂载宿主机预拉取的 `.re-artifacts/agy-cli/agy` 到 `/opt/agy/agy` 并软链至 `$HOME/.local/bin/agy`，实现了 **0 字节重复下载、亚秒级 `install()`**。
4. **`Trial` 环境变量覆盖陷阱（`scoped_exec_env(agent.extra_env)`）**：Harbor 的 `Trial` 会在每次 `environment.exec()` 时把 `agent.extra_env` 强行覆盖在 `run(env=...)` 之上，且 `google-genai-sdk`（Go）在拼接 `GOOGLE_GEMINI_BASE_URL` 时会丢弃 URL 路径前缀（只保留 `scheme://host:port`）。我们通过在命令内显式导出 `GEMINI_API_KEY="trial=<trial_id>__sk-1234"` 并在桥接网关透明剥离 `trial=<trial_id>__` 标签，实现了并发容器下的精确单题请求归属与超时兜底 Token 对账。
5. **超时回收未加 `asyncio.shield`**：Harbor 在 `AgentTimeoutError` 取消协程时，若 `finally` 收集命令未包裹 `asyncio.shield(...)`，会导致超时题丢失 `transcript_full.jsonl` 与 `conversations/*.db`。

---

### 1.3 全局 21 套 Harness 排行榜：准确率、超时率、耗时与 Token 消耗全景对比

在 FrontierHarness v1.1 官方公开运行中（5 个 Baseten 托管开源权重模型：`GLM-5.3`、`GLM-5.3-Flash`、`DeepSeek-V4.1-Flash-1017`、`Muse Spark Open`、`Kimi-K3`，统一配置 `effort: "max"`，62 道题 × 4 次独立计分尝试 = 每个 Harness **1,240 个计分 Trial**，作弊审计 `lookup > 0` 强制判负），全部 21 套 Harness 的真实指标如下：

| 官方排名 | Harness ID | 参评版本 | 官方有效通过率 (`lookup=0`) | 原始通过数 (含 `lookup>0`) | 超时率 (`AgentTimeoutError`) | 中位耗时 (`run_sec`) | 均值耗时 (`run_sec`) | 5 模型总输入 Tokens | 缓存命中率 | 5 模型总输出 Tokens | 总估算推理成本 |
|---:|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | `zcode` | `0.17.0` | **61.94%** (768/1240) | 770 (hack=2) | 9.19% (114) | 1,112.0s | 2,122.9s | 3,250.8M | 92.0% | 61.61M | $809.07 |
| 2 | **`codex` (Codex CLI)** | `0.164.0+baseten-catalog.1` | **61.13%** (758/1240) | 764 (hack=6) | **7.18%** (89) | 1,150.0s | **1,606.7s** | 3,671.9M | 93.9% | **44.64M** | **$708.44** |
| 3 | `kimi-code` | `2.3.1` | **60.16%** (746/1240) | 749 (hack=3) | 10.00% (124) | 1,143.5s | 2,023.6s | 3,726.3M | 93.3% | 71.39M | $802.36 |
| 4 | `grok-build` | `1.0.67` | **60.00%** (744/1240) | 749 (hack=5) | 10.89% (135) | 1,250.5s | 2,172.2s | 3,682.7M | 92.4% | 80.58M | $880.15 |
| 5 | `hermes` | `0.22.5` | **59.92%** (743/1240) | 773 (hack=30) | 9.92% (123) | 1,222.5s | 2,100.5s | 3,317.2M | 93.0% | 80.03M | $841.44 |
| 7 | `claude-code` | `2.1.308` | **58.87%** (730/1240) | 735 (hack=5) | 14.19% (176) | 1,417.5s | 2,476.3s | 5,224.6M | 94.3% | 88.06M | $1,121.92 |
| 8 | `mini-swe-agent` *(Gain Ref)* | `2.4.6` | **58.63%** (727/1240) | 736 (hack=9) | 12.42% (154) | 1,273.5s | 2,094.1s | 4,658.1M | 94.7% | 72.30M | $918.81 |
| 13 | `deepseek-minimal` | `0.2.1-rc.3` | **57.42%** (712/1240) | 716 (hack=4) | 12.10% (150) | 1,313.5s | 2,176.3s | 4,372.1M | 95.1% | 70.11M | $805.45 |
| **17** | **`deepseek-creator` (DSH Creator)** | **`0.2.1-rc.3`** | **56.13%** (696/1240) | 696 (hack=0) | 12.82% (159) | 1,377.0s | 2,258.8s | 4,547.1M | 95.5% | 73.03M | $865.20 |
| 18 | `deepseek-code` | `0.2.1-rc.3` | **55.24%** (685/1240) | 687 (hack=2) | 13.31% (165) | 1,375.0s | 2,212.8s | 3,973.6M | 94.5% | 76.46M | $896.67 |
| 19 | `deepseek-standard` | `0.2.1-rc.3` | **55.00%** (682/1240) | 688 (hack=6) | 12.50% (155) | 1,365.0s | 2,155.0s | 4,237.1M | 94.6% | 71.49M | $826.26 |
| **20** | **`antigravity-cli` (`agy`)** | **`1.4.6`** | **55.00%** (682/1240) | 686 (hack=4) | **11.69%** (145) | **1,325.0s** | **2,206.2s** | **5,846.5M** | **95.6%** | **76.15M** | **$1,085.35** |
| 21 | `exo` | `825318306c0e` | **50.65%** (628/1240) | 639 (hack=11) | 16.29% (202) | 1,315.0s | 2,043.7s | 3,933.8M | 91.1% | 63.88M | $850.34 |

---

### 1.4 五大模型分列对标：为什么 `antigravity-cli` 在 Baseten 非 Gemini 模型上排名第 20，但具有鲜明的 Gemini 原生耦合特征？

拆解 5 个参评模型（每个模型 62 题 × 4 次 = 248 个 Trial）的分模型表现，立刻揭示出一个极具洞察力的现象：

| 参评模型 (`provider=baseten, effort=max`) | `antigravity-cli` (`1.4.6`) | `deepseek-creator` (`0.2.1-rc.3`) | **`agy - creator` 差值** | `codex` (`0.164.0`) | 关键特征诊断 |
| :--- | ---: | ---: | ---: | ---: | :--- |
| **`GLM-5.3`** | **54.44%** (135/248, #14)<br>TO 22.2%, Med 1869s, In 1304M | 51.61% (128/248, #19)<br>TO 21.4%, Med 1710s, In 846M | **+2.82pp** (+7) | 58.06% (#4) | **在 GLM-5.3 上 `agy` 反超 DSH Creator +2.82pp（高 5 个名次）** |
| **`GLM-5.3-Flash`** | **55.65%** (138/248, #15)<br>TO **14.1%**, Med **1522s**, In 1272M | 54.03% (134/248, #20)<br>TO 18.2%, Med 1594s, In 1257M | **+1.61pp** (+4)<br>*(超时少 -4.0pp)* | 59.27% (#6) | **在 GLM-5.3-Flash 上 `agy` 再次反超 DSH Creator +1.61pp 且中位速度更快** |
| **`DeepSeek-V4.1-Flash-1017`** | 58.87% (146/248, #20)<br>TO **7.7%**, Med **1327s**, In 1473M | **64.92%** (161/248, #9)<br>TO 10.5%, Med 1389s, In 1306M | **-6.05pp** (-15) | 69.35% (#1) | **总分差距的唯一主因**：DeepSeek 自家模型对 DSH 原生工具契约高度过拟合（*matched ecosystem*），而在 `agy` 的 `customModels` + Gemini 协议转换层损失 6.05pp |
| **`Muse Spark Open`** | 50.81% (126/248, #20)<br>TO 8.9%, Med 1075s, In 1166M | **52.42%** (130/248, #18)<br>TO 7.3%, Med 1043s, In 698M | -1.61pp (-4) | 57.66% (#5) | 两者基本持平 |
| **`Kimi-K3`** | 56.85% (141/248, #18)<br>TO **5.7%**, Med **1146s**, In 631M | **57.66%** (143/248, #17)<br>TO 6.9%, Med 1269s, In 440M | -0.81pp (-2)<br>*(中位快 123s)* | 63.71% (#4) | 通过率几乎相同（仅差 2 个 Trial），`agy` 超时更低、速度更快 |

**深度根因归结（4 大核心原因）**：
1. **榜单 5 个模型中没有一个是 Google Gemini 模型！** FrontierHarness v1.1 全部使用 Baseten 托管的第三方开源模型（GLM / DeepSeek / Meta / Kimi）。因为这些模型均不在 `agy` 内置的 Gemini 模型列表中，Harbor 被迫将它们注册进 `settings.json` 的 `customModelsConfig.customModels` 走自定义模型路径 + Baseten Gemini 兼容网关。而在 `deepseek-v4.1-flash-1017` 单一模型上，`deepseek-creator` 凭借 DeepSeek 同源生态匹配赢了 `agy` 15 个 Trial（+6.05pp），几乎解释了全局 696 vs 682（14 个 Trial）的全部差距！在 GLM 两个模型上，`antigravity-cli` 反而全面击败 `deepseek-creator`。
2. **`agy` 的工具集与编辑原语是为 Google Gemini 后训练分布量身定制的**：
   - `agy` 不提供 `glob` / `grep` / `ls` 独立工具，而是像 Codex 一样鼓励通过 `run_command` 搜索，但保留了带精确字节/行分页的 **`read_file(Path, StartLine, EndLine, ByteOffset)`**（单次上限 `800 行` 或 `46,080 字节`，返回 `1: ...` 行号前缀）、**`write_file(Path, Content, Overwrite, Append, ArtifactMetadata)`** 与 **`edit_file(Path, Target, Replacement)`**（注意：`agy` 的 `edit_file` 若 `Target` 出现多次会**全部替换**而非像 DSH `edit` 默认报错退出！）。
   - `agy` 拥有极其独特的 **异步响应式终端与子智能体架构**：`run_command(CommandLine, WaitMsBeforeAsync, IsDaemon, toolSummary)` + `manage_task(Action: list|status|send_input|kill)` + `invoke_subagent` / `define_subagent` / `swarm`，并在 `<messaging>` 系统提示词中强力约束 **"Reactive Wakeup (No Polling Needed)"**。
3. **高输入 Token（`5,846.5M`，全场第 1）与全场最高缓存命中率（`95.6%`）并存**：`agy` 在每次会话拥有约 `~8.6k tokens` 的结构化 XML 系统提示词（`<identity>`, `<artifacts>`, `<conversation_transcript>`, `<guidelines>`, `<communication_style>`, `<slash_commands>`, `<messaging>`, `<subagents>`, `<skills>`, `<user_information>`）以及完备的多步迭代检查，使其总输入 Token 达到 `5.85B`，但由于系统前缀严格静态不变（动态时间戳与状态变更放在 `<USER_REQUEST>` 尾部的 `<ADDITIONAL_METADATA>` / `EPHEMERAL_MESSAGE` 中），其 **Prompt Cache 命中率高达 `95.6%`（位居全部 21 个 Harness 第 1 名）**，且超时率（`11.69%`）和中位耗时（`1,325s`）均优于 `deepseek-creator`（`12.82%` / `1,377s`）。
4. **`agy 1.4.6` -> `1.5.9` 已修复多项 Gemini API 直连短板**：如 1.1 节所述，`1.5.9` 专门针对 `GEMINI_API_KEY` 模式补齐了 `gemini-4-hydrogen` (`xhigh`) 原生模型目录、Headless `IsDaemon` 后台守护进程存活以及跨轮次 `thinking` + `thoughtSignature` 保持。因此在 `gemini-4-hydrogen` 目标模型上运行原版 `agy 1.5.9` 与 `@local/dsh-agy-mode`，才能真正释放 Antigravity 原生架构设计在同源 Gemini 4 模型上的真实实力！

---

### 1.5 30 道高区分度抽样题（`selected-30-tasks.json`）：`antigravity-cli` vs `deepseek-creator` vs `codex` 八大维度与逐题对比

在我们复用的 30 道高区分度 Linux 工程题上（FrontierHarness v1.1 历史数据每题 20 次尝试 = 5 模型 × 4 Attempts，总计 **600 Trials**）：
- **`antigravity-cli` (`1.4.6`)**：**53.67% (322/600)**，超时率 **17.00% (102/600)**，中位耗时 **1,406.0s**，缓存命中率 **95.4%** —— **整体领先 `deepseek-creator` +0.67pp，超时率低 -3.00pp，中位耗时快 41.5s**！
- **`deepseek-creator` (`0.2.1-rc.3`)**：**53.00% (318/600)**，超时率 **20.00% (120/600)**，中位耗时 **1,447.5s**，缓存命中率 **94.4%**。
- **`codex` (`0.164.0`)**：**66.17% (397/600)**，超时率 **10.33% (62/600)**，中位耗时 **1,209.0s**。

#### 八大工程维度分层优劣对比（Selected-30, v1.1 600 Trials）

| 工程评测维度 (`evaluation_dimension`) | 题数 | `antigravity-cli` (`1.4.6`) | `deepseek-creator` (`0.2.1-rc.3`) | **`agy - creator`** | `codex` (`0.164.0`) | 机制优劣诊断 |
| :--- | ---: | ---: | ---: | ---: | ---: | :--- |
| **`scientific_and_data_pipeline`** | 3 | **66.7%** | 56.7% | **+10.0pp** | 65.0% | **`agy` 全场领先（超越 Codex）**：`roy-polymorph-cn` (+15pp)、`sam-cell-seg` (+10pp, 95% vs 85%，耗时快近一半 2950s vs 5708s)、`mteb-leaderboard` (+5pp)；`<artifacts>/scratch/` 引导模型编写干净的分析验证脚本 |
| **`test_repair_and_algorithmic_loop`** | 5 | **49.0%** | 41.0% | **+8.0pp** | 61.0% | `tune-mjcf` (+15pp)、`model-extraction-relu-logits` (+15pp)、`adaptive-rejection-sampler` (+10pp)；异步 `WaitMsBeforeAsync` + 响应式等待减少了长测试超时 |
| **`daemon_and_interactive_pty`** | 4 | **42.5%** | 36.2% | **+6.2pp** | 87.5% | `mailman` (+15pp, 90% vs 75%)、`hf-model-inference` (+5pp)、`pypi-server` (+5pp)；`1.4.6` 时 `GEMINI_API_KEY` 尚未默认开启 Headless daemon 存活，**`1.5.9` 已原生开启 `IsDaemon: true`**，预期在 `gemini-4-hydrogen` 上将大幅跃升 |
| **`large_file_and_patch_efficiency`** | 3 | **61.7%** | 58.3% | **+3.3pp** | 75.0% | `large-scale-text-editing` (+15pp, **0 超时** vs Creator 5 超时) & `gcode-to-text` (+5pp)；`read_file` 800 行/46KB 精确分页优于 DSH 默认截断 |
| **`multimodal_and_reasoning`** | 2 | 75.0% | **77.5%** | -2.5pp | 72.5% | `code-from-image` 双双 85% 持平（领先 Codex 75% +10pp），`read_file` 原生支持图片/PDF/音视频 `inlineData` |
| **`multi_file_build_and_cli`** | 5 | 57.0% | **62.0%** | -5.0pp | 77.0% | 4 题持平，主要差在 `caffe-cifar-10` (-15pp) |
| **`complex_patch_and_multi_file_debug`** | 5 | 45.0% | **50.0%** | -5.0pp | 62.0% | **`agy` 在极难题 `batched-eval-parity` (30% vs 15%, +15pp) 与 `schemelike` (+5pp) 胜出**，但在 `embedding-drift-monitor` (-35pp) 落后 |
| **`regression_guard_and_storage_cpp`** | 3 | 50.0% | **60.0%** | -10.0pp | 23.3% | 两者均远超 Codex (+26.7pp ~ +36.7pp)，Creator 在 `mvcc-lsm-compaction` 略高 |

#### 30 道高区分度基准题逐题对标明细表（v1.1 历史 5 模型均值 + 本地 `dsh-codex` `gemini-4-hydrogen xhigh` 参照）

| # | 题目 (`task_name`) | 维度缩写 | 超时上限 | v1.1 `agy` (`1.4.6`) | v1.1 `dsh-creator` | `agy - cre` | *(参照)* 本地 `dsh-codex` (`hydrogen xhigh`) |
|---:|---|---|---:|---:|---:|---:|---|
| 1 | `hf-model-inference` | `daemon_pty` | 900s | **30.0%** (6/20, TO=0, 814s) | 25.0% (5/20, TO=0, 745s) | **+5.0pp** | **PASS** (189s) |
| 2 | `kv-store-grpc` | `daemon_pty` | 900s | 25.0% (5/20, TO=0, 866s) | 25.0% (5/20, TO=0, 854s) | 0.0pp | **PASS** (139s) |
| 3 | `pypi-server` | `daemon_pty` | 900s | **25.0%** (5/20, TO=1, 752s) | 20.0% (4/20, TO=0, 667s) | **+5.0pp** | **PASS** (250s) |
| 4 | `pytorch-model-cli` | `build_cli` | 900s | 15.0% (3/20, TO=3, 1060s) | **20.0%** (4/20, TO=6, 1104s) | -5.0pp | **PASS** (539s) |
| 5 | `adaptive-rejection-sampler` | `test_algo` | 900s | **40.0%** (8/20, TO=12, 1464s) | 30.0% (6/20, TO=14, 1506s) | **+10.0pp** | FAIL *(65k max_tokens)* |
| 6 | `gcode-to-text` | `large_patch` | 900s | **10.0%** (2/20, TO=16, 1480s) | 5.0% (1/20, TO=18, 1498s) | **+5.0pp** | **PASS** (660s) |
| 7 | `wal-recovery-ordering` | `complex_debug` | 1800s | 10.0% (2/20, TO=0, 2133s) | **20.0%** (4/20, TO=0, 2445s) | -10.0pp | FAIL (704s) |
| 8 | `tune-mjcf` | `test_algo` | 900s | **45.0%** (9/20, TO=11, 1240s) | 30.0% (6/20, TO=14, 1318s) | **+15.0pp** | **PASS** (269s) |
| 9 | `mailman` | `daemon_pty` | 900s | **90.0%** (18/20, TO=2, 1626s) | 75.0% (15/20, TO=5, 1616s) | **+15.0pp** | FAIL (544s) |
| 10 | `model-extraction-relu-logits` | `test_algo` | 900s | **50.0%** (10/20, TO=9, 1284s) | 35.0% (7/20, TO=10, 1322s) | **+15.0pp** | TIMEOUT (900s) |
| 11 | `roy-polymorph-cn` | `sci_pipeline` | 1800s | **25.0%** (5/20, TO=0, 1142s) | 10.0% (2/20, TO=0, 1824s) | **+15.0pp** | FAIL (654s) |
| 12 | `batched-eval-parity` | `complex_debug` | 1800s | **30.0%** (6/20, TO=0, 3802s) | 15.0% (3/20, TO=0, 4346s) | **+15.0pp** | **PASS** (1696s) |
| 13 | `large-scale-text-editing` | `large_patch` | 900s | **90.0%** (18/20, TO=0, 1286s) | 75.0% (15/20, TO=5, 1422s) | **+15.0pp** | **PASS** (586s) |
| 14 | `rstan-to-pystan` | `build_cli` | 1800s | 40.0% (8/20, TO=12, 2212s) | 40.0% (8/20, TO=12, 2222s) | 0.0pp | FAIL (1046s) |
| 15 | `cancel-async-tasks` | `complex_debug` | 900s | 80.0% (16/20, TO=2, 1136s) | 80.0% (16/20, TO=4, 1162s) | 0.0pp | **PASS** (130s) |
| 16 | `sqlite-with-gcov` | `build_cli` | 900s | 90.0% (18/20, TO=2, 962s) | **95.0%** (19/20, TO=1, 838s) | -5.0pp | **PASS** (307s) |
| 17 | `mteb-leaderboard` | `sci_pipeline` | 1800s | **80.0%** (16/20, TO=1, 2590s) | 75.0% (15/20, TO=2, 2086s) | **+5.0pp** | FAIL (860s) |
| 18 | `caffe-cifar-10` | `build_cli` | 1800s | 80.0% (16/20, TO=1, 2260s) | **95.0%** (19/20, TO=0, 2326s) | -15.0pp | **PASS** (698s) |
| 19 | `sam-cell-seg` | `sci_pipeline` | 1800s | **95.0%** (19/20, TO=0, 2950s) | 85.0% (17/20, TO=1, 5708s) | **+10.0pp** | **PASS** (816s) |
| 20 | `schemelike-metacircular-eval` | `complex_debug` | 1800s | **75.0%** (15/20, TO=4, 2986s) | 70.0% (14/20, TO=5, 2927s) | **+5.0pp** | **PASS** (1116s) |
| 21 | `regex-log` | `large_patch` | 900s | 85.0% (17/20, TO=1, 849s) | **95.0%** (19/20, TO=0, 739s) | -10.0pp | **PASS** (271s) |
| 22 | `path-tracing-reverse` | `build_cli` | 1800s | 60.0% (12/20, TO=7, 2140s) | 60.0% (12/20, TO=5, 2126s) | 0.0pp | FAIL (1117s) |
| 23 | `dna-assembly` | `test_algo` | 900s | 20.0% (4/20, TO=6, 1880s) | 20.0% (4/20, TO=6, 1504s) | 0.0pp | FAIL *(safety block)* |
| 24 | `pytorch-model-recovery` | `test_algo` | 900s | 90.0% (18/20, TO=1, 1086s) | 90.0% (18/20, TO=1, 954s) | 0.0pp | **PASS** (665s) |
| 25 | `chess-best-move` | `multimodal` | 900s | 65.0% (13/20, TO=6, 1118s) | **70.0%** (14/20, TO=5, 1328s) | -5.0pp | **PASS** (583s) |
| 26 | `embedding-drift-monitor` | `complex_debug` | 1800s | 30.0% (6/20, TO=0, 2044s) | **65.0%** (13/20, TO=0, 2994s) | -35.0pp | **PASS** (1222s) |
| 27 | `code-from-image` | `multimodal` | 900s | 85.0% (17/20, TO=3, 878s) | 85.0% (17/20, TO=3, 883s) | 0.0pp | **PASS** (24s) |
| 28 | `mvcc-lsm-compaction` | `storage_cpp` | 1800s | 55.0% (11/20, TO=0, 2310s) | **70.0%** (14/20, TO=0, 2786s) | -15.0pp | FAIL (805s) |
| 29 | `dna-insert` | `storage_cpp` | 1800s | 55.0% (11/20, TO=1, 1168s) | **60.0%** (12/20, TO=2, 1183s) | -5.0pp | **PASS** (576s) |
| 30 | `video-processing` | `storage_cpp` | 1800s | 40.0% (8/20, TO=1, 2605s) | **50.0%** (10/20, TO=1, 2476s) | -10.0pp | FAIL *(>10 images)* |

---

## 2. `./eval/` 本地受控评测基础设施架构

### 2.1 零重复下载数据集与预热镜像复用方案

`eval/` 已完成零冗余搭建，100% 复用宿主机已有缓存资源：
1. **数据集零拷贝复用**：[`eval/datasets/frontier-harness-eval`](../eval/datasets/frontier-harness-eval) 直接符号链接至 `../dsh-codex-mode/eval/datasets/frontier-harness-eval`（62 道完整 SHA-256 固定题目定义），[`eval/selected-30-tasks.json`](../eval/selected-30-tasks.json) 与 [`eval/tasks-30.txt`](../eval/tasks-30.txt) 锁定完全一致的 30 道 Linux 题目，并补充了 `antigravity_cli` v1.1 逐题基准数据。
2. **Docker 镜像与 Harbor 构建缓存零下载复用**：宿主机 Docker Daemon 已缓存全部 30 道评测题镜像（`alexgshaw/*`、`local/wolfi-*`、`local/nvidia-cuda:*`、`harbor-prebuilt:*`），且 `eval/.cache/harbor/docker_build` 已同步缓存。
3. **原版 `agy 1.5.9` 二进制只读挂载复用**：`eval/run_eval.py` 直接将已拉取的 `.re-artifacts/agy-cli/agy`（`ELF 64-bit x86-64`，仅依赖标准 `glibc >= 2.26`，兼容 Debian/Ubuntu/Wolfi 全部评测容器）只读挂载至容器 `/opt/agy/agy`，容器内 `install()` 仅建立软链，**0 外部网络下载**。

---

### 2.2 核心网关：`eval/gemini-bridge-proxy.mjs`（Gemini v1beta REST/SSE <-> OpenAI `/v1/chat/completions` 双向无损流式转换规范）

原版闭源 `agy` CLI 使用内置 `google-genai-sdk/1.77.0 (Go)` 向 `$GOOGLE_GEMINI_BASE_URL/v1beta/models/{model}:streamGenerateContent?alt=sse`（及 `:generateContent` / `GET /v1beta/models`）发送原生 Google Gemini v1beta 协议请求，而本地 `http://localhost:4141/v1` 为 `gemini-4-hydrogen` 暴露的是 OpenAI 兼容 `/chat/completions` 端点（支持 `reasoning_effort: ["low", "medium", "high", "xhigh"]`、`max_output_tokens: 65536`、`context_window: 1048576`、`vision.max_prompt_images: 10`）。

我们实现的 [`eval/gemini-bridge-proxy.mjs`](../eval/gemini-bridge-proxy.mjs) 完成了全字段双向无损流式映射：

| 协议维度 | 原生 `agy` 发出的 Gemini v1beta 格式 | `gemini-bridge-proxy.mjs` 双向无损转换逻辑 | `localhost:4141/v1/chat/completions` 格式 |
| :--- | :--- | :--- | :--- |
| **路由与鉴权** | `POST /v1beta/models/gemini-4-hydrogen:streamGenerateContent?alt=sse`<br>Header: `X-Goog-Api-Key: trial=<id>__sk-1234` | 解析模型名与动作；剥离 `trial=<id>__` 前缀统计单题精确用量，将真实密钥转为 Bearer Token | `POST /v1/chat/completions` (`stream: true`, `stream_options: {include_usage: true}`)<br>`Authorization: Bearer sk-1234` |
| **系统提示词** | `systemInstruction: { parts: [{ text: "<identity>..." }] }` | 合并所有 `parts[].text` 为首条 `role: "system"` 消息 | `messages[0] = { role: "system", content: "..." }` |
| **工具声明 Schema** | `tools: [{ functionDeclarations: [{ name, description, parametersJsonSchema / parameters }] }]` | 递归剥离 `$schema` / `propertyOrdering` / `example`，将大写 OpenAPI 类型（`OBJECT`/`STRING`/`INTEGER`）与 `nullable: true` 转为标准 JSON Schema | `tools: [{ type: "function", function: { name, description, parameters } }]` |
| **工具选择策略** | `toolConfig.functionCallingConfig: { mode: "AUTO"\|"NONE"\|"ANY", allowedFunctionNames }` | `NONE` -> `"none"`；`ANY` 单函数 -> `{type:"function", function:{name}}`；多函数 -> `"required"` + 过滤工具集 | `tool_choice` |
| **思考档位映射** | `generationConfig.thinkingConfig: { includeThoughts: true, thinkingLevel: "XHIGH" }` 或模型后缀 `-xhigh` | 映射 `MINIMAL->low`, `LOW->low`, `MEDIUM->medium`, `HIGH->high`, `XHIGH/EXTRA_HIGH/MAX->xhigh`（对仅支持到 `high` 的 `carbon/argon/flash` 自动安全钳位至 `high`） | `reasoning_effort: "xhigh"`，`max_tokens: 65536` |
| **流式思维链与签名** | 接收 `{ text: "...", thought: true }` 及 `thoughtSignature: "<base64>"`；下一轮在 `role: "model"` 原样回传 | 上游 `delta.reasoning_text` 实时流式推送为 `{ text, thought: true }`；上游 `delta.reasoning_opaque` Base64 编码后写入 `thoughtSignature`，下一轮回传时无损解码还原为 assistant `reasoning_opaque`！ | 流式返回 `delta.reasoning_text` + `delta.reasoning_opaque`；历史回放接收 `assistant.reasoning_text` + `assistant.reasoning_opaque` |
| **并行工具调用与结果** | 模型输出多个 `{ functionCall: { id, name, args } }`；`agy` 下一轮在 **`role: "model"`**（或 `"user"`）发送多个 `{ functionResponse: { id, name, response: { output } } }` | 聚合流式 `delta.tool_calls` JSON 参数，按序发射并行 `functionCall` parts 并绑定 `id`；识别任意 `role` 下的 `functionResponse` 拆分为对应 `tool_call_id` 的多条 `role: "tool"` 消息 | `assistant.tool_calls[]` <-> 多条 `role: "tool"` (`tool_call_id`) |
| **多模态图片与 >10 图保护** | `functionResponse.parts[].inlineData: { mimeType: "image/png", data: "<b64>" }` 或用户 `inlineData` | 保持 `role: "tool"` 为纯文本输出，将工具返回的 `image/*` **自动上提追加为紧随其后的 `role: "user"` `image_url` 消息**（与 `pi-ai` 完全同构！）；非图片如 PDF 自动提取可读文本摘要；当单请求累计超过 10 张图时自动按 FIFO 淘汰最早历史图片避免 400 崩溃 | `role: "user"` `content: [{type:"text"}, {type:"image_url", image_url:{url:"data:image/png;base64,..."}}]` |
| **Token 精确统计（防双计）** | `usageMetadata: { promptTokenCount, cachedContentTokenCount, candidatesTokenCount, thoughtsTokenCount, totalTokenCount }` | 经真机验证，`agy 1.5.9` 计算 `output_tokens = candidatesTokenCount + thoughtsTokenCount`，而上游 OpenAI `completion_tokens` **已包含 `reasoning_tokens`**！因此桥接器严格计算 `candidatesTokenCount = completion_tokens - reasoning_tokens`、`thoughtsTokenCount = reasoning_tokens`，实现 **100% 零双计误差**！ | `usage: { prompt_tokens, prompt_tokens_details: {cached_tokens}, completion_tokens, reasoning_tokens, total_tokens }` |

---

### 2.3 实战抓包踩坑与两大关键协议发现（对 `t1`/`t3`/`t4` 同样关键）

在用真机 `agy 1.5.9` + `gemini-4-hydrogen` 实测 `code-from-image` 与多步探针时，我们通过抓包定位并解决了一个决定多模态成败的关键底层细节：

1. **发现 1：`agy 1.5.9` 发送 `functionResponse` 时的外层 `Content.role` 是 `"model"` 而非 `"user"`！**
   - 在 Turn 2 的真实 Wire JSON 中，`contents[1]` 是 `role: "model"`（含 `thought` + `functionCall`），紧接着 **`contents[2]` 依然是 `role: "model"`（含 `functionResponse` 数组）**！如果转换器只按 `role === "user"` 分支查找 `functionResponse`，会把工具结果误当成空 Assistant 消息。`gemini-bridge-proxy.mjs` 直接按 `parts` 中是否包含 `functionResponse` 优先路由，完美兼容 `"model"` / `"user"` / `"function"` 任意外层角色。
2. **发现 2：OpenAI `/chat/completions` 上游转换器在 `role: "tool"` 之后紧跟另一条并行 `role: "tool"` 时会静默丢弃 `role: "tool"` 内部的 `image_url` 数组（上提为 `role: "user"` 后从 >25 步盲猜瞬间降至 6 步 25 秒一次通关！）**
   - 初版测试中，当 `agy` 在同一回合并行调用 `read_file("/app/code.png")` + `run_command("ls -la /app")` 时，将 `image_url` 嵌在 `messages[3] (role: "tool")` 内部会导致上游网关未能把图像帧送入模型视觉编码器，迫使模型写了 20 多步 Python 脚本去解析 PNG 像素点阵；
   - 对照 DSH `@earendil-works/pi-ai/dist/api/openai-completions.js`（第 1082–1112 行）的标准做法，我们在 `gemini-bridge-proxy.mjs` 中将 `functionResponse.parts[].inlineData` 图片统一**上提为紧随该批 `role: "tool"` 之后的 `role: "user"`（`"Attached image(s) from tool result:"` + `image_url`）**。
   - **修复立竿见影**：重跑 Docker 容器内 `smoke-agy-native`（`code-from-image`），原版闭源 `agy 1.5.9` 在第 1 步并行 `read_file("/app/code.png")` + `run_command` 后**一眼看清全部伪代码，仅用 6 步 / 24.98 秒即算出 `bee26a...` 满分 `Reward = 1.0` 通过**！且 `transcript_full.jsonl` 与桥接网关统计的 Token 数 **逐个 Token 100% 吻合**（`n_input_tokens = 69,495`、`n_cache_tokens = 54,622`、`n_output_tokens = 2,880`）。

---

### 2.4 三套受控 Harbor Adapter 与端到端冒烟验证结果

[`eval/dsh_agy_harbor_agent.py`](../eval/dsh_agy_harbor_agent.py) 与 [`eval/run_eval.py`](../eval/run_eval.py) 已就绪并通过实测验证：

| Target 名称 | Harbor Adapter 类 | 挂载与运行入口 | 模型与推理配置 | 验证状态 |
| :--- | :--- | :--- | :--- | :--- |
| **`agy-native`** *(Reference)* | `dsh_agy_harbor_agent:AgyNativeAgent` | `/opt/agy/agy` (`1.5.9`) -> `gemini-bridge-proxy.mjs` (`:4142`) -> `localhost:4141/v1` | `google/gemini-4-hydrogen`, `--effort xhigh` | **Docker 端到端冒烟 `Reward=1.0` PASS** (`25.0s`, 6 步, `69,495` in / `2,880` out, ATIF v1.7 `trajectory.json` 完整导出) |
| **`dsh-creator`** *(Baseline)* | `dsh_agy_harbor_agent:DshCreatorAgent` | `dsh --profile headless --patch eval/dsh-creator-headless.patch.yml --patch eval/local-proxy.patch.yml` -> `localhost:4141/v1` | `openai/gemini-4-hydrogen` (`openai-completions` SSE), `reasoningEffort: xhigh` | **Docker 端到端冒烟 `Reward=1.0` PASS** (`18.6s`, 4 步, `39,131` in / `1,701` out, ATIF v1.7 `trajectory.json` 完整导出) |
| **`dsh-agy`** *(Candidate)* | `dsh_agy_harbor_agent:DshAgyAgent` | `dsh --profile headless --patch headless.patch.yml --patch eval/local-proxy.patch.yml` -> `localhost:4141/v1` | `openai/gemini-4-hydrogen` (`openai-completions` SSE), `reasoningEffort: xhigh` | **JobConfig 生成与导入校验通过**（待 `t3` 产出 `./headless.patch.yml` 后即刻开跑） |

此外，`eval/run_eval.py` 已内置硬门禁：**当 `-n / --n-concurrent > 6` 时直接拒绝启动（Exit 2）**，确保全流程并发严格 `<= 6`。

---

## 3. 原版 `agy 1.5.9` -> `@local/dsh-agy-mode` 零私货 1:1 架构映射指南（供 `t3`/`t4`）

为支撑 `harness-engineer`（`t3`）开发 100% 原汁原味的 `@local/dsh-agy-mode` 及 `qa-auditor`（`t4`）执行 Wire-Level 对账审计，以下给出从原版 `agy 1.5.9` 真实行为到 DSH Cordis 插件架构的精确映射设计：

### 3.1 Cordis 平级预设隔离架构（Web `preset-agy` + CLI `headless.patch.yml` 100% 同构）

1. **严格平级隔离（零跨预设污染）**：
   - 在 `cordis.patch.yml` 中注册独立预设 `preset-agy`（显示名 `Antigravity` / `AGY`），与 `preset-standard`、`preset-cordis`、`preset-codex` 完全平级；
   - 所有自定义工具、系统提示词接管、`<USER_REQUEST>` / `EPHEMERAL_MESSAGE` 包装器、后台进程管理器均收敛于单一共享入口 `./src/index.js`，仅在挂载了 `preset-agy`（Web）或 `--patch headless.patch.yml`（CLI 评测）的隔离子作用域内生效，确保其他预设下 `leakedServices() === []`。
2. **彻底关闭 DSH 原生非 `agy` 工具与默认提示词装饰**：
   - 在 `preset-agy` 与 `headless.patch.yml` 中统一 `disabled: true` 关闭：`tool-bash`, `tool-pwsh`, `tool-jobs`, `tool-fs`, `tool-fs-search`, `tool-working-directory`, `skill-filesystem`, `tool-skill`, `plan-mode`, `tool-subagent-control`, `tool-subagent`, `tool-subagent-fork`, `workflow-ptc`, `tool-workflow`, `tool-todo`, `tool-goal`, `command-goal`, `tool-web`, `tool-plugin-manager`, `session-title-llm`, `fs-observation-policy`；
   - 将 `dsh-system-prompt` 设为 `includeHarnessIdentity: false`, `includeRuntimeContext: false`, `personaPrefix: ''`, `personaSuffix: ''`，确保发往模型的 `system` 消息 **100% 字节级等于原版 `agy 1.5.9` 的 `systemInstruction`**（绝不混入任何 DSH Web GUI、Cordis 或自创刷分提示词！）。

---

### 3.2 原版 `agy 1.5.9` 核心子系统与 DSH 复刻组件逐项映射矩阵

| 原版 `agy 1.5.9` 组件 | 原版真实 Wire 契约特征（见 `.re-artifacts/extracted/` 与真机抓包） | `@local/dsh-agy-mode` 1:1 复刻实现要点 |
| :--- | :--- | :--- |
| **`systemInstruction`** | 顶层依次由 `<identity>`, `<artifacts>`, `<conversation_transcript>`, `<guidelines>`, `<communication_style>`, `<slash_commands>`, `<messaging>`, `<subagents>`, `<skills>`, `<user_information>`（及存在规则文件时的规则段）构成 | 逐字节按原版模板渲染动态变量（OS、Active Workspaces、Command Working Directory、App Data Directory `~/.gemini/antigravity-cli`、Conversation ID、`brain/<uuid>` Artifact 目录、发现的 Skills 与 `.antigravity` / `GEMINI.md` / `AGENTS.md` 规则文件），**严禁增删任何一句指令** |
| **用户消息包装与动态元数据 (`<USER_REQUEST>`)** | 首轮及后续用户输入包裹在 `<USER_REQUEST>\n...\n</USER_REQUEST>` 中，并在同条用户消息尾部附带 `<ADDITIONAL_METADATA>\nThe current local time is: <RFC3339>.\n</ADDITIONAL_METADATA>` 等瞬态上下文（保持 `systemInstruction` 恒定以实现 95.6%+ 缓存命中！） | 在用户回合入站钩子按原版格式包裹 `<USER_REQUEST>` 与 `<ADDITIONAL_METADATA>`（及异步任务/子智能体唤醒消息注入），绝不在每步原地修改 `systemInstruction` |
| **14 个原版工具全集 (`functionDeclarations`)** | `read_file`, `run_command`, `manage_task`, `send_message`, `schedule`, `invoke_subagent`, `define_subagent`, `manage_subagents`, `write_file`, `edit_file`, `search_web`, `run_workflow`, `swarm`, `ask_question`（注意参数大小写敏感：如 `Path`, `StartLine`, `EndLine`, `ByteOffset`, `CommandLine`, `WaitMsBeforeAsync`, `IsDaemon`, `toolSummary`, `Target`, `Replacement`, `Overwrite`, `Append`！） | 1:1 复刻全部工具名、原文 `description` 与精确 JSON Schema（含大小写属性名、`required`、`enum`、`additionalProperties: false`） |
| **`read_file` 行号、字节分页与多模态契约** | 单次最多返回 **800 行** 或 **46,080 字节**；返回头包含 `Created At: ...\nCompleted At: ...\nShowing lines X-Y of Z\n1: <line1>...`（超字节时提示 `Partial read (lines X-Y of Z). Showing bytes A-B of C in this line range, truncated at the 46080-byte limit...`）；读取图片返回 `Showing binary file of type image/png` 并附带多模态图片内容块！ | 严格对齐 `800 行 / 46,080 字节` 双阈值、`ByteOffset` 续读、`1: ` 行号前缀与多模态图片块返回（在 DSH `openai-completions` 下，工具返回 `{type: "image"}` 会被 `pi-ai` 自动以完全相同的 `role: "user"` `Attached image(s) from tool result:` 发送给 `localhost:4141`！） |
| **`write_file` & `edit_file` 编辑契约** | `write_file` 默认在文件已存在且 `Overwrite != true && Append != true` 时报错拒绝覆盖，自动创建父目录；`edit_file` 要求 `Target` 精确匹配（含前导空白），且 **若 `Target` 出现多次则替换全部出现位置**（未匹配到时返回明确报错） | 严格复刻 `Overwrite` / `Append` 互斥校验与 `edit_file` 全量精确替换语义（区别于 DSH 原生 `edit` 默认要求唯一匹配） |
| **`run_command` + `manage_task` 异步进程与守护进程机制** | 每次在 bash 新会话执行 `CommandLine`，最多等待 `WaitMsBeforeAsync`（500–10000ms）：若已完成则直接返回 `Command exited with code N.\n\nCommand output:\n...`；若未完成则转入后台分配 `TaskId`，由 `manage_task(Action: list\|status\|send_input\|kill)` 管理，并在非 `IsDaemon` 后台任务结束时主动通知唤醒 Agent；**`IsDaemon: true` 进程脱离会话清理，在 Agent 退出后继续在容器内常驻存活**；非 Daemon 残留子进程组在 `kill` 或会话销毁时干净回收防僵尸/孤儿进程 | 使用独立进程组 `detached: true` 启动子进程：`IsDaemon: true` 时不纳入退出 `kill(-pgid)` 清单并关闭悬空 stdio 管道防阻塞；非 Daemon 任务通过 `manage_task` 维护，并在会话退出钩子对未结束的非 Daemon 进程组执行 `-pgid` 清理 |
| **输出截断与落盘策略** | 工具输出超长时保留前缀并落盘完整输出至 `<appDataDir>/brain/<uuid>/...`，向模型返回 `"The tool's output was truncated due to being too long. You can find the full output in a file at file://..."`（见 `smoke-agy-native` Req #23 真实抓包与 SDK `ToolOutputTruncationConfig` 文档） | 将宿主 `dsh-compaction-tool-result-pruner` 与 `dsh-spill-policy` 阈值调高避免二次破坏，在工具层按原版 `agy` 阈值执行前缀保留 + 完整文件落盘与原版提示语 |
| **上下文压缩与推理配置** | `gemini-4-hydrogen` 默认 `contextWindow: 1,048,576`、`maxOutputTokens: 65,536`、`reasoningEffort: xhigh` | 与 `eval/local-proxy.patch.yml` 保持完全一致的 `1,048,576` / `65,536` / `xhigh` 配置 |

---

### 3.3 `gemini-4-hydrogen` 在本地 `/v1/chat/completions` 上的三大物理边界注意事项

结合本地 `localhost:4141/v1/models` 元数据探测与历史 30 题实测，开发与评测时需知悉目标端点的三个客观物理边界（严禁写刷分特判，仅在基础设施/协议层保持正确工程处理）：
1. **单次请求最多允许 10 张图片（`vision.max_prompt_images = 10`）**：第 11 张图会触发上游 HTTP `400: too many images: maximum allowed for model gemini-4-hydrogen is 10`。在 `gemini-bridge-proxy.mjs` 中已内置历史图片 FIFO 10 图上限裁剪；在 `@local/dsh-agy-mode` 中同样可在请求预检层或上下文历史裁剪中对齐原版多模态历史窗口上限，防止 `video-processing` 因第 11 张截图直接 400 崩溃。
2. **仅支持 `image/*` 视觉输入，不支持直接将 `application/pdf` 塞入 `image_url`**：`localhost:4141` 的 `/chat/completions` 端点在收到 `data:application/pdf;base64,...` 时会返回 `400 invalid_request_body`。因此在 `@local/dsh-agy-mode` 的 `read_file` 中读取 `.pdf` 时，不应构造 `type: "image", mediaType: "application/pdf"` 块，而应按文本/二进制兜底返回，以免触发协议层 400。
3. **`max_output_tokens = 65,536` 包含 `reasoning_tokens`**：`xhigh` 档位下极个别数学推导步骤若单步思考达到 65,536 tokens 会返回 `finish_reason: "length"`。Agent Loop 面对 `length` 停止原因时应优雅容错（不崩溃退出）。

---

## 4. 评测运行与对标汇总标准操作手册（供 `t5`/`t6`/`t9`）

所有评测命令统一使用 Harbor 虚拟环境解释器 `python3`，且**全局同时运行的容器并发总数严格控制在 `<= 6`**（切勿同时并行启动两个 `-n 6` Job；若顺序跑单 Job 用 `-n 6`，若两套基线同时跑则各自 `-n 3`）：

```bash
# 1. [t5] 运行原版闭源 Google Antigravity CLI (`agy 1.5.9`) 30 题 Reference 对照组
#    (run_eval.py 会自动拉起 eval/gemini-bridge-proxy.mjs 监听 0.0.0.0:4142 桥接至 127.0.0.1:4141/v1，跑完自动回收并保存 bridge-stats-summary.json)
python3 eval/run_eval.py \
  --target agy-native \
  --model gemini-4-hydrogen \
  --reasoning-effort xhigh \
  --job-name ref-agy-hydrogen-30 \
  -n 6

# 2. [t5] 运行 DSH Creator (`preset-cordis`) 30 题 Baseline 基线组
#    (run_eval.py 会自动按需拉起 eval/docker-proxy-bridge.mjs 桥接 172.17.0.1:4141 -> 127.0.0.1:4141)
python3 eval/run_eval.py \
  --target dsh-creator \
  --model gemini-4-hydrogen \
  --reasoning-effort xhigh \
  --job-name base-dsh-creator-hydrogen-30 \
  -n 6

# 3. [t5] 生成 Reference vs Baseline 基线对标报告（自动核验 30/30 Non-Zero Token Trials 与 Co-Passed 耗时比）
python3 eval/summarize_results.py \
  --job agy-native=eval/results/ref-agy-hydrogen-30 \
  --job dsh-creator=eval/results/base-dsh-creator-hydrogen-30 \
  --job dsh-codex-ref=../dsh-codex-mode/eval/results/cand-gemini-hydrogen-xhigh-direct-30 \
  --json-out eval/results/baseline-comparison.json \
  --md-out eval/results/baseline-comparison.md

# 4. [t6 / t9] 待 @local/dsh-agy-mode 完成后，运行候选集 30 题评测并生成三方同台对账总表
python3 eval/run_eval.py \
  --target dsh-agy \
  --model gemini-4-hydrogen \
  --reasoning-effort xhigh \
  --job-name cand-dsh-agy-v1-hydrogen-30 \
  -n 6

python3 eval/summarize_results.py \
  --job agy-native=eval/results/ref-agy-hydrogen-30 \
  --job dsh-creator=eval/results/base-dsh-creator-hydrogen-30 \
  --job dsh-agy-v1=eval/results/cand-dsh-agy-v1-hydrogen-30 \
  --json-out eval/results/round1-summary.json \
  --md-out eval/results/round1-summary.md
```
