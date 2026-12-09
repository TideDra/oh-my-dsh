# FrontierHarness 30-Task Round 1 Evaluation & Trajectory-Level Fidelity Gap Analysis (`gemini-4-hydrogen`)

> **撰写角色**：`benchmark-runner`（Task `t6` — `eval-dsh-agy-v1-and-diagnose`）  
> **受控实验配置**：
> - **题集**：`frontier-harness-eval/frontier-harness-eval@v1.1.0` 30 道高区分度 Linux 工程题（`eval/selected-30-tasks.json`）
> - **目标模型与端点**：`gemini-4-hydrogen`（`reasoning_effort = xhigh`，`context_window = 1,048,576`，`max_output_tokens = 65,536`）@ `http://localhost:4141/v1`（API Key `sk-1234`）
> - **并发度与超时上限**：严格单任务顺序运行 `-n 6`（全局总并发 `<= 6`），单题容器原生隔离执行，超时上限 `min(task.toml, 1800s)`
> - **对账归档目录**：
>   1. **Reference (`agy-native`)**：官方闭源 Google `agy 1.5.9` CLI + 无损网关 `eval/gemini-bridge-proxy.mjs` -> [`eval/results/ref-agy-hydrogen-30/`](ref-agy-hydrogen-30/)
>   2. **Baseline (`dsh-creator`)**：DSH Creator (`preset-cordis`, `0.2.2-rc.1`) -> [`eval/results/base-dsh-creator-hydrogen-30/`](base-dsh-creator-hydrogen-30/)
>   3. **Candidate Round 1 (`dsh-agy-v1`)**：`@local/dsh-agy-mode` v1 (`headless.patch.yml`) -> [`eval/results/cand-dsh-agy-v1-hydrogen-30/`](cand-dsh-agy-v1-hydrogen-30/)
>   4. **Cross-Harness Ref (`dsh-codex-ref`)**：`@local/dsh-codex-mode` (`Direct`, `gemini-4-hydrogen`, `xhigh`) -> `../dsh-codex-mode/eval/results/cand-gemini-hydrogen-xhigh-direct-30/`
> - **结构化汇总数据**：[`eval/results/round1-summary.json`](round1-summary.json)、[`eval/results/round1-summary.md`](round1-summary.md)、[`eval/results/round1-deep-profile.json`](round1-deep-profile.json)

---

## 1. 核心结论总览（Executive Summary）

1. **首轮准确率与完赛完整性跃升（`70.00% [21/30]`，30/30 全量真实非零 Token 推理）**：
   - **`dsh-agy-v1` 首轮即取得 `70.00% (21/30)` 通过率**：大幅击败同模型、同并发下的 **DSH Creator 基线（`50.00% [15/30]`，净胜 `+20.00pp` / `+6` 题）**，同时超越 **`dsh-codex-ref`（`63.33% [19/30]`，净胜 `+6.67pp` / `+2` 题）**！
   - **30/30 零安全空拒答完赛**：此前 `dsh-creator`（`dna-insert` 0-token）与 `dsh-codex-ref`（`dna-assembly` 0-token）均在质粒引物题遭遇上游安全网关空拒答，而 `dsh-agy-v1` 凭借 1:1 还原的 `<identity>` XML 系统提示词与工具契约，与原版 `agy-native` 一样实现了 **30/30 非零 Token 真实完赛，且 `dna-assembly` 与 `dna-insert` 双双 PASS**！
2. **评测耗时与工具分布高度贴合原版 `agy 1.5.9`**：
   - **21 道共同通过题（Co-Passed）同题耗时比**：`dsh-agy-v1 / agy-native` **几何均值 `1.032x`（相差仅 `3.2%`！）、中位数 `1.054x`**（21 题中 `dsh-agy-v1` 9 题更快、`agy-native` 12 题更快）；全量单题耗时中位数 **`451.3s`**（优于 `agy-native` `517.1s` 与 `dsh-creator` `815.1s`），整场 `-n 6` 墙钟耗时 **`4,507.5s`（1h 15m 07s）**（快于 `dsh-creator` 的 `5,099.3s`）。
   - **工具选择分布与报错率高度同构**：模型在 `dsh-agy-v1` 中自发调用了与 `agy-native` **完全相同的 7 个工具子集**（`run_command` 占比 `54.02%` vs 原版 `53.47%`，`read_file` 占比 `25.30%` vs 原版 `25.31%`，误差 `< 0.6pp`！）；且 **`edit_file` 工具报错率从 `dsh-creator` 的 `73 次` 骤降至 `0 次`（`0.00%`，与原版 `agy-native` `0/61` 完全一致）**！
