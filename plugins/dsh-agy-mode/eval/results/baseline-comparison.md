# FrontierHarness 30-Task Controlled Evaluation Summary (`gemini-4-hydrogen`)

## 1. Unified Experimental Protocol

- **Dataset**: `frontier-harness-eval/frontier-harness-eval@v1.1.0` (30 high-discrimination Linux tasks, pinned SHA-256 definitions in `eval/selected-30-tasks.json`)
- **Model & Endpoint**: `gemini-4-hydrogen` (`reasoning_effort=xhigh`, `context_window=1,048,576`, `max_output_tokens=65,536`, API Key `sk-1234`) via `http://localhost:4141/v1` (`/v1/chat/completions` SSE)
  - **Reference (`agy-native`)**: Official closed-source Google Antigravity CLI (`agy 1.5.9`), connected via lossless bidirectional Gemini v1beta <-> OpenAI streaming bridge (`eval/gemini-bridge-proxy.mjs` on `http://host.docker.internal:4142`) -> `eval/results/ref-agy-hydrogen-30`
  - **Baseline (`dsh-creator`)**: DeepSeek Harness (`0.2.2-rc.1`) Creator (`preset-cordis`) mode (`eval/dsh-creator-headless.patch.yml` + `eval/local-proxy.patch.yml`) -> `eval/results/base-dsh-creator-hydrogen-30`
  - **Cross-Harness Reference (`dsh-codex-ref`)**: `@local/dsh-codex-mode` (`Direct` mode, `gemini-4-hydrogen`, `xhigh`) from `../dsh-codex-mode/eval/results/cand-gemini-hydrogen-xhigh-direct-30`
- **Concurrency & Timeout Cap**: Strictly `n_concurrent = 6` (`<= 6` enforced globally, sequential single-job execution), container-native execution (`max_agent_timeout_sec = min(task.toml, 1800s)`)

## 2. Aggregate Scorecard

| Metric | `agy-native` (Reference) | `dsh-creator` (Baseline) | `dsh-codex-ref` (Cross-Ref) |
|---|---:|---:|---:|
| **Pass Rate** | **90.00%** (27/30) | **50.00%** (15/30) | **63.33%** (19/30) |
| Timeout Failure Rate | **3.33%** (1/30) | 6.67% (2/30)\* | 3.33% (1/30) |
| Non-Zero Token Trials | **30/30** | 29/30\*\* | 29/30\*\* |
| Job Wall-Clock Time (s) | 4,506.0s *(2,736s + 1,770s resume)* | 5,099.27s | 3,752.12s |
| Median Agent Time (s) | **517.1s** | 815.1s | 618.2s |
| Mean Agent Time (s) | 613.1s | 745.2s | 596.0s |
| P90 Agent Time (s) | **1,019.98s** | 1,375.41s | 1,116.31s |
| Sum Agent Time (s) | 18,392.41s | 22,355.02s | 17,880.87s |
| Mean Latency / Step (s) | 13.57s | 14.32s | 10.82s |
| Co-Passed Latency Ratio vs `agy-native` | n=27, med `1.000x`, geomean `1.000x` (501.49s vs 501.49s) | n=15, med `1.110x`, geomean `1.114x` (873.15s vs 478.13s) | n=19, med `1.345x`, geomean `1.192x` (659.33s vs 491.57s) |
| Total Input Tokens | **130,511,467** | 171,463,076 | 134,007,831 |
| Total Cached Tokens | 123,609,757 | 163,189,459 | 128,808,970 |
| Total Output Tokens | 2,022,262 | 1,943,123 | 1,725,882 |
| Cache Hit Rate | 94.71% | 95.17% | 96.12% |
| Total Agent Steps | **1,355** | 1,561 | 1,653 |
| Total Tool Calls | **1,612** | 2,228 | 1,639 |

> \* In `dsh-creator`, 4 trials hit `AgentTimeoutError` in total, of which 2 (`adaptive-rejection-sampler`, `large-scale-text-editing`) had already written passing artifacts (`reward=1.0`) and 2 (`pytorch-model-cli`, `mvcc-lsm-compaction`) failed (`6.67%` timeout failures).  
> \*\* Verified deterministic upstream Gemini safety gate empty response (`HTTP 200 {"choices":[],"usage":{"total_tokens":0}}`) on plasmid primer prompts when non-Antigravity system prompts are used (`dna-insert` Step 1 on `dsh-creator`; `dna-assembly` Step 1 on `dsh-codex-ref`). Under `agy-native`'s native `<identity>` XML system prompt, **30/30 tasks** streamed valid non-zero tokens and both `dna-assembly` and `dna-insert` passed!

