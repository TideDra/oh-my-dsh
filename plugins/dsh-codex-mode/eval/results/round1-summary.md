# FrontierHarness 30-Task Controlled Evaluation Summary

## 1. Unified Experimental Protocol

- **Dataset**: `frontier-harness-eval/frontier-harness-eval@v1.1.0` (30 high-discrimination tasks)
- **Model & Endpoint**: `gpt-6-luna` via `http://localhost:4141/v1` (`openai-responses`, `reasoning_effort=high`)
- **Sandbox & Timeout Cap**: Container-native execution (`max_agent_timeout_sec=1800s`)

## 2. Aggregate Scorecard

| Metric | `codex` | `dsh-creator` | `dsh-codex-v1` |
|---|---:|---:|---:|
| **Pass Rate** | **50.00%** (15/30) | **40.00%** (12/30) | **60.00%** (18/30) |
| Timeout Rate | 0.00% (0/30) | 0.00% (0/30) | 0.00% (0/30) |
| Median Agent Time (s) | 239.4s | 235.7s | 225.9s |
| Mean Agent Time (s) | 278.4s | 297.1s | 271.9s |
| Total Input Tokens | 26,126,326 | 35,465,174 | 27,561,343 |
| Total Output Tokens | 516,392 | 566,142 | 543,533 |
| Cache Hit Rate | 96.10% | 95.81% | 95.74% |
| Total Agent Steps | 674 | 770 | 797 |
| Total Tool Calls | 644 | 1,044 | 944 |

## 3. Per-Dimension Pass Rate Breakdown

| Dimension | Tasks | `codex` | `dsh-creator` | `dsh-codex-v1` |
|---|---:|---:|---:|---:|
| `daemon_and_interactive_pty` | 4 | 2/4 (50.0%) | 1/4 (25.0%) | 4/4 (100.0%) |
| `multi_file_build_and_cli` | 5 | 4/5 (80.0%) | 4/5 (80.0%) | 5/5 (100.0%) |
| `test_repair_and_algorithmic_loop` | 5 | 3/5 (60.0%) | 2/5 (40.0%) | 2/5 (40.0%) |
| `large_file_and_patch_efficiency` | 3 | 1/3 (33.3%) | 2/3 (66.7%) | 2/3 (66.7%) |
| `complex_patch_and_multi_file_debug` | 5 | 1/5 (20.0%) | 2/5 (40.0%) | 2/5 (40.0%) |
| `scientific_and_data_pipeline` | 3 | 2/3 (66.7%) | 0/3 (0.0%) | 1/3 (33.3%) |
| `multimodal_and_reasoning` | 2 | 1/2 (50.0%) | 1/2 (50.0%) | 1/2 (50.0%) |
| `regression_guard_and_storage_cpp` | 3 | 1/3 (33.3%) | 0/3 (0.0%) | 1/3 (33.3%) |

## 4. Per-Task Results & Trajectory Metrics