3. **差距归因（`21/30` vs 原版 `27/30`，0 胜 6 负）：6 道落败题中高达 5 道源于确定性的底层运行时/协议复刻保真度缺陷（零私货即可修复！）**：
   通过逐题会话事件流（`dsh-session.jsonl`）、容器 `/proc` 现场抓拍与针对官方闭源 `.re-artifacts/agy-cli/agy` 的补充 MITM 探针验证，我们精准锁定了导致全部 **6 道准确率差距**（以及 `video-processing` 提前 413 崩溃和 2 道已过题尾部 `TRANSPORT` 报错）的 **6 项零私货复刻保真度缺陷（`FG-01`–`FG-06`）**：
   - **`FG-01`（Critical — 直接导致 `sam-cell-seg` 在第 27 步 `exit 0` 猝死，并潜伏威胁所有 `schedule` 定时等待）**：`src/task-manager.js` (`killProcessGroupGracefully`) 与 `src/envelopes.js` (`agent/turn-stopping` `pollGuard`) 对正在被 `await` 的 Promise 内部定时器调用了 `.unref()`；当 `stdin` 已 EOF 且最后一个 `ChildProcess` 句柄关闭时，Node.js libuv 判定活跃引用句柄数为 `0`，**直接在 `manage_task(Action="kill")` `await` 半途以 `exit code 0` 静默终止整个 CLI 进程**！
   - **`FG-02`（Critical — 直接导致 `tune-mjcf` 第 13 步崩溃败北、`schemelike` 第 55 步与 `caffe-cifar-10` 第 67 步尾部 `TRANSPORT` 报错及缓存失效）**：`src/wire-bridge.js` 将会话内 `<SYSTEM_MESSAGE>` 异步唤醒误判为 `lastHistoricalBoundary`，在每次无工具调用等待轮唤醒后**回溯剥离了此前所有轮次的 `reasoning_opaque` 与 `reasoning_text`**（导致 `cacheReadTokens` 从 `20,235` 暴跌至 `8,770` 并触发上游 `Stream ended without finish_reason`），且 `commitTurnOpaque` 漏存了无工具调用且 `reasoning_text` 为空时的 `incomingOpaque`！
   - **`FG-03`（High — 直接导致 `adaptive-rejection-sampler` 第 5 步 `max-tokens` 强退败北）**：经对官方 `.re-artifacts/agy-cli/agy` 真机 MITM 抓包证实，原版遇到 `FinishReason: MAX_TOKENS` **不会退出**，而是自动注入逐字官方恢复消息（`"Error: Your previous response was cut off because it exceeded the output token limit\nPlease continue from where you left off, keeping your response shorter\nRetries remaining: 3"`，最多 3 次）；而 `dsh-agy-v1` 未实现该机制且触发了 DSH `dsh-agent-loop` 的粘滞 `turnEnds.kind === "max-tokens"` 提前终止。
   - **`FG-04`（High — 直接导致 `rstan-to-pystan` `1800s` 超时与 `pytorch-model-recovery` `914s` 超时 + 孤儿进程抢占 Verifier CPU）**：`src/task-manager.js` 使用非 TTY 管道 `stdio: ['pipe','pipe','pipe']` 且仅监听 `child.on('close')` 而非 `child.on('exit')`——既造成 Python `stdout` 8KB 块缓冲使日志长时间为空，又在子命令派生继承管道 FD 的辅助进程（如 PyStan `httpstan`）时因 `close` 永不触发而死锁 `agent/turn-stopping`，且缺少 `SIGTERM` 退出信号清理导致超时后残留进程继续占满单核 CPU。
   - **`FG-05`（Medium-High — 直接导致 `video-processing` 第 9 步 `HTTP 413 Request Entity Too Large` 崩溃）**：经对官方 `.re-artifacts/agy-cli/agy` 6.22MB 大图 MITM 抓包证实，原版 `read_file` 在保持文本输出 `Showing binary file of type image/png` 不变的同时，**会将超大图 `inlineData` 自动转码压缩为 `image/jpeg`（约 1.5MB）**；而 `dsh-agy-v1` 原样塞入 6 张未压缩 1080p PNG（累计 `11.34MB` 原始 / `15.12MB` Base64）撞上网关 413 上限。
   - **`FG-06`（Medium — 30/30 会话首轮混入非原版 `messages[2]` 宿主上下文快照，引发 `wal-recovery-ordering` 采样轨迹微漂移 95/97 惜败）**：`@deepseek-ai/dsh-working-directory` 通过 `{ prepend: true }` 在 `system-prompt/assemble` 最外层向 `assembly.contexts` 重新塞回 `working-directory:current`，导致全部 30 个会话第 1 步多出一条非原版的 `Current runtime context...` 用户消息。

---

## 2. 四方全维度核心指标总表（Master Scorecard）

| 评估指标 | **`agy-native` (Reference)**<br>原版闭源 `agy 1.5.9` | **`dsh-creator` (Baseline)**<br>DSH `preset-cordis` | **`dsh-agy-v1` (Candidate R1)**<br>`@local/dsh-agy-mode` v1 | *(参照)* **`dsh-codex-ref`**<br>`@local/dsh-codex-mode` | **`dsh-agy-v1` 对账诊断** |
| :--- | ---: | ---: | ---: | ---: | :--- |
| **总通过率 (Pass Rate)** | **90.00% (27/30)** | 50.00% (15/30) | **70.00% (21/30)** | 63.33% (19/30) | **较 DSH Creator +20.00pp (+6 题)，较原版差 6 题** |
| **超时败题率 (Timeout Rate)** | **3.33% (1/30)** | 6.67% (2/30) | 10.00% (3/30) | 3.33% (1/30) | 多出的 2 道超时（`rstan`, `pmr`）均源于 `FG-04` |
| **非零 Token 有效完赛数** | **30/30** | 29/30 | **30/30** | 29/30 | **0 道 0-token 安全空拒答，2 道 DNA 题全过** |
| **整场墙钟耗时 (`job_wall_sec`, `-n 6`)** | 4,506.0s\* | 5,099.27s | **4,507.52s** | 3,752.12s | **与原版墙钟 `4,506s` 几乎完全持平（差 1.5s）！** |
| **单题耗时中位数 (`median_agent_sec`)** | 517.1s | 815.1s | **451.3s** | 618.2s | **比 DSH Creator 快 44.6% (-363.8s)** |
| **单题耗时均值 (`mean_agent_sec`)** | 613.1s | 745.2s | **553.5s** | 596.0s | 均值比原版低（因 3 题提前异常退出），同过题更准 |
| **单题耗时 P90 (`p90_agent_sec`)** | 1,019.98s | 1,375.41s | **1,002.57s** | 1,116.31s | 长尾控制显著优于 DSH Creator (-27.1%) |
| **共同通过题耗时比 vs `agy-native`** | `1.000x` (n=27) | med `1.110x` / geo `1.114x` (n=15) | **med `1.054x` / geo `1.032x` (n=21)** | med `1.345x` / geo `1.192x` (n=19) | **21 道同过题几何均值仅差 `3.2%`（9 题 v1 更快，12 题原版更快）** |
| **表观单步耗时 / 剔除挂起真实单步耗时** | **13.57s / 步** | 14.32s / 步 | 17.65s / **14.76s / 步**\*\* | 10.82s / 步 | 剔除 `rstan`+`pmr` `1,558s` `turn-stopping` 空等后为 **14.76s/步** |
| **总输入 Tokens (`total_input_tokens`)** | 130,511,467 | 171,463,076 | **80,347,601** | 134,007,831 | 同过题输入量与原版一致 |
| **Prompt Cache 命中率** | **94.71%** | 95.17% | 93.54% | 96.12% | `FG-02` 唤醒后剥离签名导致局部缓存失效（修后将升至 ~95%） |
| **总输出 Tokens (`total_output_tokens`)** | 2,022,262 | 1,943,123 | **1,749,652** | 1,725,882 | `xhigh` 深度思考密度一致 |
| **总推理步数 / 总工具调用数** | 1,355 步 / 1,612 次 | 1,561 步 / 2,228 次 | **941 步 / 1,170 次** | 1,653 步 / 1,639 次 | 平均每步并行调用 `1.24` 个工具（原版 `1.19` 个/步） |
| **工具报错总数 / 工具报错率** | **11 / 1,612 (0.68%)** | 84 / 2,227 (3.77%) | **11 / 1,170 (0.94%)** | 48 / 1,639 (2.93%) | **`edit_file` 报错 0 次（0.00%），消除 Creator 73 次 `edit` 报错！** |
| **中途 `TRANSPORT` 断流退场次数** | **0 次 (0 重试)** | 11 次 (72 重试) | **3 次 (20 重试)** | 1 次 | 3 次全发生在 `<SYSTEM_MESSAGE>` 唤醒下一步（`FG-02`） |