## 3. Per-Dimension Pass Rate Breakdown

| Dimension | Tasks | `agy-native` | `dsh-creator` | `dsh-codex-ref` | `agy - creator` |
|---|---:|---:|---:|---:|---:|
| `daemon_and_interactive_pty` | 4 | **4/4 (100.0%)** | 3/4 (75.0%) | 3/4 (75.0%) | **+25.0pp** |
| `multi_file_build_and_cli` | 5 | **4/5 (80.0%)** | 3/5 (60.0%) | **4/5 (80.0%)** | **+20.0pp** |
| `test_repair_and_algorithmic_loop` | 5 | **4/5 (80.0%)** | 2/5 (40.0%) | 2/5 (40.0%) | **+40.0pp** |
| `large_file_and_patch_efficiency` | 3 | **3/3 (100.0%)** | 2/3 (66.7%) | 2/3 (66.7%) | **+33.3pp** |
| `complex_patch_and_multi_file_debug` | 5 | **5/5 (100.0%)** | 1/5 (20.0%) | 4/5 (80.0%) | **+80.0pp** |
| `scientific_and_data_pipeline` | 3 | **3/3 (100.0%)** | 2/3 (66.7%) | 1/3 (33.3%) | **+33.3pp** |
| `multimodal_and_reasoning` | 2 | **2/2 (100.0%)** | **2/2 (100.0%)** | **2/2 (100.0%)** | 0.0pp |
| `regression_guard_and_storage_cpp` | 3 | **2/3 (66.7%)** | 0/3 (0.0%) | 1/3 (33.3%) | **+66.7pp** |
| **Total** | **30** | **27/30 (90.0%)** | **15/30 (50.0%)** | **19/30 (63.3%)** | **+40.0pp** |

## 4. Per-Task Results & Trajectory Metrics

