# FrontierHarness 30-Task Local Evaluation Suite

This directory hosts the controlled local FrontierHarness v1.1 evaluation harness used to benchmark:

1. **Reference (`codex`)**: Official OpenAI Codex CLI (`0.164.0`, `--enable unified_exec`, `reasoning_effort=high`, `apply_patch` V4A, container-native execution).
2. **Baseline (`dsh-creator`)**: DeepSeek Harness (`0.2.2-rc.1`) Creator / `preset-cordis` mode (`eval/dsh-creator-headless.patch.yml`).
3. **Candidate (`dsh-codex`)**: DeepSeek Harness custom Codex-aligned mode (`@local/dsh-codex-mode` via `headless.patch.yml`).

## Controlled Experimental Protocol

All evaluated harnesses share strictly identical environment and model settings:

- **Dataset**: `frontier-harness-eval/frontier-harness-eval@v1.1.0` exported locally under `eval/datasets/frontier-harness-eval/`
- **Sampled Benchmark**: 30 high-discrimination Linux tasks documented in `eval/selected-30-tasks.json` (and listed in `eval/tasks-30.txt`)
- **Model Endpoint**: Host `http://localhost:4141/v1` mapped into containers as `http://host.docker.internal:4141/v1` via `eval/harbor-local-proxy.yaml`
- **API Protocol & Credentials**: OpenAI Responses API (`/v1/responses`), API Key `sk-1234`
- **Model & Reasoning**: `gpt-6-luna`, `reasoning_effort = high`
- **Container Sandbox**: Inner OS sandboxes and interactive approval prompts disabled inside isolated per-trial Docker containers (`--dangerously-bypass-approvals-and-sandbox` for Codex CLI; `--permission-mode danger-full-access --approval-policy never` for DSH)
- **Timeout Cap**: `min(task.toml agent.timeout_sec, 1800s)` enforced identically via Harbor `max_timeout_sec: 1800.0`

## Directory Layout

- `selected-30-tasks.json` — Scientific sampling methodology, stratification rationale across 8 engineering dimensions, and full metadata for all 30 tasks.
- `tasks-30.txt` — Newline-separated list of the 30 selected task IDs.
- `run_eval.py` — Unified Harbor `0.22.0` job generator and runner supporting `--target {codex,dsh-creator,dsh-codex}`.
- `dsh_harbor_agent.py` — Harbor `BaseInstalledAgent` adapters (`CodexReferenceAgent`, `DshCreatorAgent`, `DshCodexAgent`) with timeout-safe trajectory recovery, zstd session log decompression (`dsh-session.jsonl`), and ATIF v1.7 `trajectory.json` conversion.
- `dsh-creator-headless.patch.yml` & `creator-dev-context.mjs` — Exact reproduction of DSH Creator (`preset-cordis`) tool surface and system prompt sections on `dsh --profile headless`.
- `local-proxy.patch.yml` — `dsh-llm-pi-ai` (`openai-responses`) routing patch for `gpt-6-luna`.
- `codex-config.toml` — Codex CLI provider configuration (`wire_api = "responses"`, `supports_websockets = false`, background plugin git-cloning disabled).
- `harbor-local-proxy.yaml` — Docker Compose overlay mapping `host.docker.internal` to `host-gateway`.
- `summarize_results.py` — Aggregates Harbor `result.json` + ATIF `trajectory.json` across jobs into structured JSON and Markdown comparison tables.
- `results/` — Saved Harbor job runs (`ref-codex-30/`, `base-dsh-creator-30/`, etc.) containing per-trial `result.json`, verifier outputs, and full conversation/tool trajectories.

## Usage

```bash
# 1. Run Reference (OpenAI Codex CLI) on all 30 tasks
python3 eval/run_eval.py \
  --target codex --job-name ref-codex-30 -n 6

# 2. Run Baseline (DSH Creator / cordis mode) on all 30 tasks
python3 eval/run_eval.py \
  --target dsh-creator --job-name base-dsh-creator-30 -n 6

# 3. Run Candidate (DSH Codex mode) on all 30 tasks
python3 eval/run_eval.py \
  --target dsh-codex --job-name cand-dsh-codex-v1-30 -n 6

# 4. Generate side-by-side summary report
python3 eval/summarize_results.py \
  --job codex=eval/results/ref-codex-30 \
  --job dsh-creator=eval/results/base-dsh-creator-30 \
  --json-out eval/results/baseline-comparison.json \
  --md-out eval/results/baseline-comparison.md
```

## GPT-6.3 Ultra / Persistent wire comparison

See [FrontierHarness mode report](results/frontier-modes-10.md). For this comparison use
`eval/tasks-10-modes.txt` for all jobs. This is a separate ten-task manifest. The
older task list and reports are historical.

Run from the plugin directory with Harbor 0.22.0, Docker, DSH 0.2.3-alpha.4,
Codex CLI 0.177.4, and the local Responses endpoint. Set `DSH_EVAL_BUNDLE` to a
frozen directory containing `src/`, `package.json`, `headless.patch.yml`, and
`eval/local-proxy.patch.yml` at the desired revision. This keeps prior results,
test fixtures and the evaluator out of the task mount. Use the same version of
the runner for all groups. Use an absolute jobs directory outside the bundle.
Run at most two jobs concurrently with three trials per job. The bridge limits
open upstream inference sockets to the configured trial count per job.

```bash
python3 eval/run_eval.py --target codex --job-name codex-ultra --reasoning-effort ultra --tasks-file eval/tasks-10-modes.txt --jobs-dir /tmp/frontier-modes -n 3
python3 eval/run_eval.py --target dsh-codex --job-name dsh-codex-ultra --reasoning-effort ultra --tasks-file eval/tasks-10-modes.txt --jobs-dir /tmp/frontier-modes -n 3
```

Use `persistent` instead of `ultra` in both the job name and the effort for the
second pair. Repeat the two DSH jobs with the repaired bundle, appending `-fixed`
to the job names. Keep all six directories. To compare the captures:

```bash
python3 eval/audit_frontier_wire.py /tmp/frontier-modes --out /tmp/frontier-report.json
```

The audit requires a complete set of matching task checksums, a single attempt
per task, and the bridge's recorded response item metadata. It reports the old
DSH failures as negative controls and checks the repaired runs against each
mode's native CLI reference. It keeps task rewards and protocol checks separate.