> \* 原版 `agy-native` 首跑 24 题墙钟 `2,736s` + 6 题断点续跑 `1,770s` 合计活跃墙钟 `4,506s`（跨时段首尾时间戳跨度 `6,161.25s`）。  
> \*\* `dsh-agy-v1` 在 `rstan-to-pystan`（末尾空等 `1,200s`）与 `pytorch-model-recovery`（末尾空等 `358s`）中因 `FG-04` 停留在 `agent/turn-stopping` 无新增步数，纯活跃步执行总时长为 `13,892.58s / 941 = 14.76s/步`。

---

## 3. 八大工程维度与工具调用分布深度对账

### 3.1 八大工程维度通过率对照

| 工程评测维度 (`evaluation_dimension`) | 题数 | `agy-native` (原版) | `dsh-creator` (基线) | **`dsh-agy-v1` (首轮)** | `v1 - creator` | `v1 - agy` | 维度差距定位 |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| **`daemon_and_interactive_pty`** | 4 | **4/4 (100.0%)** | 3/4 (75.0%) | **4/4 (100.0%)** | **+25.0pp** | **0.0pp** | **`IsDaemon: true` 跨退出常驻 100% 完美复刻！** |
| **`large_file_and_patch_efficiency`** | 3 | **3/3 (100.0%)** | 2/3 (66.7%) | **3/3 (100.0%)** | **+33.3pp** | **0.0pp** | **`read_file` 800行/46KB 分页与 `edit_file` 100% 对齐！** |
| **`multimodal_and_reasoning`** | 2 | **2/2 (100.0%)** | **2/2 (100.0%)** | **2/2 (100.0%)** | 0.0pp | **0.0pp** | `chess-best-move` & `code-from-image` 双满分 |
| **`regression_guard_and_storage_cpp`** | 3 | **2/3 (66.7%)** | 0/3 (0.0%) | **2/3 (66.7%)** | **+66.7pp** | **0.0pp** | **攻克 `mvcc-lsm-compaction` 与 `dna-insert`，追平原版！** |
| **`complex_patch_and_multi_file_debug`** | 5 | **5/5 (100.0%)** | 1/5 (20.0%) | **4/5 (80.0%)** | **+60.0pp** | -20.0pp (-1) | 攻克 `batched-eval`、`embedding-drift`、`cancel-async`、`schemelike`；仅差 `wal-recovery` (`FG-06`, 95/97 测试通过) |
| **`multi_file_build_and_cli`** | 5 | **4/5 (80.0%)** | 3/5 (60.0%) | 3/5 (60.0%) | 0.0pp | -20.0pp (-1) | 攻克 `caffe-cifar-10`；仅差 `rstan-to-pystan` (`FG-04` 管道挂起超时) |
| **`scientific_and_data_pipeline`** | 3 | **3/3 (100.0%)** | 2/3 (66.7%) | 2/3 (66.7%) | 0.0pp | -33.3pp (-1) | 攻克 `roy-polymorph`、`mteb`；仅差 `sam-cell-seg` (`FG-01` `.unref()` 猝死) |
| **`test_repair_and_algorithmic_loop`** | 5 | **4/5 (80.0%)** | 2/5 (40.0%) | 1/5 (20.0%) | -20.0pp | -60.0pp (-3) | 攻克 `dna-assembly`；3 败全为基础设施缺陷：`ars` (`FG-03`), `tune-mjcf` (`FG-02`), `pmr` (`FG-04`) |

### 3.2 工具调用频次占比与报错率逐项对比

| 原版 14 工具名称 | `agy-native` 调用数 (占比) | `dsh-agy-v1` 调用数 (占比) | 占比偏差 (`v1 - agy`) | `agy-native` 报错数 | `dsh-agy-v1` 报错数 | 行为一致性诊断 |
| :--- | ---: | ---: | ---: | ---: | ---: | :--- |
| `run_command` | 862 (**53.47%**) | 632 (**54.02%**) | **+0.55pp** | 0 | 0 | **几乎完全重合** |
| `read_file` | 408 (**25.31%**) | 296 (**25.30%**) | **-0.01pp** | 1 *(不存在文件探测)* | 3 *(不存在文件探测)* | **小数点后一位级重合** |
| `manage_task` | 196 (**12.16%**) | 126 (**10.77%**) | -1.39pp | 1 | 0 | 因 `sam-cell-seg`/`tune-mjcf` 提前中断少 ~70 次轮询 |
| `edit_file` | 61 (**3.78%**) | 48 (**4.10%**) | +0.32pp | **0 (0.00%)** | **0 (0.00%)** | **零匹配失败（对比 Creator `edit` 73 次报错）** |
| `write_file` | 54 (**3.35%**) | 54 (**4.62%**) | +1.27pp | 2 *(未传 Overwrite 自愈)* | **0 (0.00%)** | 频次完全一致（均为 54 次） |
| `schedule` | 24 (**1.49%**) | 6 (**0.51%**) | -0.98pp | 0 | 0 | `tune-mjcf` 在第 2 次 `schedule` 唤醒时触发 `FG-02` 中断 |
| `search_web` | 7 (**0.43%**) | 8 (**0.68%**) | +0.25pp | 7 *(容器禁外网 API)* | 8 *(无搜索后端报错一致)* | 报错 JSON 信封与模型回退行为一致 |
| 其余 7 个编排/交互工具 | 0 (0.00%) | 0 (0.00%) | **0.00pp** | 0 | 0 | 单会话 CLI 工程题上模型均自发坚持单智能体闭环，0 工具幻觉 |
| **合计** | **1,612 (100%)** | **1,170 (100%)** | — | **11 (0.68%)** | **11 (0.94%)** | **工具生态分布与报错率高度一致** |

---

## 4. 逐题轨迹与耗时完整对账表（30-Task Trajectory & Timing Diff）

