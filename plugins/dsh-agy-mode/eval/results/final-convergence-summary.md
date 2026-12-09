# FrontierHarness 30-Task Controlled Evaluation Summary (`gemini-4-hydrogen`)

## 1. Unified Experimental Protocol

- **Dataset**: `frontier-harness-eval/frontier-harness-eval@v1.1.0` (30 high-discrimination Linux tasks)
- **Model & Endpoint**: `gemini-4-hydrogen` (`reasoning_effort=xhigh`) via `http://localhost:4141/v1` (`agy-native` bridged via `http://host.docker.internal:4142`)
- **Concurrency & Timeout Cap**: `n <= 6`, container-native execution (`max_agent_timeout_sec=1800s`)

## 2. Aggregate Scorecard

| Metric | `agy-native` | `dsh-creator` | `dsh-agy-v1` | `dsh-agy-v2` | `dsh-codex-ref` |
|---|---:|---:|---:|---:|---:|
| **Pass Rate** | **90.00%** (27/30) | **50.00%** (15/30) | **70.00%** (21/30) | **80.00%** (24/30) | **63.33%** (19/30) |
| Timeout Rate | 3.33% (1/30) | 6.67% (2/30) | 10.00% (3/30) | 6.67% (2/30) | 3.33% (1/30) |
| Non-Zero Token Trials | 30/30 | 29/30 | 30/30 | 29/30 | 29/30 |
| Job Wall-Clock Time (s) | 6161.25s | 5099.27s | 4507.52s | 3650.81s | 3752.12s |
| Median Agent Time (s) | 517.1s | 815.1s | 451.3s | 564.6s | 618.2s |
| Mean Agent Time (s) | 613.1s | 745.2s | 553.5s | 607.6s | 596.0s |
| P90 Agent Time (s) | 1019.98s | 1375.41s | 1002.57s | 1201.77s | 1116.31s |
| Mean Latency / Step (s) | 13.57s | 14.32s | 17.65s | 15.63s | 10.82s |
| Co-Passed Latency Ratio vs `agy-native` | n=27, med `1.000x`, geomean `1.000x` (501.49s vs 501.49s) | n=15, med `1.110x`, geomean `1.114x` (873.15s vs 478.13s) | n=21, med `1.054x`, geomean `1.032x` (452.15s vs 399.45s) | n=23, med `1.069x`, geomean `1.061x` (543.76s vs 491.57s) | n=19, med `1.345x`, geomean `1.192x` (659.33s vs 491.57s) |
| Total Input Tokens | 130,511,467 | 171,463,076 | 80,347,601 | 121,960,101 | 134,007,831 |
| Total Output Tokens | 2,022,262 | 1,943,123 | 1,749,652 | 1,839,440 | 1,725,882 |
| Cache Hit Rate | 94.71% | 95.17% | 93.54% | 94.50% | 96.12% |
| Total Agent Steps | 1,355 | 1,561 | 941 | 1,166 | 1,653 |
| Total Tool Calls | 1,612 | 2,228 | 1,170 | 1,497 | 1,639 |

## 3. Per-Dimension Pass Rate Breakdown

| Dimension | Tasks | `agy-native` | `dsh-creator` | `dsh-agy-v1` | `dsh-agy-v2` | `dsh-codex-ref` |
|---|---:|---:|---:|---:|---:|---:|
| `daemon_and_interactive_pty` | 4 | 4/4 (100.0%) | 3/4 (75.0%) | 4/4 (100.0%) | 4/4 (100.0%) | 3/4 (75.0%) |
| `multi_file_build_and_cli` | 5 | 4/5 (80.0%) | 3/5 (60.0%) | 3/5 (60.0%) | 4/5 (80.0%) | 4/5 (80.0%) |
| `test_repair_and_algorithmic_loop` | 5 | 4/5 (80.0%) | 2/5 (40.0%) | 1/5 (20.0%) | 2/5 (40.0%) | 2/5 (40.0%) |
| `large_file_and_patch_efficiency` | 3 | 3/3 (100.0%) | 2/3 (66.7%) | 3/3 (100.0%) | 3/3 (100.0%) | 2/3 (66.7%) |
| `complex_patch_and_multi_file_debug` | 5 | 5/5 (100.0%) | 1/5 (20.0%) | 4/5 (80.0%) | 4/5 (80.0%) | 4/5 (80.0%) |
| `scientific_and_data_pipeline` | 3 | 3/3 (100.0%) | 2/3 (66.7%) | 2/3 (66.7%) | 3/3 (100.0%) | 1/3 (33.3%) |
| `multimodal_and_reasoning` | 2 | 2/2 (100.0%) | 2/2 (100.0%) | 2/2 (100.0%) | 2/2 (100.0%) | 2/2 (100.0%) |
| `regression_guard_and_storage_cpp` | 3 | 2/3 (66.7%) | 0/3 (0.0%) | 2/3 (66.7%) | 2/3 (66.7%) | 1/3 (33.3%) |