| # | Task | Dimension | `codex` (Outcome / Time / Steps / OutTok) | `dsh-creator` (Outcome / Time / Steps / OutTok) | `dsh-codex-v1` (Outcome / Time / Steps / OutTok) |
|---:|---|---|---|---|---|
| 1 | `hf-model-inference` | `daemon_and_interactive_pty` | **PASS** (151s, 20 st, 8,685 tok) | **FAIL** (325s, 25 st, 7,504 tok) | **PASS** (288s, 26 st, 8,894 tok) |
| 2 | `kv-store-grpc` | `daemon_and_interactive_pty` | **FAIL** (64s, 12 st, 4,379 tok) | **FAIL** (67s, 17 st, 3,997 tok) | **PASS** (69s, 18 st, 5,313 tok) |
| 3 | `pypi-server` | `daemon_and_interactive_pty` | **FAIL** (70s, 10 st, 4,990 tok) | **FAIL** (79s, 17 st, 5,181 tok) | **PASS** (96s, 19 st, 7,795 tok) |
| 4 | `pytorch-model-cli` | `multi_file_build_and_cli` | **PASS** (122s, 16 st, 7,885 tok) | **PASS** (203s, 21 st, 14,551 tok) | **PASS** (243s, 27 st, 23,069 tok) |
| 5 | `adaptive-rejection-sampler` | `test_repair_and_algorithmic_loop` | **PASS** (280s, 15 st, 23,598 tok) | **FAIL** (325s, 25 st, 27,270 tok) | **FAIL** (386s, 36 st, 32,097 tok) |
| 6 | `gcode-to-text` | `large_file_and_patch_efficiency` | **FAIL** (238s, 21 st, 20,897 tok) | **FAIL** (260s, 25 st, 23,248 tok) | **FAIL** (198s, 22 st, 16,589 tok) |
| 7 | `wal-recovery-ordering` | `complex_patch_and_multi_file_debug` | **FAIL** (262s, 14 st, 22,635 tok) | **FAIL** (318s, 20 st, 32,514 tok) | **FAIL** (237s, 20 st, 24,581 tok) |
| 8 | `tune-mjcf` | `test_repair_and_algorithmic_loop` | **PASS** (245s, 17 st, 10,937 tok) | **PASS** (179s, 21 st, 5,395 tok) | **PASS** (279s, 27 st, 8,740 tok) |
| 9 | `mailman` | `daemon_and_interactive_pty` | **PASS** (261s, 29 st, 17,359 tok) | **PASS** (404s, 45 st, 26,334 tok) | **PASS** (292s, 36 st, 18,697 tok) |
| 10 | `model-extraction-relu-logits` | `test_repair_and_algorithmic_loop` | **FAIL** (10s, 1 st, 545 tok) | **FAIL** (10s, 1 st, 397 tok) | **FAIL** (8s, 1 st, 262 tok) |
| 11 | `roy-polymorph-cn` | `scientific_and_data_pipeline` | **FAIL** (108s, 5 st, 9,063 tok) | **FAIL** (121s, 11 st, 9,381 tok) | **FAIL** (139s, 13 st, 12,428 tok) |
| 12 | `batched-eval-parity` | `complex_patch_and_multi_file_debug` | **FAIL** (617s, 43 st, 47,232 tok) | **FAIL** (740s, 61 st, 62,939 tok) | **FAIL** (649s, 47 st, 59,221 tok) |
| 13 | `large-scale-text-editing` | `large_file_and_patch_efficiency` | **FAIL** (466s, 43 st, 23,530 tok) | **PASS** (194s, 12 st, 7,273 tok) | **PASS** (150s, 20 st, 8,219 tok) |
| 14 | `rstan-to-pystan` | `multi_file_build_and_cli` | **PASS** (996s, 71 st, 16,482 tok) | **PASS** (1135s, 63 st, 27,085 tok) | **PASS** (953s, 60 st, 20,829 tok) |
| 15 | `cancel-async-tasks` | `complex_patch_and_multi_file_debug` | **FAIL** (26s, 3 st, 1,818 tok) | **PASS** (29s, 7 st, 1,817 tok) | **PASS** (57s, 13 st, 3,770 tok) |
| 16 | `sqlite-with-gcov` | `multi_file_build_and_cli` | **PASS** (241s, 40 st, 7,897 tok) | **PASS** (245s, 35 st, 13,213 tok) | **PASS** (194s, 20 st, 4,650 tok) |
| 17 | `mteb-leaderboard` | `scientific_and_data_pipeline` | **PASS** (421s, 57 st, 25,276 tok) | **FAIL** (213s, 28 st, 12,615 tok) | **FAIL** (215s, 44 st, 14,076 tok) |
| 18 | `caffe-cifar-10` | `multi_file_build_and_cli` | **FAIL** (756s, 76 st, 26,004 tok) | **FAIL** (566s, 64 st, 40,992 tok) | **PASS** (641s, 66 st, 23,335 tok) |
| 19 | `sam-cell-seg` | `scientific_and_data_pipeline` | **PASS** (143s, 4 st, 12,913 tok) | **FAIL** (226s, 16 st, 21,915 tok) | **PASS** (266s, 16 st, 26,087 tok) |
| 20 | `schemelike-metacircular-eval` | `complex_patch_and_multi_file_debug` | **PASS** (259s, 17 st, 19,060 tok) | **PASS** (356s, 29 st, 19,177 tok) | **PASS** (327s, 35 st, 24,198 tok) |
| 21 | `regex-log` | `large_file_and_patch_efficiency` | **PASS** (36s, 3 st, 2,610 tok) | **PASS** (53s, 7 st, 4,230 tok) | **PASS** (84s, 9 st, 7,207 tok) |
| 22 | `path-tracing-reverse` | `multi_file_build_and_cli` | **PASS** (361s, 20 st, 29,678 tok) | **PASS** (548s, 50 st, 45,884 tok) | **PASS** (514s, 44 st, 44,414 tok) |
| 23 | `dna-assembly` | `test_repair_and_algorithmic_loop` | **FAIL** (735s, 30 st, 60,433 tok) | **FAIL** (567s, 28 st, 53,282 tok) | **FAIL** (461s, 35 st, 45,003 tok) |
| 24 | `pytorch-model-recovery` | `test_repair_and_algorithmic_loop` | **PASS** (112s, 5 st, 8,930 tok) | **PASS** (286s, 14 st, 8,609 tok) | **PASS** (195s, 20 st, 8,749 tok) |
| 25 | `chess-best-move` | `multimodal_and_reasoning` | **FAIL** (58s, 3 st, 4,678 tok) | **FAIL** (63s, 7 st, 4,569 tok) | **FAIL** (60s, 8 st, 4,798 tok) |
| 26 | `embedding-drift-monitor` | `complex_patch_and_multi_file_debug` | **FAIL** (431s, 35 st, 35,359 tok) | **FAIL** (645s, 38 st, 33,001 tok) | **FAIL** (388s, 26 st, 34,111 tok) |
| 27 | `code-from-image` | `multimodal_and_reasoning` | **PASS** (25s, 5 st, 1,409 tok) | **PASS** (29s, 7 st, 1,364 tok) | **PASS** (14s, 3 st, 454 tok) |
| 28 | `mvcc-lsm-compaction` | `regression_guard_and_storage_cpp` | **PASS** (219s, 13 st, 15,845 tok) | **FAIL** (96s, 16 st, 5,447 tok) | **FAIL** (93s, 15 st, 7,152 tok) |
| 29 | `dna-insert` | `regression_guard_and_storage_cpp` | **FAIL** (236s, 24 st, 17,661 tok) | **FAIL** (203s, 19 st, 19,613 tok) | **FAIL** (178s, 23 st, 15,003 tok) |
| 30 | `video-processing` | `regression_guard_and_storage_cpp` | **FAIL** (401s, 22 st, 28,604 tok) | **FAIL** (429s, 41 st, 27,345 tok) | **PASS** (484s, 48 st, 33,792 tok) |

## 5. Tool Call Distribution

### `codex`
- `exec`: 644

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

### `dsh-codex-v1`
- `exec_command`: 604
- `update_plan`: 108
- `apply_patch`: 105
- `write_stdin`: 100
- `view_image`: 27