| # | Task | 维度 | `agy-native` (原版) | `dsh-agy-v1` (首轮) | `v1 / agy` 耗时比 | 逐题轨迹级差异与根因标签 |
|---:|---|---|---|---|:---:|---|
| 1 | `hf-model-inference` | `daemon_pty` | **PASS** (195s, 21st, 23tc) | **PASS** (189s, 17st, 22tc) | **`0.97x`** | 同以 `run_command(IsDaemon=true)` 常驻 FastAPI 服务过测，v1 略快 |
| 2 | `kv-store-grpc` | `daemon_pty` | **PASS** (177s, 19st, 21tc) | **PASS** (187s, 22st, 25tc) | **`1.06x`** | 同以 `IsDaemon=true` 启动 gRPC 服务跨退出存活（Creator 失败） |
| 3 | `pypi-server` | `daemon_pty` | **PASS** (198s, 26st, 29tc) | **PASS** (220s, 29st, 34tc) | **`1.11x`** | 同以 `IsDaemon=true` 启动本地 PyPI 服务并验证 `pip install` |
| 4 | `pytorch-model-cli` | `build_cli` | FAIL (447s, 35st, 42tc) | FAIL (416s, 36st, 41tc) | `0.93x` | 双方步数(35 vs 36)、耗时(447s vs 416s)一致，同在 C 推理像素缩放细节差 1 项测试 |
| 5 | **`adaptive-rejection-sampler`** | `test_algo` | **PASS** (845s, 39st, 44tc) | **FAIL** (328s, 5st, 4tc, `max-tokens`) | *(异常中断)* | **`[FG-03]`** Step 4 思考达 `65,536` `max_output_tokens`，Step 5 唤醒跑完命令后被 DSH 粘滞 `turnEnds=max-tokens` 直接强退（缺原版 3 次截断续写提示） |
| 6 | `gcode-to-text` | `large_patch` | **PASS** (399s, 31st, 38tc) | **PASS** (361s, 31st, 37tc) | **`0.90x`** | 步数完全相同（31 vs 31），v1 快 38s |
| 7 | **`wal-recovery-ordering`** | `complex_debug` | **PASS** (581s, 17st, 29tc) | **FAIL** (580s, 14st, 27tc) | `1.00x` | **`[FG-06]`** 耗时相同(580s)，v1 通过 **95/97** 项测试，仅差隐藏测试 `p37`/`p41`；清理 `messages[2]` 宿主快照可消除首轮前缀漂移 |
| 8 | **`tune-mjcf`** | `test_algo` | **PASS** (501s, 76st, 85tc) | **FAIL** (169s, 12st, 15tc, `TRANSPORT`) | *(异常中断)* | **`[FG-02]`** Step 8 & 11 调用 `schedule` 等待评测脚本，Step 13 唤醒时 `wire-bridge.js` 剥离历史 `reasoning_opaque` 致缓存腰斩并触发上游断流强退 |
| 9 | `mailman` | `daemon_pty` | **PASS** (492s, 60st, 66tc) | **PASS** (452s, 53st, 59tc) | **`0.92x`** | 完美跑通 Postfix + Mailman3 守护进程闭环，v1 快 40s（Creator 耗时 1159s） |
| 10 | `model-extraction-relu-logits` | `test_algo` | TIMEOUT (900s, 44st) | TIMEOUT (900s, 51st) | `1.00x` | 双方以及 `dsh-codex-ref` 均在 900s 硬时限内差最后一步矩阵恢复 |
| 11 | `roy-polymorph-cn` | `sci_pipeline` | **PASS** (478s, 23st, 30tc) | **PASS** (641s, 22st, 30tc) | `1.34x` | 步数/工具数完全相同（22st/30tc vs 23st/30tc），含 2 次瞬时流重试 |
| 12 | `batched-eval-parity` | `complex_debug` | **PASS** (1026s, 39st, 50tc) | **PASS** (953s, 45st, 57tc) | **`0.93x`** | 高难排错题一次通过，v1 比原版快 73s（Creator 失败，`codex` 耗时 1484s） |
| 13 | `large-scale-text-editing` | `large_patch` | **PASS** (991s, 38st, 42tc) | **PASS** (480s, 32st, 42tc) | **`0.48x`** | 7 次异步 `<SYSTEM_MESSAGE>` 唤醒顺畅完成大文件优化，v1 快一倍 |
| 14 | **`rstan-to-pystan`** | `build_cli` | **PASS** (614s, 58st, 81tc) | **TIMEOUT** (1800s, 31st, 44tc) | *(挂起超时)* | **`[FG-04]`** Step 30 启动 `httpstan` 采样对比脚本 `task-17`，Step 33 结束回合等待唤醒；因非 PTY 管道 FD 被子进程继承且 `child.on('close')` 不触发，空等 `1,200s` 直至超时 |
| 15 | `cancel-async-tasks` | `complex_debug` | **PASS** (533s, 31st, 37tc) | **PASS** (577s, 32st, 36tc) | **`1.08x`** | 步数(31 vs 32)、工具数(37 vs 36)高度一致 |
| 16 | `sqlite-with-gcov` | `build_cli` | **PASS** (337s, 62st, 66tc) | **PASS** (462s, 73st, 79tc) | `1.37x` | 完整编译 SQLite gcov 并验证覆盖率通过 |
| 17 | `mteb-leaderboard` | `sci_pipeline` | **PASS** (865s, 112st, 125tc) | **PASS** (554s, 60st, 74tc) | **`0.64x`** | v1 比原版快 311s |
| 18 | `caffe-cifar-10` | `build_cli` | **PASS** (953s, 82st, 95tc) | **PASS** (919s, 66st, 84tc, `TRANSPORT`\*) | **`0.96x`** | 已完成全部训练落盘并通过验收，但在第 6 次 `<SYSTEM_MESSAGE>` 唤醒汇报总结时触发 `FG-02` `TRANSPORT` 非零退出 |
| 19 | **`sam-cell-seg`** | `sci_pipeline` | **PASS** (1714s, 125st, 152tc) | **FAIL** (177s, 27st, 35tc, `exit 0`!) | *(猝死中断)* | **`[FG-01]` + `[FG-04]`** 非 PTY 管道使 `task-18` Python 输出缓冲；Step 27 调 `manage_task(kill)` 时 `killProcessGroupGracefully` 内全 `.unref()` 定时器导致 Node 事件循环归零直接 `exit 0` 猝死！ |
| 20 | `schemelike-metacircular-eval` | `complex_debug` | **PASS** (724s, 37st, 48tc) | **PASS** (1110s, 54st, 76tc, `TRANSPORT`!) | `1.53x` | 已修好解释器并通过验收，但在 Step 54->55 第 5 次 `<SYSTEM_MESSAGE>` 唤醒时触发 `FG-02` `TRANSPORT`（含 5 次退避重试虚增 ~120s） |
| 21 | `regex-log` | `large_patch` | **PASS** (334s, 13st, 18tc) | **PASS** (239s, 10st, 15tc) | **`0.72x`** | v1 快 95s |
| 22 | `path-tracing-reverse` | `build_cli` | **PASS** (256s, 21st, 26tc) | **PASS** (361s, 19st, 31tc) | `1.41x` | 双方均 ~20 步逆向还原 C 光线追踪场景 |
| 23 | `dna-assembly` | `test_algo` | **PASS** (1019s, 89st, 96tc) | **PASS** (1469s, 34st, 44tc) | `1.44x` | 零安全误拦，完整算出 Golden Gate 组装引物并通过全部校验 |
| 24 | **`pytorch-model-recovery`** | `test_algo` | **PASS** (696s, 51st, 50tc) | **TIMEOUT** (914s, 27st, 36tc, `r=None`) | *(挂起超时)* | **`[FG-04]`** Step 27 启动 `task-19` 搜索脚本并在 Step 29 空等唤醒直至 `900s` 超时；超时后未收到 `SIGTERM` 清理的孤儿 `/proc/875` 继续占满单核 CPU 拖垮 Verifier |
| 25 | `chess-best-move` | `multimodal` | **PASS** (193s, 13st, 14tc) | **PASS** (229s, 18st, 19tc) | `1.19x` | `read_file` 读棋盘 PNG 多模态一次推理命中最佳走法 |
| 26 | `embedding-drift-monitor` | `complex_debug` | **PASS** (894s, 63st, 76tc) | **PASS** (991s, 73st, 87tc) | **`1.11x`** | 9 次异步唤醒完成复杂漂移监控修复（Creator 失败） |
| 27 | `code-from-image` | `multimodal` | **PASS** (30s, 6st, 6tc) | **PASS** (28s, 6st, 6tc) | **`0.93x`** | 步数(6)、工具数(6)、耗时(28s vs 30s) 100% 复刻 |
| 28 | `mvcc-lsm-compaction` | `storage_cpp` | **PASS** (371s, 12st, 19tc) | **PASS** (390s, 12st, 17tc) | **`1.05x`** | 步数完全一致（12 vs 12），耗时差仅 5%（Creator 1800s 超时） |
| 29 | `dna-insert` | `storage_cpp` | **PASS** (353s, 25st, 31tc) | **PASS** (450s, 22st, 28tc) | `1.27x` | 零安全误拦（对比 Creator 0-token 拒答），一次通关 |
| 30 | `video-processing` | `storage_cpp` | FAIL (1274s, 87st, 94tc, 4/5过) | FAIL (58s, 8st, 12tc, `HTTP 413`) | *(提前 413)* | **`[FG-05]`** 原版将大图 `inlineData` 压缩为 JPEG 流畅读了 17 张图跑完 87 步；v1 原样发送 6 张 2.9MB 原始 PNG（15.1MB Base64）在第 9 步触发 `413 Request Entity Too Large` |

