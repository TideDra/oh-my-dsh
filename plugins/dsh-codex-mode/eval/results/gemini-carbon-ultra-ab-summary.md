# FrontierHarness 30-Task Controlled Evaluation Summary

## 1. Unified Experimental Protocol

- **Dataset**: `frontier-harness-eval/frontier-harness-eval@v1.1.0` (30 high-discrimination tasks)
- **Model & Endpoint**: `gpt-6-luna` via `http://localhost:4141/v1` (`openai-responses`, `reasoning_effort=high`)
- **Sandbox & Timeout Cap**: Container-native execution (`max_agent_timeout_sec=1800s`)

## 2. Aggregate Scorecard

| Metric | `gemini-carbon-high-direct` | `gemini-carbon-ultra-direct` | `gemini-carbon-ultra-codemode` |
|---|---:|---:|---:|
| **Pass Rate** | **60.00%** (18/30) | **66.67%** (20/30) | **46.67%** (14/30) |
| Timeout Rate | 13.33% (4/30) | 23.33% (7/30) | 30.00% (9/30) |
| Median Agent Time (s) | 659.5s | 900.2s | 900.2s |
| Mean Agent Time (s) | 793.3s | 884.4s | 939.7s |
| Total Input Tokens | 59,878,400 | 85,816,924 | 77,903,155 |
| Total Output Tokens | 571,195 | 972,095 | 938,852 |
| Cache Hit Rate | 93.16% | 91.52% | 92.71% |
| Total Agent Steps | 1,123 | 1,148 | 1,005 |
| Total Tool Calls | 1,136 | 1,168 | 994 |

## 3. Per-Dimension Pass Rate Breakdown

| Dimension | Tasks | `gemini-carbon-high-direct` | `gemini-carbon-ultra-direct` | `gemini-carbon-ultra-codemode` |
|---|---:|---:|---:|---:|
| `daemon_and_interactive_pty` | 4 | 3/4 (75.0%) | 3/4 (75.0%) | 3/4 (75.0%) |
| `multi_file_build_and_cli` | 5 | 4/5 (80.0%) | 4/5 (80.0%) | 2/5 (40.0%) |
| `test_repair_and_algorithmic_loop` | 5 | 1/5 (20.0%) | 1/5 (20.0%) | 3/5 (60.0%) |
| `large_file_and_patch_efficiency` | 3 | 1/3 (33.3%) | 1/3 (33.3%) | 0/3 (0.0%) |
| `complex_patch_and_multi_file_debug` | 5 | 3/5 (60.0%) | 3/5 (60.0%) | 2/5 (40.0%) |
| `scientific_and_data_pipeline` | 3 | 2/3 (66.7%) | 3/3 (100.0%) | 1/3 (33.3%) |
| `multimodal_and_reasoning` | 2 | 2/2 (100.0%) | 2/2 (100.0%) | 1/2 (50.0%) |
| `regression_guard_and_storage_cpp` | 3 | 2/3 (66.7%) | 3/3 (100.0%) | 2/3 (66.7%) |

## 4. Per-Task Results & Trajectory Metrics

