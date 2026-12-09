# FrontierHarness 30-Task Controlled Evaluation Summary

## 1. Unified Experimental Protocol

- **Dataset**: `frontier-harness-eval/frontier-harness-eval@v1.1.0` (30 high-discrimination tasks)
- **Model & Endpoint**: `gpt-6-luna` via `http://localhost:4141/v1` (`openai-responses`, `reasoning_effort=high`)
- **Sandbox & Timeout Cap**: Container-native execution (`max_agent_timeout_sec=1800s`)

## 2. Aggregate Scorecard

| Metric | `dsh-creator` | `codex` | `dsh-codex-pure` |
|---|---:|---:|---:|
| **Pass Rate** | **40.00%** (12/30) | **50.00%** (15/30) | **56.67%** (17/30) |
| Timeout Rate | 0.00% (0/30) | 0.00% (0/30) | 3.33% (1/30) |
| Median Agent Time (s) | 235.7s | 239.4s | 224.4s |
| Mean Agent Time (s) | 297.1s | 278.4s | 339.9s |
| Total Input Tokens | 35,465,174 | 26,126,326 | 46,685,454 |
| Total Output Tokens | 566,142 | 516,392 | 655,801 |
| Cache Hit Rate | 95.81% | 96.10% | 97.23% |
| Total Agent Steps | 770 | 674 | 843 |
| Total Tool Calls | 1,044 | 644 | 814 |

## 3. Per-Dimension Pass Rate Breakdown

| Dimension | Tasks | `dsh-creator` | `codex` | `dsh-codex-pure` |
|---|---:|---:|---:|---:|
| `daemon_and_interactive_pty` | 4 | 1/4 (25.0%) | 2/4 (50.0%) | 4/4 (100.0%) |
| `multi_file_build_and_cli` | 5 | 4/5 (80.0%) | 4/5 (80.0%) | 5/5 (100.0%) |
| `test_repair_and_algorithmic_loop` | 5 | 2/5 (40.0%) | 3/5 (60.0%) | 2/5 (40.0%) |
| `large_file_and_patch_efficiency` | 3 | 2/3 (66.7%) | 1/3 (33.3%) | 2/3 (66.7%) |
| `complex_patch_and_multi_file_debug` | 5 | 2/5 (40.0%) | 1/5 (20.0%) | 1/5 (20.0%) |
| `scientific_and_data_pipeline` | 3 | 0/3 (0.0%) | 2/3 (66.7%) | 0/3 (0.0%) |
| `multimodal_and_reasoning` | 2 | 1/2 (50.0%) | 1/2 (50.0%) | 2/2 (100.0%) |
| `regression_guard_and_storage_cpp` | 3 | 0/3 (0.0%) | 1/3 (33.3%) | 1/3 (33.3%) |

## 4. Per-Task Results & Trajectory Metrics

