# FrontierHarness 30-Task Controlled Evaluation Summary

## 1. Unified Experimental Protocol

- **Dataset**: `frontier-harness-eval/frontier-harness-eval@v1.1.0` (30 high-discrimination tasks)
- **Model & Endpoint**: `gpt-6-luna` via `http://localhost:4141/v1` (`openai-responses`, `reasoning_effort=high`)
- **Sandbox & Timeout Cap**: Container-native execution (`max_agent_timeout_sec=1800s`)

## 2. Aggregate Scorecard

| Metric | `codex` | `dsh-codex` |
|---|---:|---:|
| **Pass Rate** | **90.00%** (9/10) | **80.00%** (8/10) |
| Timeout Rate | 0.00% (0/10) | 10.00% (1/10) |
| Median Agent Time (s) | 66.8s | 89.3s |
| Mean Agent Time (s) | 88.5s | 308.1s |
| Total Input Tokens | 2,326,726 | 3,377,846 |
| Total Output Tokens | 36,231 | 132,414 |
| Cache Hit Rate | 95.21% | 93.81% |
| Total Agent Steps | 142 | 133 |
| Total Tool Calls | 132 | 124 |

## 3. Per-Dimension Pass Rate Breakdown

| Dimension | Tasks | `codex` | `dsh-codex` |
|---|---:|---:|---:|
| `daemon_and_interactive_pty` | 4 | 2/2 (100.0%) | 2/2 (100.0%) |
| `multi_file_build_and_cli` | 5 | 1/2 (50.0%) | 1/2 (50.0%) |
| `test_repair_and_algorithmic_loop` | 5 | 1/1 (100.0%) | 1/1 (100.0%) |
| `large_file_and_patch_efficiency` | 3 | 1/1 (100.0%) | 0/1 (0.0%) |
| `complex_patch_and_multi_file_debug` | 5 | 1/1 (100.0%) | 1/1 (100.0%) |
| `scientific_and_data_pipeline` | 3 | 1/1 (100.0%) | 1/1 (100.0%) |
| `multimodal_and_reasoning` | 2 | 1/1 (100.0%) | 1/1 (100.0%) |
| `regression_guard_and_storage_cpp` | 3 | 1/1 (100.0%) | 1/1 (100.0%) |

## 4. Per-Task Results & Trajectory Metrics

| # | Task | Dimension | `codex` (Outcome / Time / Steps / OutTok) | `dsh-codex` (Outcome / Time / Steps / OutTok) |
|---:|---|---|---|---|
| 1 | `hf-model-inference` | `daemon_and_interactive_pty` | **PASS** (54s, 10 st, 2,275 tok) | **PASS** (56s, 10 st, 2,777 tok) |
| 2 | `kv-store-grpc` | `daemon_and_interactive_pty` | N/A | N/A |
| 3 | `pypi-server` | `daemon_and_interactive_pty` | **PASS** (45s, 12 st, 1,768 tok) | **PASS** (48s, 8 st, 2,048 tok) |
| 4 | `pytorch-model-cli` | `multi_file_build_and_cli` | **FAIL** (73s, 15 st, 3,278 tok) | **FAIL** (72s, 11 st, 3,769 tok) |
| 5 | `adaptive-rejection-sampler` | `test_repair_and_algorithmic_loop` | **PASS** (287s, 25 st, 16,126 tok) | **PASS** (353s, 30 st, 18,942 tok) |
| 6 | `gcode-to-text` | `large_file_and_patch_efficiency` | N/A | N/A |
| 7 | `wal-recovery-ordering` | `complex_patch_and_multi_file_debug` | N/A | N/A |
| 8 | `tune-mjcf` | `test_repair_and_algorithmic_loop` | N/A | N/A |
| 9 | `mailman` | `daemon_and_interactive_pty` | N/A | N/A |
| 10 | `model-extraction-relu-logits` | `test_repair_and_algorithmic_loop` | N/A | N/A |
| 11 | `roy-polymorph-cn` | `scientific_and_data_pipeline` | N/A | N/A |
| 12 | `batched-eval-parity` | `complex_patch_and_multi_file_debug` | N/A | N/A |
| 13 | `large-scale-text-editing` | `large_file_and_patch_efficiency` | **PASS** (120s, 14 st, 2,526 tok) | **TIMEOUT** (1200s, 6 st, 1,110 tok) |
| 14 | `rstan-to-pystan` | `multi_file_build_and_cli` | N/A | N/A |
| 15 | `cancel-async-tasks` | `complex_patch_and_multi_file_debug` | **PASS** (31s, 5 st, 1,658 tok) | **PASS** (39s, 5 st, 1,823 tok) |
| 16 | `sqlite-with-gcov` | `multi_file_build_and_cli` | **PASS** (61s, 13 st, 1,310 tok) | **PASS** (868s, 12 st, 74,667 tok) |
| 17 | `mteb-leaderboard` | `scientific_and_data_pipeline` | **PASS** (110s, 25 st, 3,603 tok) | **PASS** (326s, 28 st, 23,014 tok) |
| 18 | `caffe-cifar-10` | `multi_file_build_and_cli` | N/A | N/A |
| 19 | `sam-cell-seg` | `scientific_and_data_pipeline` | N/A | N/A |
| 20 | `schemelike-metacircular-eval` | `complex_patch_and_multi_file_debug` | N/A | N/A |
| 21 | `regex-log` | `large_file_and_patch_efficiency` | N/A | N/A |
| 22 | `path-tracing-reverse` | `multi_file_build_and_cli` | N/A | N/A |
| 23 | `dna-assembly` | `test_repair_and_algorithmic_loop` | N/A | N/A |
| 24 | `pytorch-model-recovery` | `test_repair_and_algorithmic_loop` | N/A | N/A |
| 25 | `chess-best-move` | `multimodal_and_reasoning` | N/A | N/A |
| 26 | `embedding-drift-monitor` | `complex_patch_and_multi_file_debug` | N/A | N/A |
| 27 | `code-from-image` | `multimodal_and_reasoning` | **PASS** (11s, 5 st, 342 tok) | **PASS** (12s, 4 st, 431 tok) |
| 28 | `mvcc-lsm-compaction` | `regression_guard_and_storage_cpp` | N/A | N/A |
| 29 | `dna-insert` | `regression_guard_and_storage_cpp` | **PASS** (94s, 18 st, 3,345 tok) | **PASS** (106s, 19 st, 3,833 tok) |
| 30 | `video-processing` | `regression_guard_and_storage_cpp` | N/A | N/A |

## 5. Tool Call Distribution

### `codex`
- `exec`: 132

### `dsh-codex`
- `exec`: 124