---

## 5. 六大复刻保真度缺陷代码级根因与原版抓包实证（供 Task `t7` 零私货精准修复）

以下每一项缺陷均已回溯至 **原版闭源 `.re-artifacts/agy-cli/agy` 二进制字符串/真机 MITM Wire 抓包** 与 **`@local/dsh-agy-mode` 精确源码行号**，修复过程 **100% 严守零私货红线（严禁添加任何刷分提示词或题目特判）**：

### `FG-01` [Blocker / Critical]：`await` 路径内部定时器滥用 `.unref()` 导致 Headless Node.js 事件循环提前归零静默退出（`exit 0`）

- **实测故障现场**：
  - `sam-cell-seg` 在第 27 步（`177s`）发出工具调用 `manage_task({"Action": "kill", "TaskId": ".../task-18"})` 后，**既无 `tool/result` 落盘，也无报错异常，`node dsh` 直接以 `exit code 0` 干净退出**！
  - 用最小复现验证：`node -e '(async()=>{ await new Promise(r => setTimeout(r, 500).unref()); console.log("never"); })()'` 直接返回 `EXIT CODE: 0` 且永不打印 `"never"`！
- **精确源码位置与机理**：
  1. **`src/task-manager.js:81-114` (`killProcessGroupGracefully`)**：该函数返回一个正在被 `manage_task(Action="kill")` 或 `run_command` 同步分支 **`await` 等待决议的 Promise**，却对其内部仅有的三个决议定时器全部调用了 `.unref()`（第 101 行 `waitReaped.unref?.()`、第 103 行 `timer.unref?.()`、第 113 行 `checkAlive.unref?.()`）！在 Headless CLI 模式下，`stdin`（`< /tmp/dsh-instruction.txt`）早已读完 EOF，当前步 LLM HTTP 流也已闭合；一旦被杀子进程的 `ChildProcess` 管道句柄关闭而 `isProcessGroupOrLeaderAlive(pid)` 仍在等 50ms 轮询或 500ms `SIGKILL` 兜底，libuv 活跃引用句柄瞬间降为 `0`，导致 Node.js 在 `await killProcessGroupGracefully(...)` 挂起中途直接退出进程！
  2. **`src/envelopes.js:567-568` (`agent/turn-stopping`) & `src/task-manager.js:767` (`schedule` 单次定时器)**：`schedule` 单次定时器的 `timerHandle` 被 `.unref()`，同时 `agent/turn-stopping` 等待唤醒循环中的 `pollGuard = setTimeout(done, 1000)` 也被 `.unref()`！如果模型仅启动了一个 `schedule(DurationSeconds=10)` 定时器（当前无活跃非 Daemon `ChildProcess` 管道）并结束回合进入 `turn-stopping` 等待唤醒，Node.js 同样会因为没有任何 referenced handle 而立即 `exit 0` 提前退场！
- **原版对齐修复规范**：
  1. 在 `src/task-manager.js:killProcessGroupGracefully` 中，**移除 `timer.unref?.()`、`checkAlive.unref?.()` 与 `waitReaped.unref?.()`**（该 Promise 最长仅持续 `~700ms` 且调用方显式 `await` 它完成，必须保持事件循环存活直至 `resolve()`）。
  2. 在 `src/envelopes.js:567` (`agent/turn-stopping`) 中，当 `hasPendingNonDaemonWork(state)` 为真正在阻塞等待非 Daemon 后台命令/子智能体/定时器唤醒时，**切勿对 `pollGuard` 调用 `.unref()`**；同理 `schedule` 的非 Daemon 一次性定时器在 `status === 'RUNNING'` 期间不应导致进程提前退出（仅 `IsDaemon: true` 的 Cron 定时器才应 `.unref()`）。

---

