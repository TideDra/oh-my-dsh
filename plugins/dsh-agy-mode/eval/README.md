# FrontierHarness 30-Task Controlled Evaluation Suite (`gemini-4-hydrogen`)

This directory hosts the controlled local FrontierHarness v1.1 evaluation harness used to benchmark:

1. **Reference (`agy-native`)**: Official closed-source Google Antigravity CLI (`agy 1.5.9`), connected to `gemini-4-hydrogen` (`--effort xhigh`) through the lossless bidirectional Gemini v1beta <-> OpenAI `/v1/chat/completions` streaming gateway (`eval/gemini-bridge-proxy.mjs`).
2. **Baseline (`dsh-creator`)**: DeepSeek Harness (`0.2.2-rc.1`) Creator / `preset-cordis` mode (`eval/dsh-creator-headless.patch.yml`).
3. **Candidate (`dsh-agy`)**: DeepSeek Harness 1:1 Antigravity replica (`@local/dsh-agy-mode` via `headless.patch.yml`).

## Controlled Experimental Protocol

All evaluated harnesses share strictly identical environment, dataset, concurrency, and model settings:

- **Dataset**: `frontier-harness-eval/frontier-harness-eval@v1.1.0` symlinked to the pre-cached export at `../dsh-codex-mode/eval/datasets/frontier-harness-eval` (zero duplicate downloads; pre-pulled Docker images reused directly).
- **Sampled Benchmark**: 30 high-discrimination Linux tasks documented in `eval/selected-30-tasks.json` (and listed in `eval/tasks-30.txt`).
- **Model & Reasoning**: `gemini-4-hydrogen`, `reasoning_effort = xhigh` (`thinkingLevel: "XHIGH"` in Gemini v1beta -> `reasoning_effort: "xhigh"` on `/v1/chat/completions`), API Key `sk-1234`.
- **Endpoints & Protocol**:
  - `dsh-creator` & `dsh-agy`: `http://host.docker.internal:4141/v1` (`openai-completions` SSE via `eval/local-proxy.patch.yml`).
  - `agy-native`: `GOOGLE_GEMINI_BASE_URL=http://host.docker.internal:4142/trial/<trial_id>` -> `eval/gemini-bridge-proxy.mjs` -> `http://127.0.0.1:4141/v1/chat/completions` (lossless streaming SSE conversion).
- **Concurrency Cap**: Strictly `n_concurrent <= 6` (`run_eval.py` rejects `-n > 6`).
- **Container Sandbox**: Inner OS sandboxes and interactive approval prompts disabled inside isolated per-trial Docker containers (`--dangerously-skip-permissions` for `agy`; `--permission-mode danger-full-access --approval-policy never` for DSH).
- **Timeout Cap**: `min(task.toml agent.timeout_sec, 1800s)` enforced identically via Harbor `max_timeout_sec: 1800.0`.

## Directory Layout

- `gemini-bridge-proxy.mjs` — High-fidelity bidirectional Gemini `v1beta/models/{model}:streamGenerateContent` / `:generateContent` <-> OpenAI `/v1/chat/completions` streaming gateway (supports `systemInstruction`, `tools.functionDeclarations` OpenAPI schema normalization, `toolConfig`, `thinkingConfig` -> `reasoning_effort`, `thought` + `thoughtSignature`/`reasoning_opaque`, parallel `functionCall` / `role: "model"` `functionResponse`, multimodal `inlineData` + 10-image history cap, and exact `usageMetadata` without thought double-counting).
- `test-gemini-bridge.mjs` — Automated unit + live `localhost:4141` + real `agy 1.5.9` multi-step probe test suite.
- `run_eval.py` — Unified Harbor `0.22.0` job generator and runner supporting `--target {agy-native,dsh-creator,dsh-agy}` with automatic bridge lifecycle management and `<= 6` concurrency enforcement.
- `dsh_agy_harbor_agent.py` — Harbor `BaseInstalledAgent` adapters (`AgyNativeAgent`, `DshCreatorAgent`, `DshAgyAgent`) with timeout-safe `asyncio.shield` trajectory recovery, `agy 1.5.x` step transcript + `/__bridge_stats` token extraction, DSH zstd session log decompression, and ATIF v1.7 `trajectory.json` export.
- `dsh-creator-headless.patch.yml` & `creator-dev-context.mjs` — Exact reproduction of DSH Creator (`preset-cordis`) on `dsh --profile headless`.
- `local-proxy.patch.yml` — `dsh-llm-pi-ai` (`openai-completions` SSE) routing patch for `gemini-4-hydrogen`.
- `docker-proxy-bridge.mjs` & `harbor-local-proxy.yaml` — Docker host-gateway bridge (`172.17.0.1:4141` -> `127.0.0.1:4141`).
- `summarize_results.py` — Aggregates Harbor `result.json` + ATIF `trajectory.json` into JSON and Markdown scorecards (including Job wall-clock, Co-Passed latency ratios, per-dimension pass rates, and tool distributions).

## Usage

```bash
# 0. Verify Gemini <-> OpenAI bridge gateway unit & live agy tests
node eval/test-gemini-bridge.mjs

# 1. Run Reference (Official closed-source Google `agy` CLI) on all 30 tasks
python3 eval/run_eval.py \
  --target agy-native --job-name ref-agy-hydrogen-30 -n 6

# 2. Run Baseline (DSH Creator / preset-cordis) on all 30 tasks
python3 eval/run_eval.py \
  --target dsh-creator --job-name base-dsh-creator-hydrogen-30 -n 6

# 3. Run Candidate (@local/dsh-agy-mode) on all 30 tasks
python3 eval/run_eval.py \
  --target dsh-agy --job-name cand-dsh-agy-v1-hydrogen-30 -n 6

# 4. Generate side-by-side scorecard (first --job is the Co-Passed latency reference)
python3 eval/summarize_results.py \
  --job agy-native=eval/results/ref-agy-hydrogen-30 \
  --job dsh-creator=eval/results/base-dsh-creator-hydrogen-30 \
  --job dsh-agy=eval/results/cand-dsh-agy-v1-hydrogen-30 \
  --json-out eval/results/round1-summary.json \
  --md-out eval/results/round1-summary.md
```
