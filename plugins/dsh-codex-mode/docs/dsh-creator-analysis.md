# FrontierHarness 评测框架与 DeepSeek Harness (DSH) Creator / Headless 架构深度剖析报告

> **撰写角色**：`dsh-analyst`  
> **调研基准版本**：
> - FrontierHarness Eval：v1.0（已冻结 30 题 / 1 模型 / 12 配置）& v1.1 Live（已完成 62 题 / 5 模型 / 21 配置，共 26,040 个有效 Trial）
> - DeepSeek Harness 运行时（已安装）：`0.2.2-rc.1`（`<dsh-runtime-root>/`）
> - DeepSeek Harness 源码仓库：`0.2.2-rc.3`（`<dsh-source-root>/`）
> - 本地评测基础设施：`harbor 0.22.0`、`codex-cli 0.164.0`、Docker Daemon、本地 Copilot Responses 代理（`http://localhost:4141/v1`，模型 `gpt-6-luna`，密钥 `sk-1234`）

---

## 目录

1. [FrontierHarness 评测框架全景解析（v1.0 与 v1.1）](#1-frontierharness-评测框架全景解析v10-与-v11)
   - 1.1 前端架构与实时数据 API 端点逆向
   - 1.2 v1.0 与 v1.1 评测体系对比与题库获取方式
   - 1.3 官方评测运行器、Harbor 接入架构与评分逻辑
2. [排行榜真实得分差距与 DSH 典型失分模式诊断](#2-排行榜真实得分差距与-dsh-典型失分模式诊断)
   - 2.1 FrontierHarness v1.1（26,040 Trials）全局排名与分模型表现
   - 2.2 FrontierHarness v1.0（360 Trials）基线对比
   - 2.3 任务类别、难度区间与高区分度单题差距剖析
   - 2.4 DSH Creator / Standard 相对 Codex CLI 的五大典型失分根因
3. [本地环境对 30 道高区分度题目运行 DSH 与 Codex CLI 的完整方案](#3-本地环境对-30-道高区分度题目运行-dsh-与-codex-cli-的完整方案)
   - 3.1 30 道高区分度基准题单遴选（Linux Docker 兼容）
   - 3.2 Harbor 自定义 Agent Adapter 接入机制（Docker 容器网络与代理路由）
   - 3.3 本地一键运行 Codex CLI 与 DSH Headless 评测命令
4. [DSH 架构与 Creator / Standard / Headless 组合机制深度剖析](#4-dsh-架构与-creator--standard--headless-组合机制深度剖析)
   - 4.1 Profile 启动栈、Runtime Resolution 与 Patch 覆盖优先级
   - 4.2 Web 模式（Host Plane vs Agent Preset Plane）与 `preset-cordis` / `preset-standard` / `preset-minimal` 对比
   - 4.3 CLI 评测入口：`dsh-headless`、`dsh-sdk-app`、`dsh-acp-app` 与 `--patch` 机制
5. [DSH 核心子系统源码级实现剖析](#5-dsh-核心子系统源码级实现剖析)
   - 5.1 核心循环与提示词组装：`dsh-agent-loop`、`dsh-system-prompt`、`dsh-persona`、`dsh-agent-instructions`
   - 5.2 文件读写、搜索与补丁编辑：`dsh-tool-fs`（含 `apply_patch`）、`dsh-fs-patch`、`dsh-fs-observation-policy`、`dsh-tool-fs-search`
   - 5.3 Shell、沙箱与交互式终端：`dsh-tool-bash`、`dsh-bash-sandbox`、`dsh-terminal` / `dsh-terminal-bash`、`dsh-tool-terminal`、`dsh-tool-bash-persistent`、`dsh-tool-jobs`
   - 5.4 上下文管理、裁剪与落盘：`dsh-compaction-basic`、`dsh-compaction-tool-result-pruner`、`dsh-spill-policy`
   - 5.5 LLM 路由与本地代理接入：`dsh-llm-pi-ai` 对接 `http://localhost:4141/v1` + `gpt-6-luna` + `sk-1234`（已实测验证）
6. [双模交付架构设计：Web `preset-codex` + CLI `dsh headless --patch`](#6-双模交付架构设计web-preset-codex--cli-dsh-headless---patch)
   - 6.1 核心约束：Cordis Scope 隔离与 Headless 无 Preset Registry 差异
   - 6.2 推荐包结构与零重复共享架构（Bundle + Headless Patch Overlay）
   - 6.3 对齐 Codex CLI 的关键配置与插件改造清单

---

## 1. FrontierHarness 评测框架全景解析（v1.0 与 v1.1）

### 1.1 前端架构与实时数据 API 端点逆向

通过对 [frontierharness.org](https://frontierharness.org/)、[/live/](https://frontierharness.org/live/)、[/participate/](https://frontierharness.org/participate/) 及其前端脚本（`/js/app.js`、`/js/live.js`、`/js/leaderboard.js`）和开源仓库 [frontier-harness-eval/eval](https://github.com/frontier-harness-eval/eval) 的完整抓取分析，站点采用单页多路由架构，核心数据端点如下：

| 端点 URL | 用途与数据结构 | 状态 |
|---|---|---|
| `https://frontierharness.org/leaderboard/eval-data.json` | **v1.0 冻结榜单完整数据**（164 KB）：包含 12 个 Harness 配置在 Kimi K3 + 30 道题目上的逐题 `task_details`（成败、耗时、轮数、冷启动归一化成本、缓存命中率）。同步存档于 GitHub 仓库 `results/eval-data.json`。 | HTTP 200 |
| `https://frontierharness.org/api/summary` | **v1.1 静态元数据基准**（16.5 KB）：包含 `study` 说明、21 个参评 Harness 元信息、62 道题目的 `category`、`subset`、`difficulty`、`timeout_sec`、`oracle` 分数与权重。 | HTTP 200 |
| `https://frontierharness.org/api/live` | **v1.1 完整评测回放流**（2.65 MB）：包含 `settings`、5 个模型定义、21 个 Harness 精确版本号、62 道题目索引，以及 **全部 26,040 个已完成 Trial** 的紧凑数组（字段：`task, harness, model, outcome, error, input_tokens, cached_tokens, output_tokens, cost_usd, real_seconds, run_seconds, retries, trial_suffix, attempt, sandbox_usd, sandbox_seconds, sim_start, sim_finish, lookup`）。当前 `complete: true`（`pos: 432000`）。 | HTTP 200 |
| `https://frontierharness.org/api/trials` | 单 Trial ATIF 轨迹明细接口；目前服务端未公开原始轨迹（返回 `{"error":"trials are not published"}`）。 | 未公开 |

### 1.2 v1.0 与 v1.1 评测体系对比与题库获取方式

FrontierHarness 经历了从 **v1.0（Harbor + Pier 混合套件）** 到 **v1.1（纯 Harbor 统一打包套件）** 的演进：

| 维度 | FrontierHarness v1.0 | FrontierHarness v1.1 (Live) |
|---|---|---|
| **数据集标识** | `benchmark.json`（30 题） | Harbor Package Registry: **`frontier-harness-eval/frontier-harness-eval@v1.1.0`**（62 题） |
| **题库构成** | **21 道 Terminal-Bench 2.0** (`terminal-bench@2.0`) + **9 道 DeepSWE** (`datacurve-ai/deep-swe` @ `435ee89ec`) | **45 道 `tb21`**（全部来自 `terminal-bench@2.0`）+ **17 道 `tb4`**（全部来自 `terminal-bench/terminal-bench@4.0.0`） |
| **评测运行器** | Terminal-Bench 走 `harbor==0.22.0`；DeepSWE 走 `datacurve-pier==0.3.1` | **全部 62 题统一走 `harbor==0.22.0`**（均封装在 `terminal-bench/<task>@sha256:...` 包下） |
| **参评模型** | 单模型：Kimi K3（Fireworks 托管） | **5 模型并发**（Baseten 托管，`effort: max`）：`GLM-5.3`、`GLM-5.3-Flash`、`DeepSeek-V4.1-Flash-1017`、`Muse Spark Open`、`Kimi-K3` |
| **采样次数** | 每题 1 次有效尝试（`canonical_selection: first valid attempt 1`），共 360 runs | **每题 × 每模型 4 次独立计分尝试**（`attempts: 4`），21 Harnesses × 5 Models × 62 Tasks × 4 = **26,040 runs** |
| **容器资源与超时** | Runta Golden Checkpoint（4 vCPU / 8 GiB / 50 GiB 磁盘），单题 `task.toml` 定义超时 | Runta 沙箱：CPU `[1, 4]` 核，内存 `[2048, 8192]` MB，磁盘 `32768` MB，`agent_timeout_sec: [900, 28800]`，`multiplier: 1` |
| **防作弊审计** | 人工/规则排查 `infra_invalid` | 新增 `lookup` 标记（`1` = `online solution lookup`，`2` = `reward-hacking audit`），命中作弊的通过记录强制判为 `FAIL`（`HACKED = "fail"`） |
| **参评 DSH 版本** | `0.1.0-rc.8`（`dsh-creator`, `dsh-standard`, `dsh-ptc`, `dsh-minimal`） | `0.2.1-rc.3`（`deepseek-creator`, `deepseek-code`, `deepseek-standard`, `deepseek-minimal`） |
| **参评 Codex 版本** | `0.148.0` | `0.164.0+baseten-catalog.1` |

**本地题库直接获取验证**：  
我们已在当前机器通过 `harbor 0.22.0` 的 `PackageDatasetClient` 与 CLI 实测验证：**无需克隆私有题库，直接通过 `harbor run -d frontier-harness-eval/frontier-harness-eval@v1.1.0 -i <task_name>` 即可从 Harbor Supabase Registry 自动拉取全部 62 道内容寻址（SHA-256 锁定）的评测题目定义、Dockerfile/预构建镜像与 `tests/test.sh` 验证脚本**（同时本地 `~/.cache/harbor/tasks/` 已缓存了 23 道常用 Terminal-Bench 题目）。

### 1.3 官方评测运行器、Harbor 接入架构与评分逻辑

在官方仓库 `skills/frontierharness-eval/` 与 Harbor `0.22.0`（位于 `~/.local/share/uv/tools/harbor/`）中，评测执行与计分闭环如下：

1. **Trial 生命周期（Harbor 4 阶段）**：
   - `env_setup`：根据题目 `task.toml` 构建或拉取 Docker 镜像，通过 `docker compose` 启动隔离任务容器（服务名固定为 `main`，默认工作目录为 `/app`）。
   - `agent_setup`：如果 Agent 继承自 `BaseInstalledAgent`（Harbor 容器内 CLI 模式），Harbor 在容器内执行 `agent.install()`（例如通过 nvm 安装 Node.js CLI 或注入二进制文件）。若已预装则跳过。
   - `agent`（核心执行期）：Harbor 调用 `agent.run(instruction, environment, context)`，在受控超时（如 900s ~ 3600s）内将 `instruction.md` 传给 Agent 执行，并将日志/会话轨迹拉回宿主机的 `<job>/<trial>/agent/` 目录。
   - `verifier`：Agent 退出或超时后，Harbor 将题目的 `tests/` 上传至容器并运行验证脚本，生成 `verifier_result.rewards.reward`（`>= 1.0` 为通过，`0.0` 为失败）及 `ctrf.json` 测试报告，写入 `<job>/<trial>/result.json`。

2. **Codex CLI 在 Harbor 中的官方接入方式**（见 `harbor/agents/installed/codex.py`）：
   - Codex 作为内置 `BaseInstalledAgent` 在任务容器内直接执行：
   ```bash
   codex exec \
     --dangerously-bypass-approvals-and-sandbox \
     --skip-git-repo-check \
     --model <model> \
     --json \
     --enable unified_exec \
     -c model_reasoning_effort=high \
     -- "<escaped_instruction>" 2>&1 </dev/null | tee /logs/agent/codex.txt
   ```
   - **关键细节**：Harbor 的 Codex 适配器默认显式开启了 `--dangerously-bypass-approvals-and-sandbox`（因为在 Docker 容器内无需二次沙箱，避免 Landlock/bwrap 在非特权容器中权限失败）以及 **`--enable unified_exec`**（启用 Codex 的交互式 PTY 持久进程执行工具 `exec_command` / `write_stdin`）！

3. **DSH 在 FrontierHarness 中的接入与计分解析**（见 `usage_details.py` 与 `calculate-cost.py`）：
   - DSH 在 Harbor `0.22.0` 中尚无内置适配器，需通过 Harbor 的自定义类导入机制 `--agent <module.path:ClassName>` 接入。
   - 评测运行结束后，适配器将 DSH 的 JSONL 会话日志拷贝为 trial `agent/dsh-session.jsonl`。
   - `usage_details.py` 中的 `_dsh()` 解析器读取 `dsh-session.jsonl` 中所有 `"type": "assistant/message"` 事件的 `data.usage`（`inputTokens` 为非缓存新增输入，`cacheReadTokens` 为缓存命中输入，`outputTokens` 为输出），统计 API 调用轮数 `calls`，并提取第一轮 `first_cached` 将冷启动首轮缓存重定价为全价输入（`cost_first_cold_usd`）。
   - **有效性判定（`calculate-cost.py:score`）**：只有当 `reward >= 1` 且观测到真实的模型调用（`calls > 0` 或非零 token）时才计为 `success`；若 `agent_execution.started_at` 已开始且触发 `AgentTimeoutError`（或 exit code 124/137）则计为有效失败（`failure`, `reward = 0`）；容器启动失败、镜像拉取失败或未进入 Agent 执行阶段则标记为 `infra_invalid` 并从分母剔除。

---

## 2. 排行榜真实得分差距与 DSH 典型失分模式诊断

### 2.1 FrontierHarness v1.1（26,040 Trials）全局排名与分模型表现

对 `https://frontierharness.org/api/live` 全量 26,040 条记录严格按官方 `js/live.js` 规则（剔除 `INFRA`，将 `lookup > 0` 的作弊通过判为 `FAIL`）聚合，21 个参评 Harness 的完整表现如下：

| 排名 | Harness 标识 | 版本号 | 4-Attempt 总通过率 | 首轮通过率 (Att.1) | 超时率 (Timeout) | 作弊拦截 | 缓存命中率 | 5 模型总推理成本 |
|---:|---|---|---:|---:|---:|---:|---:|---:|
| 1 | `zcode` | `0.17.0` | **61.94%** (768/1240) | 60.65% | 9.2% | 2 | 92.0% | $809.07 |
| **2** | **`codex` (Codex CLI)** | **`0.164.0+baseten`** | **61.13%** (758/1240) | **61.61%** | **7.2%** | 6 | 93.9% | **$708.44** |
| 3 | `kimi-code` | `2.3.1` | 60.16% (746/1240) | 59.35% | 10.0% | 3 | 93.3% | $802.36 |
| 4 | `grok-build` | `1.0.67` | 60.00% (744/1240) | 57.42% | 10.9% | 5 | 92.4% | $880.15 |
| 5 | `hermes` | `0.22.5` | 59.92% (743/1240) | 60.97% | 9.9% | 31 | 93.0% | $841.44 |
| 6 | `alma` | `0.4.212` | 59.68% (740/1240) | 61.61% | 9.5% | 4 | 91.0% | $893.73 |
| 7 | `claude-code` | `2.1.308` | 58.87% (730/1240) | 58.71% | 14.2% | 5 | 94.3% | $1,121.92 |
| 8 | `mini-swe-agent` | `2.4.6` | 58.63% (727/1240) | 57.42% | 12.4% | 9 | 94.7% | $918.81 |
| 9 | `pi` | `1.4.0` | 57.74% (716/1240) | 57.10% | 11.9% | 8 | 94.5% | $685.11 |
| 12 | `opencode` | `1.19.4` | 57.42% (712/1240) | 54.84% | 10.5% | 8 | 94.6% | $785.74 |
| **13** | **`deepseek-minimal`** | **`0.2.1-rc.3`** | **57.42%** (712/1240) | **56.13%** | **12.1%** | 5 | 95.1% | **$805.45** |
| 14 | `oh-my-pi` | `18.12.6` | 57.34% (711/1240) | 57.42% | 9.4% | 42 | 93.1% | $691.98 |
| **17** | **`deepseek-creator`** | **`0.2.1-rc.3`** | **56.13%** (696/1240) | **56.13%** | **12.8%** | **0** | **95.5%** | **$865.20** |
| **18** | **`deepseek-code`** | **`0.2.1-rc.3`** | **55.24%** (685/1240) | **55.48%** | **13.3%** | 3 | 94.5% | **$896.67** |
| **19** | **`deepseek-standard`** | **`0.2.1-rc.3`** | **55.00%** (682/1240) | **53.55%** | **12.5%** | 7 | 94.6% | **$826.26** |
| 20 | `antigravity-cli` | `1.4.6` | 55.00% (682/1240) | 53.23% | 11.7% | 5 | 95.6% | $1,085.35 |
| 21 | `exo` | `825318306c0e` | 50.65% (628/1240) | 49.35% | 16.3% | 15 | 91.1% | $850.34 |

#### 分模型 4-Attempt 通过率对比（Codex vs DSH 全系列）

| Harness | `GLM-5.3` | `GLM-5.3-Flash` | `DeepSeek-V4.1-Flash` | `Muse Spark Open` | `Kimi-K3` | 5 模型均值 |
|---|---:|---:|---:|---:|---:|---:|
| **`codex`** | **57.7%** (143) | **59.3%** (147) | **67.3%** (167) | **57.7%** (143) | **63.7%** (158) | **61.13%** |
| `deepseek-minimal` | 55.2% (137) | 55.2% (137) | 63.7% (158) | 53.6% (133) | 59.3% (147) | 57.42% |
| `deepseek-creator` | 51.6% (128) | 54.0% (134) | 64.9% (161) | 52.4% (130) | 57.7% (143) | 56.13% |
| `deepseek-code` | 48.4% (120) | 54.8% (136) | 64.1% (159) | 52.8% (131) | 56.0% (139) | 55.24% |
| `deepseek-standard` | 54.0% (134) | 54.8% (136) | 62.1% (154) | 49.6% (123) | 54.4% (135) | 55.00% |
| **Codex 领先 Creator** | **+6.1 pp** | **+5.3 pp** | **+2.4 pp** | **+5.3 pp** | **+6.0 pp** | **+5.00 pp** |

> **核心发现 1**：在 v1.1 的全部 5 个模型上，**Codex CLI 全面领先 DSH 所有 4 个预设变体**。整体 4-attempt 通过率上，Codex（61.13%）领先 `deepseek-creator`（56.13%）整整 **+5.00 个百分点（多通过 62 个 trial）**，领先 `deepseek-standard`（55.00%）**+6.13 个百分点**；首轮通过率（Attempt 1）差距更大（61.61% vs Creator 56.13% = **+5.48 pp**，vs Standard 53.55% = **+8.06 pp**）。  
> **核心发现 2**：耐人寻味的是，在 DSH 自身的 4 个配置中，**工具最精简、唯一使用持久 PTY Shell（`persistent-bash`）且无复杂外围工具干扰的 `deepseek-minimal`（57.42%，第 13 名）反而显著优于功能最全的 `deepseek-creator`（56.13%，第 17 名）和 `deepseek-standard`（55.00%，第 19 名）**！而在非自家模型（如 `GLM-5.3`、`Muse Spark Open`、`Kimi-K3`）上，DSH 复杂工具链与提示词的不适应性将差距进一步拉大至 **5.3 ~ 9.3 pp**。  
> **核心发现 3**：Codex 的 **超时率仅为 7.2%（全场最低）**，总推理成本仅 **$708.44**；而 DSH 四个模式的超时率高达 **12.1% ~ 13.3%（几乎是 Codex 的两倍）**，且总成本更高（$805 ~ $897）。

### 2.2 FrontierHarness v1.0（360 Trials）基线对比

在早期 v1.0（30 题，Kimi K3 单次尝试）上：
- **Codex (`0.148.0`)**：**66.7%**（20/30 通过），有效单题通过成本 $3.47，中位缓存命中率 88.0%，中位耗时 6m 43s（排名第 1）。
- **DSH Creator (`0.1.0-rc.8`)**：**63.3%**（19/30 通过），有效单题通过成本 $3.28，中位缓存命中率 84.3%，中位耗时 6m 44s（并列第 2）。
- **DSH Standard / PTC**：**60.0%**（18/30 通过）；**DSH Minimal**：**56.7%**（17/30 通过）。
- 在 v1.0 的 DeepSWE 大型代码库修改任务（如 `arktype-json-schema-refs-dependencies`、`expr-try-catch-errors`、`python-statemachine-state-data-scoping`）中，DSH Creator 多次跑满 3600s 触发超时失败，而 Codex 在 2200s~3500s 内完成了多文件补丁与回归验证。

### 2.3 任务类别、难度区间与高区分度单题差距剖析

按 v1.1 的子集、难度与任务类别拆解 Codex CLI 与 DSH Creator 的差距：

1. **按子集与难度拆解**：
   - **`tb21`（45 道经典终端工程题）**：Codex **77.3%**（超时率 9.8%） vs DSH Creator **69.8%**（超时率 **17.6%**），差距高达 **+7.5 pp**！
   - **`tb4`（17 道极难前沿题，未标定难度）**：Codex 18.2% vs DSH Creator 20.0%（整体均处于低通过率探索区）。
   - **`medium` 中等难度（主战场）**：Codex **79.8%**（超时率 7.4%） vs DSH Creator **68.1%**（超时率 **18.1%**），**差距惊人地达到 +11.7 pp**！`hard` 难度两者接近（69.3% vs 69.6%）。说明 DSH Creator 并非败在模型能力上限，而是**在本应稳拿分的工程执行、服务联调、模型训练 CLI 和文件处理中等复杂度任务上大量无谓翻车或超时**。

2. **差距最大的类别（`tb21`）**：
   - `model-training`（n=2）：Codex **82.5%** vs Creator **55.0%**（**+27.5 pp**）
   - `data-science`（n=4）：Codex **78.8%** vs Creator **56.2%**（**+22.5 pp**）
   - `file-operations`（n=2）：Codex **62.5%** vs Creator **40.0%**（**+22.5 pp**，Creator 40 次运行超时 23 次！）
   - `scientific-computing`（n=4）：Codex **46.2%** vs Creator **35.0%**（**+11.2 pp**，Creator 超时 36 次 vs Codex 12 次）
   - `software-engineering`（n=13）：Codex **81.2%** vs Creator **70.4%**（**+10.8 pp**）

3. **单题级极端差距样本（每题 20 次运行 = 5 模型 × 4 尝试）**：
   - `hf-model-inference`：Codex **19/20 (95%)** vs Creator **5/20 (25%)**（Δ **+70 pp**）— Creator 平均仅跑 167k input tokens 就过早结束但未通过验证（后台服务未就绪或过早退出导致容器内服务被杀/未验证端到端请求）。
   - `kv-store-grpc`：Codex **17/20 (85%)** vs Creator **5/20 (25%)**（Δ **+60 pp**）— gRPC 服务启动、端口监听与客户端联调类任务，Codex 拥有 `exec_command` + `write_stdin`（unified_exec PTY 会话），而 Creator 的无状态 `bash` + 后台 `job` 在服务守护或生命周期管理上极易出错。
   - `pypi-server`：Codex **15/20 (75%)** vs Creator **4/20 (20%)**（Δ **+55 pp**）— 同属本地 HTTP/PyPI 守护进程构建与联调验证任务！
   - `pytorch-model-cli`：Codex **14/20 (70%, 0 TO)** vs Creator **4/20 (20%, 6 TO)**（Δ **+50 pp**）— Creator 平均消耗 1.10M input tokens、30.2k output tokens 陷入低效编辑/重试死循环直至超时，而 Codex 仅用 528k input / 15.9k output。
   - `adaptive-rejection-sampler`（+40 pp）、`gcode-to-text`（+35 pp，Creator 18/20 超时！）、`wal-recovery-ordering`（+35 pp，Creator 消耗 4.54M input tokens 耗时翻倍仍失败）、`tune-mjcf`（+35 pp，Creator 14/20 超时）。

### 2.4 DSH Creator / Standard 相对 Codex CLI 的五大典型失分根因

结合上述量化数据与下文第 4、5 节对 DSH 源码的解剖，DSH Creator（`preset-cordis`）失分的根本原因非常清晰：

1. **工具面严重膨胀与职责错位（22+ 个工具 vs Codex 精简核心工具）**：
   - `preset-cordis` 的设计初衷是**“在 Web GUI 中帮助用户定制 DSH 自身插件与配置”**（Persona 原文：`You help the user customize DeepSeek Harness itself`），并挂载了 `cordis_inspect_list`、`cordis_inspect_query`、`plugin_manager`、`plugin_market`、`schedule_*`（4 个定时任务工具）、`create_goal`/`update_goal`/`get_goal`、`exit_plan_mode`、`ask_user_question`、`present`、`workflow`、`subagent`、`subagent_fork`、`todo_write`、`web_fetch`、`web_search` 等 **超过 22 个工具**，外加 `harness-dev-context`（向模型灌输 DSH 源码路径与 Web GUI HMR 规则）。
   - 在无头终端评测任务中，这些无关工具不仅浪费每轮数千 Token 的 Schema 预算，更会诱导模型误调 `ask_user_question`、`create_goal` 或按 Web 交付习惯提前收尾。

2. **后台守护进程与交互式终端能力缺失（最致命的 +55~+70pp 失分点）**：
   - 在 `hf-model-inference`、`kv-store-grpc`、`pypi-server`、`mailman` 等要求**“在容器内启动常驻后台服务（gRPC/FastAPI/PyPI）并让后续 Verifier 访问该服务”**的题目中，DSH 的 `dsh-tool-bash` 每次调用都在独立进程组中执行，且 **`dsh-subprocess-local` / `dsh-jobs-local` 在 DSH 进程退出（`app.current.fiber.dispose()`）时会主动向其管理的所有子进程树发送 `SIGTERM -> SIGKILL` 进行清场（quiescence teardown）**！这意味着 Agent 通过 `bash(run_in_background: true)` 启动的任何服务，在 `dsh headless` 结束退出的一瞬间就会被 Harness 自己全部杀死，等到 Harbor 进入 `verifier` 阶段测试端口时，服务早已死掉！
   - 此外，`preset-cordis` 未挂载交互式 PTY 工具（`dsh-tool-terminal` 或 Codex 风格的 `exec_command`/`write_stdin`），面对 REPL、调试器、交互式 CLI 或需要观察流式输出的程序时束手无策。

3. **默认关闭 `apply_patch`，单点 `edit` 在跨文件/多处重构中轮次爆炸**：
   - 尽管 DSH 源码中已经完整移植了 OpenAI Codex `rust-v0.158.0` 的补丁解析与四阶段模糊匹配器（`@deepseek-ai/dsh-fs-patch` + `tool-fs` 的 `applyPatch: true`），但 **`dsh-base`、`preset-standard`、`preset-cordis`、`preset-ptc` 全部硬编码了 `applyPatch: false`**！
   - 模型被迫使用精确字面量匹配的 `edit(file_path, old_string, new_string)`，一旦缩进或空白稍有偏差便报错重试，且多文件修改必须拆成多次串行/分步调用，导致在 `wal-recovery-ordering`、`pytorch-model-cli`、`gcode-to-text` 等题目上输出 Token 翻倍（30k~83k output tokens）并大量超时（17.6% 超时率 vs Codex 7.2%）。

4. **缺乏面向自治软件工程的验证闭环系统提示词（Prompt Engineering 差距）**：
   - DSH 的默认系统提示词是**“工具说明书拼接体”**：`personaPrefix` 仅有一句 `"You are a coding agent powered by the {{model}} model."`，后面全是各个工具插件自行注册的单句限制（如 `Use the read tool — not shell commands like cat...`），**完全缺失 Codex CLI 系统提示词中关于自主定位根因、最小化外科手术式修改、启动持久化脱离进程（nohup/daemonize）、主动编写与运行边界测试、在结束前验证工作树与服务存活状态的工程纪律指导**。

5. **Linux 进程沙箱（`bwrap` / `landlock`）与受限容器环境的摩擦**：
   - `dsh-base` 默认启用 `sandbox-policy: workspace-write` + `approval: ask` + `bash-sandbox`。在 Docker 评测容器中，若未显式传入 `--permission-mode danger-full-access --approval-policy never`，向 `/tmp` 以外的系统目录（如 `/etc/nginx`、`/var/lib`、`/usr/local`、全局 Python 环境，常见于 `mailman`、` pypi-server`、`sqlite-with-gcov`）写入会直接触发 `[sandbox: file access denied under workspace-write mode]`，且无人工审批通道时直接拒绝执行。

---

## 3. 本地环境对 30 道高区分度题目运行 DSH 与 Codex CLI 的完整方案

当前机器具备完整的本地评测条件：
- **Harbor `0.22.0`**：`~/.local/bin/harbor`（可直接拉取 `frontier-harness-eval/frontier-harness-eval@v1.1.0` 全部 62 题）
- **Codex CLI `0.164.0`**：`~/.local/bin/codex`
- **DSH CLI `0.2.2-rc.1`**：`<dsh-runtime-root>/node_modules/.bin/dsh`（及 `<dsh-source-root>` 源码）
- **Docker Daemon**：本地正常运行，`docker0` 网桥网关为 `172.17.0.1`
- **统一被测模型端点**：宿主机 `http://localhost:4141/v1`（Responses API 端点），模型 `gpt-6-luna`，API Key `sk-1234`

### 3.1 30 道高区分度基准题单遴选（Linux Docker 兼容）

从 FrontierHarness v1.1 的 62 道题目中，剔除全员 0% 的未解死题（`bun-sourcemap-leak`, `glycan-ms2-elucidation`, `ontology-kg-querying`）、全员 ≥95% 的饱和简单题（14 道）以及需要 Windows 容器的 `install-windows-3.11`，按 **21 个 Harness 间标准差 + `|Codex - DSH Creator|` 区分度** 排序，选出覆盖全部核心类别的 **30 道高区分度 Linux 基准题目**：

| 序号 | 题目名称 (`task_name`) | 子集 | 类别 | 超时 | Codex 通过率 | DSH Creator 通过率 | 差距 (Δ) | 考察重点 |
|---:|---|---|---|---:|---:|---:|---:|---|
| 1 | `hf-model-inference` | tb21 | data-science | 900s | 95.0% | 25.0% | +70.0 pp | 本地模型服务守护进程启动与 HTTP 验证 |
| 2 | `kv-store-grpc` | tb21 | software-engineering | 900s | 85.0% | 25.0% | +60.0 pp | gRPC 服务端实现、后台常驻与客户端联调 |
| 3 | `pypi-server` | tb21 | software-engineering | 900s | 75.0% | 20.0% | +55.0 pp | 本地包仓库守护服务与打包上传闭环 |
| 4 | `pytorch-model-cli` | tb21 | model-training | 900s | 70.0% | 20.0% | +50.0 pp | C++/CLI 推理工程构建与耗时预算控制 |
| 5 | `adaptive-rejection-sampler` | tb21 | scientific-computing | 900s | 70.0% | 30.0% | +40.0 pp | 数值采样算法实现与统计检验迭代 |
| 6 | `gcode-to-text` | tb21 | file-operations | 900s | 40.0% | 5.0% | +35.0 pp | 大规模 G-code 几何轨迹解析与防超时 |
| 7 | `wal-recovery-ordering` | tb4 | Software | task | 55.0% | 20.0% | +35.0 pp | 存储引擎 WAL 恢复序深度 Bug 定位与补丁 |
| 8 | `tune-mjcf` | tb21 | scientific-computing | 900s | 65.0% | 30.0% | +35.0 pp | MuJoCo XML 物理仿真调优与基准速度对齐 |
| 9 | `mailman` | tb21 | system-administration | 1800s | 95.0% | 75.0% | +20.0 pp | 邮件列表系统级配置、权限与守护进程联调 |
| 10 | `model-extraction-relu-logits` | tb21 | mathematics | 900s | 50.0% | 35.0% | +15.0 pp | ReLU 网络参数提取数学推导与脚本实验 |
| 11 | `roy-polymorph-cn` | tb4 | Science | task | 25.0% | 10.0% | +15.0 pp | 计算化学/晶体多态分析复杂科学计算 |
| 12 | `batched-eval-parity` | tb4 | ML | task | 25.0% | 15.0% | +10.0 pp | 批处理推理数值等价性调试与张量对齐 |
| 13 | `large-scale-text-editing` | tb21 | file-operations | 1200s | 85.0% | 75.0% | +10.0 pp | 大文件批处理编辑策略（脚本/补丁 vs 逐行工具） |
| 14 | `rstan-to-pystan` | tb21 | data-science | 1800s | 50.0% | 40.0% | +10.0 pp | 跨语言概率模型迁移与环境编译排错 |
| 15 | `cancel-async-tasks` | tb21 | software-engineering | 900s | 90.0% | 80.0% | +10.0 pp | Python 异步并发取消边界条件与单元测试 |
| 16 | `sqlite-with-gcov` | tb21 | system-administration | 900s | 100.0% | 95.0% | +5.0 pp | 源码编译 C 项目与 gcov 覆盖率工具链 |
| 17 | `mteb-leaderboard` | tb21 | data-science | 3600s | 80.0% | 75.0% | +5.0 pp | 数据处理管线与评测榜单指标复现 |
| 18 | `caffe-cifar-10` | tb21 | machine-learning | 3600s | 100.0% | 95.0% | +5.0 pp | 传统深度学习框架构建、训练与精度达标 |
| 19 | `sam-cell-seg` | tb21 | data-science | 7200s | 90.0% | 85.0% | +5.0 pp | 视觉分割模型微调/推理管线 |
| 20 | `schemelike-metacircular-eval` | tb21 | software-engineering | 2400s | 75.0% | 70.0% | +5.0 pp | 元循环求值器复杂语言特性实现 |
| 21 | `regex-log` | tb21 | data-processing | 900s | 100.0% | 95.0% | +5.0 pp | 复杂日志正则提取与边界验证 |
| 22 | `path-tracing-reverse` | tb21 | software-engineering | 1800s | 65.0% | 60.0% | +5.0 pp | 逆向渲染/路径追踪 C++ 重构优化 |
| 23 | `dna-assembly` | tb21 | scientific-computing | 1800s | 25.0% | 20.0% | +5.0 pp | 序列组装算法与生物信息验证 |
| 24 | `pytorch-model-recovery` | tb21 | model-training | 900s | 95.0% | 90.0% | +5.0 pp | 权重恢复与 PyTorch 模型结构重建 |
| 25 | `chess-best-move` | tb21 | games | 900s | 70.0% | 70.0% | 0.0 pp | 博弈搜索与视觉/棋盘状态解析 |
| 26 | `embedding-drift-monitor` | tb4 | ML | task | 65.0% | 65.0% | 0.0 pp | 分布漂移检测工程实现 |
| 27 | `code-from-image` | tb21 | software-engineering | 1200s | 75.0% | 85.0% | -10.0 pp | 多模态读图（`read_image`/`view_image`）代码还原 |
| 28 | `mvcc-lsm-compaction` | tb4 | Software | task | 40.0% | 70.0% | -30.0 pp | LSM-Tree MVCC 压缩回归保护（防止改坏已有优势） |
| 29 | `dna-insert` | tb21 | scientific-computing | 1800s | 25.0% | 60.0% | -35.0 pp | 生物序列插入设计（回归保护） |
| 30 | `video-processing` | tb21 | video-processing | 3600s | 5.0% | 50.0% | -45.0 pp | 视频帧处理算法（回归保护，防 Codex 超时陷阱） |

### 3.2 Harbor 自定义 Agent Adapter 接入机制（Docker 容器网络与代理路由）

在本地 Docker 模式下运行 Harbor 时，有两个**必须解决的底层工程细节**：

1. **容器访问宿主机 `localhost:4141` 代理**：
   - 任务容器内部的 `localhost` 指向容器自身而非宿主机！必须通过 Docker Compose Overlay 注入 `extra_hosts: ["host.docker.internal:host-gateway"]`，并将容器内的 `OPENAI_BASE_URL` 指向 `http://host.docker.internal:4141/v1`（对于 `allow_internet = false` 的隔离网络任务，还需在 `harbor run` 时传入 `--allow-agent-host host.docker.internal` 或 `--allow-agent-host 172.17.0.1` 放行 Agent 阶段到宿主机网关的流量）。
   - Compose Overlay 文件 `harbor-local-proxy.yaml`：
     ```yaml
     services:
       main:
         extra_hosts:
           - "host.docker.internal:host-gateway"
     ```

2. **Codex CLI 与 DSH 在容器内的挂载/安装**：
   - **Codex CLI**：宿主机 `~/.local/bin/codex` 是静态/自包含 Linux x86_64 二进制，既可让 Harbor 内置 `codex` 适配器自动安装，更可通过 `--mounts` 直接将宿主机 `codex` 二进制只读挂载进容器 `/usr/local/bin/codex`（零安装耗时，且精确固定 `0.164.0` 版本），并通过 `--ak config='{"model_provider":"proxy","model_providers":{"proxy":{"name":"Proxy","base_url":"http://host.docker.internal:4141/v1","env_key":"OPENAI_API_KEY","wire_api":"responses"}}}'` 指定 Responses API！
   - **DSH (`dsh-codex` 自定义模式)**：同理，可将宿主机 Node.js 二进制目录、DSH 安装目录 `<dsh-runtime-root>` 以及我们开发的 `<repo-root>` 只读挂载进容器 `/opt/dsh-runtime` 与 `/opt/dsh-codex-mode`，编写一个约 80 行的 Python Harbor Adapter `dsh_harbor_agent.py:DshCodexAgent`（继承 `BaseInstalledAgent`）：
     - `install()`：由于通过 `--mounts` 只读挂载，无需联网 `npm install`，秒级就绪。
     - `run()`：在容器当前工作目录执行：
       ```bash
       DSH_HOME=/tmp/dsh-home \
       DSH_TELEMETRY_DISABLED=1 \
       OPENAI_API_KEY=sk-1234 \
       /opt/node/bin/node /opt/dsh-runtime/node_modules/.bin/dsh \
         --profile headless \
         --patch /opt/dsh-codex-mode/headless.patch.yml \
         --permission-mode danger-full-access \
         --approval-policy never \
         --json - < /tmp/instruction.txt | tee /logs/agent/dsh-stream.jsonl
       ```
     - `finally`：将 `/tmp/dsh-home/sessions/**/*.jsonl` 复制到 `/logs/agent/dsh-session.jsonl`，完美兼容 FrontierHarness 官方 `usage_details.py:_dsh` 计费与轮数统计脚本！

### 3.3 本地一键运行 Codex CLI 与 DSH Headless 评测命令

```bash
# 1. 运行 Codex CLI 基线（以高区分度题 hf-model-inference / kv-store-grpc 为例，或用 -i 传入全部 30 题）
OPENAI_API_KEY=sk-1234 OPENAI_BASE_URL=http://host.docker.internal:4141/v1 \
harbor run \
  -d frontier-harness-eval/frontier-harness-eval@v1.1.0 \
  -i hf-model-inference -i kv-store-grpc -i pypi-server \
  -a codex \
  -m openai/gpt-6-luna \
  --ak reasoning_effort=high \
  --ae OPENAI_API_KEY=sk-1234 \
  --ae OPENAI_BASE_URL=http://host.docker.internal:4141/v1 \
  --allow-agent-host host.docker.internal \
  --extra-docker-compose ./harbor-local-proxy.yaml \
  --mounts '["~/.local/bin/codex:/usr/local/bin/codex:ro"]' \
  --jobs-dir ./eval-runs/codex-baseline \
  -n 2 -y

# 2. 运行 DSH 自定义 Codex 模式（通过 Harbor 自定义 Agent 导入路径）
PYTHONPATH=<repo-root>/eval \
harbor run \
  -d frontier-harness-eval/frontier-harness-eval@v1.1.0 \
  -i hf-model-inference -i kv-store-grpc -i pypi-server \
  -a dsh_harbor_agent:DshCodexAgent \
  -m openai/gpt-6-luna \
  --ae OPENAI_API_KEY=sk-1234 \
  --ae OPENAI_BASE_URL=http://host.docker.internal:4141/v1 \
  --allow-agent-host host.docker.internal \
  --extra-docker-compose ./harbor-local-proxy.yaml \
  --jobs-dir ./eval-runs/dsh-codex-candidate \
  -n 2 -y
```

---

## 4. DSH 架构与 Creator / Standard / Headless 组合机制深度剖析

### 4.1 Profile 启动栈、Runtime Resolution 与 Patch 覆盖优先级

阅读 `apps/cli/src/profile-boot.ts` 与 `packages/boot/app-boot/src/profile.ts`，DSH 的所有形态（Web、Headless、SDK、ACP）共享同一个微内核启动器：

1. **Profile 目录结构**（位于 `$DSH_HOME/profiles/<name>/`）：
   - `cordis.yml`：每次启动时由 `prepareProfile()` 强制重写为空数组 `[]`，仅作为 Cordis Loader 的 `baseUrl` 锚点。
   - `package.json`：声明外部安装的插件依赖及有序的 `dsh.profile.bundles` 列表。内置模板（`packages/util/official-bundles/src/bundles.ts`）为：
     - `web`: `['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']`
     - `headless`: `['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless']`
     - `sdk`: `['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-sdk-app']`
     - `acp`: `['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-acp-app']`
   - `cordis.patch.yml`：当前 Profile 的用户级补丁层（Web Settings 保存的配置写入此处）。

2. **五层 Patch 叠加顺序（后写胜出，且 `config` 为整块替换而非深度合并！）**：
   1. `dsh.profile.bundles` 中各 Bundle 按顺序展开的 `dsh.bundle.patch` 文件列表；
   2. Profile 级补丁：`$DSH_HOME/profiles/<name>/cordis.patch.yml`；
   3. 全局机器级补丁：`$DSH_HOME/cordis.patch.yml`；
   4. 命令行 `--patch <file>` 覆盖层（支持重复传入多个 `--patch`，按 argv 顺序依次叠加！）；
   5. 启动器环境开关（例如非空 `DSH_TELEMETRY_DISABLED` 自动注入 `- { id: session-telemetry-otel, disabled: true }`）。

   > **极重要陷阱警示**：Cordis Loader 的 `- id: <target>` 补丁会**整块替换（wholesale replace）目标行的 `config` 对象**，绝不会做 JSON deep-merge！因此任何覆盖已有行（如 `tool-fs`、`sandbox-policy`、`llm-pi-ai`）的 Patch 都必须完整声明该行所需的全部 `config` 字段。

3. **双锚点模块解析（Two-Anchor Runtime Resolution）**：
   - `createRuntimeResolution()` 在挂载任何插件前遍历 DSH 安装目录（`INSTALL_ANCHOR`）与 Profile `node_modules`，注入 Node 的 ESM/CJS 解析器。因此，自定义 Bundle 内部引用任何 DSH 内置插件包（如 `@deepseek-ai/dsh-agent-preset`、`@deepseek-ai/dsh-tool-fs`、`@deepseek-ai/dsh-terminal-bash` 等）**完全不需要在 Bundle 的 `package.json` 中写 `dependencies`**，直接由宿主安装目录解析并共享单例 `cordis` 实例！

### 4.2 Web 模式（Host Plane vs Agent Preset Plane）与四大内置 Preset 对比

在 `packages/bundle/web-app/cordis.patch.yml`（第 504~627 行）中，Web 模式采用了精妙的 **Host 平面与 Agent Preset 平面分离架构**：

- **为什么分离**：`dsh-base` 在顶层（Host 平面）默认挂载了单会话 CLI 所需的全套工具（`tool-bash`, `tool-fs`, `tool-fs-search`, `tool-jobs`, `compaction-basic`, `tool-result-pruner`, `plan-mode`, `tool-subagent`, `tool-todo`, `tool-web` 等）。而 `dsh-web-app` 需要支持不同会话选择不同模式，因此 **`dsh-web-app/cordis.patch.yml` 将 `dsh-base` 中的上述 19 个 Agent 侧工具/策略行全部显式设为 `disabled: true`**，转而插入 `agent-preset-registry`（默认 `standard`），再由 `presets/*.patch.yml` 声明四个 `@deepseek-ai/dsh-agent-preset`：

| 特性维度 | `preset-standard` (`order: 1`) | `preset-ptc` (`order: 2`) | `preset-minimal` (`order: 3`) | `preset-cordis` / Creator (`order: 4`) |
|---|---|---|---|---|
| **定位** | 通用多工具编码模式 | JS 代码编排工具调用模式 | 极简持久终端 SWE 模式 | DSH 自身插件定制（Creator 模式） |
| **Persona** | `You are a coding agent powered by the {{model}} model.` | 同 Standard | `You are a helpful software engineer assistant.` (`complete: true`, `includeRuntimeContext: false`) | `You are a coding agent powered by the {{model}} model. You help the user customize DeepSeek Harness itself.` |
| **Shell / 终端** | 无状态 `tool-bash` + `tool-jobs` | 无状态 `tool-bash` + `tool-jobs` | **持久 PTY `persistent-bash`** (`timeoutMs: 300000`)，无 `tool-jobs` | 无状态 `tool-bash` + `tool-jobs` |
| **文件读写与补丁** | `read`, `read_image`, `write`, `edit` (`applyPatch: false`) | 同 Standard (`applyPatch: false`) | **仅 `read_image`**（关闭 `read`/`write`/`edit`，全靠 bash） | 同 Standard (`applyPatch: false`) |
| **搜索工具** | `glob`, `grep` | `glob`, `grep` | 无（靠 bash `rg`/`find`） | `glob`, `grep` |
| **执行器** | Native (`tool-executor-native`) | PTC (`tool-executor-ptc`) | Native | Native |
| **规划/目标/待办** | `plan-mode`, `tool-goal`, `tool-todo`, `tool-schedule`, `tool-ask-user` | 同 Standard | **全部不挂载** | 同 Standard |
| **子智能体/工作流** | `subagent`, `subagent_fork`, `workflow`, `send_message`, `list_agents` | `subagent`, `subagent_fork`（关闭 `workflow`） | **全部不挂载** | 同 Standard |
| **专有扩展工具** | `present`, `tool-office`, `plugin_manager` | `present`, `tool-office` | 无 | `present`, **`tool-cordis` (`cordis_inspect_*`)**, **`plugin_manager`**, **`plugin_market`** |
| **压缩与裁剪** | `compaction-basic` + `tool-result-pruner` (8192 chars) | 同 Standard | 仅 `compaction-basic`（无 pruner） | 同 Standard |

> **关键洞察**：对比 `preset-minimal` 与 `preset-cordis` 可以解释为什么 v1.1 榜单上 `deepseek-minimal`（57.42%）反而比 `deepseek-creator`（56.13%）高出 1.29 pp：`preset-minimal` 用 `complete: true` 屏蔽了所有冗长的内置工具教条和 `harness-dev-context`，且用持久 PTY Shell 避免了无状态进程组频发断联，但它走向了另一个极端——砍掉了结构化文件补丁工具（`apply_patch`）、多终端并发控制和工程系统提示词。**Codex CLI 正好处于两者的黄金交汇点：极度克制但精准的 5~7 个正交核心工具（PTY `exec_command` + `write_stdin`、`apply_patch`、`read_image`、`update_plan`、可选子智能体）+ 深度打磨的软件工程自治 System Prompt！**

### 4.3 CLI 评测入口：`dsh-headless`、`dsh-sdk-app`、`dsh-acp-app` 与 `--patch` 机制

- **`dsh-headless`（命令行单次评测首选入口）**：
  - 直接构建在 `dsh-base` 之上，**不挂载 `dsh-web-app`，也不挂载 `agent-preset-registry`**！
  - 因此，在 `dsh --profile headless` 中，Agent 直接消费 **Host 平面**上启用的所有工具和 `system-prompt` 配置。
  - 并且 `packages/bundle/headless/src/index.ts` 的 `assertAdoptable()` 明确规定：`headless-runner` 不组合 `agent-preset-registry`。
  - 默认禁用了 `hmr`、`credentials`（GUI 凭据库）、`authorization`、`deepseek-account`，纯粹从进程启动环境变量（及 `.env`）解析 API Key，非常适合无状态容器评测。
  - 支持 `--permission-mode danger-full-access --approval-policy never` 一键关闭容器内多余的本地文件沙箱与审批阻塞；支持 `--json` 输出结构化事件流，且自动将完整会话持久化到 `$DSH_HOME/sessions/<encoded-cwd>/<session-id>.jsonl`。
- **`dsh-sdk-app` / `dsh-acp-app`**：基于 stdio 的长连接 JSON-RPC / ACP 协议服务端，同样构建在 `dsh-base` 上（无 `agent-preset-registry`），适合 IDE 插件或多轮模拟器桥接，但在单轮 Benchmark 容器中不如 `dsh headless` 简洁直接。

---

## 5. DSH 核心子系统源码级实现剖析

### 5.1 核心循环与提示词组装：`dsh-agent-loop`、`dsh-system-prompt`、`dsh-persona`、`dsh-agent-instructions`

1. **`@deepseek-ai/dsh-agent-loop`**（`packages/core/agent-loop/src/`）：
   - `ReactLoopAgent` 驱动标准的 `Turn -> Step` 循环，默认最大并行工具调用数 `DEFAULT_MAX_PARALLEL_TOOL_CALLS = 10`（通过 `NativeToolExecutor` 并行执行非独占工具）。
   - **KV Cache 友好的增量历史架构**：
     - 系统提示词存储在 Session Node 0（`system/message`）；只要渲染后的 System Prompt 文本与有效工具集不变，后续所有 Step 的请求前缀字节级完全一致，最大化命中 Provider Prefix Cache（这也是 DSH 在 v1.1 中缓存命中率高达 94.5%~95.5% 的原因）。
     - **动态运行时上下文（Runtime Context）不污染 System Prompt**：当前工作目录（`WORKING_DIRECTORY: 100`）、沙箱策略（`SANDBOX_POLICY: 110`）、审批策略（`APPROVAL_POLICY: 115`）、子智能体深度（`SUBAGENT_DELEGATION: 120`）等易变状态，由 `RuntimeContextProjection` 封装为 `<system-reminder>` 包裹的 `user/message` 追加在历史流中，且仅在内容发生实质变化时才追加新快照。
   - **异常恢复**：若某步流式请求报错，触发 `agent/request-error` 瀑布流（由 `dsh-llm-retry` 或 `compaction-basic` 的上下文溢出恢复拦截重试）；若某步中断，自动为未完成的工具调用补齐 `TOOL_OUTCOME_UNKNOWN` / `TOOL_NOT_STARTED` 错误结果，保证消息配对合法。

2. **`@deepseek-ai/dsh-system-prompt` & `@deepseek-ai/dsh-persona`**：
   - `SystemPrompt` 按固定 `SECTION_ORDERS` 升序拼接所有注册段落：
     - `DEPLOYMENT_PERSONA_PREFIX (0)` -> `PLAN_POLICY (500)` -> `TEAM_POLICY (600)` -> `TOOL_BASH (1000)` -> `TOOL_READ (1100)` -> `TOOL_WRITE (1200)` -> `TOOL_EDIT (1300)` -> `TOOL_APPLY_PATCH (1350)` -> `TOOL_GLOB (1400)` -> `TOOL_GREP (1500)` -> `TOOL_JOBS (1600)` -> `TOOL_PTY (1700)` -> ... -> `HARNESS_SOURCE (10000)` -> `WEB_SURFACE (10100)` -> `DEPLOYMENT_PERSONA_SUFFIX (10200)`。
   - **关键配置开关**：
     - 在 Preset 作用域内挂载 `@deepseek-ai/dsh-persona` 会覆盖全局的 `deployment:persona-prefix` 和 `deployment:persona-suffix`（注意：`dsh-persona` 只能在 Preset 作用域内挂载，在全局 Host 平面挂载会因重名抛错；Host 平面直接修改 `id: system-prompt` 的 `config.personaPrefix` / `config.personaSuffix` 即可！）。
     - 若设置 `complete: true`：组装器会丢弃**所有其他插件注册的提示词段落（包括 `harness-dev-context` 和各工具啰嗦的默认段落）**，将 `prefix` 作为唯一完整的 System Prompt！这对复刻 Codex CLI 纯正的系统提示词极为关键！
     - `includeRuntimeContext: false` 可关闭非必需（`required !== true`）的动态上下文（如 Web GUI URL 与 DSH 源码路径），保留必需的 `cwd` 等核心上下文。
   - **工具排序 `toolOrder`**：`system-prompt` 支持配置 `toolOrder: ['exec_command', 'write_stdin', 'apply_patch', ..., '<unlisted-tools>']`，固定工具声明顺序以稳定模型注意力与 KV 缓存。

3. **`@deepseek-ai/dsh-agent-instructions`**：
   - 自动向上查找项目根目录（`.git` 等标记），加载全局 `$DSH_HOME/AGENTS.md` 与仓库层级 `AGENTS.md`（默认上限 `maxBytes: 65536`），作为首轮请求前的基准 `user/message` 注入；当 `read`/`write`/`edit` 触达子目录时还会动态增量注入子目录中的嵌套 `AGENTS.md`。这与 Codex CLI 的 `AGENTS.md` 分层指令发现机制高度一致（注：若仅启用 `apply_patch` 或自定义工具，基线根目录与当前 `cwd` 链上的 `AGENTS.md` 依然会在首轮自动注入）。

### 5.2 文件读写、搜索与补丁编辑：`dsh-tool-fs`（含 `apply_patch`）、`dsh-fs-patch`、`dsh-fs-observation-policy`、`dsh-tool-fs-search`

1. **`@deepseek-ai/dsh-fs-patch` 与 `dsh-tool-fs` 的 `apply_patch` 实现（重大利好发现！）**：
   - 阅读 `packages/fs/fs-patch/src/parse.ts` 与 `apply.ts` 发现：**DSH 已经原汁原味地将 OpenAI Codex CLI (`rust-v0.158.0`) 的补丁解析器（`parser.rs`）和序列寻址器（`seek_sequence.rs` / `file_update.rs`）移植为了纯 TypeScript 实现！**
   - 支持完整的 Codex 补丁语法：
     - 包裹标记：`*** Begin Patch` ... `*** End Patch`（甚至自动剥离外层 `<<EOF` / `<<'EOF'` / `<<"EOF"` heredoc 包裹！）。
     - 四种操作：`*** Add File: <path>`（`+` 行）、`*** Delete File: <path>`、`*** Update File: <path>`（可选跟 `*** Move to: <new_path>` 重命名/移动文件）。
     - Hunk 定位：`@@` 或 `@@ <context_header>`，支持 ` ` 上下文行、`+` 新增行、`-` 删除行，以及锚定文件末尾的 `*** End of File`。
     - **四级渐进模糊匹配（`MATCH_PASSES`）**：1) 精确匹配 -> 2) 忽略行尾空白（`trimEnd`） -> 3) 忽略首尾空白（`trim`） -> 4) Unicode 标点归一化（弯引号 `‘’“”`、破折号 `–—−`、不换行空格归一化为 ASCII）！这大幅降低了模型手写补丁时的缩进/字符匹配失败率。
   - `dsh-tool-fs` 配置项十分灵活：
     ```yaml
     - id: tool-fs
       name: '@deepseek-ai/dsh-tool-fs'
       config:
         read: true          # 默认 2000 行、单行 2000 字符、单次 50 KiB 上限
         readImage: true     # 多模态看图（自动缩放编码，对齐 Codex view_image）
         write: false        # 可关闭冗余的 write，统一收口到 apply_patch！
         edit: false         # 可关闭易错的单点 edit，统一收口到 apply_patch！
         applyPatch: true    # 启用 Codex 同款 apply_patch 工具（JSON 参数 { input: string }）
     ```
   - **重要交互细节**：`apply_patch` 内部通过 `ctx.emit('fs/write-intent' | 'fs/edit-intent' | 'fs/delete-intent')` 检查观察策略。在 `dsh-base` 中，`fs-observation-policy` 默认是 **`disabled: true`**（无强制先 `read` 才能 `edit`/`delete` 的死板门禁）。**我们在 Codex 模式中必须保持 `fs-observation-policy` 为禁用状态**，否则模型在用 shell/rg 看完代码后直接调 `apply_patch` 会被 `FS_NOT_OBSERVED ("edit requires reading ... first")` 拦截报错（Codex CLI 从不强制要求必须用特定 read 工具读过才能打补丁）！

2. **`@deepseek-ai/dsh-tool-fs-search`（`glob` 与 `grep`）**：
   - 直接通过 `ctx.subprocess.spawn()` 调用内置 npm 包 `@vscode/ripgrep` 的 `rg` 二进制，无需宿主机预装 `rg`，无 Shell 注入风险。
   - `glob`：`rg --files --sort=modified --no-ignore --hidden`（排除 `.git` 等 VCS 目录），默认内联返回前 `100` 条路径，超出部分写入 `spillStore` 供 `read` 分页查看。
   - `grep`：`rg --json`，默认最多内联返回 `250` 条匹配（单行预览上限 `2000` 字节），超时 `30s`。

### 5.3 Shell、沙箱与交互式终端：`dsh-tool-bash`、`dsh-bash-sandbox`、`dsh-terminal` / `dsh-terminal-bash`、`dsh-tool-terminal`、`dsh-tool-bash-persistent`、`dsh-tool-jobs`

这是 DSH 与 Codex CLI 差异最大的核心领域：

| 组件包 | 模型可见工具 | 底层机制与优缺点 |
|---|---|---|
| `dsh-tool-bash` + `dsh-bash-local` / `dsh-bash-sandbox` | `bash(description, command, workdir?, timeoutMs?, run_in_background?)` | 每次调用启动全新 `bash -c`，注入 `NO_COLOR=1, TERM=dumb, PAGER=cat, GIT_PAGER=cat`。默认超时：`bash-sandbox` 为 **60s**（`bash-local` 为 120s，上限 600s），单流内存保留 64KB（溢出写 64MB 临时文件）。启用 `promoteOnTimeout: true` 时，前台超时**不杀进程而是自动转为后台 Job**。**致命缺陷**：1) 无交互 stdin；2) 进程纳入 `dsh-subprocess-local` 生命周期管理，`dsh headless` 退出时会自动清理未脱离的后台 Job！ |
| `dsh-tool-jobs` + `dsh-jobs-local` | `job_output`, `job_list`, `job_kill` | 配合 `bash(run_in_background: true)` 读取后台流、等待（默认 30s，上限 600s）或终止任务；任务结束时若输出 ≤ 2048B 会自动唤醒或注入下一 Step。 |
| `dsh-terminal` + `dsh-terminal-bash` + `dsh-tool-terminal` | `terminal_open`, `terminal_send`, `terminal_read`, `terminal_signal`, `terminal_close`, `terminal_list`（6 个工具） | 真正的持久化 PTY 会话（基于 `PROMPT_COMMAND` 注入 OSC `133;D;$?` 标记检测命令结束、Linux syscall 探测 `stdin_read`、或 3s 静默 `inferred_idle`）。默认单次等待超时 `30s`，滚动缓冲区 10,000 行 / 4 MiB。支持向 REPL/gdb/ssh 发送输入与 `SIGINT`。但拆成了 6 个细粒度工具，不如 Codex 的 `exec_command` + `write_stdin` 双工具紧凑。 |
| `dsh-tool-bash-persistent` | `bash(command)` | 封装在 `dsh-terminal` 之上，为当前 Agent 维护单个持久 PTY Shell（`cd` 和 `export` 跨轮保留，超时默认 300s），用于 `preset-minimal`。但**不支持并发多会话，也不支持交互式半行输入（如密码提示或 REPL 交互）**，每次必须等 `__DSH_PERSISTENT_BASH_END_` 标记出现，否则超时会重置整个 Shell！ |
| `dsh-sandbox-local` + `dsh-sandbox-policy` | 透明包装 + `sandbox_permissions` 参数 | Linux 下优先探测 `bwrap`，其次内置 `landlock-run`；macOS 用 `sandbox-exec`。默认 `workspace-write`。 |

> **对自定义 Codex 模式的架构启示**：  
> 1. 在自定义插件中，我们可以**直接复用或包装 DSH 现成的 `@deepseek-ai/dsh-terminal` + `@deepseek-ai/dsh-terminal-bash`（PTY 引擎）与 `node:child_process` / `ctx.subprocess`**，暴露与 Codex CLI `unified_exec` 完全一致的 **`exec_command(cmd, workdir?, shell?, yield_time_ms?, max_output_tokens?, tty?)` + `write_stdin(session_id, chars?, yield_time_ms?, max_output_tokens?)`** 双工具协议！  
> 2. 同时，对于需要在容器内长期存活供 Verifier 检查的守护进程（如 `uvicorn`, `grpc server`, `pypi-server`），工具实现与系统提示词必须确保通过 `setsid` / 脱离进程组或非托管后台派生方式允许显式守护进程在 Agent 任务结束后继续存活（当运行在容器无沙箱评测环境时），彻底消灭 `hf-model-inference`、`kv-store-grpc`、`pypi-server` 上的 +55~+70pp 失分！

### 5.4 上下文管理、裁剪与落盘：`dsh-compaction-basic`、`dsh-compaction-tool-result-pruner`、`dsh-spill-policy`

DSH 拥有三层渐进式上下文保护机制：

1. **第一层（单次工具返回即时截断 + 可恢复落盘）：`@deepseek-ai/dsh-spill-policy`**
   - 监听 `tools/post-execute`（排除 `read` 工具自身，因为 `read` 自带 2000 行 / 50 KiB 窗口控制）。
   - `dsh-base` 默认 `maxInlineTokens: 12500`（约 40~50 KB 文本）。超过该预算的工具输出会将完整全文保存到 `ctx.spillStore`（`/tmp/dsh-spill-.../*.txt`），向模型内联返回 `Head + "\n\n[...]\n\n" + Tail + 落盘文件路径提示`，模型需要细节时可用 `read(offset, limit)` 按需检索。
   - **对比 Codex**：Codex 的 `exec_command` 默认按单次输出上限（如 `10,000` tokens / `max_output_tokens` 参数）做首尾截断。在 DSH 中保留 `spill-policy`（可将 `maxInlineTokens` 调至 `10000`）既能防止巨量日志撑爆上下文，又保留了落盘可查能力。

2. **第二层（历史工具结果原地瘦身）：`@deepseek-ai/dsh-compaction-tool-result-pruner`**
   - 默认阈值 `thresholdChars: 8192`（保留 `headChars: 4096` + 省略标记 + `tailChars: 1024`）。
   - **关键细节**：`ToolResultPruner` 只是一个被动 Service，不会在每步自动重写历史（若每步重写旧消息会破坏 KV Prefix Cache！），而是在 `compaction` 触发前后配合使用，通过 `surfaceOp: replace` 裁剪超长旧工具输出。

3. **第三层（Prefix-Cache 友好的自动会话摘要压缩）：`@deepseek-ai/dsh-compaction-basic`**
   - 默认策略：`thresholdRatio: 0.8`（上下文达到模型窗口 80% 或剩余不足 `headroomTokens: 65536` + 输出预留时，在 `agent/pre-step` 自动触发），保留最近 `retainRatio: 0.16`（16% 窗口）的完整对话与配对工具调用不压缩，将更早的非 System 消息压缩为结构化 `<compacted-summary>` 检查点（包含 `Primary Request and Intent`, `Key Technical Concepts`, `Files and Code`, `Errors and Fixes`, `Pending Jobs`, `Current Work`, `Next Step`, `Critical Context` 8 个固定章节）。
   - **精妙设计**：摘要请求将原会话的 System Prompt、Tools 和前缀消息原封不动放在前面，仅把 `COMPACTION_INSTRUCTION` 作为最后一条 User Message 追加，从而**连压缩请求本身都能 100% 复用刚热好的 KV Prefix Cache**！同时监听 `CONTEXT_WINDOW_EXCEEDED` 错误自动压缩重试（`maxOverflowRetries: 1`）。

### 5.5 LLM 路由与本地代理接入：`dsh-llm-pi-ai` 对接 `http://localhost:4141/v1` + `gpt-6-luna` + `sk-1234`（已实测验证）

我们对本地 `http://localhost:4141` 代理进行了实测探测，查明了**至关重要的协议约束**：

1. **`gpt-6-luna` 仅支持 OpenAI Responses API（`/responses`），不支持 `/chat/completions`！**
   - 实测请求 `POST http://localhost:4141/v1/chat/completions` 返回：
     `{"error": {"message": "model \"gpt-6-luna\" is not accessible via the /chat/completions endpoint", "code": "unsupported_api_for_model"}}`
   - 实测请求 `POST http://localhost:4141/v1/responses`（及 `/responses`）正常返回 `200 OK`！
   - 模型元数据（`GET http://localhost:4141/v1/models`）：
     - `id`: `"gpt-6-luna"`
     - `context_window`: `1000000` (`input_limit`: `872000`, `max_output_tokens`: `128000`)
     - `input_modalities`: `["text", "image"]`
     - `reasoning_efforts`: `["none", "low", "medium", "high", "xhigh", "max"]`
     - `supported_endpoints`: `["/responses", "ws:/responses"]`

2. **`@deepseek-ai/dsh-llm-pi-ai` 精确配置写法（已通过 `dsh --profile headless --patch` 实测返回 `PONG`、`exit=0`）**：
   - 在 `dsh-llm-pi-ai`（`packages/llm/llm-pi-ai/src/provider.ts`）中，`supportedProtocols()` 原生支持 `'openai-responses'`（底层调用 `@earendil-works/pi-ai/api/openai-responses.lazy`，自动向 `{baseURL}/responses` 发起流式请求，原生支持 reasoning items 回放、parallel tool calls 与多模态图片）！
   - 标准 Patch 配置片段如下（可直接用于 Headless `--patch` 或 Web Profile）：
   ```yaml
   - id: llm-pi-ai
     name: '@deepseek-ai/dsh-llm-pi-ai'
     config:
       providers:
         codex-local-proxy:
           displayName: Local Copilot Proxy (Responses)
           apiKeyEnv: OPENAI_API_KEY
           api: openai-responses
           baseURL: http://localhost:4141/v1
           models:
             - id: gpt-6-luna
               name: GPT-6 Luna
               contextWindow: 872000
               maxTokens: 128000
               input: [text, image]
               reasoningEfforts:
                 off: none
                 low: low
                 medium: medium
                 high: high
                 max: xhigh
   - id: agent-default-model
     name: '@deepseek-ai/dsh-agent-default-model'
     config:
       provider: codex-local-proxy
       model: gpt-6-luna
       reasoningEffort: high
   ```
   > **注意**：`gpt-6-luna` 的 `max_prompt_tokens` 实际限制为 `872,000`（总窗口 1,000,000 减去 128,000 最大输出）。在 `llm-pi-ai` 中将 `contextWindow` 设为 `1000000`、`maxTokens` 设为 `128000` 时，`dsh-compaction-basic` 的 `resolveCompactSpec()` 会自动用 `contextWindow (1,000,000) - reservedCompletionTokens (128,000) = 872,000` 计算消息预算，恰好与服务端 `input_limit: 872000` 严丝合缝！运行时只需设置环境变量 `OPENAI_API_KEY=sk-1234`（容器内则将 `baseURL` 改为 `http://host.docker.internal:4141/v1` 或通过环境变量动态读取 `!!js process.env.OPENAI_BASE_URL ?? 'http://localhost:4141/v1'`）。

---

## 6. 双模交付架构设计：Web `preset-codex` + CLI `dsh headless --patch`

任务要求我们设计的自定义 Codex 模式包既能作为 **Web GUI 中的 `preset-codex` 安装切换使用**，又能通过 **`dsh headless --patch` 在 FrontierHarness 评测中直接跑分**。基于对 DSH Cordis Loader 与 Scope 机制的源码级分析，这里给出**零重复、高内聚的双模架构方案**。

### 6.1 核心约束：Cordis Scope 隔离与 Headless 无 Preset Registry 差异

在设计时必须遵守 DSH 的四条硬性架构铁律：

1. **Web 走 Preset Scope，Headless 走 Host Global Plane**：
   - Web Profile 挂载了 `agent-preset-registry`，工具与 Persona 必须声明在 `- insert: [{ id: preset-codex, name: '@deepseek-ai/dsh-agent-preset', config: { id: codex, ... } }]` 的 `plugins:` 数组内。
   - Headless Profile **没有挂载 `agent-preset-registry`**（若在 Headless 中插入 `dsh-agent-preset` 行，会因为等待注入 `agentPresets` 服务而挂起甚至导致 `loader.await()` 不激活或报错！），且 Headless 直接使用 Host 平面上的工具行和 `id: system-prompt`。
2. **`dsh-persona` 仅限 Preset 作用域，Host 平面使用 `id: system-prompt`**：
   - 在 Web `preset-codex` 内部，使用 `@deepseek-ai/dsh-persona`（设 `complete: true`，`prefix: <Codex 系统提示词>`）来屏蔽 `harness-dev-context` 和内置冗余提示词。
   - 在 Headless `--patch` 中，不能挂载 `dsh-persona`（会与全局 `system-prompt` 的 `deployment:persona-prefix` 冲突抛错），而是直接覆盖 `- id: system-prompt` 的 `config`（或通过我们自定义的插件在当前挂载 Scope 智能适配，或在 `headless.patch.yml` 中禁用冗余内置工具行并覆盖 `system-prompt`）。
3. **Preset 内部提供 Service 的插件必须放入 `cordis:group` + `isolate`**：
   - `dsh-agent-preset-registry` 的 `leakedServices()` 审计器会检查：任何在 Preset 内挂载的插件如果向全局泄露了 Service（例如 `terminals`、`compaction`、`toolResultPruner`、`planMode`），**整个 Preset 会被直接判定为 `broken` 并拒绝创建会话**！
   - 因此，凡是在 `preset-codex` 中挂载提供 Service 的插件（如 PTY 终端服务或自定义 `unifiedExec` 服务、以及 `compaction-basic`），必须包在 `name: cordis:group`、`group: true`、`isolate: { <serviceName>: true }` 组内！
4. **Web Bundle 安装展示规范（`host-plugin.md`）**：
   - 作为可安装进 Web Profile 的 Bundle（通过 `plugin_manager` `install_bundle` 或 `dsh plugin --profile web add <repo-root>`），`package.json` 必须包含：
     - `"dsh": { "bundle": { "patch": "./cordis.patch.yml" } }`
     - `"exports": { ".": "./src/index.js", "./locale/*.json": "./locale/*.json", "./icon": "./icon.svg" }`（若用 TS 构建则为 `./dist/index.js` 或纯 ESM `.js` 免构建直跑）
     - `locale/en.json` 与 `locale/zh.json`（含 `meta.title` 和 `meta.description`）以及合法的 `icon.svg`（≤ 256 KiB）。

### 6.2 推荐包结构与零重复共享架构（Bundle + Headless Patch Overlay）

推荐在 `<repo-root>/` 下采用如下一包双入口结构：

```text
<repo-root>/
├── package.json                 # @local/dsh-codex-mode，dsh.bundle.patch 指向 ./cordis.patch.yml
├── icon.svg                     # 自定义 SVG 图标（满足 Web Plugin Manager 规范）
├── locale/
│   ├── en.json                  # { "meta": { "title": "Codex mode", "description": "..." } }
│   └── zh.json                  # { "meta": { "title": "Codex 模式", "description": "..." } }
├── src/
│   ├── index.js                 # 核心 Codex 工具集插件（exec_command, write_stdin, update_plan 等）与提示词组装
│   ├── unified-exec.js          # 基于 PTY / child_process 的交互终端会话池 + 守护进程安全派生
│   ├── plan-tool.js             # 对齐 Codex CLI 的轻量无阻塞 update_plan 工具（替代阻塞式 exit_plan_mode）
│   └── prompts.js               # 对齐 Codex CLI 的自治软件工程 System Prompt 构建器
├── cordis.patch.yml             # 【Web 入口】仅当 agentPresets 存在时激活 preset-codex（安全共存）
├── headless.patch.yml           # 【Headless 评测入口】dsh --profile headless --patch ./headless.patch.yml
│                                #  禁用 dsh-base 冗余工具，挂载本包工具 + apply_patch + Codex System Prompt
└── eval/
    ├── local-proxy.patch.yml    # 【模型路由层】对接 localhost:4141/v1 (或 $OPENAI_BASE_URL) + gpt-6-luna
    ├── harbor-local-proxy.yaml  # Docker Compose extra_hosts 网关映射
    ├── dsh_harbor_agent.py      # Harbor BaseInstalledAgent 适配器（输出 dsh-session.jsonl 供官方计分）
    ├── tasks-30.txt             # 30 道高区分度题目清单
    └── run-benchmark.sh         # 一键对比运行 Codex CLI 与 DSH Codex Mode 的评测脚本
```

#### 双入口运行方式验证路径：

1. **在 Web GUI 中作为 `preset-codex` 使用**：
   - 安装命令：`dsh plugin --profile web add <repo-root>`（并在 `$DSH_HOME/profiles/web/package.json` 的 `dsh.profile.bundles` 中启用，或在 Creator 会话中调用 `plugin_manager` `install_bundle`）。
   - `cordis.patch.yml` 插入 `id: preset-codex`（设置 `disabled: !!js "!ctx.get('profileContext') || ctx.get('profileContext')?.name === 'headless'"` 防止误装到 headless profile 时卡死），用户在 Web 新建会话时即可从模式选择器中选中 **Codex** 模式！
2. **在 CLI 与 FrontierHarness 中通过 `dsh headless --patch` 直接跑分**：
   - 无需污染全局 `~/.dsh`，单条命令直接组合运行：
   ```bash
   OPENAI_API_KEY=sk-1234 \
   DSH_TELEMETRY_DISABLED=1 \
   dsh --profile headless \
     --patch <repo-root>/headless.patch.yml \
     --patch <repo-root>/eval/local-proxy.patch.yml \
     --permission-mode danger-full-access \
     --approval-policy never \
     "Fix the failing tests in the current repository."
   ```
   > **模块解析小贴士**：当在未安装该包的临时 `headless` profile 中通过 `--patch /abs/path/to/headless.patch.yml` 加载本地插件时，Cordis Loader 支持在 Patch 的 `name` 字段直接使用**相对于该 patch 文件的路径**（如 `name: './src/index.js'`）！如 `cordis-composition-reference` 所载：`inserted relative paths are anchored beside their patch file`——这意味着 **`headless.patch.yml` 甚至不需要提前执行 `dsh plugin add`，在任何干净容器或临时 `DSH_HOME` 中直接 `dsh headless --patch` 就能零配置加载本地自定义插件代码！**

### 6.3 对齐 Codex CLI 的关键配置与插件改造清单

供团队后续任务（Codex 源码对照 `codex-analyst` 与架构实现工程师）直接落地的 DSH 侧映射表：

| Codex CLI 核心机制 | DSH Creator (`preset-cordis`) 现状 | 自定义 `dsh-codex-mode` 目标方案 |
|---|---|---|
| **交互式统一执行 (`exec_command` + `write_stdin`)** | 无状态 `bash` + 后台 `job_*`（退出即杀子进程，无交互 stdin） | 实现 `exec_command` + `write_stdin` 插件：支持 PTY 交互会话、超时 `yield_time_ms` 返回 `session_id` 继续读写，且支持显式后台守护进程脱离清理组在容器内持续存活 |
| **多文件模糊补丁 (`apply_patch`)** | `applyPatch: false`，仅开启字面量 `edit` + `write` | 复用 `@deepseek-ai/dsh-tool-fs` 设 **`applyPatch: true, edit: false, write: false, read: false, readImage: true`**（与 Codex CLI 工具面完全对齐：用 `apply_patch` 负责一切增删改移，读文本走 `exec_command` 或按需保留轻量读取，看图走 `read_image`），并保持 `fs-observation-policy` 禁用 |
| **轻量计划追踪 (`update_plan`)** | 重型阻塞式 `plan-mode`（`exit_plan_mode` 在无人工审批时卡死）+ `todo_write` + `tool-goal` | 禁用 `plan-mode`、`tool-goal`、`tool-ask-user`、`tool-schedule`、`tool-cordis`、`plugin_manager`、`present`；提供与 Codex 同构的非阻塞 `update_plan(explanation?, plan: [{step, status}])` |
| **System Prompt 工程** | 1 句泛化前缀 + 20 段碎片化工具禁令 + Web/DSH 源码噪音 | 在 Web Preset 用 `dsh-persona` (`complete: true`)、在 Headless 覆盖 `system-prompt` + 禁用冗余工具段落，注入对齐 Codex CLI 的高密度自治 SWE 系统提示词，并用 `toolOrder` 固定工具顺序 |
| **AGENTS.md 指令发现** | `@deepseek-ai/dsh-agent-instructions` (`maxBytes: 65536`) | 直接保留复用 `@deepseek-ai/dsh-agent-instructions` |
| **上下文压缩与缓存保护** | `compaction-basic` + `spill-policy` | 保留 `compaction-basic`（Prefix-Cache 友好的 80% 阈值自动压缩）与适度输出截断，确保长程调试任务（如 `wal-recovery-ordering`、`gcode-to-text`）既不爆窗口也不丢失关键上下文 |
| **LLM 传输协议** | 默认 DeepSeek，需手工配路由 | 通过 `dsh-llm-pi-ai` 使用 `api: openai-responses` 对接 `gpt-6-luna`，启用 `reasoningEffort: high` |
