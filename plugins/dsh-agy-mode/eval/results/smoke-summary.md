# FrontierHarness 30-Task Controlled Evaluation Summary (`gemini-4-hydrogen`)

## 1. Unified Experimental Protocol

- **Dataset**: `frontier-harness-eval/frontier-harness-eval@v1.1.0` (30 high-discrimination Linux tasks)
- **Model & Endpoint**: `gemini-4-hydrogen` (`reasoning_effort=xhigh`) via `http://localhost:4141/v1` (`agy-native` bridged via `http://host.docker.internal:4142`)
- **Concurrency & Timeout Cap**: `n <= 6`, container-native execution (`max_agent_timeout_sec=1800s`)

## 2. Aggregate Scorecard

| Metric | `agy-native` | `dsh-creator` |
|---|---:|---:|
| **Pass Rate** | **100.00%** (1/1) | **100.00%** (1/1) |
| Timeout Rate | 0.00% (0/1) | 0.00% (0/1) |
| Non-Zero Token Trials | 1/1 | 1/1 |
| Job Wall-Clock Time (s) | 45.64s | 39.28s |
| Median Agent Time (s) | 25.0s | 18.6s |
| Mean Agent Time (s) | 25.0s | 18.6s |
| P90 Agent Time (s) | 24.98s | 18.65s |
| Mean Latency / Step (s) | 4.16s | 4.66s |
| Co-Passed Latency Ratio vs `agy-native` | n=1, med `1.000x`, geomean `1.000x` (24.98s vs 24.98s) | n=1, med `0.747x`, geomean `0.747x` (18.65s vs 24.98s) |
| Total Input Tokens | 69,495 | 39,131 |
| Total Output Tokens | 2,880 | 1,701 |
| Cache Hit Rate | 78.60% | 76.61% |
| Total Agent Steps | 6 | 4 |
| Total Tool Calls | 6 | 3 |

## 3. Per-Dimension Pass Rate Breakdown

| Dimension | Tasks | `agy-native` | `dsh-creator` |
|---|---:|---:|---:|
| `daemon_and_interactive_pty` | 4 | 0/0 (0.0%) | 0/0 (0.0%) |
| `multi_file_build_and_cli` | 5 | 0/0 (0.0%) | 0/0 (0.0%) |
| `test_repair_and_algorithmic_loop` | 5 | 0/0 (0.0%) | 0/0 (0.0%) |
| `large_file_and_patch_efficiency` | 3 | 0/0 (0.0%) | 0/0 (0.0%) |
| `complex_patch_and_multi_file_debug` | 5 | 0/0 (0.0%) | 0/0 (0.0%) |
| `scientific_and_data_pipeline` | 3 | 0/0 (0.0%) | 0/0 (0.0%) |
| `multimodal_and_reasoning` | 2 | 1/1 (100.0%) | 1/1 (100.0%) |
| `regression_guard_and_storage_cpp` | 3 | 0/0 (0.0%) | 0/0 (0.0%) |

## 4. Per-Task Results & Trajectory Metrics

| # | Task | Dimension | `agy-native` (Outcome / Time / Steps / OutTok) | `dsh-creator` (Outcome / Time / Steps / OutTok) |
|---:|---|---|---|---|
| 1 | `hf-model-inference` | `daemon_and_interactive_pty` | N/A | N/A |
| 2 | `kv-store-grpc` | `daemon_and_interactive_pty` | N/A | N/A |
| 3 | `pypi-server` | `daemon_and_interactive_pty` | N/A | N/A |
| 4 | `pytorch-model-cli` | `multi_file_build_and_cli` | N/A | N/A |
| 5 | `adaptive-rejection-sampler` | `test_repair_and_algorithmic_loop` | N/A | N/A |
| 6 | `gcode-to-text` | `large_file_and_patch_efficiency` | N/A | N/A |
| 7 | `wal-recovery-ordering` | `complex_patch_and_multi_file_debug` | N/A | N/A |
| 8 | `tune-mjcf` | `test_repair_and_algorithmic_loop` | N/A | N/A |
| 9 | `mailman` | `daemon_and_interactive_pty` | N/A | N/A |
| 10 | `model-extraction-relu-logits` | `test_repair_and_algorithmic_loop` | N/A | N/A |
| 11 | `roy-polymorph-cn` | `scientific_and_data_pipeline` | N/A | N/A |
| 12 | `batched-eval-parity` | `complex_patch_and_multi_file_debug` | N/A | N/A |
| 13 | `large-scale-text-editing` | `large_file_and_patch_efficiency` | N/A | N/A |
| 14 | `rstan-to-pystan` | `multi_file_build_and_cli` | N/A | N/A |
| 15 | `cancel-async-tasks` | `complex_patch_and_multi_file_debug` | N/A | N/A |
| 16 | `sqlite-with-gcov` | `multi_file_build_and_cli` | N/A | N/A |
| 17 | `mteb-leaderboard` | `scientific_and_data_pipeline` | N/A | N/A |
| 18 | `caffe-cifar-10` | `multi_file_build_and_cli` | N/A | N/A |
| 19 | `sam-cell-seg` | `scientific_and_data_pipeline` | N/A | N/A |
| 20 | `schemelike-metacircular-eval` | `complex_patch_and_multi_file_debug` | N/A | N/A |
| 21 | `regex-log` | `large_file_and_patch_efficiency` | N/A | N/A |
| 22 | `path-tracing-reverse` | `multi_file_build_and_cli` | N/A | N/A |
| 23 | `dna-assembly` | `test_repair_and_algorithmic_loop` | N/A | N/A |
| 24 | `pytorch-model-recovery` | `test_repair_and_algorithmic_loop` | N/A | N/A |
| 25 | `chess-best-move` | `multimodal_and_reasoning` | N/A | N/A |
| 26 | `embedding-drift-monitor` | `complex_patch_and_multi_file_debug` | N/A | N/A |
| 27 | `code-from-image` | `multimodal_and_reasoning` | **PASS** (25s, 6 st, 2,880 tok) | **PASS** (19s, 4 st, 1,701 tok) |
| 28 | `mvcc-lsm-compaction` | `regression_guard_and_storage_cpp` | N/A | N/A |
| 29 | `dna-insert` | `regression_guard_and_storage_cpp` | N/A | N/A |
| 30 | `video-processing` | `regression_guard_and_storage_cpp` | N/A | N/A |

## 5. Tool Call Distribution

### `agy-native`
- `run_command`: 3
- `read_file`: 2
- `write_file`: 1

### `dsh-creator`
- `bash`: 2
- `read_image`: 1

