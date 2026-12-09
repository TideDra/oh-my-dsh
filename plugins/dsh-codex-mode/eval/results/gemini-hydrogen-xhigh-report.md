# FrontierHarness 30-Task Controlled Benchmark Report: `gemini-4-hydrogen (xhigh + Direct)` Five-Way Cross-Model Comparison

> **撰写角色**：`hydrogen-evaluator`（Task `t1` — `gemini-hydrogen-xhigh-eval`）  
> **评测目标**：在 FrontierHarness 30 道高区分度 Linux 工程题目上，固定容器并发 **`-n 6`**，使用 **`gemini-4-hydrogen` + `reasoning_effort = xhigh`**（关闭 `ultra` / `proactiveMultiAgent`，自动路由至原生 `Direct` 工具模式）完成全量受控评测，并与已完赛的四大同题库基准进行五方全景横向对比：
> 1. **`gemini-4-hydrogen (xhigh + Direct)`**（本场候选：[`eval/results/cand-gemini-hydrogen-xhigh-direct-30/`](cand-gemini-hydrogen-xhigh-direct-30/)，**63.33% [19/30]**，单智能体 `Direct`）
> 2. **`gemini-4-carbon (high + Direct)`**（[`eval/results/cand-gemini-carbon-high-direct-30/`](cand-gemini-carbon-high-direct-30/)，**60.00% [18/30]**，同为关闭 `proactiveMultiAgent` 的单智能体 `Direct`）
> 3. **`gemini-4-carbon (ultra + Direct)`**（[`eval/results/cand-gemini-carbon-ultra-direct-30/`](cand-gemini-carbon-ultra-direct-30/)，**66.67% [20/30]**，开启 `proactiveMultiAgent` 多智能体 `Direct`）
> 4. **`gpt-6-luna (high + CodeMode)`**（[`eval/results/cand-dsh-codex-pure-30/`](cand-dsh-codex-pure-30/)，**56.67% [17/30]**，同为 `-n 6` 单智能体 `CodeModeOnly`）
> 5. **`gpt-6.1-sol (ultra + CodeMode)`**（[`eval/results/cand-dsh-codex-sol-ultra-v2-30/`](cand-dsh-codex-sol-ultra-v2-30/)，**83.33% [25/30]**，开启 `proactiveMultiAgent` 多智能体 `CodeModeOnly`）
> - **机器可读结构化数据与汇总归档**：[`eval/results/gemini-hydrogen-xhigh-profile.json`](gemini-hydrogen-xhigh-profile.json)、[`eval/results/gemini-hydrogen-xhigh-summary.json`](gemini-hydrogen-xhigh-summary.json)、[`eval/results/gemini-hydrogen-xhigh-summary.md`](gemini-hydrogen-xhigh-summary.md)

---

## 1. 核心结论（Executive Summary）

在严格受控的 30 题全量测试中，**`gemini-4-hydrogen (xhigh + Direct)` 以纯单智能体（`0` 次 `spawn_agent`）斩获 `63.33% (19/30)` 的通过率——成为当前全部受测单智能体配置中的最高分（击败 `gemini-4-carbon high` 的 `60.00%` 与 `gpt-6-luna high` 的 `56.67%`），且单步响应速度与单题耗时大幅优于 `gemini-4-carbon` 系列**！核心量化结论如下：

1. **准确率跃居单智能体第一梯队（`63.33% [19/30]`），并攻克全模型唯一高难孤岛题 `batched-eval-parity`**：
   - 相比同为纯单智能体 `Direct` 的 **`gemini-4-carbon (high + Direct)`**（`60.00% [18/30]`）净提升 **`+3.33pp`（+1 题：5 胜 4 负）**；相比同为 `-n 6` 单智能体的 **`gpt-6-luna (high + CodeMode)`**（`56.67% [17/30]`）净提升 **`+6.67pp`（+2 题：5 胜 3 负）**；仅以 `-3.33pp`（19 vs 20 题）紧随开启了 19 个子智能体的 **`gemini-4-carbon (ultra + Direct)`**（`66.67%`）。
   - **八大维度亮点**：在 **`complex_patch_and_multi_file_debug`（多模块复杂补丁与排错）维度拿下全场最高 `80.0% (4/5)`**（超越 `gpt-6.1-sol ultra` 的 `60.0%` 与 `carbon high/ultra` 的 `60.0%`）！尤其在 **`batched-eval-parity`** 上，`carbon (high/ultra)`、`gpt-6-luna` 乃至旗舰 `gpt-6.1-sol (ultra)` 全部折戟，唯独 **`gemini-4-hydrogen (xhigh)` 历经 145 步精细对齐分词跨度与批处理评估等价性成功 PASS**；此外还一举攻克了 `carbon (high & ultra)` 双双超时的 **`gcode-to-text`**、**`tune-mjcf`** 与 **`pytorch-model-recovery`**。
2. **速度与响应效率（关键发现）：单步速度比 `carbon` 快近一倍（`10.82s/步` vs `21.19s/步`），超时败题从 4~7 道骤降至仅 1 道（`3.33%`）！**
   - **单步平均耗时（`sec / step`）**：`hydrogen (xhigh)` 尽管开启了比 `carbon (high)` 更高一档的原生 `xhigh` 推理强度且每步平均输出高达 `1,044.1 tok/step`（`carbon high` 的 `2.05x`），但得益于 `hydrogen` 底层极高的 Token 生成吞吐率（实测生成速率约为 `carbon` 的 **`4.0x`**），其 **`/root` 单步平均耗时仅为 `10.82s/步`**（中位数 `10.24s/步`），**比 `gemini-4-carbon (high)` 的 `21.19s/步` 快 `48.9%`（提速 `1.96x`）**，甚至比 `gpt-6-luna (high)`（`12.10s/步`）还快 **`10.6%`**，与 `gpt-6.1-sol` `/root` 主线程（`10.31s/步`）几乎持平！
   - **整场墙钟与长尾收敛**：`-n 6` 整场 30 题墙钟仅需 **`1h 02m 32s` (`3,752.31s`，容器槽位秒 `22,514s`)**，比 `carbon (high)`（`5,218.16s` @ `-n 5`，槽位秒 `26,091s`）节省 **28.1% 墙钟 / 13.7% 容器槽位时间**；全量单题 `agent_sec` 均值从 `carbon (high)` 的 `793.29s` 大降 **`-24.9%` 至 `596.03s`**，**P90 从 `1,686.52s` 暴降 `-33.8%` 至 `1,116.31s`**，超时题数从 `carbon (high)` 的 7 题（4 败）/ `carbon (ultra)` 的 10 题（7 败）骤降至 **全场仅 1 题超时（`model-extraction-relu-logits`，超时率 `3.33%`）**！
   - **共同通过题（Co-Passed）严格同题耗时比**：
     - 对比 **`gemini-4-carbon (high + Direct)`**（14 道同过题）：**14 题中 `hydrogen (xhigh)` 高达 13 题更快（13:1 压倒性领先）**！同过题中位数从 `900.18s` 降至 **`579.37s (-35.6%)`**，单题耗时比 `hydrogen / carbon_high` **中位数 `0.680x`、几何均值 `0.640x`（同题快 `36.0%`，即 `carbon` 耗时为 `hydrogen` 的 `1.564x`）**！
     - 对比 **`gemini-4-carbon (ultra + Direct)`**（14 道同过题）：**11 题更快（11:3）**，同过题中位数 `541.10s` vs `824.41s (-34.4%)`，耗时比**几何均值 `0.806x`（快 `19.4%`）**。
     - 对比 **`gpt-6-luna (high + CodeMode)`**（14 道同过题）与 **`gpt-6.1-sol (ultra + CodeMode)`**（17 道同过题）：由于 GPT-6 系列依托 `CodeModeOnly` 单步批量编排多条命令（题均仅 28 步 vs `hydrogen` 55 步）且 `sol` 子智能体高度并行（全栈等效 `4.39s/步`），`hydrogen / luna` 同过题耗时比中位数为 **`1.814x`**（几何均值 `2.625x`），`hydrogen / sol` 耗时比中位数为 **`3.092x`**（几何均值 `2.896x`）。