## 4. Per-Task Results & Trajectory Metrics

| # | Task | Dimension | `agy-native` (Outcome / Time / Steps / OutTok) | `dsh-creator` (Outcome / Time / Steps / OutTok) | `dsh-agy-v1` (Outcome / Time / Steps / OutTok) | `dsh-agy-v2` (Outcome / Time / Steps / OutTok) | `dsh-codex-ref` (Outcome / Time / Steps / OutTok) |
|---:|---|---|---|---|---|---|---|
| 1 | `hf-model-inference` | `daemon_and_interactive_pty` | **PASS** (195s, 21 st, 15,780 tok) | **PASS** (190s, 20 st, 11,103 tok) | **PASS** (189s, 17 st, 14,043 tok) | **PASS** (224s, 21 st, 14,922 tok) | **FAIL** (148s, 18 st, 8,608 tok) |
| 2 | `kv-store-grpc` | `daemon_and_interactive_pty` | **PASS** (177s, 19 st, 22,583 tok) | **FAIL** (100s, 16 st, 10,467 tok) | **PASS** (187s, 22 st, 23,615 tok) | **PASS** (157s, 17 st, 20,507 tok) | **PASS** (101s, 15 st, 10,864 tok) |
| 3 | `pypi-server` | `daemon_and_interactive_pty` | **PASS** (198s, 26 st, 20,127 tok) | **PASS** (160s, 38 st, 11,906 tok) | **PASS** (220s, 29 st, 24,079 tok) | **PASS** (245s, 38 st, 25,271 tok) | **PASS** (113s, 34 st, 3,894 tok) |
| 4 | `pytorch-model-cli` | `multi_file_build_and_cli` | **FAIL** (447s, 35 st, 58,495 tok) | **TIMEOUT** (900s, 72 st, 115,398 tok) | **FAIL** (416s, 36 st, 53,907 tok) | **FAIL** (733s, 49 st, 103,314 tok) | **FAIL** (161s, 28 st, 16,779 tok) |
| 5 | `adaptive-rejection-sampler` | `test_repair_and_algorithmic_loop` | **PASS** (845s, 39 st, 117,084 tok) | **PASS** (900s, 25 st, 135,078 tok) | **FAIL** (328s, 5 st, 66,691 tok) | **PASS** (614s, 22 st, 88,716 tok) | **FAIL** (342s, 6 st, 65,960 tok) |
| 6 | `gcode-to-text` | `large_file_and_patch_efficiency` | **PASS** (399s, 31 st, 46,774 tok) | **FAIL** (379s, 34 st, 37,542 tok) | **PASS** (361s, 31 st, 47,928 tok) | **PASS** (374s, 26 st, 50,836 tok) | **PASS** (777s, 63 st, 113,480 tok) |
| 7 | `wal-recovery-ordering` | `complex_patch_and_multi_file_debug` | **PASS** (581s, 17 st, 88,962 tok) | **FAIL** (1467s, 129 st, 204,287 tok) | **FAIL** (580s, 14 st, 91,544 tok) | **FAIL** (578s, 15 st, 89,708 tok) | **FAIL** (738s, 43 st, 117,359 tok) |
| 8 | `tune-mjcf` | `test_repair_and_algorithmic_loop` | **PASS** (501s, 76 st, 47,405 tok) | **FAIL** (757s, 25 st, 31,725 tok) | **FAIL** (169s, 12 st, 5,846 tok) | **PASS** (544s, 62 st, 42,692 tok) | **PASS** (878s, 67 st, 29,952 tok) |
| 9 | `mailman` | `daemon_and_interactive_pty` | **PASS** (492s, 60 st, 47,803 tok) | **PASS** (1159s, 124 st, 100,728 tok) | **PASS** (452s, 53 st, 46,979 tok) | **PASS** (551s, 54 st, 48,923 tok) | **PASS** (659s, 85 st, 60,545 tok) |
| 10 | `model-extraction-relu-logits` | `test_repair_and_algorithmic_loop` | **TIMEOUT** (900s, 44 st, 123,475 tok) | **FAIL** (677s, 24 st, 51,904 tok) | **TIMEOUT** (900s, 51 st, 112,603 tok) | **TIMEOUT** (900s, 43 st, 109,322 tok) | **TIMEOUT** (900s, 35 st, 119,674 tok) |
| 11 | `roy-polymorph-cn` | `scientific_and_data_pipeline` | **PASS** (478s, 23 st, 69,862 tok) | **PASS** (898s, 55 st, 128,961 tok) | **PASS** (641s, 22 st, 78,970 tok) | **PASS** (591s, 27 st, 84,242 tok) | **FAIL** (1221s, 77 st, 174,345 tok) |
| 12 | `batched-eval-parity` | `complex_patch_and_multi_file_debug` | **PASS** (1026s, 39 st, 153,109 tok) | **FAIL** (1061s, 85 st, 79,499 tok) | **PASS** (953s, 45 st, 140,047 tok) | **PASS** (1057s, 44 st, 153,934 tok) | **PASS** (1484s, 145 st, 201,636 tok) |
| 13 | `large-scale-text-editing` | `large_file_and_patch_efficiency` | **PASS** (991s, 38 st, 49,349 tok) | **PASS** (1200s, 70 st, 47,092 tok) | **PASS** (480s, 32 st, 53,226 tok) | **PASS** (782s, 62 st, 78,494 tok) | **FAIL** (201s, 22 st, 4,424 tok) |
| 14 | `rstan-to-pystan` | `multi_file_build_and_cli` | **PASS** (614s, 58 st, 51,602 tok) | **PASS** (1378s, 55 st, 46,326 tok) | **TIMEOUT** (1800s, 31 st, 37,408 tok) | **PASS** (1360s, 42 st, 40,097 tok) | **PASS** (1104s, 78 st, 24,029 tok) |
| 15 | `cancel-async-tasks` | `complex_patch_and_multi_file_debug` | **PASS** (533s, 31 st, 76,873 tok) | **FAIL** (687s, 147 st, 68,288 tok) | **PASS** (577s, 32 st, 82,665 tok) | **PASS** (521s, 30 st, 74,821 tok) | **PASS** (767s, 81 st, 110,795 tok) |
| 16 | `sqlite-with-gcov` | `multi_file_build_and_cli` | **PASS** (337s, 62 st, 33,989 tok) | **PASS** (196s, 45 st, 9,056 tok) | **PASS** (462s, 73 st, 39,145 tok) | **PASS** (449s, 55 st, 30,351 tok) | **PASS** (371s, 37 st, 6,103 tok) |
| 17 | `mteb-leaderboard` | `scientific_and_data_pipeline` | **PASS** (865s, 112 st, 69,437 tok) | **PASS** (1320s, 52 st, 48,497 tok) | **PASS** (554s, 60 st, 43,590 tok) | **PASS** (703s, 88 st, 53,534 tok) | **PASS** (887s, 90 st, 25,353 tok) |
| 18 | `caffe-cifar-10` | `multi_file_build_and_cli` | **PASS** (953s, 82 st, 40,525 tok) | **FAIL** (665s, 45 st, 11,953 tok) | **PASS** (919s, 66 st, 52,146 tok) | **PASS** (1232s, 71 st, 41,060 tok) | **PASS** (1107s, 89 st, 13,192 tok) |
| 19 | `sam-cell-seg` | `scientific_and_data_pipeline` | **PASS** (1714s, 125 st, 154,633 tok) | **FAIL** (1375s, 44 st, 62,942 tok) | **FAIL** (177s, 27 st, 12,480 tok) | **PASS** (1296s, 113 st, 116,065 tok) | **FAIL** (504s, 41 st, 19,713 tok) |
| 20 | `schemelike-metacircular-eval` | `complex_patch_and_multi_file_debug` | **PASS** (724s, 37 st, 79,164 tok) | **PASS** (906s, 73 st, 85,440 tok) | **PASS** (1110s, 54 st, 105,508 tok) | **PASS** (789s, 45 st, 98,944 tok) | **PASS** (1035s, 230 st, 94,172 tok) |
| 21 | `regex-log` | `large_file_and_patch_efficiency` | **PASS** (334s, 13 st, 52,796 tok) | **PASS** (370s, 18 st, 56,521 tok) | **PASS** (239s, 10 st, 35,605 tok) | **PASS** (319s, 12 st, 47,245 tok) | **PASS** (499s, 14 st, 78,948 tok) |
| 22 | `path-tracing-reverse` | `multi_file_build_and_cli` | **PASS** (256s, 21 st, 36,149 tok) | **PASS** (154s, 37 st, 14,954 tok) | **PASS** (361s, 19 st, 44,044 tok) | **PASS** (265s, 19 st, 37,732 tok) | **PASS** (203s, 43 st, 19,073 tok) |
| 23 | `dna-assembly` | `test_repair_and_algorithmic_loop` | **PASS** (1019s, 89 st, 110,354 tok) | **FAIL** (1267s, 81 st, 128,320 tok) | **PASS** (1469s, 34 st, 215,925 tok) | **FAIL** (30s, 0 st, 0 tok) | **FAIL** (34s, 0 st, 0 tok) |
| 24 | `pytorch-model-recovery` | `test_repair_and_algorithmic_loop` | **PASS** (696s, 51 st, 73,368 tok) | **PASS** (873s, 58 st, 75,167 tok) | **TIMEOUT** (914s, 27 st, 43,564 tok) | **TIMEOUT** (900s, 28 st, 51,883 tok) | **PASS** (654s, 61 st, 49,825 tok) |
| 25 | `chess-best-move` | `multimodal_and_reasoning` | **PASS** (193s, 13 st, 23,436 tok) | **PASS** (119s, 8 st, 16,776 tok) | **PASS** (229s, 18 st, 24,873 tok) | **PASS** (221s, 21 st, 25,148 tok) | **PASS** (285s, 21 st, 38,213 tok) |
| 26 | `embedding-drift-monitor` | `complex_patch_and_multi_file_debug` | **PASS** (894s, 63 st, 101,349 tok) | **FAIL** (1286s, 81 st, 84,930 tok) | **PASS** (991s, 73 st, 118,089 tok) | **PASS** (1130s, 61 st, 122,442 tok) | **PASS** (1202s, 125 st, 104,755 tok) |
| 27 | `code-from-image` | `multimodal_and_reasoning` | **PASS** (30s, 6 st, 3,575 tok) | **PASS** (26s, 6 st, 2,841 tok) | **PASS** (28s, 6 st, 3,036 tok) | **PASS** (33s, 6 st, 3,444 tok) | **PASS** (23s, 5 st, 2,369 tok) |
| 28 | `mvcc-lsm-compaction` | `regression_guard_and_storage_cpp` | **PASS** (371s, 12 st, 62,419 tok) | **TIMEOUT** (1800s, 84 st, 261,183 tok) | **PASS** (390s, 12 st, 59,137 tok) | **PASS** (364s, 15 st, 50,452 tok) | **PASS** (583s, 13 st, 92,274 tok) |
| 29 | `dna-insert` | `regression_guard_and_storage_cpp` | **PASS** (353s, 25 st, 48,185 tok) | **FAIL** (30s, 0 st, 0 tok) | **PASS** (450s, 22 st, 67,156 tok) | **FAIL** (69s, 9 st, 1,316 tok) | **FAIL** (765s, 71 st, 106,661 tok) |
| 30 | `video-processing` | `regression_guard_and_storage_cpp` | **FAIL** (1274s, 87 st, 143,600 tok) | **FAIL** (54s, 10 st, 4,239 tok) | **FAIL** (58s, 8 st, 5,803 tok) | **PASS** (1198s, 71 st, 134,025 tok) | **FAIL** (132s, 16 st, 12,887 tok) |

## 5. Tool Call Distribution

### `agy-native`
- `run_command`: 862
- `read_file`: 408
- `manage_task`: 196
- `edit_file`: 61
- `write_file`: 54
- `schedule`: 24
- `search_web`: 7

### `dsh-creator`
- `bash`: 1083
- `read`: 591
- `edit`: 266
- `web_fetch`: 135
- `job_output`: 39
- `glob`: 30
- `write`: 27
- `read_image`: 25
- `todo_write`: 10
- `grep`: 9
- `job_kill`: 9
- `job_list`: 3
- `present`: 1

### `dsh-agy-v1`
- `run_command`: 632
- `read_file`: 296
- `manage_task`: 126
- `write_file`: 54
- `edit_file`: 48
- `search_web`: 8
- `schedule`: 6

### `dsh-agy-v2`
- `run_command`: 745
- `read_file`: 432
- `manage_task`: 167
- `edit_file`: 75
- `write_file`: 62
- `schedule`: 13
- `search_web`: 3

### `dsh-codex-ref`
- `exec_command`: 1376
- `write_stdin`: 140
- `apply_patch`: 107
- `view_image`: 16