| # | Task | Dimension | `gemini-carbon-high-direct` (Outcome / Time / Steps / OutTok) | `gemini-carbon-ultra-direct` (Outcome / Time / Steps / OutTok) | `gemini-carbon-ultra-codemode` (Outcome / Time / Steps / OutTok) |
|---:|---|---|---|---|---|
| 1 | `hf-model-inference` | `daemon_and_interactive_pty` | **FAIL** (256s, 23 st, 5,418 tok) | **FAIL** (219s, 17 st, 5,228 tok) | **PASS** (350s, 16 st, 6,699 tok) |
| 2 | `kv-store-grpc` | `daemon_and_interactive_pty` | **PASS** (336s, 16 st, 2,575 tok) | **PASS** (171s, 15 st, 2,193 tok) | **FAIL** (90s, 9 st, 3,374 tok) |
| 3 | `pypi-server` | `daemon_and_interactive_pty` | **PASS** (276s, 24 st, 3,011 tok) | **PASS** (85s, 12 st, 2,021 tok) | **PASS** (300s, 15 st, 7,774 tok) |
| 4 | `pytorch-model-cli` | `multi_file_build_and_cli` | **FAIL** (656s, 42 st, 22,350 tok) | **FAIL** (550s, 35 st, 21,137 tok) | **FAIL** (630s, 25 st, 23,243 tok) |
| 5 | `adaptive-rejection-sampler` | `test_repair_and_algorithmic_loop` | **PASS** (462s, 30 st, 31,242 tok) | **PASS** (561s, 23 st, 29,314 tok) | **PASS** (900s, 10 st, 63,155 tok) |
| 6 | `gcode-to-text` | `large_file_and_patch_efficiency` | **TIMEOUT** (900s, 46 st, 26,836 tok) | **TIMEOUT** (900s, 33 st, 29,723 tok) | **TIMEOUT** (900s, 24 st, 43,442 tok) |
| 7 | `wal-recovery-ordering` | `complex_patch_and_multi_file_debug` | **FAIL** (520s, 26 st, 19,038 tok) | **PASS** (1800s, 23 st, 95,882 tok) | **FAIL** (437s, 32 st, 18,846 tok) |
| 8 | `tune-mjcf` | `test_repair_and_algorithmic_loop` | **TIMEOUT** (900s, 40 st, 12,718 tok) | **TIMEOUT** (900s, 46 st, 15,560 tok) | **PASS** (900s, 42 st, 20,108 tok) |
| 9 | `mailman` | `daemon_and_interactive_pty` | **PASS** (1032s, 61 st, 9,678 tok) | **PASS** (1073s, 80 st, 11,468 tok) | **PASS** (792s, 52 st, 15,281 tok) |
| 10 | `model-extraction-relu-logits` | `test_repair_and_algorithmic_loop` | **FAIL** (663s, 9 st, 11,776 tok) | **TIMEOUT** (900s, 18 st, 44,414 tok) | **TIMEOUT** (900s, 11 st, 13,587 tok) |
| 11 | `roy-polymorph-cn` | `scientific_and_data_pipeline` | **PASS** (310s, 21 st, 19,958 tok) | **PASS** (1261s, 25 st, 134,153 tok) | **TIMEOUT** (1800s, 38 st, 99,331 tok) |
| 12 | `batched-eval-parity` | `complex_patch_and_multi_file_debug` | **FAIL** (1122s, 70 st, 59,949 tok) | **TIMEOUT** (1800s, 79 st, 79,675 tok) | **TIMEOUT** (1800s, 58 st, 62,257 tok) |
| 13 | `large-scale-text-editing` | `large_file_and_patch_efficiency` | **FAIL** (365s, 16 st, 3,822 tok) | **TIMEOUT** (1200s, 57 st, 34,358 tok) | **FAIL** (407s, 19 st, 8,481 tok) |
| 14 | `rstan-to-pystan` | `multi_file_build_and_cli` | **PASS** (1800s, 55 st, 10,174 tok) | **PASS** (1165s, 43 st, 11,650 tok) | **PASS** (1285s, 54 st, 23,787 tok) |
| 15 | `cancel-async-tasks` | `complex_patch_and_multi_file_debug` | **PASS** (900s, 55 st, 24,000 tok) | **TIMEOUT** (900s, 16 st, 33,713 tok) | **PASS** (559s, 52 st, 18,510 tok) |
| 16 | `sqlite-with-gcov` | `multi_file_build_and_cli` | **PASS** (900s, 46 st, 3,653 tok) | **PASS** (749s, 53 st, 5,897 tok) | **TIMEOUT** (902s, 47 st, 8,693 tok) |
| 17 | `mteb-leaderboard` | `scientific_and_data_pipeline` | **PASS** (1104s, 53 st, 11,777 tok) | **PASS** (1115s, 52 st, 36,598 tok) | **PASS** (1312s, 68 st, 75,230 tok) |
| 18 | `caffe-cifar-10` | `multi_file_build_and_cli` | **PASS** (1355s, 83 st, 9,610 tok) | **PASS** (1430s, 84 st, 14,954 tok) | **PASS** (1615s, 48 st, 14,001 tok) |
| 19 | `sam-cell-seg` | `scientific_and_data_pipeline` | **TIMEOUT** (1800s, 76 st, 26,735 tok) | **PASS** (1429s, 68 st, 42,657 tok) | **TIMEOUT** (1800s, 64 st, 45,491 tok) |
| 20 | `schemelike-metacircular-eval` | `complex_patch_and_multi_file_debug` | **PASS** (1724s, 67 st, 64,428 tok) | **PASS** (1089s, 72 st, 25,281 tok) | **TIMEOUT** (1800s, 47 st, 50,593 tok) |
| 21 | `regex-log` | `large_file_and_patch_efficiency` | **PASS** (585s, 14 st, 47,284 tok) | **PASS** (900s, 13 st, 64,531 tok) | **TIMEOUT** (900s, 11 st, 33,274 tok) |
| 22 | `path-tracing-reverse` | `multi_file_build_and_cli` | **PASS** (271s, 21 st, 11,231 tok) | **PASS** (384s, 28 st, 12,027 tok) | **FAIL** (541s, 16 st, 6,161 tok) |
| 23 | `dna-assembly` | `test_repair_and_algorithmic_loop` | **FAIL** (37s, 0 st, 0 tok) | **FAIL** (647s, 19 st, 18,646 tok) | **PASS** (1498s, 80 st, 50,820 tok) |
| 24 | `pytorch-model-recovery` | `test_repair_and_algorithmic_loop` | **TIMEOUT** (900s, 33 st, 8,631 tok) | **TIMEOUT** (900s, 45 st, 22,662 tok) | **TIMEOUT** (912s, 25 st, 12,712 tok) |
| 25 | `chess-best-move` | `multimodal_and_reasoning` | **PASS** (279s, 8 st, 3,725 tok) | **PASS** (132s, 8 st, 9,009 tok) | **FAIL** (280s, 13 st, 5,707 tok) |
| 26 | `embedding-drift-monitor` | `complex_patch_and_multi_file_debug` | **PASS** (1667s, 74 st, 42,480 tok) | **PASS** (1800s, 42 st, 84,608 tok) | **PASS** (1800s, 54 st, 68,317 tok) |
| 27 | `code-from-image` | `multimodal_and_reasoning` | **PASS** (39s, 5 st, 1,701 tok) | **PASS** (75s, 5 st, 2,463 tok) | **PASS** (59s, 5 st, 1,934 tok) |
| 28 | `mvcc-lsm-compaction` | `regression_guard_and_storage_cpp` | **FAIL** (336s, 13 st, 3,189 tok) | **PASS** (208s, 14 st, 4,735 tok) | **PASS** (1413s, 25 st, 87,640 tok) |
| 29 | `dna-insert` | `regression_guard_and_storage_cpp` | **PASS** (620s, 40 st, 24,742 tok) | **PASS** (726s, 48 st, 30,626 tok) | **PASS** (603s, 25 st, 23,025 tok) |
| 30 | `video-processing` | `regression_guard_and_storage_cpp` | **PASS** (1682s, 56 st, 49,464 tok) | **PASS** (1463s, 75 st, 46,912 tok) | **FAIL** (705s, 20 st, 27,379 tok) |

## 5. Tool Call Distribution

### `gemini-carbon-high-direct`
- `exec_command`: 882
- `write_stdin`: 129
- `apply_patch`: 86
- `view_image`: 39

### `gemini-carbon-ultra-direct`
- `exec_command`: 867
- `write_stdin`: 130
- `apply_patch`: 71
- `wait_agent`: 39
- `view_image`: 32
- `spawn_agent`: 19
- `list_agents`: 6
- `interrupt_agent`: 2
- `followup_task`: 1
- `send_message`: 1

### `gemini-carbon-ultra-codemode`
- `exec`: 920
- `wait`: 24
- `wait_agent`: 22
- `apply_patch`: 8
- `spawn_agent`: 7
- `list_agents`: 6
- `commentary`: 2
- `interrupt_agent`: 2
- `write_stdin`: 2
- `send_message`: 1