3. **Token 消耗、缓存命中率与性价比权衡（“高思考量换上限、低单价对冲成本”）**：
   - **全栈输入 / 输出 Tokens**：`xhigh` 档位驱动模型进行极深度的思维链推演（平均每题 `55.1` 步、每步输出 `1,044` tokens），30 题总输入 **`134.01M`**、总输出 **`1,725.9k` (`1.73M`)**（约为 `carbon high` `571.2k` 的 **`3.02x`**、`gpt-6.1-sol ultra` `805.2k` 的 **`2.14x`**），每胜场输出成本为 **`90.8k OutTok / Pass`**。
   - **极高 Prompt Cache 命中率（`96.12%`）与单价优势**：得益于长程单智能体增量 `WorldState` 稳定性，`hydrogen` 的 Prompt Cache 命中率高达 **`96.12%`**（在所有 Direct 模式评测中位居第一，高于 `carbon high` 的 `93.16%`、`carbon ultra` 的 `91.58%` 与 `gpt-6.1-sol ultra` 的 `95.42%`）。结合端点公开定价（`hydrogen` 单价为 `carbon` 与 `sol` 的 **`0.75x`**：输入 `150` / 缓存读 `7.5` / 输出 `750` vs `200 / 10 / 1000`），折算加权计费单位后，`hydrogen (xhigh)` 整场总计费（`3,040.7` 单位，单胜场 `160.0`）**反而略低于 `carbon (ultra)`（`3,187.6` 单位，单胜场 `159.4`）**，但比 `carbon (high)`（单胜场 `108.2`）高 `47.8%`，比高命中高效率的 `gpt-6.1-sol (ultra)`（单胜场 `75.4`）高 `2.12x`。
4. **原生 `xhigh` 在工程任务中暴露的三个特征性边界（异常与复测审计）**：
   - **`dna-assembly`（`n_input_tokens == 0` 复测确认）**：按规程以 `-n 2` 独立复测并直接请求 `/v1/chat/completions` 非流式抓包核实，确认与 `gemini-4-carbon (high)` 完全同源——当关闭 `ultra`（即 `<multi_agent_mode>` 为单智能体 `ExplicitRequestOnly`）面对 Golden Gate 质粒引物设计提示词时，上游 Gemini 安全网关确定性返回 `finish_reason: "error"` 空响应（流式下无 chunk 直接断开触发 DSH `TRANSPORT` 重试耗尽），**100% 属于上游确定性安全误拦而非网络抖动**（其余 29/30 题 `n_input_tokens > 0` 全部真实完赛）。
   - **`adaptive-rejection-sampler` 单步思维链撑满 `65,536` `max_output_tokens` 上限**：在 Step 6 准备一次性写出完整 R 语言 Gilks & Wild 采样器前，`xhigh` 内部推导消耗了整整 **`65,536` 输出 Tokens** 触发 `finish_reason: "length"` (`max-tokens`) 提前终止回合而未发出 `apply_patch` 工具调用。
   - **`video-processing` 多模态累计读图超 10 张上限**：`Direct` 模式下模型分多步调用 `view_image` 逐帧检视跳远视频，累计到第 11 张图时触发上游 `400: too many images: maximum allowed for model gemini-4-hydrogen is 10, got 11`。

---

## 2. 五方受控实验协议对照（Controlled Evaluation Protocol）

| 协议维度 | **`gemini-4-hydrogen`<br>(`xhigh + Direct`)** | **`gemini-4-carbon`<br>(`high + Direct`)** | **`gemini-4-carbon`<br>(`ultra + Direct`)** | **`gpt-6-luna`<br>(`high + CodeMode`)** | **`gpt-6.1-sol`<br>(`ultra + CodeMode`)** |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Harbor Job 目录** | [`cand-gemini-hydrogen-xhigh-direct-30`](cand-gemini-hydrogen-xhigh-direct-30/) | [`cand-gemini-carbon-high-direct-30`](cand-gemini-carbon-high-direct-30/) | [`cand-gemini-carbon-ultra-direct-30`](cand-gemini-carbon-ultra-direct-30/) | [`cand-dsh-codex-pure-30`](cand-dsh-codex-pure-30/) | [`cand-dsh-codex-sol-ultra-v2-30`](cand-dsh-codex-sol-ultra-v2-30/) |
| **API 协议与流式传输** | `/v1/chat/completions` (SSE) | `/v1/chat/completions` (SSE) | `/v1/chat/completions` (SSE) | `/v1/responses` (SSE) | `/v1/responses` (SSE) |
| **上下文窗口 / 最大输出** | `1,048,576` / `65,536` | `1,000,000` / `64,000` | `1,000,000` / `64,000` | `1,000,000` / `128,000` | `1,050,000` / `128,000` |
| **CLI `--reasoning-effort`** | **`xhigh`** *(原生最高档)* | `high` *(原生最高档)* | `ultra` | `high` | `ultra` |
| **Wire 实发 `reasoning_effort`** | **`"xhigh"`** | `"high"` | `"high"` *(自动钳位)* | `"high"` | `"xhigh"` |
| **`proactiveMultiAgent`** | **关闭 (`ExplicitRequestOnly`)** | **关闭 (`ExplicitRequestOnly`)** | 开启 (`Proactive`) | 关闭 (`ExplicitRequestOnly`) | 开启 (`Proactive`) |
| **工具暴露模式 (`toolMode`)** | **`direct`** | **`direct`** | **`direct`** | `code_mode_only` | `code_mode_only` |
| **容器并发度 (`-n`)** | **`-n 6`** | `-n 5` | `-n 3` | **`-n 6`** | `-n 3` |
| **单题超时上限** | `min(task.toml, 1800s)` | `min(task.toml, 1800s)` | `min(task.toml, 1800s)` | `min(task.toml, 1800s)` | `min(task.toml, 1800s)` |
| **完赛率与数据完整性** | **30/30** *(29 题推理 + 1 题上游安全空拒答\*)* | **30/30** *(29 题推理 + 1 题上游安全空拒答\*)* | **30/30** *(30/30 `in_tok>0`)* | **30/30** *(30/30 `in_tok>0`)* | **30/30** *(30/30 `in_tok>0`)* |