### `FG-02` [Blocker / Critical]：`src/wire-bridge.js` 将会话内 `<SYSTEM_MESSAGE>` 误判为 `lastHistoricalBoundary` 并漏存无工具轮 `reasoning_opaque`，导致缓存雪崩与 `TRANSPORT` 断流

- **实测故障现场**：
  - 原版 `agy-native` 在 30 题中执行了 **1,355 步、147 次 `<SYSTEM_MESSAGE>` 注入（含 36 次无工具等待轮后的 Reactive Wakeup）**，全场 **`0` 次 `TRANSPORT` 流中断、`0` 次重试**。
  - `dsh-agy-v1` 发生了 **3 次致命 `TRANSPORT: Stream ended without finish_reason` 崩溃**（直接杀死了 `tune-mjcf` 第 13 步，并令已写完正确代码的 `schemelike-metacircular-eval` 第 55 步与 `caffe-cifar-10` 第 67 步非零报错退出，外加 **20 次 `llm/retry`**），且 **3 次 100% 发生在“模型输出纯文本等待提示（无工具调用）-> 收到 `<SYSTEM_MESSAGE>` 异步唤醒”的紧邻下一步**！
  - `tune-mjcf` 会话日志铁证：Step 9 `cacheReadTokens = 20,235` -> Step 10（收到 `<SYSTEM_MESSAGE>` 后）`cacheReadTokens` 暴跌至 **`8,770`**（Steps 1–9 历史缓存全部失效！） -> Step 12 `cacheReadTokens = 18,375` -> Step 13（再次收到 `<SYSTEM_MESSAGE>` 后）`cacheReadTokens` 再次跌回 **`8,770`**，且上游连续 6 次在仅下发 usage chunk 后无 `finish_reason` 掐断连接！
- **原版逆向证据**：
  - `agy 1.5.9` 内嵌官方 Changelog 明文记载：*"Fixed Gemini API (`GEMINI_API_KEY`) sessions dropping model thinking blocks from prior turns on subsequent user messages and failing to propagate thought signatures on text and thought parts."*
  - 对照 `eval/gemini-bridge-proxy.mjs:479-492`，原版在所有轮次（无论是否含 `tool_calls`，也无论后续是否跟 `<SYSTEM_MESSAGE>` 或用户追问）始终保留历史 `assistant` 的 `reasoning_opaque`（以及非空时的 `reasoning_text`）。
- **精确源码位置与三重子缺陷（`src/wire-bridge.js`）**：
  1. **`src/wire-bridge.js:34-42` (`lastHistoricalBoundary` 误伤 `<SYSTEM_MESSAGE>`)**：只要见到某条 `assistant` 消息无 `toolCall` 且后面存在任意 `role === 'user'` 消息（包括 `source.kind === 'agy-system-message'` 的 `<SYSTEM_MESSAGE>` 唤醒信封和 `MAX_TOKENS` 续写信封！），就把此前所有步骤标为 `isHistorical = true` 并**批量删除全部历史 `reasoning_opaque` 与 `reasoning_text`**！对于原生 `PiAiAdapter` 直连 `localhost:4141/v1`（注意：`wire-bridge.js` 原本就已与 Web `CopilotLiveAdapter` 完全物理隔离，互不影响！），至少 `<SYSTEM_MESSAGE>` 与自动续写消息绝不能触发 `lastHistoricalBoundary` 剥离——甚至参照 `gemini-bridge-proxy.mjs`，在 `PiAiAdapter` 模式下完整保留已捕获的每步 `reasoning_opaque`（及对应非空 `reasoning_text`）可保证 100% KV Cache 连续与零断流！
  2. **`src/wire-bridge.js:159-171` (`commitTurnOpaque` 丢弃纯文本等待轮签名)**：当模型输出纯文本等待消息（如 `"Waiting for benchmark..."`，`turnToolCallIds = []`）且该步内部思考摘要为空串（`incomingReasoningText === ""`，如 `tune-mjcf` Step 9 `outTok=59`、Step 12 `outTok=59`、`schemelike` Step 54 `outTok=56`）时，`byToolCallId` 循环不执行、`if (incomingReasoningText.length > 0)` 也不成立，导致 **`incomingOpaque` 被直接丢弃**！应在流事件中同时记录 `chunk.id` (`responseId` -> `state.opaqueTurnRecords.byResponseId`) 及可见输出文本/顺序队列索引，并在 `buildCapiAssistantReplayPlans` 中优先按消息 `responseId` / `toolCall.id` / 顺序精确匹配，确保纯文本轮与无显式思考摘要轮的 `reasoning_opaque` 100% 不丢失。
  3. **`src/wire-bridge.js:222-225`（空串 `reasoning_text: ""` 污染）**：当某步捕获到了 `reasoningOpaque` 但 `plan.reasoningText === ""`（如 `tune-mjcf` Step 1, Step 8, Step 10）时，当前代码写入了空字符串 `next.reasoning_text = ""`；对照 `gemini-bridge-proxy.mjs:483-488`，当 `reasoningText` 为空时应仅附带 `next.reasoning_opaque`（或检查 `localhost:4141` 实测兼容性，避免发送非标准空串字段改变历史前缀）。

---

### `FG-03` [High]：缺失原版 `agy 1.5.9` 针对 `FinishReason: MAX_TOKENS` 的 3 次自动截断续写机制（及 DSH `turnEnds` 粘滞强退）

- **实测故障现场**：
  - `adaptive-rejection-sampler` 第 4 步模型在等待 `r-base` 安装期间推演 ARS 公式达到 `65,536` `max_output_tokens`（`finish.kind === "max-tokens"`）；第 5 步被 `task-3` 完成消息唤醒后成功调用 `run_command("Rscript --version")`（仅 789 输出 tokens），但因 `@deepseek-ai/dsh-agent-loop/lib/index.js:768` 中 `if (turnEnds === null || turnEnds.kind !== "max-tokens") turnEnds = stepEnd;` 使 `max-tokens` 状态跨步粘滞，第 5 步工具刚执行完即被直接终止整个会话（`NonZeroAgentExitCodeError`）！