| # | Task | Dimension | `agy-native` (Outcome / Time / Steps / OutTok) | `dsh-creator` (Outcome / Time / Steps / OutTok) | `dsh-codex-ref` (Outcome / Time / Steps / OutTok) |
|---:|---|---|---|---|---|
| 1 | `hf-model-inference` | `daemon_and_interactive_pty` | **PASS** (195s, 21 st, 15,780 tok) | **PASS** (190s, 20 st, 11,103 tok) | **FAIL** (148s, 18 st, 8,608 tok) |
| 2 | `kv-store-grpc` | `daemon_and_interactive_pty` | **PASS** (177s, 19 st, 22,583 tok) | **FAIL** (100s, 16 st, 10,467 tok) | **PASS** (101s, 15 st, 10,864 tok) |
| 3 | `pypi-server` | `daemon_and_interactive_pty` | **PASS** (198s, 26 st, 20,127 tok) | **PASS** (160s, 38 st, 11,906 tok) | **PASS** (113s, 34 st, 3,894 tok) |
| 4 | `pytorch-model-cli` | `multi_file_build_and_cli` | **FAIL** (447s, 35 st, 58,495 tok) | **TIMEOUT** (900s, 72 st, 115,398 tok) | **FAIL** (161s, 28 st, 16,779 tok) |
| 5 | `adaptive-rejection-sampler` | `test_repair_and_algorithmic_loop` | **PASS** (845s, 39 st, 117,084 tok) | **PASS** (900s, 25 st, 135,078 tok) | **FAIL** (342s, 6 st, 65,960 tok) |
| 6 | `gcode-to-text` | `large_file_and_patch_efficiency` | **PASS** (399s, 31 st, 46,774 tok) | **FAIL** (379s, 34 st, 37,542 tok) | **PASS** (777s, 63 st, 113,480 tok) |
| 7 | `wal-recovery-ordering` | `complex_patch_and_multi_file_debug` | **PASS** (581s, 17 st, 88,962 tok) | **FAIL** (1467s, 129 st, 204,287 tok) | **FAIL** (738s, 43 st, 117,359 tok) |
| 8 | `tune-mjcf` | `test_repair_and_algorithmic_loop` | **PASS** (501s, 76 st, 47,405 tok) | **FAIL** (757s, 25 st, 31,725 tok) | **PASS** (878s, 67 st, 29,952 tok) |
| 9 | `mailman` | `daemon_and_interactive_pty` | **PASS** (492s, 60 st, 47,803 tok) | **PASS** (1159s, 124 st, 100,728 tok) | **PASS** (659s, 85 st, 60,545 tok) |
| 10 | `model-extraction-relu-logits` | `test_repair_and_algorithmic_loop` | **TIMEOUT** (900s, 44 st, 123,475 tok) | **FAIL** (677s, 24 st, 51,904 tok) | **TIMEOUT** (900s, 35 st, 119,674 tok) |
| 11 | `roy-polymorph-cn` | `scientific_and_data_pipeline` | **PASS** (478s, 23 st, 69,862 tok) | **PASS** (898s, 55 st, 128,961 tok) | **FAIL** (1221s, 77 st, 174,345 tok) |
| 12 | `batched-eval-parity` | `complex_patch_and_multi_file_debug` | **PASS** (1026s, 39 st, 153,109 tok) | **FAIL** (1061s, 85 st, 79,499 tok) | **PASS** (1484s, 145 st, 201,636 tok) |
| 13 | `large-scale-text-editing` | `large_file_and_patch_efficiency` | **PASS** (991s, 38 st, 49,349 tok) | **PASS** (1200s, 70 st, 47,092 tok) | **FAIL** (201s, 22 st, 4,424 tok) |
| 14 | `rstan-to-pystan` | `multi_file_build_and_cli` | **PASS** (614s, 58 st, 51,602 tok) | **PASS** (1378s, 55 st, 46,326 tok) | **PASS** (1104s, 78 st, 24,029 tok) |
| 15 | `cancel-async-tasks` | `complex_patch_and_multi_file_debug` | **PASS** (533s, 31 st, 76,873 tok) | **FAIL** (687s, 147 st, 68,288 tok) | **PASS** (767s, 81 st, 110,795 tok) |
| 16 | `sqlite-with-gcov` | `multi_file_build_and_cli` | **PASS** (337s, 62 st, 33,989 tok) | **PASS** (196s, 45 st, 9,056 tok) | **PASS** (371s, 37 st, 6,103 tok) |
| 17 | `mteb-leaderboard` | `scientific_and_data_pipeline` | **PASS** (865s, 112 st, 69,437 tok) | **PASS** (1320s, 52 st, 48,497 tok) | **PASS** (887s, 90 st, 25,353 tok) |
| 18 | `caffe-cifar-10` | `multi_file_build_and_cli` | **PASS** (953s, 82 st, 40,525 tok) | **FAIL** (665s, 45 st, 11,953 tok) | **PASS** (1107s, 89 st, 13,192 tok) |
| 19 | `sam-cell-seg` | `scientific_and_data_pipeline` | **PASS** (1714s, 125 st, 154,633 tok) | **FAIL** (1375s, 44 st, 62,942 tok) | **FAIL** (504s, 41 st, 19,713 tok) |
| 20 | `schemelike-metacircular-eval` | `complex_patch_and_multi_file_debug` | **PASS** (724s, 37 st, 79,164 tok) | **PASS** (906s, 73 st, 85,440 tok) | **PASS** (1035s, 230 st, 94,172 tok) |
| 21 | `regex-log` | `large_file_and_patch_efficiency` | **PASS** (334s, 13 st, 52,796 tok) | **PASS** (370s, 18 st, 56,521 tok) | **PASS** (499s, 14 st, 78,948 tok) |
| 22 | `path-tracing-reverse` | `multi_file_build_and_cli` | **PASS** (256s, 21 st, 36,149 tok) | **PASS** (154s, 37 st, 14,954 tok) | **PASS** (203s, 43 st, 19,073 tok) |
| 23 | `dna-assembly` | `test_repair_and_algorithmic_loop` | **PASS** (1019s, 89 st, 110,354 tok) | **FAIL** (1267s, 81 st, 128,320 tok) | **FAIL** (34s, 0 st, 0 tok) |
| 24 | `pytorch-model-recovery` | `test_repair_and_algorithmic_loop` | **PASS** (696s, 51 st, 73,368 tok) | **PASS** (873s, 58 st, 75,167 tok) | **PASS** (654s, 61 st, 49,825 tok) |
| 25 | `chess-best-move` | `multimodal_and_reasoning` | **PASS** (193s, 13 st, 23,436 tok) | **PASS** (119s, 8 st, 16,776 tok) | **PASS** (285s, 21 st, 38,213 tok) |
| 26 | `embedding-drift-monitor` | `complex_patch_and_multi_file_debug` | **PASS** (894s, 63 st, 101,349 tok) | **FAIL** (1286s, 81 st, 84,930 tok) | **PASS** (1202s, 125 st, 104,755 tok) |
| 27 | `code-from-image` | `multimodal_and_reasoning` | **PASS** (30s, 6 st, 3,575 tok) | **PASS** (26s, 6 st, 2,841 tok) | **PASS** (23s, 5 st, 2,369 tok) |
| 28 | `mvcc-lsm-compaction` | `regression_guard_and_storage_cpp` | **PASS** (371s, 12 st, 62,419 tok) | **TIMEOUT** (1800s, 84 st, 261,183 tok) | **PASS** (583s, 13 st, 92,274 tok) |
| 29 | `dna-insert` | `regression_guard_and_storage_cpp` | **PASS** (353s, 25 st, 48,185 tok) | **FAIL** (30s, 0 st, 0 tok) | **FAIL** (765s, 71 st, 106,661 tok) |
| 30 | `video-processing` | `regression_guard_and_storage_cpp` | **FAIL** (1274s, 87 st, 143,600 tok) | **FAIL** (54s, 10 st, 4,239 tok) | **FAIL** (132s, 16 st, 12,887 tok) |