---

## 3. 五模型全维度核心指标总表（Five-Way Master Scorecard）

*注：全部指标均从各 Job `dsh-all-sessions/*.jsonl` 全量会话精确聚合（子会话已对继承自父会话的历史前缀严格去重，`inputTokens = fresh + cacheRead + cacheWrite`）。*

| 指标维度 | 具体指标 | **`gemini-4-hydrogen`**<br>**`xhigh + Direct`** | `gemini-4-carbon`<br>`high + Direct` | `gemini-4-carbon`<br>`ultra + Direct` | `gpt-6-luna`<br>`high + CodeMode` | `gpt-6.1-sol`<br>`ultra + CodeMode` | **`hydrogen` 横向定位结论** |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | :--- |
| **准确率与稳定性** | **总通过率 (Pass Rate, 30 题)** | **63.33% (19/30)** | 60.00% (18/30) | 66.67% (20/30) | 56.67% (17/30) | **83.33% (25/30)** | **单智能体全场第 1 (+3.33pp vs `carbon high`, +6.67pp vs `luna`)** |
| | 100% 满分维度数 / 领先维度 | 1 个 (`mm`) + `debug` 80% | 1 个 (`mm`) | 3 个 (`sci`,`mm`,`cpp`) | 3 个 (`pty`,`cli`,`mm`) | **4 个** (`pty`,`algo`,`patch`,`mm`) | **`complex_patch_debug` 80% (4/5) 独占五模型最高!** |
| | **总超时触发数 / 超时败题数** | **1 题 / 1 败 (3.33%)** | 7 题 / 4 败 (13.33%) | 10 题 / 7 败 (23.33%) | **1 题 / 1 败 (3.33%)** | **0 题 / 0 败 (0.00%)** | **较 `carbon` 超时率暴降 `-10pp ~ -20pp`，与 `luna` 并列极低** |
| | 非零退出异常 (`NonZeroExit`) | 5 *(全为未过题\*)* | 4 *(含 1 已PASS)* | 2 *(含 1 已PASS)* | 0 | 0 | `1` 安全空拒、`1` 65k 截断、`1` >10图、`1` 流断、`1` 误杀进程 |
| **整场与单题耗时** | **整场墙钟耗时 (`job_wall_sec`)** | **3,752.3s (1h02m, `-n 6`)** | 5,218.2s (1h27m, `-n 5`) | 9,753.2s (2h43m, `-n 3`) | **2,828.1s (47m, `-n 6`)** | 3,133.1s (52m, `-n 3`) | **比 `carbon high` 墙钟省 24m26s (-28.1%)!** |
| | **归一化容器槽位秒 (`Wall × n`)** | **22,514s** | 26,091s | 29,259s | 16,968s | **9,399s** | **Gemini 家族中最高容器吞吐效率 (-13.7% vs `carbon high`)** |
| | **全量 30 题 `agent_sec` 中位数** | **618.18s** *(29题: 653.57s)* | 659.52s *(29题: 663.39s)* | 900.18s | 224.44s | **185.99s** | 比 `carbon high` 快 41.3s (-6.3%)，比 `carbon ultra` 快 282.0s (-31.3%) |
| | **全量 30 题 `agent_sec` 均值** | **596.03s** *(29题: 615.40s)* | 793.29s *(29题: 819.38s)* | 884.45s | 339.93s | **246.73s** | **比 `carbon high` 均值快 197.3s (-24.9%)，比 `ultra` 快 288.4s (-32.6%)** |
| | **全量 30 题 `agent_sec` P90** | **1,116.31s** | 1,686.52s | 1,497.07s | 701.83s | **456.95s** | **比 `carbon high` 长尾 P90 暴降 570.2s (-33.8%)!** |
| | 全量 30 题累计 `agent_sec` 总和 | **17,880.87s** (4h58m) | 23,798.76s (6h37m) | 26,533.37s (7h22m) | 10,197.88s (2h50m) | **7,401.86s** (2h03m) | 累计执行时间比 `carbon high` 净省 **98.6 分钟** |
| **单步响应与步数** | **全栈 API 总步数 (`Root + Sub`)** | **1,653** (`1,653 + 0`) | 1,123 (`1,123 + 0`) | 1,548 (`1,148 + 400`) | 843 (`843 + 0`) | 1,686 (`718 + 968`) | `xhigh` 题均执行 **55.1 步**，迭代验证极其充分 |
| *(速度核心机理)* | **`/root` 主线程单步耗时 (`sec / root_step`)** | **`10.82s / 步`** *(中位 10.24s)* | `21.19s / 步` | `23.11s / 步` *(全栈 17.14s)* | `12.10s / 步` | **`10.31s / 步`** *(全栈 4.39s)* | **比 `carbon` 单步快近一倍 (`1.96x`)，比 `luna` 快 10.6%!** |
| | **每步平均输出 Tokens (`OutTok / Step`)** | **`1,044.1 tok/步`** | `508.6 tok/步` | `622.0 tok/步` | `777.9 tok/步` | `477.6 tok/步` | **输出密度为 `carbon` 2 倍但耗时减半 → Token 生成吞吐快 ~4x!** |
| **同过题同题对标** | **vs `hydrogen` 共同通过题数 (`Co-Passed`)** | — (基准 19 题) | **14 题** (`13:1` H 快) | **14 题** (`11:3` H 快) | **14 题** (`2:12` L 快) | **17 题** (`1:16` S 快) | 对 `carbon high` 14 题中 **13 题更快** |
| *(公平同题标尺)* | **`hydrogen / 对手` 耗时比 (中位数 / 几何均值)** | `1.000x` / `1.000x` | **`0.680x` / `0.640x`** | **`0.721x` / `0.806x`** | `1.814x` / `2.625x` | `3.092x` / `2.896x` | **同题比 `carbon high` 快 36.0%，比 `gpt-6.1-sol` 慢 ~2.9x** |
| **工具与多智能体** | `spawn_agent` 派生子智能体数 | **`0` (0/30 题)** | `0` (0/30 题) | `19` (10/30 题) | `0` (0/30 题) | `54` (30/30 题) | 严格遵守非 `ultra` 默认单智能体边界 |
| | 全栈工具调用数 / 顶层工具幻觉 | **1,639 / `0` 幻觉** | 1,136 / `0` 幻觉 | 1,566 / `0` 幻觉 | 814 / `0` 幻觉 | 1,553 / `0` 幻觉 | `exec_command`:1,376, `write_stdin`:140, `apply_patch`:107, `view_image`:16 |
| | **工具报错数 / 工具报错率** | **`48 / 1,639` (2.93%)** | `10 / 1,136` (0.88%) | `11 / 1,566` (0.70%) | `19 / 814` (2.33%) | `48 / 1,553` (3.09%) | 48 次全为长调试题 `apply_patch` 上下文重试（0 幻觉），最终高通过 |
| **Token 与性价比** | **全栈总输入 Tokens** | **134.01M** | 59.88M | 85.58M | **46.69M** | 57.69M | 长程多步推理使累计上下文读取达 `2.24x` (`carbon high`) |
| | **Prompt Cache 命中率** | **`96.12%`** | 93.16% | 91.58% | **`97.23%`** | 95.42% | **Direct 模式最高缓存命中率 (+2.96pp vs `carbon high`)** |
| | **全栈总输出 Tokens** | **1,725.9k** | **571.2k** | 962.9k | 655.8k | 805.2k | `xhigh` 深度长思维链总输出达 `1.73M` |
| | **每胜场输出成本 (`OutTok / Pass`)** | `90.8k` / 胜场 | **`31.7k` / 胜场** | `48.1k` / 胜场 | `38.6k` / 胜场 | **`32.2k` / 胜场** | 原始输出 Token 消耗偏高 (`2.86x` vs `carbon high`) |
| | **按公开单价加权每胜场计费单位\*** | `160.0` / 胜场 | `108.2` / 胜场 | `159.4` / 胜场 | **`5.4` / 胜场** | `75.4` / 胜场 | 单价低 25% + 96.1% 缓存，使整场单胜场成本与 `carbon ultra` 持平 |