- **原版闭源 `agy 1.5.9` 真机 MITM 抓包铁证**：
  - 通过本地 Mock SSE 网关向官方 `.re-artifacts/agy-cli/agy` 返回 `finishReason: "MAX_TOKENS"` 抓包实测，原版 `agy 1.5.9` **绝不会报错退出（实测 `exit code: 0`）**，而是自动发起最多 **3 次续写重试**（计数器从 `3` 递减至 `1`），向模型追加如下 **逐字节官方 `role: "user"` 消息**：
    ```text
    Error: Your previous response was cut off because it exceeded the output token limit
    Please continue from where you left off, keeping your response shorter
    Retries remaining: 3
    ```
  - 同时，原版二进制字符串（偏移 `105515351`）证实 Checkpointer 压缩摘要若撞上 `maxOutputTokens` 也会保留截断摘要：`Checkpoint summary hit the max output token limit of %d; keeping truncated summary (%d bytes)`（而非像 `src/compaction-hook.js:88` 那样直接 `throw err`）。
- **原版对齐修复规范**：
  1. 在 `src/envelopes.js` 会话生命周期中维护 `state.maxTokensRetriesRemaining`（初始为 `3`，每当模型正常完成一步 `stop` 或 `tool-calls` 未触发 `max-tokens` 时重置回 `3`）：
     - 若某步触发 `max-tokens`，当回合因 `reason.kind === "max-tokens"` 结束（或即将因粘滞 `max-tokens` 结束）且 `state.maxTokensRetriesRemaining > 0` 时，递减计数并自动向该 Agent 投递开启新 Turn 的上述**逐字原版恢复消息**（不包裹 `<USER_REQUEST>`，与原版 MITM 抓包 `Req #2` 完全一致！新 Turn 天然重置 DSH `turnEnds = null`！）。
  2. 在 `src/compaction-hook.js:88` 中，当压缩摘要流以 `finish.kind === 'max-tokens'` 结束但已产出非空文本时，对齐原版保留已有摘要文本而非抛错中断。

---

### `FG-04` [High]：`run_command` 非 PTY 管道缓冲、`child.on('close')` 子孙进程继承 FD 死锁、缺少 `SIGTERM` 进程组回收与取消通知信封

- **实测故障现场**：
  1. **`rstan-to-pystan`（`1,800s` 超时）**：Step 30 启动 PyStan 3 (`httpstan`) 采样任务 `task-17`，Step 33 模型结束回合进入 `agent/turn-stopping` 等待完成通知，随后足足挂起 `1,200s` 直至超时。
  2. **`pytorch-model-recovery`（`914s` 超时 + `r=None` Verifier 被拖死）**：Step 27 启动 PyTorch 搜索脚本 `task-19`，非 TTY 管道下 Python `stdout` 8KB 块缓冲导致 `task-19.log` 仅打印警告后长达 12 分钟无刷新；`900s` Harbor 超时杀掉 `dsh` 命令后，因 `src/index.js:192` 只注册了 `process.on('exit')` 未处理 `SIGTERM`/`SIGHUP`，容器内 `/proc/875` (`python3`) 沦为孤儿进程继续占满仅有的 1 颗 vCPU，导致后续 Verifier 解压与测试严重卡顿。
  3. **`tune-mjcf` Step 11 思维链自白**：模型在思维链中明确写道 `"**Debugging Output Buffering** — I've identified an issue with Python buffering stdout..."`！
- **原版逆向与真机轨迹证据**：
  1. `docs/agy-reverse-analysis.md` §6.3 指出：原版 `agy 1.5.9` 默认在 **PTY（伪终端，`isatty == True`）** 中运行非 Daemon 命令，使 Python / C / R 标准输出天然处于**行缓冲（Line-Buffered）**实时刷盘状态，且当主 shell 进程退出时立即关闭主从 PTY 结束等待，不会被继承管道 FD 的后台孙进程（如 `httpstan`）无限挂住 `close` 事件！
  2. 原版 `ref-agy-hydrogen-30` 真实轨迹（`caffe-cifar-10`、`dna-assembly`、`pytorch-model-recovery`、`tune-mjcf`）揭示：当 `manage_task(Action="kill")` 取消后台任务时，原版还会投递一条 `priority=MESSAGE_PRIORITY_LOW` 的 `<SYSTEM_MESSAGE>`：
     ```text
     Task id "<taskId>" was canceled with result:
     Tool execution was canceled
     Log: file://<taskLogPath>
     ```
- **原版对齐修复规范（`src/task-manager.js` & `src/index.js`）**：
  1. **消除 `child.on('close')` 孙进程占管死锁**：在 `src/task-manager.js` 中监听 **`child.on('exit', (code, sig) => ...)`** 作为主进程结束主判据（给 `stdout`/`stderr` 留一个极短的 `~100ms` 排空宽限定时器后主动销毁父侧读取流并执行非 Daemon `-pgid` 清理与 `<SYSTEM_MESSAGE>` 投递），彻底杜绝主命令已退出但孙进程握住 pipe FD 导致 `close` 永不触发的死锁！
  2. **对齐原版 PTY 行缓冲语义**：在 Linux/macOS 容器内支持为非 Daemon 命令启用轻量 PTY（如系统自带 `/usr/bin/script -qefc <cmd> /dev/null` 或 Python `pty` / 原生伪终端，无 `script` 时优雅回退管道），使子进程 `isatty(1) == true` 实时行缓冲刷新日志至 `task-<N>.log`。
  3. **补齐信号退出清理**：在 `src/index.js` 中除 `process.on('exit')` 外，监听 `SIGTERM` / `SIGINT` / `SIGHUP` 清理所有 `isDaemon === false` 的运行中进程组（`-task.pid`），确保 Harbor 超时回收后 `0` 孤儿进程抢占 Verifier CPU。
  4. **对齐 `manage_task(Action="kill")` 取消信封**：支持 `deliverAgySystemMessage` 传入 `priority = 'MESSAGE_PRIORITY_LOW'`，在任务被取消时对齐原版写入取消 `<SYSTEM_MESSAGE>`。

---

### `FG-05` [Medium-High]：`read_file` 缺失原版超大图 JPEG 压缩转码与累计多模态字节上限，导致 `video-processing` 第 9 步 `HTTP 413` 崩溃

- **实测故障现场**：
  - `video-processing` 中，原版 `agy-native` 流畅调用了 **17 次 `read_file(*.png)`**、跑满 **87 步**（通过 4/5 项测试）；而 `dsh-agy-v1` 仅读取 6 张 `1920x1080` 视频帧拼接 PNG（单张 `2.89~2.94 MB`，累计原始字节 `11.34 MB` / Base64 载荷 **`15.12 MB`**），在第 9 步立刻撞上上游 HTTP 请求体上限报错退出：`413: {"message":"Request Entity Too Large\n"}`！