| # | Task | Dimension | `dsh-creator` (Outcome / Time / Steps / OutTok) | `codex` (Outcome / Time / Steps / OutTok) | `dsh-codex-pure` (Outcome / Time / Steps / OutTok) |
|---:|---|---|---|---|---|
| 1 | `hf-model-inference` | `daemon_and_interactive_pty` | **FAIL** (325s, 25 st, 7,504 tok) | **PASS** (151s, 20 st, 8,685 tok) | **PASS** (70s, 12 st, 4,261 tok) |
| 2 | `kv-store-grpc` | `daemon_and_interactive_pty` | **FAIL** (67s, 17 st, 3,997 tok) | **FAIL** (64s, 12 st, 4,379 tok) | **PASS** (62s, 13 st, 4,128 tok) |
| 3 | `pypi-server` | `daemon_and_interactive_pty` | **FAIL** (79s, 17 st, 5,181 tok) | **FAIL** (70s, 10 st, 4,990 tok) | **PASS** (75s, 10 st, 6,247 tok) |
| 4 | `pytorch-model-cli` | `multi_file_build_and_cli` | **PASS** (203s, 21 st, 14,551 tok) | **PASS** (122s, 16 st, 7,885 tok) | **PASS** (155s, 24 st, 9,988 tok) |
| 5 | `adaptive-rejection-sampler` | `test_repair_and_algorithmic_loop` | **FAIL** (325s, 25 st, 27,270 tok) | **PASS** (280s, 15 st, 23,598 tok) | **TIMEOUT** (900s, 11 st, 25,058 tok) |
| 6 | `gcode-to-text` | `large_file_and_patch_efficiency` | **FAIL** (260s, 25 st, 23,248 tok) | **FAIL** (238s, 21 st, 20,897 tok) | **FAIL** (489s, 33 st, 40,410 tok) |
| 7 | `wal-recovery-ordering` | `complex_patch_and_multi_file_debug` | **FAIL** (318s, 20 st, 32,514 tok) | **FAIL** (262s, 14 st, 22,635 tok) | **FAIL** (257s, 23 st, 22,045 tok) |
| 8 | `tune-mjcf` | `test_repair_and_algorithmic_loop` | **PASS** (179s, 21 st, 5,395 tok) | **PASS** (245s, 17 st, 10,937 tok) | **PASS** (255s, 15 st, 12,735 tok) |
| 9 | `mailman` | `daemon_and_interactive_pty` | **PASS** (404s, 45 st, 26,334 tok) | **PASS** (261s, 29 st, 17,359 tok) | **PASS** (462s, 67 st, 35,729 tok) |
| 10 | `model-extraction-relu-logits` | `test_repair_and_algorithmic_loop` | **FAIL** (10s, 1 st, 397 tok) | **FAIL** (10s, 1 st, 545 tok) | **FAIL** (11s, 1 st, 676 tok) |
| 11 | `roy-polymorph-cn` | `scientific_and_data_pipeline` | **FAIL** (121s, 11 st, 9,381 tok) | **FAIL** (108s, 5 st, 9,063 tok) | **FAIL** (131s, 9 st, 12,086 tok) |
| 12 | `batched-eval-parity` | `complex_patch_and_multi_file_debug` | **FAIL** (740s, 61 st, 62,939 tok) | **FAIL** (617s, 43 st, 47,232 tok) | **FAIL** (618s, 38 st, 61,394 tok) |
| 13 | `large-scale-text-editing` | `large_file_and_patch_efficiency` | **PASS** (194s, 12 st, 7,273 tok) | **FAIL** (466s, 43 st, 23,530 tok) | **PASS** (387s, 25 st, 13,449 tok) |
| 14 | `rstan-to-pystan` | `multi_file_build_and_cli` | **PASS** (1135s, 63 st, 27,085 tok) | **PASS** (996s, 71 st, 16,482 tok) | **PASS** (1108s, 90 st, 31,303 tok) |
| 15 | `cancel-async-tasks` | `complex_patch_and_multi_file_debug` | **PASS** (29s, 7 st, 1,817 tok) | **FAIL** (26s, 3 st, 1,818 tok) | **PASS** (18s, 3 st, 1,148 tok) |
| 16 | `sqlite-with-gcov` | `multi_file_build_and_cli` | **PASS** (245s, 35 st, 13,213 tok) | **PASS** (241s, 40 st, 7,897 tok) | **PASS** (189s, 31 st, 6,471 tok) |
| 17 | `mteb-leaderboard` | `scientific_and_data_pipeline` | **FAIL** (213s, 28 st, 12,615 tok) | **PASS** (421s, 57 st, 25,276 tok) | **FAIL** (340s, 51 st, 16,133 tok) |
| 18 | `caffe-cifar-10` | `multi_file_build_and_cli` | **FAIL** (566s, 64 st, 40,992 tok) | **FAIL** (756s, 76 st, 26,004 tok) | **PASS** (574s, 71 st, 22,516 tok) |
| 19 | `sam-cell-seg` | `scientific_and_data_pipeline` | **FAIL** (226s, 16 st, 21,915 tok) | **PASS** (143s, 4 st, 12,913 tok) | **FAIL** (176s, 6 st, 16,416 tok) |
| 20 | `schemelike-metacircular-eval` | `complex_patch_and_multi_file_debug` | **PASS** (356s, 29 st, 19,177 tok) | **PASS** (259s, 17 st, 19,060 tok) | **FAIL** (1446s, 97 st, 98,806 tok) |
| 21 | `regex-log` | `large_file_and_patch_efficiency` | **PASS** (53s, 7 st, 4,230 tok) | **PASS** (36s, 3 st, 2,610 tok) | **PASS** (30s, 2 st, 2,623 tok) |
| 22 | `path-tracing-reverse` | `multi_file_build_and_cli` | **PASS** (548s, 50 st, 45,884 tok) | **PASS** (361s, 20 st, 29,678 tok) | **PASS** (680s, 69 st, 62,120 tok) |
| 23 | `dna-assembly` | `test_repair_and_algorithmic_loop` | **FAIL** (567s, 28 st, 53,282 tok) | **FAIL** (735s, 30 st, 60,433 tok) | **FAIL** (509s, 25 st, 51,918 tok) |
| 24 | `pytorch-model-recovery` | `test_repair_and_algorithmic_loop` | **PASS** (286s, 14 st, 8,609 tok) | **PASS** (112s, 5 st, 8,930 tok) | **PASS** (92s, 5 st, 7,323 tok) |
| 25 | `chess-best-move` | `multimodal_and_reasoning` | **FAIL** (63s, 7 st, 4,569 tok) | **FAIL** (58s, 3 st, 4,678 tok) | **PASS** (168s, 17 st, 7,222 tok) |
| 26 | `embedding-drift-monitor` | `complex_patch_and_multi_file_debug` | **FAIL** (645s, 38 st, 33,001 tok) | **FAIL** (431s, 35 st, 35,359 tok) | **FAIL** (322s, 32 st, 27,989 tok) |
| 27 | `code-from-image` | `multimodal_and_reasoning` | **PASS** (29s, 7 st, 1,364 tok) | **PASS** (25s, 5 st, 1,409 tok) | **PASS** (16s, 4 st, 791 tok) |
| 28 | `mvcc-lsm-compaction` | `regression_guard_and_storage_cpp` | **FAIL** (96s, 16 st, 5,447 tok) | **PASS** (219s, 13 st, 15,845 tok) | **PASS** (134s, 9 st, 11,939 tok) |
| 29 | `dna-insert` | `regression_guard_and_storage_cpp` | **FAIL** (203s, 19 st, 19,613 tok) | **FAIL** (236s, 24 st, 17,661 tok) | **FAIL** (194s, 19 st, 16,439 tok) |
| 30 | `video-processing` | `regression_guard_and_storage_cpp` | **FAIL** (429s, 41 st, 27,345 tok) | **FAIL** (401s, 22 st, 28,604 tok) | **FAIL** (331s, 31 st, 26,438 tok) |

## 5. Tool Call Distribution

### `dsh-creator`
- `bash`: 355
- `read`: 185
- `glob`: 88
- `todo_write`: 80
- `web_fetch`: 67
- `write`: 56
- `edit`: 55
- `job_output`: 37
- `grep`: 29
- `read_image`: 20
- `present`: 17
- `job_list`: 16
- `create_goal`: 12
- `update_goal`: 11
- `get_goal`: 4
- `job_kill`: 4
- `subagent`: 3
- `subagent_fork`: 2
- `working_directory`: 2
- `interrupt_agent`: 1

### `codex`
- `exec`: 644

### `dsh-codex-pure`
- `exec`: 795
- `wait`: 19