> *\*加权计费单位依据本地代理 `/v1/models` 标定费率计算（每百万 Tokens：`gemini-4-hydrogen` 输入 150 / 缓存读 7.5 / 输出 750；`gemini-4-carbon` 与 `gpt-6.1-sol` 输入 200 / 缓存读 10 / 输出 1000；`gpt-6-luna` 输入 10 / 缓存读 1 / 输出 50）。*

---

## 4. 准确率、八大工程维度与逐题交叉胜负深度拆解

### 4.1 八大工程评测维度五模型通过率矩阵

| 评测维度 (`evaluation_dimension`) | 题数 | **`gemini-4-hydrogen`<br>`xhigh + Direct`** | `gemini-4-carbon`<br>`high + Direct` | `gemini-4-carbon`<br>`ultra + Direct` | `gpt-6-luna`<br>`high + CodeMode` | `gpt-6.1-sol`<br>`ultra + CodeMode` | `hydrogen` 维度竞争力解读 |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| **`multimodal_and_reasoning`**<br>*(多模态读图与推理)* | 2 | **2/2 (100.0%)** | **2/2 (100.0%)** | **2/2 (100.0%)** | **2/2 (100.0%)** | **2/2 (100.0%)** | `chess-best-move`、`code-from-image` (23.5s) 双满分 |
| **`complex_patch_and_multi_file_debug`**<br>*(多模块复杂补丁与排错)* | 5 | **`4/5 (80.0%)`** | 3/5 (60.0%) | 3/5 (60.0%) | 1/5 (20.0%) | 3/5 (60.0%) | **全场唯一 80% 领跑！独家攻克 `batched-eval-parity` + `embedding-drift` + `schemelike` + `cancel-async`** |
| **`multi_file_build_and_cli`**<br>*(多文件编译构建与 CLI)* | 5 | **4/5 (80.0%)** | **4/5 (80.0%)** | **4/5 (80.0%)** | **5/5 (100.0%)** | **4/5 (80.0%)** | 与 `carbon`、`gpt-6.1-sol` 同分并列 |
| **`daemon_and_interactive_pty`**<br>*(常驻服务与交互终端)* | 4 | **3/4 (75.0%)** | **3/4 (75.0%)** | **3/4 (75.0%)** | **4/4 (100.0%)** | **4/4 (100.0%)** | `kv-store-grpc` (101s)、`pypi-server` (113s)、`mailman` (659s) 稳过 |
| **`large_file_and_patch_efficiency`**<br>*(大文件解析与高效编辑)* | 3 | **2/3 (66.7%)** | 1/3 (33.3%) | 1/3 (33.3%) | **2/3 (66.7%)** | **3/3 (100.0%)** | **领先 `carbon` +33.3pp**：攻克 `carbon` 双超时的 `gcode-to-text` |
| **`test_repair_and_algorithmic_loop`**<br>*(算法实现与测试修复闭环)* | 5 | **2/5 (40.0%)** | 1/5 (20.0%) | 1/5 (20.0%) | **2/5 (40.0%)** | **5/5 (100.0%)** | **领先 `carbon` +20.0pp**：攻克 `tune-mjcf` 与 `pytorch-model-recovery`；惜败于 65k 截断 (`ars`) |
| **`scientific_and_data_pipeline`**<br>*(科学计算与数据管线)* | 3 | 1/3 (33.3%) | 2/3 (66.7%) | **3/3 (100.0%)** | 0/3 (0.0%) | 2/3 (66.7%) | 攻克 `mteb-leaderboard`；`sam-cell-seg` 遭遇流中断，`roy-polymorph` 未收敛 |
| **`regression_guard_and_storage_cpp`**<br>*(存储引擎 C++ 与回归保护)* | 3 | 1/3 (33.3%) | 2/3 (66.7%) | **3/3 (100.0%)** | 1/3 (33.3%) | 2/3 (66.7%) | 攻克 `carbon high` 败题 `mvcc-lsm-compaction`；`video-processing` 读 11 张图触发 400 |
| **总计 (Total)** | **30** | **19/30 (63.33%)** | **18/30 (60.00%)** | **20/30 (66.67%)** | **17/30 (56.67%)** | **25/30 (83.33%)** | **纯单智能体最高准确率 (`19/30`)** |

### 4.2 逐题交叉胜负矩阵（Head-to-Head Win/Loss Breakdown）