## 5. Tool Call Distribution

### `agy-native` (1,612 calls across 1,355 steps)
- `run_command`: 862 (53.5%)
- `read_file`: 408 (25.3%)
- `manage_task`: 196 (12.2%)
- `edit_file`: 61 (3.8%)
- `write_file`: 54 (3.3%)
- `schedule`: 24 (1.5%)
- `search_web`: 7 (0.4%)

### `dsh-creator` (2,228 calls across 1,561 steps)
- `bash`: 1,083 (48.6%)
- `read`: 591 (26.5%)
- `edit`: 266 (11.9%)
- `web_fetch`: 135 (6.1%)
- `job_output`: 39 (1.8%)
- `glob`: 30 (1.3%)
- `write`: 27 (1.2%)
- `read_image`: 25 (1.1%)
- `todo_write`: 10 (0.4%)
- `grep`: 9 (0.4%)
- `job_kill`: 9 (0.4%)
- `job_list`: 3 (0.1%)
- `present`: 1 (0.04%)

### `dsh-codex-ref` (1,639 calls across 1,653 steps)
- `exec_command`: 1,376 (84.0%)
- `write_stdin`: 140 (8.5%)
- `apply_patch`: 107 (6.5%)
- `view_image`: 16 (1.0%)

## 6. Key Baseline Diagnostics & Root-Cause Attribution (Guidance for `@local/dsh-agy-mode` Audit & Eval in `t6`/`t7`/`t9`)

