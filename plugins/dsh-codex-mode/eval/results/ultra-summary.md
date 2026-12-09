# FrontierHarness 30-Task Controlled Evaluation Summary

## 1. Unified Experimental Protocol

- **Dataset**: `frontier-harness-eval/frontier-harness-eval@v1.1.0` (30 high-discrimination tasks)
- **Model & Endpoint**: `gpt-6-luna` via `http://localhost:4141/v1` (`openai-responses`, `reasoning_effort=high`)
- **Sandbox & Timeout Cap**: Container-native execution (`max_agent_timeout_sec=1800s`)

## 2. Aggregate Scorecard

| Metric | `ref-codex-ultra` | `cand-dsh-codex-ultra-v1` | `cand-dsh-codex-ultra-v2` |
|---|---:|---:|---:|
| **Pass Rate** | **73.33%** (22/30) | **76.67%** (23/30) | **83.33%** (25/30) |
| Timeout Rate | 0.00% (0/30) | 0.00% (0/30) | 0.00% (0/30) |
| Median Agent Time (s) | 135.6s | 172.1s | 186.0s |
| Mean Agent Time (s) | 210.2s | 272.8s | 246.7s |
| Total Input Tokens | 12,687,690 | 42,324,812 | 57,685,805 |
| Total Output Tokens | 114,119 | 513,555 | 805,169 |
| Cache Hit Rate | 95.83% | 95.45% | 95.42% |
| Total Agent Steps | 387 | 918 | 718 |
| Total Tool Calls | 414 | 847 | 668 |

## 3. Per-Dimension Pass Rate Breakdown

| Dimension | Tasks | `ref-codex-ultra` | `cand-dsh-codex-ultra-v1` | `cand-dsh-codex-ultra-v2` |
|---|---:|---:|---:|---:|
| `daemon_and_interactive_pty` | 4 | 2/4 (50.0%) | 1/4 (25.0%) | 4/4 (100.0%) |
| `multi_file_build_and_cli` | 5 | 4/5 (80.0%) | 5/5 (100.0%) | 4/5 (80.0%) |
| `test_repair_and_algorithmic_loop` | 5 | 4/5 (80.0%) | 5/5 (100.0%) | 5/5 (100.0%) |
| `large_file_and_patch_efficiency` | 3 | 3/3 (100.0%) | 3/3 (100.0%) | 3/3 (100.0%) |
| `complex_patch_and_multi_file_debug` | 5 | 4/5 (80.0%) | 3/5 (60.0%) | 3/5 (60.0%) |
| `scientific_and_data_pipeline` | 3 | 2/3 (66.7%) | 2/3 (66.7%) | 2/3 (66.7%) |
| `multimodal_and_reasoning` | 2 | 2/2 (100.0%) | 2/2 (100.0%) | 2/2 (100.0%) |
| `regression_guard_and_storage_cpp` | 3 | 1/3 (33.3%) | 2/3 (66.7%) | 2/3 (66.7%) |

## 4. Per-Task Results & Trajectory Metrics