| 对照组合 (`A vs B`) | 共同通过 (`A ∩ B`) | **`hydrogen (xhigh)` 独胜题 (`A \ B`)** | **对手独胜题 (`B \ A`)** | 双方均未过 | 净胜负结论 |
| :--- | :---: | :--- | :--- | :---: | :--- |
| **`hydrogen (xhigh)` vs `carbon (high)`**<br>*(同为纯单智能体 `Direct`)* | **14 题** | **5 题**：`gcode-to-text`, `tune-mjcf`, `batched-eval-parity`, `pytorch-model-recovery`, `mvcc-lsm-compaction` | **4 题**：`adaptive-rejection-sampler`, `roy-polymorph-cn`, `dna-insert`, `video-processing` | 7 题 | **`hydrogen` 5 胜 4 负 (+1 题 / +3.33pp)** |
| **`hydrogen (xhigh)` vs `gpt-6-luna (high)`**<br>*(同为 `-n 6` 纯单智能体)* | **14 题** | **5 题**：`gcode-to-text`, `batched-eval-parity`, `mteb-leaderboard`, `schemelike-metacircular-eval`, `embedding-drift-monitor` | **3 题**：`hf-model-inference`, `pytorch-model-cli`, `large-scale-text-editing` | 8 题 | **`hydrogen` 5 胜 3 负 (+2 题 / +6.67pp)** |
| **`hydrogen (xhigh)` vs `carbon (ultra)`**<br>*(单智能体 `xhigh` vs 多智能体 `ultra`)* | **14 题** | **5 题**：`gcode-to-text`, `tune-mjcf`, `batched-eval-parity`, `cancel-async-tasks`, `pytorch-model-recovery` | **6 题**：`adaptive-rejection-sampler`, `wal-recovery-ordering`, `roy-polymorph-cn`, `sam-cell-seg`, `dna-insert`, `video-processing` | 5 题 | 高度互补（5 胜 6 负，并集高达 **25/30 = 83.3%!**） |
| **`hydrogen (xhigh)` vs `gpt-6.1-sol (ultra)`**<br>*(单智能体 `xhigh` vs 旗舰多智能体)* | **17 题** | **2 题**：`batched-eval-parity`, `embedding-drift-monitor` | **8 题**：`hf-model-inference`, `adaptive-rejection-sampler`, `wal-recovery-ordering`, `model-extraction-relu-logits`, `large-scale-text-editing`, `sam-cell-seg`, `dna-assembly`, `dna-insert` | 3 题 | `sol ultra` 8 胜 2 负 (+6 题)，但 `hydrogen` 反杀 2 道复杂排错难题 |

**极具价值的互补性洞察**：
- **`hydrogen (xhigh)` 与 `carbon` 呈现鲜明的能力互补**：`carbon (high/ultra)` 在超时受限的迭代搜索与逆向重构题（`gcode-to-text`, `tune-mjcf`, `pytorch-model-recovery`）上因单步 ~22s 太慢而耗尽 900s 预算双双 `TIMEOUT`；`hydrogen (xhigh)` 凭借 **`10.8s/步` 的翻倍单步响应速度**，在 900s 内从容跑完 61~67 步闭环调优将这 3 题全部攻克！同时在复杂多文件排错题 `batched-eval-parity` 与 `embedding-drift-monitor` 上展现出超越 `gpt-6.1-sol` 的定力。
- 反过来，`hydrogen (xhigh)` 丢掉的 4 道 `carbon (high)` 胜场中，有 **2 道属于非能力型边界事故**：`adaptive-rejection-sampler`（已完成算法设计，仅因 Step 6 单步思考飙到 `65,536` tokens 撞上限终止）和 `video-processing`（多步累计查看了 11 张视频帧图片，以 1 张之差越过 10 图硬限制）。若规避这两类平台配额边界，`hydrogen (xhigh)` 的理论单智能体能力上限可达 **21/30 (70.0%)**！

---

## 5. 速度与响应效率深度剖析（Latency & Throughput Anatomy）

### 5.1 为什么 `hydrogen (xhigh)` 比 `carbon (high)` 推理档位更高，单题与单步反而快近一倍？

将全栈耗时拆解为 **`单题总耗时 = API 步数 × 单步平均耗时`**，五款配置的底层动力学差异一目了然：

| 模型配置 | 题均 `/root` 步数 | 每步平均输出 (`OutTok/Step`) | `/root` 单步耗时 (`sec/step`) | 等效每秒输出+执行速率 (`OutTok/sec`) | 全量单题中位数 / 均值 / P90 |
| :--- | ---: | ---: | ---: | ---: | ---: |
| **`gemini-4-hydrogen (xhigh + Direct)`** | **55.10 步** | **1,044.1 tok** | **`10.82s`** *(中位 10.24s)* | **`96.5 tok/s`** | **618.2s / 596.0s / 1,116.3s** |
| **`gemini-4-carbon (high + Direct)`** | 37.43 步 | 508.6 tok | `21.19s` *(中位 17.75s)* | `24.0 tok/s` | 659.5s / 793.3s / 1,686.5s |
| **`gemini-4-carbon (ultra + Direct)`** | 38.27 步 *(+13.3 子步)* | 622.0 tok | `23.11s` *(全栈 17.14s)* | `36.3 tok/s` *(并发折算)* | 900.2s / 884.5s / 1,497.1s |
| **`gpt-6-luna (high + CodeMode)`** | 28.10 步 | 777.9 tok | `12.10s` *(中位 11.49s)* | `64.3 tok/s` | 224.4s / 339.9s / 701.8s |
| **`gpt-6.1-sol (ultra + CodeMode)`** | 23.93 步 *(+32.3 子步)* | 477.6 tok | **`10.31s`** *(全栈 **4.39s**)* | **`108.8 tok/s`** *(并发折算)* | **186.0s / 246.7s / 457.0s** |

1. **对比 `gemini-4-carbon (high)`（同门单智能体 Direct 对决）**：
   - `gemini-4-hydrogen`（定位 `versatile` 高速推理架构）的端到端每秒输出吞吐率高达 **`96.5 OutTok/s`（含工具执行时间）**，是 `gemini-4-carbon`（`24.0 OutTok/s`）的 **`4.02x`**！
   - 因此即便 `xhigh` 每步多思考一倍 Token（`1,044` vs `509` tok/step），其单步墙钟耗时仍从 `21.19s` 压缩至 **`10.82s`（快 `48.9%`）**；即便每题多跑 `+47.2%` 的验证步数（`55.1` vs `37.4` 步），最终单题均值依然快 **`24.9%`**（`596.0s` vs `793.3s`），14 道共同通过题上 **13 胜 1 负、几何均值快 `36.0%`（`0.640x`）**！
   - **典型加速案例**：
     - `kv-store-grpc`：`hydrogen` **`101.4s`** (15 步) vs `carbon high` `336.2s` (16 步) —— **快 `3.32x` (`0.30x`)**；
     - `sqlite-with-gcov`：`hydrogen` **`370.7s`** (37 步) vs `carbon high` `900.2s` (46 步) —— **快 `2.43x` (`0.41x`)**；
     - `schemelike-metacircular-eval`：`hydrogen` 跑了惊人的 230 个小步快跑调试仅用 **`1,035.2s`**，比 `carbon high` 的 67 步 `1,723.9s` **快 `688.7s` (`0.60x`)**！
