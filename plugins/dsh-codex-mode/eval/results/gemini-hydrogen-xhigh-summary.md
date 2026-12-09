# FrontierHarness 30-Task Controlled Evaluation Summary

## 1. Unified Experimental Protocol

- **Dataset**: `frontier-harness-eval/frontier-harness-eval@v1.1.0` (30 high-discrimination tasks)
- **Model & Endpoint**: `gpt-6-luna` via `http://localhost:4141/v1` (`openai-responses`, `reasoning_effort=high`)
- **Sandbox & Timeout Cap**: Container-native execution (`max_agent_timeout_sec=1800s`)

## 2. Aggregate Scorecard

| Metric | `gemini-hydrogen-xhigh-direct` | `gemini-carbon-high-direct` | `gemini-carbon-ultra-direct` | `gpt-6-luna-high` | `gpt-6.1-sol-ultra` |
|---|---:|---:|---:|---:|---:|
| **Pass Rate** | **63.33%** (19/30) | **60.00%** (18/30) | **66.67%** (20/30) | **56.67%** (17/30) | **83.33%** (25/30) |
| Timeout Rate | 3.33% (1/30) | 13.33% (4/30) | 23.33% (7/30) | 3.33% (1/30) | 0.00% (0/30) |
| Median Agent Time (s) | 618.2s | 659.5s | 900.2s | 224.4s | 186.0s |
| Mean Agent Time (s) | 596.0s | 793.3s | 884.4s | 339.9s | 246.7s |
| Total Input Tokens | 134,007,831 | 59,878,400 | 85,816,924 | 46,685,454 | 57,685,805 |
| Total Output Tokens | 1,725,882 | 571,195 | 972,095 | 655,801 | 805,169 |
| Cache Hit Rate | 96.12% | 93.16% | 91.52% | 97.23% | 95.42% |
| Total Agent Steps | 1,653 | 1,123 | 1,148 | 843 | 718 |
| Total Tool Calls | 1,639 | 1,136 | 1,168 | 814 | 668 |

## 3. Per-Dimension Pass Rate Breakdown

| Dimension | Tasks | `gemini-hydrogen-xhigh-direct` | `gemini-carbon-high-direct` | `gemini-carbon-ultra-direct` | `gpt-6-luna-high` | `gpt-6.1-sol-ultra` |
|---|---:|---:|---:|---:|---:|---:|
| `daemon_and_interactive_pty` | 4 | 3/4 (75.0%) | 3/4 (75.0%) | 3/4 (75.0%) | 4/4 (100.0%) | 4/4 (100.0%) |
| `multi_file_build_and_cli` | 5 | 4/5 (80.0%) | 4/5 (80.0%) | 4/5 (80.0%) | 5/5 (100.0%) | 4/5 (80.0%) |
| `test_repair_and_algorithmic_loop` | 5 | 2/5 (40.0%) | 1/5 (20.0%) | 1/5 (20.0%) | 2/5 (40.0%) | 5/5 (100.0%) |
| `large_file_and_patch_efficiency` | 3 | 2/3 (66.7%) | 1/3 (33.3%) | 1/3 (33.3%) | 2/3 (66.7%) | 3/3 (100.0%) |
| `complex_patch_and_multi_file_debug` | 5 | 4/5 (80.0%) | 3/5 (60.0%) | 3/5 (60.0%) | 1/5 (20.0%) | 3/5 (60.0%) |
| `scientific_and_data_pipeline` | 3 | 1/3 (33.3%) | 2/3 (66.7%) | 3/3 (100.0%) | 0/3 (0.0%) | 2/3 (66.7%) |
| `multimodal_and_reasoning` | 2 | 2/2 (100.0%) | 2/2 (100.0%) | 2/2 (100.0%) | 2/2 (100.0%) | 2/2 (100.0%) |
| `regression_guard_and_storage_cpp` | 3 | 1/3 (33.3%) | 2/3 (66.7%) | 3/3 (100.0%) | 1/3 (33.3%) | 2/3 (66.7%) |

## 4. Per-Task Results & Trajectory Metrics