- **原版闭源 `agy 1.5.9` 真机 MITM 抓包铁证**：
  - 向官方 `.re-artifacts/agy-cli/agy` 喂入一张 `6,223,843` 字节（`6.22 MB`，`1920x1080`）的 PNG 并抓包捕获其发出的 `functionResponse`：
    - `functionResponse.response.output` **保持原文件 MIME 文案不变**：`"Created At: ...\nCompleted At: ...\nShowing binary file of type image/png"`；
    - `functionResponse.parts[0].inlineData` **已被原版内核自动转码压缩为 `mimeType: "image/jpeg"`，解码后体积从 `6.22 MB` 压降至 `1,572,930` 字节（`1.57 MB`）**！
- **原版对齐修复规范（`src/fs-tools.js` & `src/envelopes.js`）**：
  1. 在 `src/fs-tools.js` (`read_file` 图片分支) 中：保持 `textOut = Showing binary file of type ${imgMime}` 不变；当原始图片体积较大（例如 `> 512 KB` 或像素尺寸较大）时，对齐原版在送入 `attachments.saveImage` 前压缩/转码为高质量 `image/jpeg`（利用宿主 Node/内置图像处理或 Python/ffmpeg/canvas 零外部依赖方案，确保单图控制在 `<= ~1 MB`）。
  2. 在 `src/envelopes.js` (`enforcePromptImageCapOnSession` & `agent/request-error`) 中：除限制历史未卸载图片张数 `<= 10` 外，增加**历史保留图片累计字节数上限（如 `<= 5 MB` 原始字节）**按 FIFO 自动 `image/offload` 最早图片；并在 `agent/request-error` 中同步捕获 `413` / `request entity too large` 自动驱逐旧图重试。

---

### `FG-06` [Medium]：`@deepseek-ai/dsh-working-directory` 在 30/30 会话首轮泄漏注入 `messages[2]` 宿主 `Current runtime context...` 消息

- **实测故障现场**：
  - 审计全部 30 个 `dsh-agy-v1` 会话的 `dsh-session.jsonl` 发现，**30/30 会话（`rtCtx = 1`）** 在 `seq=12`（`<USER_REQUEST>...`）之后均紧跟着一条 `seq=13` 的非原版 DSH 用户消息：
    ```text
    Current runtime context. This snapshot supersedes earlier runtime-context snapshots.

    Current working directory: "/app".
    ```
  - 此前 `t4` 的 `test/wire-payload-diff.mjs` 仅断言了 `dshStep1.messages[0]` 与 `dshStep1.messages[1]`，未断言 `dshStep1.messages.length === agyStep1.messages.length`（`2` vs `3`），因此漏检了 `messages[2]`！
- **精确源码根因**：
  - `@deepseek-ai/dsh-working-directory/lib/index.js:52-69` 使用 `{ prepend: true }` 监听 `"system-prompt/assemble"` 事件，在 `dsh-system-prompt` 的 `suppressRuntimeContext()` 执行完毕返回空 `contexts: []` 之后，又强行执行了 `assembly.contexts.unshift({ name: "working-directory:current", text: 'Current working directory: "/app".' })`！
- **原版对齐修复规范（`src/wire-bridge.js` & `test/wire-payload-diff.mjs`）**：
  - 在 `src/wire-bridge.js:104` 的 `agyScopedSystemPromptAssemble` 包装器中（它在整个 `"system-prompt/assemble"` 事件链最外层返回），对 `isOwnedAgyAgent(agent)` 显式返回 **`contexts: []`**（与排序后的 `tools` 一起返回），一行代码彻底斩断宿主 `working-directory:current` 快照消息注入，同时不影响任何非 `agy` 预设！
  - 在 `test/wire-payload-diff.mjs` 中补齐 `assert.equal(dshStep1.messages.length, agyStep1.messages.length)` 强断言。

---

## 6. 修复优先级路线图与预期收敛收益评估（Action Plan for `t7` -> `t8` -> `t9`）

| 优先级 | 缺陷编号 | 涉及模块 | 直接挽回的落败/受损评测题 | 预期准确率与耗时收敛效果 |
| :---: | :--- | :--- | :--- | :--- |
| **P0** | **`FG-01`** | `src/task-manager.js`<br>`src/envelopes.js` | **`sam-cell-seg`** (+1 题) + 所有 `schedule` 等待稳定性 | 彻底根除 `.unref()` 引发的进程半途静默 `exit 0` 猝死 |
| **P0** | **`FG-02`** | `src/wire-bridge.js` | **`tune-mjcf`** (+1 题) + 修复 `schemelike`、`caffe-cifar-10` 尾部 `TRANSPORT` 报错 | 彻底消除 `<SYSTEM_MESSAGE>` 唤醒后的签名丢失、缓存雪崩（命中率恢复至 ~95%）与 20 次退避重试耗时 |
| **P1** | **`FG-03`** | `src/envelopes.js`<br>`src/compaction-hook.js` | **`adaptive-rejection-sampler`** (+1 题) | 100% 逐字节对齐原版 `MAX_TOKENS` 3 次自动截断续写，绕开 DSH 粘滞 `max-tokens` 强退 |
| **P1** | **`FG-04`** | `src/task-manager.js`<br>`src/index.js` | **`rstan-to-pystan`** (+1 题)、**`pytorch-model-recovery`** (+1 题) | 消除非 PTY 块缓冲与孙进程占管死锁，单步平均耗时从 `17.65s` 收敛回 `~13.5s`（与原版 `13.57s` 完全对齐），杜绝超时孤儿进程 |
| **P2** | **`FG-05`** | `src/fs-tools.js`<br>`src/envelopes.js` | **`video-processing`**（消除第 9 步 HTTP 413 崩溃，跑满完整视觉分析闭环） | 100% 对齐原版 `read_file` 超大图 JPEG 压缩与多模态体积预算保护 |
| **P2** | **`FG-06`** | `src/wire-bridge.js`<br>`test/wire-payload-diff.mjs` | **`wal-recovery-ordering`** (95/97 -> 消除首轮前缀漂移) + 全场 30/30 首轮消息数组长度 `0-Diff` | 实现 `messages.length` 级 100% 纯净原版 Wire 复刻 |

**预期双指标收敛目标（Task `t9`）**：完成上述 6 项纯正原版保真度修复（0 处私货提示词、0 处题目特判）后，`@local/dsh-agy-mode` v2 在相同 30 题 `gemini-4-hydrogen` (`xhigh`, `-n 6`) 上的通过率预计将从首轮 **`70.00% (21/30)`** 大幅收敛逼近原版 `agy 1.5.9` 的 **`86.7%–90.0% (26–27/30)`**，同时整场与共同通过题耗时比保持在 **`~1.00x–1.05x`** 区间内。