2. **对比 `gpt-6.1-sol (ultra)` 与 `gpt-6-luna (high)`（跨家族架构差距归因）**：
   - 在 `/root` 单步响应速度上，`hydrogen (xhigh)`（**`10.82s/步`**）其实已完全追平 GPT-6 家族（`sol` `/root` `10.31s/步`、`luna` `12.10s/步`）！
   - 之所以在 17 道同过题上 `hydrogen` 单题耗时约为 `gpt-6.1-sol (ultra)` 的 **`2.90x`**（中位数 `653.6s` vs `119.9s`），根源不在于单次 API 推理慢，而在于**两层工具与并发乘数**：
     1. **`CodeModeOnly` 单步批处理压缩了 `/root` 步数**：GPT-6 在单个 `exec` JS 块中用 `Promise.all` 并行执行多条探测与修补命令，`/root` 题均仅需 `23.9 ~ 28.1` 步，而 `Direct` 模式下的 `hydrogen` 每次 `exec_command` / `write_stdin` 交互需一轮 Step（题均 `55.1` 步，约为 **`2.0x ~ 2.3x` 步数**）；
     2. **`ultra` 多智能体并行压缩了墙钟时间**：`gpt-6.1-sol (ultra)` 将 57.4% 的步数（968 步）卸载给并发运行的子智能体，使全栈等效墙钟摊薄至 `4.39s/步`。

### 5.2 共同通过题（Co-Passed）双基准同题耗时对标详表

以下列出 `hydrogen (xhigh)` 与 `carbon (high)` 及 `gpt-6.1-sol (ultra)` 共同通过的题目耗时明细：

| 题目名称 (`task_name`) | **`hydrogen (xhigh)`** | `carbon (high)` | `gpt-6.1-sol (ultra)` | **`H / Carbon` 耗时比** | **`H / Sol` 耗时比** |
| :--- | ---: | ---: | ---: | ---: | ---: |
| `kv-store-grpc` | **101.4s** (15st) | 336.2s (16st) | 68.8s (15st) | **`0.30x` (快 70%)** | `1.47x` |
| `pypi-server` | **112.6s** (34st) | 276.2s (24st) | 99.4s (28st) | **`0.41x` (快 59%)** | **`1.13x` (几乎持平)** |
| `sqlite-with-gcov` | **370.7s** (37st) | 900.2s (46st) | 119.9s (28st) | **`0.41x` (快 59%)** | `3.09x` |
| `schemelike-metacircular-eval` | **1,035.2s** (230st) | 1,723.9s (67st) | 954.5s (167st) | **`0.60x` (快 40%)** | **`1.08x` (几乎持平)** |
| `code-from-image` | **23.5s** (5st) | 38.6s (5st) | 30.9s (11st) | **`0.61x` (快 39%)** | **`0.76x` (反超 Sol!)** |
| `rstan-to-pystan` | **1,104.2s** (78st) | 1,800.2s (55st) | 320.5s (69st) | **`0.61x` (快 39%)** | `3.44x` |
| `mailman` | **659.3s** (85st) | 1,031.9s (61st) | 290.2s (54st) | **`0.64x` (快 36%)** | `2.27x` |
| `embedding-drift-monitor` | **1,202.3s** (125st) | 1,667.4s (74st) | *(FAIL 301.7s)* | **`0.72x` (快 28%)** | *(H 独胜)* |
| `path-tracing-reverse` | **203.3s** (43st) | 270.7s (21st) | 114.8s (40st) | **`0.75x` (快 25%)** | `1.77x` |
| `mteb-leaderboard` | **887.5s** (90st) | 1,104.4s (53st) | 180.6s (69st) | **`0.80x` (快 20%)** | `4.91x` |
| `caffe-cifar-10` | **1,106.8s** (89st) | 1,354.6s (83st) | 455.9s (145st) | **`0.82x` (快 18%)** | `2.43x` |
| `cancel-async-tasks` | **767.2s** (81st) | 900.2s (55st) | 102.3s (22st) | **`0.85x` (快 15%)** | `7.50x` |
| `regex-log` | **499.4s** (14st) | 585.4s (14st) | 99.6s (15st) | **`0.85x` (快 15%)** | `5.01x` |
| `chess-best-move` | 285.3s (21st) | **279.1s** (8st) | 91.0s (26st) | `1.02x` (持平) | `3.14x` |
| **汇总统计（中位数 / 几何均值）** | — | — | — | **`0.680x` / `0.640x` (13:1 胜)** | **`3.092x` / `2.896x` *(17 题)*** |

---

## 6. 工具调用与异常行为审计（Tool & Failure Diagnostics）

1. **零工具名幻觉与 `apply_patch` 自愈特征**：
   - 在 `Direct` 模式下，`gemini-4-hydrogen` 全场共发起 **1,639 次工具调用**（`exec_command`: 1,376 次 [84.0%]、`write_stdin`: 140 次 [8.5%]、`apply_patch`: 107 次 [6.5%]、`view_image`: 16 次 [1.0%]），**顶层未知工具名幻觉为 `0`（0.00%）**。
   - 会话内记录的 48 次工具错误（`2.93%`，与 `gpt-6.1-sol ultra` 的 `3.09%` 持平）**100% 集中于长链路复杂排错题中的 `apply_patch` 上下文行号微调**（例如 `batched-eval-parity` 17 次、`schemelike` 9 次、`rstan-to-pystan` 8 次、`embedding-drift` 3 次），且这几道高难题目在模型重新读取片段修正补丁后**全部成功 PASS**！
2. **5 道 `NonZeroAgentExitCodeError` 与 1 道 `AgentTimeoutError` 逐一归因**：
   - `dna-assembly`（`34.2s`, `0 tok`）：已通过 `-n 2` 独立复测与非流式 HTTP 请求实锤为**上游 Gemini 安全过滤器对单智能体基因引物提示词的确定性空拒答**（与 `gemini-4-carbon high` 行为 100% 一致）。
   - `adaptive-rejection-sampler`（`342.4s`, `6 st`, `65,960 out_tok`）：Step 6 单步输出直接顶满 `65,536` `max_output_tokens` 硬上限导致回合以 `max-tokens` 截断退出，未能落盘代码。
   - `video-processing`（`132.1s`, `16 st`）：模型分步调用 `view_image` 检查关键帧，第 17 步历史上下文累计达 11 张图像，触发 `400: too many images: maximum allowed for model gemini-4-hydrogen is 10, got 11`。
   - `large-scale-text-editing`（`201.1s`, `22 st`, `exit 137`）：模型在清理卡住的后台 Ex 模式 `vim` 进程时编写了 `if b"vim" in open("/proc/.../cmdline").read(): os.kill(pid, SIGKILL)`，因 DSH 主进程命令行参数内含题目文本 `"vim -Nu NONE..."`，导致误将自身 Agent 进程 `SIGKILL`！
   - `sam-cell-seg`（`503.9s`, `41 st`）：第 42 步遭遇上游长连接 `TRANSPORT: Stream ended without finish_reason` 流中断退出。
   - `model-extraction-relu-logits`（`900.2s`, `35 st`）：全场唯一 `AgentTimeoutError`，模型在第 32~35 步其实已用 Meet-in-the-Middle 算法在本地模拟验证成功（`exact=True, err=2.49e-14`），但在第 36 步将完整窃取脚本运行落盘时恰好撞上 900s 墙钟红线。