| # | Task | Dimension | `gemini-hydrogen-xhigh-direct` (Outcome / Time / Steps / OutTok) | `gemini-carbon-high-direct` (Outcome / Time / Steps / OutTok) | `gemini-carbon-ultra-direct` (Outcome / Time / Steps / OutTok) | `gpt-6-luna-high` (Outcome / Time / Steps / OutTok) | `gpt-6.1-sol-ultra` (Outcome / Time / Steps / OutTok) |
|---:|---|---|---|---|---|---|---|
| 1 | `hf-model-inference` | `daemon_and_interactive_pty` | **FAIL** (148s, 18 st, 8,608 tok) | **FAIL** (256s, 23 st, 5,418 tok) | **FAIL** (219s, 17 st, 5,228 tok) | **PASS** (70s, 12 st, 4,261 tok) | **PASS** (122s, 15 st, 9,580 tok) |
| 2 | `kv-store-grpc` | `daemon_and_interactive_pty` | **PASS** (101s, 15 st, 10,864 tok) | **PASS** (336s, 16 st, 2,575 tok) | **PASS** (171s, 15 st, 2,193 tok) | **PASS** (62s, 13 st, 4,128 tok) | **PASS** (69s, 10 st, 4,755 tok) |
| 3 | `pypi-server` | `daemon_and_interactive_pty` | **PASS** (113s, 34 st, 3,894 tok) | **PASS** (276s, 24 st, 3,011 tok) | **PASS** (85s, 12 st, 2,021 tok) | **PASS** (75s, 10 st, 6,247 tok) | **PASS** (99s, 14 st, 9,038 tok) |
| 4 | `pytorch-model-cli` | `multi_file_build_and_cli` | **FAIL** (161s, 28 st, 16,779 tok) | **FAIL** (656s, 42 st, 22,350 tok) | **FAIL** (550s, 35 st, 21,137 tok) | **PASS** (155s, 24 st, 9,988 tok) | **FAIL** (200s, 25 st, 20,889 tok) |
| 5 | `adaptive-rejection-sampler` | `test_repair_and_algorithmic_loop` | **FAIL** (342s, 6 st, 65,960 tok) | **PASS** (462s, 30 st, 31,242 tok) | **PASS** (561s, 23 st, 29,314 tok) | **TIMEOUT** (900s, 11 st, 25,058 tok) | **PASS** (605s, 28 st, 80,675 tok) |
| 6 | `gcode-to-text` | `large_file_and_patch_efficiency` | **PASS** (777s, 63 st, 113,480 tok) | **TIMEOUT** (900s, 46 st, 26,836 tok) | **TIMEOUT** (900s, 33 st, 29,723 tok) | **FAIL** (489s, 33 st, 40,410 tok) | **PASS** (77s, 15 st, 5,431 tok) |
| 7 | `wal-recovery-ordering` | `complex_patch_and_multi_file_debug` | **FAIL** (738s, 43 st, 117,359 tok) | **FAIL** (520s, 26 st, 19,038 tok) | **PASS** (1800s, 23 st, 95,882 tok) | **FAIL** (257s, 23 st, 22,045 tok) | **PASS** (315s, 23 st, 42,982 tok) |
| 8 | `tune-mjcf` | `test_repair_and_algorithmic_loop` | **PASS** (878s, 67 st, 29,952 tok) | **TIMEOUT** (900s, 40 st, 12,718 tok) | **TIMEOUT** (900s, 46 st, 15,560 tok) | **PASS** (255s, 15 st, 12,735 tok) | **PASS** (163s, 27 st, 13,061 tok) |
| 9 | `mailman` | `daemon_and_interactive_pty` | **PASS** (659s, 85 st, 60,545 tok) | **PASS** (1032s, 61 st, 9,678 tok) | **PASS** (1073s, 80 st, 11,468 tok) | **PASS** (462s, 67 st, 35,729 tok) | **PASS** (290s, 30 st, 25,443 tok) |
| 10 | `model-extraction-relu-logits` | `test_repair_and_algorithmic_loop` | **TIMEOUT** (900s, 35 st, 119,674 tok) | **FAIL** (663s, 9 st, 11,776 tok) | **TIMEOUT** (900s, 18 st, 44,414 tok) | **FAIL** (11s, 1 st, 676 tok) | **PASS** (292s, 16 st, 29,421 tok) |
| 11 | `roy-polymorph-cn` | `scientific_and_data_pipeline` | **FAIL** (1221s, 77 st, 174,345 tok) | **PASS** (310s, 21 st, 19,958 tok) | **PASS** (1261s, 25 st, 134,153 tok) | **FAIL** (131s, 9 st, 12,086 tok) | **FAIL** (102s, 11 st, 13,265 tok) |
| 12 | `batched-eval-parity` | `complex_patch_and_multi_file_debug` | **PASS** (1484s, 145 st, 201,636 tok) | **FAIL** (1122s, 70 st, 59,949 tok) | **TIMEOUT** (1800s, 79 st, 79,675 tok) | **FAIL** (618s, 38 st, 61,394 tok) | **FAIL** (381s, 39 st, 77,369 tok) |
| 13 | `large-scale-text-editing` | `large_file_and_patch_efficiency` | **FAIL** (201s, 22 st, 4,424 tok) | **FAIL** (365s, 16 st, 3,822 tok) | **TIMEOUT** (1200s, 57 st, 34,358 tok) | **PASS** (387s, 25 st, 13,449 tok) | **PASS** (113s, 16 st, 7,928 tok) |
| 14 | `rstan-to-pystan` | `multi_file_build_and_cli` | **PASS** (1104s, 78 st, 24,029 tok) | **PASS** (1800s, 55 st, 10,174 tok) | **PASS** (1165s, 43 st, 11,650 tok) | **PASS** (1108s, 90 st, 31,303 tok) | **PASS** (321s, 33 st, 27,706 tok) |
| 15 | `cancel-async-tasks` | `complex_patch_and_multi_file_debug` | **PASS** (767s, 81 st, 110,795 tok) | **PASS** (900s, 55 st, 24,000 tok) | **TIMEOUT** (900s, 16 st, 33,713 tok) | **PASS** (18s, 3 st, 1,148 tok) | **PASS** (102s, 14 st, 9,212 tok) |
| 16 | `sqlite-with-gcov` | `multi_file_build_and_cli` | **PASS** (371s, 37 st, 6,103 tok) | **PASS** (900s, 46 st, 3,653 tok) | **PASS** (749s, 53 st, 5,897 tok) | **PASS** (189s, 31 st, 6,471 tok) | **PASS** (120s, 17 st, 7,007 tok) |
| 17 | `mteb-leaderboard` | `scientific_and_data_pipeline` | **PASS** (887s, 90 st, 25,353 tok) | **PASS** (1104s, 53 st, 11,777 tok) | **PASS** (1115s, 52 st, 36,598 tok) | **FAIL** (340s, 51 st, 16,133 tok) | **PASS** (181s, 33 st, 17,247 tok) |
| 18 | `caffe-cifar-10` | `multi_file_build_and_cli` | **PASS** (1107s, 89 st, 13,192 tok) | **PASS** (1355s, 83 st, 9,610 tok) | **PASS** (1430s, 84 st, 14,954 tok) | **PASS** (574s, 71 st, 22,516 tok) | **PASS** (456s, 59 st, 67,065 tok) |
| 19 | `sam-cell-seg` | `scientific_and_data_pipeline` | **FAIL** (504s, 41 st, 19,713 tok) | **TIMEOUT** (1800s, 76 st, 26,735 tok) | **PASS** (1429s, 68 st, 42,657 tok) | **FAIL** (176s, 6 st, 16,416 tok) | **PASS** (467s, 32 st, 42,568 tok) |
| 20 | `schemelike-metacircular-eval` | `complex_patch_and_multi_file_debug` | **PASS** (1035s, 230 st, 94,172 tok) | **PASS** (1724s, 67 st, 64,428 tok) | **PASS** (1089s, 72 st, 25,281 tok) | **FAIL** (1446s, 97 st, 98,806 tok) | **PASS** (954s, 61 st, 96,576 tok) |
| 21 | `regex-log` | `large_file_and_patch_efficiency` | **PASS** (499s, 14 st, 78,948 tok) | **PASS** (585s, 14 st, 47,284 tok) | **PASS** (900s, 13 st, 64,531 tok) | **PASS** (30s, 2 st, 2,623 tok) | **PASS** (100s, 10 st, 10,516 tok) |
| 22 | `path-tracing-reverse` | `multi_file_build_and_cli` | **PASS** (203s, 43 st, 19,073 tok) | **PASS** (271s, 21 st, 11,231 tok) | **PASS** (384s, 28 st, 12,027 tok) | **PASS** (680s, 69 st, 62,120 tok) | **PASS** (115s, 19 st, 13,974 tok) |
| 23 | `dna-assembly` | `test_repair_and_algorithmic_loop` | **FAIL** (34s, 0 st, 0 tok) | **FAIL** (37s, 0 st, 0 tok) | **FAIL** (647s, 19 st, 18,646 tok) | **FAIL** (509s, 25 st, 51,918 tok) | **PASS** (341s, 33 st, 29,986 tok) |
| 24 | `pytorch-model-recovery` | `test_repair_and_algorithmic_loop` | **PASS** (654s, 61 st, 49,825 tok) | **TIMEOUT** (900s, 33 st, 8,631 tok) | **TIMEOUT** (900s, 45 st, 22,662 tok) | **PASS** (92s, 5 st, 7,323 tok) | **PASS** (127s, 14 st, 11,088 tok) |
| 25 | `chess-best-move` | `multimodal_and_reasoning` | **PASS** (285s, 21 st, 38,213 tok) | **PASS** (279s, 8 st, 3,725 tok) | **PASS** (132s, 8 st, 9,009 tok) | **PASS** (168s, 17 st, 7,222 tok) | **PASS** (91s, 18 st, 5,282 tok) |
| 26 | `embedding-drift-monitor` | `complex_patch_and_multi_file_debug` | **PASS** (1202s, 125 st, 104,755 tok) | **PASS** (1667s, 74 st, 42,480 tok) | **PASS** (1800s, 42 st, 84,608 tok) | **FAIL** (322s, 32 st, 27,989 tok) | **FAIL** (302s, 31 st, 52,186 tok) |
| 27 | `code-from-image` | `multimodal_and_reasoning` | **PASS** (23s, 5 st, 2,369 tok) | **PASS** (39s, 5 st, 1,701 tok) | **PASS** (75s, 5 st, 2,463 tok) | **PASS** (16s, 4 st, 791 tok) | **PASS** (31s, 7 st, 1,385 tok) |
| 28 | `mvcc-lsm-compaction` | `regression_guard_and_storage_cpp` | **PASS** (583s, 13 st, 92,274 tok) | **FAIL** (336s, 13 st, 3,189 tok) | **PASS** (208s, 14 st, 4,735 tok) | **PASS** (134s, 9 st, 11,939 tok) | **PASS** (191s, 16 st, 18,686 tok) |
| 29 | `dna-insert` | `regression_guard_and_storage_cpp` | **FAIL** (765s, 71 st, 106,661 tok) | **PASS** (620s, 40 st, 24,742 tok) | **PASS** (726s, 48 st, 30,626 tok) | **FAIL** (194s, 19 st, 16,439 tok) | **PASS** (230s, 21 st, 19,960 tok) |
| 30 | `video-processing` | `regression_guard_and_storage_cpp` | **FAIL** (132s, 16 st, 12,887 tok) | **PASS** (1682s, 56 st, 49,464 tok) | **PASS** (1463s, 75 st, 46,912 tok) | **FAIL** (331s, 31 st, 26,438 tok) | **FAIL** (445s, 31 st, 34,888 tok) |

## 5. Tool Call Distribution

### `gemini-hydrogen-xhigh-direct`
- `exec_command`: 1376
- `write_stdin`: 140
- `apply_patch`: 107
- `view_image`: 16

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

### `gpt-6-luna-high`
- `exec`: 795
- `wait`: 19

### `gpt-6.1-sol-ultra`
- `exec`: 471
- `send_message`: 116
- `spawn_agent`: 51
- `followup_task`: 18
- `wait_agent`: 9
- `list_agents`: 1
- `request_user_input_async`: 1
- `sleep`: 1