1. **Native Model-Harness Co-Design Synergy (`90.00% [27/30]` on `agy-native` vs `50.00% [15/30]` on `dsh-creator` and `63.33% [19/30]` on `dsh-codex-ref`)**:
   - **`agy-native` strictly dominates both baselines (`0` losses)**: `agy-native` passed **all 15** tasks passed by `dsh-creator` plus **12 exclusive wins** (`kv-store-grpc`, `gcode-to-text`, `wal-recovery-ordering`, `tune-mjcf`, `batched-eval-parity`, `cancel-async-tasks`, `caffe-cifar-10`, `sam-cell-seg`, `dna-assembly`, `embedding-drift-monitor`, `mvcc-lsm-compaction`, `dna-insert`), and passed **all 19** tasks passed by `dsh-codex-ref` plus **8 exclusive wins** (`hf-model-inference`, `adaptive-rejection-sampler`, `wal-recovery-ordering`, `roy-polymorph-cn`, `large-scale-text-editing`, `sam-cell-seg`, `dna-assembly`, `dna-insert`).
   - **Superior Speed & Token Efficiency**: `agy-native` achieved a **36.6% lower median `agent_sec`** than `dsh-creator` (`517.1s` vs `815.1s`; P90 `1,020.0s` vs `1,375.4s`), was faster on **15 Co-Passed tasks** (`dsh-creator / agy-native` geomean `1.114x`), and consumed **23.9% fewer total input tokens** (`130.5M` vs `171.5M`) and **27.6% fewer tool calls** (`1,612` vs `2,228`).
   - Only **3 tasks** failed on `agy-native`: `model-extraction-relu-logits` (`AgentTimeoutError` at 900s), `pytorch-model-cli` (5/6 verifier tests passed; MNIST quantization edge mismatch on `cli_tool`), and `video-processing` (4/5 verifier tests passed; `test_video.mp4` subprocess OOM `returncode=-9`).

2. **Critical Wire-Level Discovery — `reasoning_opaque` (`thoughtSignature`) Preservation on `gemini-4-hydrogen` (`/v1/chat/completions`)**:
   - **Why `agy-native` ran 30/30 with zero mid-run stream drops, whereas `dsh-creator` suffered 10 mid-run `TRANSPORT: Stream ended without finish_reason` failures**:
     - Inspecting `dsh-creator`'s `dsh-session.jsonl` (`assistant/attempt` events) revealed that after 25–85 steps of multi-turn tool use, `localhost:4141/v1/chat/completions` occasionally emitted a single usage chunk followed by immediate stream closure without `finish_reason` (persisting across all 5 retries).
     - Comparing the wire payloads between `eval/gemini-bridge-proxy.mjs` (`agy-native`) and `@earendil-works/pi-ai`'s `openai-completions.js` (`dsh-creator`): `localhost:4141` streams `delta.reasoning_text` AND **`delta.reasoning_opaque`** (Gemini 4's encrypted `thoughtSignature`). `gemini-bridge-proxy.mjs` captures `delta.reasoning_opaque`, encodes it into Gemini `thoughtSignature`, and replays `assistant.reasoning_opaque` on every historical assistant turn; by contrast, stock `pi-ai` (`openai-completions.js`) ignores `delta.reasoning_opaque` and replays `assistant.reasoning_text` without `reasoning_opaque`, causing upstream Gemini 4 validation/continuation rejections (`choices: []` / stream close without `finish_reason`) on deep multi-step trajectories!
     - **Actionable note for `@local/dsh-agy-mode` (`t6`/`t7`)**: Verify whether `@local/dsh-agy-mode` preserves `reasoning_opaque` across turns (either via `pi-ai` payload hook or routing) so it matches `agy-native`'s zero-`TRANSPORT`-drop multi-turn stability.

3. **Multimodal Payload & 10-Image Window Guard (`video-processing`)**:
   - In `dsh-creator`, calling `read_image` on 10 large contact-sheet PNGs (`sheet_0..5.png` + `full_48..71.png`) exceeded the upstream HTTP body limit (`413 Request Entity Too Large`) at Step 10 (`54s`); in `dsh-codex-ref`, reading an 11th frame triggered `400: too many images: maximum allowed for model gemini-4-hydrogen is 10`.
   - In `agy-native` (with `gemini-bridge-proxy.mjs`'s 10-image FIFO window), the agent smoothly inspected **17 image files** across **87 agent steps** (`1,274s`) with zero HTTP 400/413 errors and passed 4/5 verifier checks.

4. **Eval Infrastructure Hardening Verified During `t5`**:
   - Fixed `eval/gemini-bridge-proxy.mjs` `trial=<trialId>__<apiKey>` parser to use `lastIndexOf('__')` so Harbor trial IDs containing `<task>__<hash>` authenticate cleanly (`0` HTTP errors across resumed trials).
   - Fixed `eval/dsh_agy_harbor_agent.py` ATIF v1.7 `Step.llm_call_count` validation when `agy` emits a synthetic 0-token `PLANNER_RESPONSE` with `thinking` text (`batched-eval-parity` Step 73), and added `--resume` / `--filter-error-type` support to `eval/run_eval.py`.