---

## 7. 全量 30 题五模型逐题完整成绩单

格式：`结果 (agent_sec, 全栈步数, [输出Tokens 或 异常标注])`；末两列为 `hydrogen / carbon_high` 与 `hydrogen / gpt61_sol` 单题耗时比。

| # | 题目名称 (`task_name`) | 维度 | **`gemini-4-hydrogen`<br>`xhigh + Direct`** | `gemini-4-carbon`<br>`high + Direct` | `gemini-4-carbon`<br>`ultra + Direct` | `gpt-6-luna`<br>`high + CodeMode` | `gpt-6.1-sol`<br>`ultra + CodeMode` | `H / C_high` | `H / Sol` |
|---:|---|---|---|---|---|---|---|---:|---:|
| 1 | `hf-model-inference` | `daemon_pty` | FAIL (147.9s, 18st, 8.6k) | FAIL (256.5s, 23st) | FAIL (219.1s, 17st) | **PASS** (70.4s, 12st) | **PASS** (121.7s, 32st) | 0.58x | 1.22x |
| 2 | `kv-store-grpc` | `daemon_pty` | **PASS** (**101.4s**, 15st, 10.9k) | **PASS** (336.2s, 16st) | **PASS** (170.9s, 15st) | **PASS** (61.8s, 13st) | **PASS** (68.8s, 15st) | **0.30x** | 1.47x |
| 3 | `pypi-server` | `daemon_pty` | **PASS** (**112.6s**, 34st, 3.9k) | **PASS** (276.2s, 24st) | **PASS** (85.1s, 12st) | **PASS** (74.9s, 10st) | **PASS** (99.4s, 28st) | **0.41x** | 1.13x |
| 4 | `pytorch-model-cli` | `build_cli` | FAIL (160.7s, 28st, 16.8k) | FAIL (655.7s, 42st) | FAIL (550.1s, 39st) | **PASS** (155.3s, 24st) | FAIL (200.0s, 57st) | 0.25x | 0.80x |
| 5 | `adaptive-rejection-sampler` | `test_algo` | FAIL (342.4s, 6st, `65k max-tok`) | **PASS** (462.4s, 30st) | **PASS** (561.4s, 23st) | TIMEOUT (900.2s, 11st) | **PASS** (604.8s, 114st) | 0.74x | 0.57x |
| 6 | `gcode-to-text` | `large_patch` | **PASS** (**777.4s**, 63st, 113.5k) | TIMEOUT (900.2s, 46st) | TIMEOUT (900.2s, 33st) | FAIL (488.6s, 33st) | **PASS** (76.8s, 27st) | **0.86x** | 10.13x |
| 7 | `wal-recovery-ordering` | `complex_debug` | FAIL (738.3s, 43st, 117.4k) | FAIL (520.3s, 26st) | **PASS** (1800.2s, 66st) | FAIL (256.6s, 23st) | **PASS** (315.3s, 80st) | 1.42x | 2.34x |
| 8 | `tune-mjcf` | `test_algo` | **PASS** (**877.5s**, 67st, 30.0k) | TIMEOUT (900.2s, 40st) | TIMEOUT (900.2s, 46st) | **PASS** (255.4s, 15st) | **PASS** (162.5s, 56st) | **0.97x** | 5.40x |
| 9 | `mailman` | `daemon_pty` | **PASS** (**659.3s**, 85st, 60.5k) | **PASS** (1031.9s, 61st) | **PASS** (1072.9s, 80st) | **PASS** (462.0s, 67st) | **PASS** (290.2s, 54st) | **0.64x** | 2.27x |
| 10 | `model-extraction-relu-logits` | `test_algo` | TIMEOUT (900.2s, 35st, 119.7k) | FAIL (663.4s, 9st, `TRANSPORT`) | TIMEOUT (900.2s, 41st) | FAIL (11.2s, 1st) | **PASS** (291.7s, 48st) | 1.36x | 3.09x |
| 11 | `roy-polymorph-cn` | `sci_pipeline` | FAIL (1220.7s, 77st, 174.3k) | **PASS** (309.8s, 21st) | **PASS** (1260.6s, 82st) | FAIL (130.8s, 9st) | FAIL (102.3s, 29st) | 3.94x | 11.93x |
| 12 | `batched-eval-parity` | `complex_debug` | **PASS** (**1484.4s**, 145st, 201.6k) | FAIL (1121.6s, 70st) | TIMEOUT (1800.2s, 116st) | FAIL (618.1s, 38st) | FAIL (381.4s, 130st) | 1.32x | 3.89x |
| 13 | `large-scale-text-editing` | `large_patch` | FAIL (201.1s, 22st, `self-SIGKILL`) | FAIL (364.9s, 16st) | TIMEOUT (1200.2s, 57st) | **PASS** (386.8s, 25st) | **PASS** (113.4s, 22st) | 0.55x | 1.77x |
| 14 | `rstan-to-pystan` | `build_cli` | **PASS** (**1104.2s**, 78st, 24.0k) | **PASS** (1800.2s, 55st) | **PASS** (1164.7s, 43st) | **PASS** (1108.1s, 90st) | **PASS** (320.5s, 69st) | **0.61x** | 3.44x |
| 15 | `cancel-async-tasks` | `complex_debug` | **PASS** (**767.2s**, 81st, 110.8k) | **PASS** (900.2s, 55st) | TIMEOUT (900.2s, 59st) | **PASS** (17.7s, 3st) | **PASS** (102.3s, 22st) | **0.85x** | 7.50x |
| 16 | `sqlite-with-gcov` | `build_cli` | **PASS** (**370.7s**, 37st, 6.1k) | **PASS** (900.2s, 46st) | **PASS** (748.6s, 53st) | **PASS** (188.7s, 31st) | **PASS** (119.9s, 28st) | **0.41x** | 3.09x |
| 17 | `mteb-leaderboard` | `sci_pipeline` | **PASS** (**887.5s**, 90st, 25.4k) | **PASS** (1104.4s, 53st) | **PASS** (1115.1s, 125st) | FAIL (339.7s, 51st) | **PASS** (180.6s, 69st) | **0.80x** | 4.91x |
| 18 | `caffe-cifar-10` | `build_cli` | **PASS** (**1106.8s**, 89st, 13.2k) | **PASS** (1354.6s, 83st) | **PASS** (1429.8s, 84st) | **PASS** (574.3s, 71st) | **PASS** (455.9s, 145st) | **0.82x** | 2.43x |
| 19 | `sam-cell-seg` | `sci_pipeline` | FAIL (503.9s, 41st, `TRANSPORT`) | TIMEOUT (1800.2s, 76st) | **PASS** (1428.8s, 68st) | FAIL (176.1s, 6st) | **PASS** (466.6s, 69st) | 0.28x | 1.08x |
| 20 | `schemelike-metacircular-eval` | `complex_debug` | **PASS** (**1035.2s**, 230st, 94.2k) | **PASS** (1723.9s, 67st) | **PASS** (1088.8s, 72st) | FAIL (1446.4s, 97st) | **PASS** (954.5s, 167st) | **0.60x** | 1.08x |
| 21 | `regex-log` | `large_patch` | **PASS** (**499.4s**, 14st, 78.9k) | **PASS** (585.4s, 14st) | **PASS** (900.2s, 29st) | **PASS** (30.0s, 2st) | **PASS** (99.6s, 15st) | **0.85x** | 5.01x |
| 22 | `path-tracing-reverse` | `build_cli` | **PASS** (**203.3s**, 43st, 19.1k) | **PASS** (270.7s, 21st) | **PASS** (383.8s, 28st) | **PASS** (679.8s, 69st) | **PASS** (114.8s, 40st) | **0.75x** | 1.77x |
| 23 | `dna-assembly` | `test_algo` | FAIL (34.2s, 0st, `EMPTY_REFUSAL`) | FAIL (36.7s, 0st, `EMPTY_REFUSAL`) | FAIL (646.9s, 56st) | FAIL (508.7s, 25st) | **PASS** (341.4s, 69st) | 0.93x | 0.10x |
| 24 | `pytorch-model-recovery` | `test_algo` | **PASS** (**653.6s**, 61st, 49.8k) | TIMEOUT (900.2s, 33st) | TIMEOUT (900.2s, 45st) | **PASS** (92.2s, 5st) | **PASS** (127.3s, 31st) | **0.73x** | 5.13x |
| 25 | `chess-best-move` | `multimodal` | **PASS** (285.3s, 21st, 38.2k) | **PASS** (279.1s, 8st) | **PASS** (132.5s, 8st) | **PASS** (167.7s, 17st) | **PASS** (91.0s, 26st) | 1.02x | 3.14x |
| 26 | `embedding-drift-monitor` | `complex_debug` | **PASS** (**1202.3s**, 125st, 104.8k) | **PASS** (1667.4s, 74st) | **PASS** (1800.2s, 109st) | FAIL (321.7s, 32st) | FAIL (301.7s, 85st) | **0.72x** | 3.98x |
| 27 | `code-from-image` | `multimodal` | **PASS** (**23.5s**, 5st, 2.4k) | **PASS** (38.6s, 5st) | **PASS** (75.2s, 5st) | **PASS** (16.4s, 4st) | **PASS** (30.9s, 11st) | **0.61x** | **0.76x** |
| 28 | `mvcc-lsm-compaction` | `storage_cpp` | **PASS** (582.8s, 13st, 92.3k) | FAIL (335.7s, 13st) | **PASS** (208.0s, 14st) | **PASS** (134.0s, 9st) | **PASS** (191.4s, 32st) | 1.74x | 3.05x |
| 29 | `dna-insert` | `storage_cpp` | FAIL (765.0s, 71st, 106.7k) | **PASS** (619.7s, 40st) | **PASS** (725.7s, 48st) | FAIL (193.5s, 19st) | **PASS** (229.9s, 43st) | 1.23x | 3.33x |
| 30 | `video-processing` | `storage_cpp` | FAIL (132.1s, 16st, `400 >10 imgs`) | **PASS** (1682.4s, 56st) | **PASS** (1463.4s, 75st) | FAIL (330.8s, 31st) | FAIL (445.2s, 73st) | 0.08x | 0.30x |

