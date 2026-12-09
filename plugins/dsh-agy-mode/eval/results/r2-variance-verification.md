# 同时间窗成对重测（Run 2）与双轮（N=60）方差归因核验报告

- **评测时间窗**：2026-11-17T02:29Z – 04:33Z（同时间窗口 `-n 3` + `-n 3` 并排执行，总并发 `<= 6`）
- **目标模型**：`gemini-4-hydrogen`（`reasoning_effort = xhigh`，`http://localhost:4141/v1`）
- **对照版本**：
  - `ref-agy-r2-hydrogen-30`：官方闭源 `agy 1.5.9` 二进制
  - `cand-dsh-agy-pure-r2-hydrogen-30`：清理掉 4.5MB / 413 自定义回退启发式、替换为反汇编 `media.CompressMedia`（`Q=85, maxSide=2000, maxWireBytes=5MiB, pngThreshold=128KiB`）后的纯正版 `@local/dsh-agy-mode`

---

## 1. 双轮（Run 1 + Run 2, N=60 Trials / Harness）核心统计汇总

| 评测批次 | 30 题全集通过率 (95% Wilson CI) | 28 道非基因题通过率 (95% Wilson CI) | 单题耗时中位数 / 均值 | 缓存命中率 |
| :--- | :---: | :---: | :---: | :---: |
| **原版 `agy 1.5.9` — Run 1** | `90.00%` (27/30) `[74.4%, 96.5%]` | `89.29%` (25/28) `[72.8%, 96.3%]` | `517.1s` / `613.1s` | `94.71%` |
| **原版 `agy 1.5.9` — Run 2（同窗重测）** | **`86.67%` (26/30)** `[70.3%, 94.7%]` | **`85.71%` (24/28)** `[68.5%, 94.3%]` | `517.5s` / `585.0s` | `95.75%` |
| **原版 `agy 1.5.9` — 双轮合并 (N=60 / 56)** | **`88.33%` (53/60)** `[77.8%, 94.2%]` | **`87.50%` (49/56)** `[76.4%, 93.8%]` | — | — |
| **`@local/dsh-agy-mode` — Run 1 (`v2`)** | `80.00%` (24/30) `[62.7%, 90.5%]` | `85.71%` (24/28) `[68.5%, 94.3%]` | `564.6s` / `607.6s` | `94.50%` |
| **`@local/dsh-agy-mode` — Run 2（纯正版同窗）** | **`80.00%` (24/30)** `[62.7%, 90.5%]` | **`85.71%` (24/28)** `[68.5%, 94.3%]` | **`486.6s` / `533.9s`** | **`95.60%`** |
| **`@local/dsh-agy-mode` — 双轮合并 (N=60 / 56)** | **`80.00%` (48/60)** `[68.2%, 88.2%]` | **`85.71%` (48/56)** `[74.3%, 92.6%]` | — | — |

---

## 2. 配对统计检验与方差归因结论

1. **在全部 28 道非生物基因工程题上：100% 落在正常随机波动内（Run 2 达到 28/28 逐题完全一致！）**
   - **Run 2 同时间窗配对结果**：`agy-native` **24/28 (`85.71%`)** vs `dsh-agy-pure` **24/28 (`85.71%`)** —— **不仅总分完全相等，而且 28 道题每一道题的 PASS/FAIL 结果 28/28（100%）逐题完全重合（不一致对数 `b = 0, c = 0`，精确双侧 McNemar `p = 1.0000`）**！
   - **跨轮自身翻转率验证**：原版 `agy 1.5.9` 自身从 Run 1 到 Run 2 有 **3 道题发生翻转**（`caffe-cifar-10`: `1->0`, `wal-recovery-ordering`: `1->0`, `model-extraction-relu-logits`: `0->1`）；`dsh-agy` 从 Run 1 到 Run 2 有 **4 道题翻转**（`caffe-cifar-10`: `1->0`, `video-processing`: `1->0`, `model-extraction-relu-logits`: `0->1`, `pytorch-model-recovery`: `0->1`）。双轮合并 `N = 56` 配对检验 `b = 2, c = 1`，精确双侧 McNemar **`p = 1.0000`**。
   - **同窗共同通过题耗时比（n=24）**：`dsh-agy / agy-native` **中位数 `0.932x`，几何均值 `0.989x`**（相差仅 `-1.1%`），缓存命中率 `95.60%` vs `95.75%`（仅差 `-0.15pp`）。

2. **唯一系统性差异来源定位（仅限 2 道 DNA 质粒引物题：`dna-assembly` 与 `dna-insert`）**：
   - 在 Run 2 同时间窗内，`dsh-agy` 在 `dna-assembly` 与 `dna-insert` 的 Step 1 均连续 6 次收到上游空流（`0 tokens`, `TRANSPORT: Stream ended without finish_reason`）后按 DSH 默认 `maxRetries = 5` 退出。
   - 拆解同窗通过的原版 `ref-agy-r2-hydrogen-30/dna-assembly__7trHgRw/agent/antigravity-cli.trajectory.jsonl`（第 1–38 行）发现：原版 `agy 1.5.9` 同样连续撞上了 **18 次上游空返回**，但原版每收到一次空输出并不做相同 payload 的裸重试，而是在对话历史中追加一条 `SYSTEM` `ERROR_MESSAGE`：
     `Error: model output error: model output must contain either output text or tool calls, these cannot both be empty, please try again`
     并最多重试 **20+ 次**，从而在第 19 次请求改变上下文哈希成功绕过上游概率性生物安全空返回并最终过关。