| # | Task | Dimension | `ref-codex-ultra` (Outcome / Time / Steps / OutTok) | `cand-dsh-codex-ultra-v1` (Outcome / Time / Steps / OutTok) | `cand-dsh-codex-ultra-v2` (Outcome / Time / Steps / OutTok) |
|---:|---|---|---|---|---|
| 1 | `hf-model-inference` | `daemon_and_interactive_pty` | **PASS** (77s, 6 st, 2,048 tok) | **FAIL** (97s, 19 st, 6,983 tok) | **PASS** (122s, 15 st, 9,580 tok) |
| 2 | `kv-store-grpc` | `daemon_and_interactive_pty` | **FAIL** (47s, 5 st, 690 tok) | **PASS** (98s, 19 st, 5,292 tok) | **PASS** (69s, 10 st, 4,755 tok) |
| 3 | `pypi-server` | `daemon_and_interactive_pty` | **FAIL** (111s, 10 st, 1,395 tok) | **FAIL** (113s, 19 st, 5,391 tok) | **PASS** (99s, 14 st, 9,038 tok) |
| 4 | `pytorch-model-cli` | `multi_file_build_and_cli` | **FAIL** (133s, 7 st, 2,092 tok) | **PASS** (133s, 19 st, 9,048 tok) | **FAIL** (200s, 25 st, 20,889 tok) |
| 5 | `adaptive-rejection-sampler` | `test_repair_and_algorithmic_loop` | **PASS** (397s, 13 st, 9,085 tok) | **PASS** (502s, 54 st, 25,606 tok) | **PASS** (605s, 28 st, 80,675 tok) |
| 6 | `gcode-to-text` | `large_file_and_patch_efficiency` | **PASS** (77s, 13 st, 1,477 tok) | **PASS** (77s, 20 st, 6,169 tok) | **PASS** (77s, 15 st, 5,431 tok) |
| 7 | `wal-recovery-ordering` | `complex_patch_and_multi_file_debug` | **PASS** (194s, 13 st, 6,362 tok) | **FAIL** (351s, 24 st, 29,179 tok) | **PASS** (315s, 23 st, 42,982 tok) |
| 8 | `tune-mjcf` | `test_repair_and_algorithmic_loop` | **PASS** (165s, 14 st, 1,478 tok) | **PASS** (115s, 17 st, 6,977 tok) | **PASS** (163s, 27 st, 13,061 tok) |
| 9 | `mailman` | `daemon_and_interactive_pty` | **PASS** (254s, 17 st, 3,383 tok) | **FAIL** (454s, 55 st, 28,154 tok) | **PASS** (290s, 30 st, 25,443 tok) |
| 10 | `model-extraction-relu-logits` | `test_repair_and_algorithmic_loop` | **FAIL** (82s, 5 st, 2,110 tok) | **PASS** (415s, 29 st, 28,055 tok) | **PASS** (292s, 16 st, 29,421 tok) |
| 11 | `roy-polymorph-cn` | `scientific_and_data_pipeline` | **FAIL** (78s, 4 st, 700 tok) | **FAIL** (174s, 22 st, 13,393 tok) | **FAIL** (102s, 11 st, 13,265 tok) |
| 12 | `batched-eval-parity` | `complex_patch_and_multi_file_debug` | **FAIL** (329s, 24 st, 10,837 tok) | **PASS** (538s, 54 st, 29,592 tok) | **FAIL** (381s, 39 st, 77,369 tok) |
| 13 | `large-scale-text-editing` | `large_file_and_patch_efficiency` | **PASS** (106s, 6 st, 1,564 tok) | **PASS** (169s, 20 st, 11,908 tok) | **PASS** (113s, 16 st, 7,928 tok) |
| 14 | `rstan-to-pystan` | `multi_file_build_and_cli` | **PASS** (376s, 19 st, 3,669 tok) | **PASS** (391s, 42 st, 21,510 tok) | **PASS** (321s, 33 st, 27,706 tok) |
| 15 | `cancel-async-tasks` | `complex_patch_and_multi_file_debug` | **PASS** (65s, 5 st, 895 tok) | **PASS** (139s, 14 st, 11,142 tok) | **PASS** (102s, 14 st, 9,212 tok) |
| 16 | `sqlite-with-gcov` | `multi_file_build_and_cli` | **PASS** (95s, 11 st, 1,683 tok) | **PASS** (127s, 21 st, 5,809 tok) | **PASS** (120s, 17 st, 7,007 tok) |
| 17 | `mteb-leaderboard` | `scientific_and_data_pipeline` | **PASS** (161s, 33 st, 6,625 tok) | **PASS** (350s, 53 st, 14,317 tok) | **PASS** (181s, 33 st, 17,247 tok) |
| 18 | `caffe-cifar-10` | `multi_file_build_and_cli` | **PASS** (660s, 20 st, 12,881 tok) | **PASS** (386s, 52 st, 26,583 tok) | **PASS** (456s, 59 st, 67,065 tok) |
| 19 | `sam-cell-seg` | `scientific_and_data_pipeline` | **PASS** (387s, 17 st, 3,284 tok) | **PASS** (584s, 48 st, 35,021 tok) | **PASS** (467s, 32 st, 42,568 tok) |
| 20 | `schemelike-metacircular-eval` | `complex_patch_and_multi_file_debug` | **PASS** (969s, 31 st, 13,244 tok) | **PASS** (1018s, 78 st, 70,695 tok) | **PASS** (954s, 61 st, 96,576 tok) |
| 21 | `regex-log` | `large_file_and_patch_efficiency` | **PASS** (78s, 3 st, 1,422 tok) | **PASS** (83s, 12 st, 4,735 tok) | **PASS** (100s, 10 st, 10,516 tok) |
| 22 | `path-tracing-reverse` | `multi_file_build_and_cli` | **PASS** (107s, 6 st, 1,664 tok) | **PASS** (111s, 23 st, 5,036 tok) | **PASS** (115s, 19 st, 13,974 tok) |
| 23 | `dna-assembly` | `test_repair_and_algorithmic_loop` | **PASS** (213s, 19 st, 3,474 tok) | **PASS** (307s, 37 st, 16,907 tok) | **PASS** (341s, 33 st, 29,986 tok) |
| 24 | `pytorch-model-recovery` | `test_repair_and_algorithmic_loop` | **PASS** (138s, 11 st, 2,241 tok) | **PASS** (121s, 14 st, 10,171 tok) | **PASS** (127s, 14 st, 11,088 tok) |
| 25 | `chess-best-move` | `multimodal_and_reasoning` | **PASS** (74s, 7 st, 2,530 tok) | **PASS** (170s, 26 st, 5,946 tok) | **PASS** (91s, 18 st, 5,282 tok) |
| 26 | `embedding-drift-monitor` | `complex_patch_and_multi_file_debug` | **PASS** (243s, 15 st, 5,240 tok) | **FAIL** (337s, 48 st, 32,094 tok) | **FAIL** (302s, 31 st, 52,186 tok) |
| 27 | `code-from-image` | `multimodal_and_reasoning` | **PASS** (24s, 4 st, 266 tok) | **PASS** (28s, 7 st, 1,405 tok) | **PASS** (31s, 7 st, 1,385 tok) |
| 28 | `mvcc-lsm-compaction` | `regression_guard_and_storage_cpp` | **PASS** (169s, 10 st, 2,965 tok) | **PASS** (202s, 22 st, 16,961 tok) | **PASS** (191s, 16 st, 18,686 tok) |
| 29 | `dna-insert` | `regression_guard_and_storage_cpp` | **FAIL** (118s, 14 st, 4,197 tok) | **FAIL** (130s, 20 st, 8,460 tok) | **PASS** (230s, 21 st, 19,960 tok) |
| 30 | `video-processing` | `regression_guard_and_storage_cpp` | **FAIL** (382s, 25 st, 4,618 tok) | **PASS** (463s, 30 st, 21,016 tok) | **FAIL** (445s, 31 st, 34,888 tok) |

## 5. Tool Call Distribution

### `ref-codex-ultra`
- `exec`: 273
- `send_message`: 120
- `spawn_agent`: 17
- `followup_task`: 2
- `wait_agent`: 2

### `cand-dsh-codex-ultra-v1`
- `exec`: 566
- `send_message`: 131
- `spawn_agent`: 53
- `list_agents`: 50
- `wait_agent`: 23
- `followup_task`: 20
- `sleep`: 2
- `wait`: 2

### `cand-dsh-codex-ultra-v2`
- `exec`: 471
- `send_message`: 116
- `spawn_agent`: 51
- `followup_task`: 18
- `wait_agent`: 9
- `list_agents`: 1
- `request_user_input_async`: 1
- `sleep`: 1