---

## 8. 工程选型建议与一键复现命令

### 8.1 模型生态位与实战选型建议

1. **在 Gemini-4 系列内部需要纯单智能体执行时**：优先选择 **`gemini-4-hydrogen (xhigh + Direct)`** 替代 `gemini-4-carbon (high + Direct)`——不仅准确率更高（**`63.33%` vs `60.00%`**），且单步响应快 **`48.9%`**（`10.8s` vs `21.2s`）、同过题单题速度快 **`36.0%`**（13:1 领先）、超时败题率从 `13.33%` 压低至 **`3.33%`**，在交互式排错与复杂多文件状态追踪任务上体感提升极为显著。
2. **追求 Gemini 最高准确率上限且可承受长耗时时**：**`gemini-4-carbon (ultra + Direct)`**（`66.67%`）与 **`gemini-4-hydrogen (xhigh + Direct)`**（`63.33%`）并集高达 **`83.33% (25/30)`**；若后续对 `hydrogen` 开启 `ultra`（Wire 自动钳位至 `xhigh` + 激活 `Proactive` 多智能体），得益于其 `10.8s/步` 的轻快响应（不会像 `carbon` 23s/步那样因 `wait_agent` 频繁超时）以及绕过 `dna-assembly` 安全误判的协同效应，有望进一步突破 Gemini 单模型新纪录。
3. **追求全局最高准确率与最高吞吐性价比时**：**`gpt-6.1-sol (ultra + CodeMode)`** 仍以 **`83.33% (25/30)`**、0 超时、单题中位数 `186.0s` 与每胜场 `32.2k` 输出 Tokens 稳居全场综合冠军；但对于 `batched-eval-parity`、`embedding-drift-monitor` 这类 `sol` 偶发失手的精细评估对齐题，`gemini-4-hydrogen (xhigh)` 提供了极佳的异构模型交叉验证补充。

### 8.2 一键复现命令

```bash
# 1. 以 -n 6 运行 gemini-4-hydrogen + reasoning_effort=xhigh + Direct 30 题全量评测
python3 eval/run_eval.py \
  --target dsh-codex \
  --model gemini-4-hydrogen \
  --reasoning-effort xhigh \
  --tool-mode direct \
  --job-name cand-gemini-hydrogen-xhigh-direct-30 \
  -n 6

# 2. 生成五模型全景汇总 JSON 与 Markdown 对照表
python3 eval/summarize_results.py \
  --job gemini-hydrogen-xhigh-direct=eval/results/cand-gemini-hydrogen-xhigh-direct-30 \
  --job gemini-carbon-high-direct=eval/results/cand-gemini-carbon-high-direct-30 \
  --job gemini-carbon-ultra-direct=eval/results/cand-gemini-carbon-ultra-direct-30 \
  --job gpt-6-luna-high=eval/results/cand-dsh-codex-pure-30 \
  --job gpt-6.1-sol-ultra=eval/results/cand-dsh-codex-sol-ultra-v2-30 \
  --json-out eval/results/gemini-hydrogen-xhigh-summary.json \
  --md-out eval/results/gemini-hydrogen-xhigh-summary.md
```
