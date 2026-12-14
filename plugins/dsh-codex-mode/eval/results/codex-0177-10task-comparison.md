# Codex CLI 0.177.4 vs `dsh-codex-mode` 0.177.4 — FrontierHarness 10-Task Controlled Evaluation & `/v1/responses` Wire-Fidelity Report

## 1. Executive Summary

We conducted a controlled, parallel 10-task side-by-side evaluation of **native OpenAI `codex-cli 0.177.4`** (`codex-01774-10`) and **worktree `dsh-codex-mode 0.177.4`** (`dsh-codex-01774-10`) on FrontierHarness v1.1 (`gpt-6.3-astra`, `reasoning_effort=high`, `http://localhost:4141/v1`, 3 concurrent trials per job, verified peak recorded concurrency across both jobs = **6**) inside isolated Docker containers. All **276/276** `/v1/responses` HTTP requests returned status **200** with zero recorded HTTP/SSE errors (**142 completed** native streams; **133 completed + 1 incomplete** DSH streams).

### Key Findings

1. **Pass Rate & Core Parity**:
   - **Native `codex-cli 0.177.4`**: **9/10 PASS (90.00%)**, 0 timeouts, median agent time **66.83s**, mean **88.52s**, total job wall time **456.53s (7m 37s)**.
   - **Worktree `dsh-codex-mode 0.177.4`**: **8/10 PASS (80.00%)**, 1 timeout (`large-scale-text-editing`), median agent time **89.30s**, mean **308.11s**, total job wall time **1,856.20s (30m 56s)**.
   - Both harnesses failed `pytorch-model-cli` identically (`5 passed, 1 failed: test_cli_tool_output`, in 72.88s vs 72.40s).
   - **Byte-identical base prompt**: `GPT_6_BASE_INSTRUCTIONS` (**18,141 Unicode characters / 18,161 UTF-8 bytes**), `<permissions instructions>` (**278 bytes**), `<multi_agent_mode>` (**271 bytes**), and 9 of 11 shared tool descriptions are **100% byte-for-byte identical**.

2. **Observed Drivers of the 3 Major Latency/Timeout Regressions (`large-scale-text-editing`, `sqlite-with-gcov`, `mteb-leaderboard`)**:
   - Inter-call request gaps (`172.74s` native vs `121.42s` DSH across all 10 tasks) show no evidence of a PTY hang, `yield_time_ms` stall, or CodeMode IPC deadlock on these trials.
   - Instead, the bulk of the excess agent execution time occurred inside **3 single-turn API generation streams** (`3/134` DSH calls vs `0/142` native calls) that emitted **128,000 / 73,298 / 18,182 output tokens**:
     - `large-scale-text-editing` call #7: ran **1,412.0s** and reached **128,000 output tokens** (`incomplete`, `max-tokens`), continuing **267.39s** past the 1,200.18s agent timeout, followed by a **583.67s** post-timeout trial teardown/verifier tail (total trial 1,785.83s).
     - `sqlite-with-gcov` call #1: ran **808.1s** and emitted **73,298 output tokens**, degenerating into a 146,628-char ` . . . .` repetition loop inside JSON-encoded `exec` arguments (`{"code": "..."}`); calls #2–12 finished in 59.9s (vs native's 60.78s total) and passed.
     - `mteb-leaderboard` call #19: ran **204.3s** and emitted **18,182 output tokens** with malformed JSON `{"code":"text(await tools.write_stdin({session_id:16,chars:"}` (unescaped `"`); the other 27 calls finished in 121.4s (vs native's 109.72s total) and passed.
   - **Calibrated Causal Assessment**: Exposing `exec` as a JSON-escaped `type: "function"` (`{"code": "..."}`) rather than native `codex-cli 0.177.4`'s freeform `type: "custom"` Lark grammar, alongside missing `text.verbosity: "low"`, `reasoning.summary: "auto"` vs `reasoning.context: "all_turns"`, explicit `max_output_tokens: 128000`, and other prompt/schema/provider differences, is a **plausible leading contributor** to these 3 degeneration events. However, this single 10-task run does not causally isolate `exec` tool transport from those co-varying parameters or stochastic model variance.

---

## 2. Experimental Protocol, Capture Scope & Aggregate Scorecard

- **Dataset**: `/home/gongrui/projects/dsh-codex-mode/eval/datasets/frontier-harness-eval` (v1.1.0, 10 stratified tasks across all 8 evaluation dimensions in `eval/tasks-10.txt`; verified identical task instruction SHA-256, Docker images, timeout multiplier `1.0`, and effective timeouts of `900s`/`1200s`/`1800s` per `task.toml`, with `0` retries in both jobs).
- **Model / Effort**: `gpt-6.3-astra`, `reasoning_effort=high`, `http://localhost:4141/v1` (SSE).
- **Concurrency**: `-n 3` per job; interval sweep over all 276 recorded requests confirms **peak recorded concurrency = 6** across these two jobs (this verifies the two eval jobs stayed ≤ 6, not a host-wide cap including unrelated live DSH traffic).
- **Wire-Capture Scope**: `docker-proxy-bridge.mjs` records **parsed `/v1/responses` request JSON payloads, redacted HTTP headers, HTTP status, TTFT/total duration, response completion status, usage objects, and SSE event-type counts** per trial into `eval/results/<job>/wire-captures/<task>.jsonl`. It does **not** retain raw request bytes or full SSE response delta bodies.
- **Artifacts**:
  - Native job: `eval/results/codex-01774-10/` (`wire-captures/<task>.jsonl`, 142 calls)
  - DSH job: `eval/results/dsh-codex-01774-10/` (`wire-captures/<task>.jsonl`, 134 calls)
  - Raw `summarize_results.py` outputs: `eval/results/codex-0177-10task-summary.json`, `eval/results/codex-0177-10task-summarize-raw.md`

| Metric | Native `codex-cli 0.177.4` | Worktree `dsh-codex-mode 0.177.4` | Delta (`dsh - codex`) |
|---|---:|---:|---:|
| **Pass Rate** | **90.00%** (9/10) | **80.00%** (8/10) | -10.00pp (-1 task) |
| **Timeout Rate** | **0.00%** (0/10) | **10.00%** (1/10) | +10.00pp (+1 timeout) |
| **Job Wall Time (`-n 3`)** | **456.53s** (7m 37s) | **1,856.20s** (30m 56s) | +1,399.67s (4.07×) |
| **Median Agent Time** | **66.83s** | **89.30s** | +22.47s (1.34×) |
| **Mean Agent Time** | **88.52s** | **308.11s** | +219.58s (3.48×) |
| **Full-Wire LLM API Time (sum of 10 tasks)** | **698.84s** | **3,200.87s** *(incl. 267.39s post-timeout)* | +2,502.02s |
| **Agent-Clipped LLM API Time (sum of 10 tasks)** | **698.84s** | **2,933.48s** | +2,234.63s |
| **Inter-Request Gap Sum (overhead proxy*)** | **172.74s** | **121.42s** | -51.33s |
| **`/v1/responses` Calls & Stream Completion** | **142 HTTP 200** (142 completed) | **134 HTTP 200** (133 completed, **1 incomplete**) | -8 calls |
| **Total Agent Steps (ATIF)** | 142 | 133 | -9 |
| **Total Tool Calls (ATIF)** | 132 (`exec`: 132) | 124 (`exec`: 124) | -8 |
| **Total Input Tokens — Full Wire** | **2,326,726** | **3,391,857** | +1,065,131 (+45.8%) |
| **Total Input Tokens — Harbor ATIF** | 2,326,726 | 3,377,846 *(excludes timed-out call #7)* | +1,051,120 (+45.2%) |
| **Total Output Tokens — Full Wire** | **36,231** | **260,414** | +224,183 |
| **Total Output Tokens — Harbor ATIF** | 36,231 | 132,414 *(excludes timed-out call #7)* | +96,183 |
| **Cache Hit Rate — Full Wire** | **95.21%** (`95.2128%`, 2,215,340 / 2,326,726) | **93.78%** (`93.7783%`, 3,180,826 / 3,391,857) | -1.43pp |
| **Cache Hit Rate — Harbor ATIF** | **95.21%** (`95.2128%`) | **93.81%** (`93.8065%`, 3,168,638 / 3,377,846) | -1.41pp |

*\*Notes on accounting basis:*
- *Harbor ATIF totals for `dsh-codex` exclude the entire final timed-out turn (`large-scale-text-editing` call #7: 14,011 input tokens, 12,188 cached tokens, and 128,000 output tokens) because the session log was not flushed before timeout cleanup.*
- *Inter-request gap sums (`cur_req_start - prev_req_end`) are a proxy for inter-request tool/orchestration overhead; they exclude container startup/shutdown and agent-exit teardown and are not an isolated benchmark of local PTY/tool speed.*

---

## 3. Per-Task & Per-Dimension Comparison

### 3.1 Per-Task Side-by-Side Results

| # | Task | Dimension | `codex` Result | `codex` Agent / Wire LLM / Gap | `codex` Calls / Wire OutTok | `dsh-codex` Result | `dsh-codex` Agent / Wire LLM / Gap | `dsh-codex` Calls / Wire OutTok |
|---:|---|---|---|---|---:|---|---|---:|
| 1 | `hf-model-inference` | `daemon_and_interactive_pty` | **PASS** | 54.2s / 40.0s / 12.9s | 10 / 2,275 | **PASS** | 55.7s / 47.9s / 5.0s | 10 / 2,777 |
| 2 | `pypi-server` | `daemon_and_interactive_pty` | **PASS** | 44.8s / 34.6s / 8.8s | 12 / 1,768 | **PASS** | 47.8s / 36.6s / 8.5s | 8 / 2,048 |
| 3 | `pytorch-model-cli` | `multi_file_build_and_cli` | **FAIL** | 72.9s / 60.3s / 11.3s | 15 / 3,278 | **FAIL** | 72.4s / 57.5s / 12.4s | 11 / 3,769 |
| 4 | `sqlite-with-gcov` | `multi_file_build_and_cli` | **PASS** | 60.8s / 29.7s / 29.8s | 13 / 1,310 | **PASS** | **868.0s** / **840.2s** / 25.2s | 12 / **74,667** |
| 5 | `adaptive-rejection-sampler` | `test_repair_and_algorithmic_loop` | **PASS** | 286.7s / 271.5s / 13.9s | 25 / 16,126 | **PASS** | 353.4s / 330.0s / 20.8s | 30 / 18,942 |
| 6 | `large-scale-text-editing` | `large_file_and_patch_efficiency` | **PASS** | 120.3s / 56.2s / 62.8s | 14 / 2,526 | **TIMEOUT** | **1200.2s** / **1442.4s\*** / 22.7s | 7 / **129,110** |
| 7 | `cancel-async-tasks` | `complex_patch_and_multi_file_debug` | **PASS** | 30.6s / 28.1s / 1.0s | 5 / 1,658 | **PASS** | 39.2s / 36.0s / 0.7s | 5 / 1,823 |
| 8 | `mteb-leaderboard` | `scientific_and_data_pipeline` | **PASS** | 109.7s / 80.6s / 27.6s | 25 / 3,603 | **PASS** | **325.7s** / **302.7s** / 20.4s | 28 / **23,014** |
| 9 | `code-from-image` | `multimodal_and_reasoning` | **PASS** | 10.8s / 9.1s / 0.3s | 5 / 342 | **PASS** | 12.4s / 9.4s / 0.5s | 4 / 431 |
| 10 | `dna-insert` | `regression_guard_and_storage_cpp` | **PASS** | 94.5s / 88.9s / 4.3s | 18 / 3,345 | **PASS** | 106.2s / 98.2s / 5.2s | 19 / 3,833 |

*\*On `large-scale-text-editing`, `dsh-codex` Wire LLM Time (`1,442.4s`) is NOT a subset of Agent Time (`1,200.2s`): call #7's upstream stream continued `267.39s` past the `1,200.18s` agent timeout (agent-clipped LLM time = `1,174.98s`).*

### 3.2 Per-Dimension Pass Rate

| Evaluation Dimension | Selected | `codex-cli 0.177.4` | `dsh-codex-mode 0.177.4` |
|---|---:|---:|---:|
| `daemon_and_interactive_pty` | 2 | 2/2 (100%) | 2/2 (100%) |
| `multi_file_build_and_cli` | 2 | 1/2 (50%) | 1/2 (50%) |
| `test_repair_and_algorithmic_loop` | 1 | 1/1 (100%) | 1/1 (100%) |
| `large_file_and_patch_efficiency` | 1 | 1/1 (100%) | 0/1 (0% — timeout) |
| `complex_patch_and_multi_file_debug` | 1 | 1/1 (100%) | 1/1 (100%) |
| `scientific_and_data_pipeline` | 1 | 1/1 (100%) | 1/1 (100%) |
| `multimodal_and_reasoning` | 1 | 1/1 (100%) | 1/1 (100%) |
| `regression_guard_and_storage_cpp` | 1 | 1/1 (100%) | 1/1 (100%) |

---

## 4. Forensic Diagnosis of Latency, Timeout Lifecycle & Failure Anomalies

### 4.1 `large-scale-text-editing` (TIMEOUT at 1,200.18s, total trial 1,785.83s vs native 120.30s PASS)
- **Calls #1–6**: Completed normally with **30.407s** total API duration plus **22.667s** inter-call gaps before call #7 (**53.074s** elapsed prior to call #7; `ttft=0.2–0.9s`).
- **Call #7 & Post-Timeout Lifecycle**:
  - Call #7 started at `06:43:58Z` (`ttft=0.3s`, `input_tokens=14,011`).
  - Harbor's agent execution timeout ended at **`07:03:02.598208Z`** (`1,200.18s`, `AgentTimeoutError`).
  - However, the upstream API stream continued for another **267.389s** and finished **`incomplete`** at **`07:07:29.987Z`** (`duration=1,412.0s`, **`output_tokens=128,000`**, `reasoning_tokens=12`).
  - SSE event counts confirm `response.function_call_arguments.delta` generation up to the 128,000-token `max-tokens` limit; because raw SSE delta payloads were not retained, the exact generated argument text of call #7 is not stored.
  - When the post-timeout stream finally ended, `dsh-stream.jsonl` logged `turn_end(max-tokens)` followed by `ENOENT` on the already-removed `/logs/agent/dsh-home/sessions/.../session.v4.jsonl.zstd` path (a post-timeout session-cleanup race).
  - Harbor's total trial did not terminate until **`07:12:46.267407Z`** (**583.669s** after agent timeout), meaning unallocated post-timeout teardown/verifier time also contributed materially to the 30m 56s job wall time alongside the runaway generation stream.

### 4.2 `sqlite-with-gcov` (867.98s vs native 60.78s — 14.3× slower, PASS)
- **Anomaly at `seq=1` (`06:51:19Z`)**:
  - `ttft=0.9s`, **`duration=808.1s`**, `input_tokens=9,218`, **`output_tokens=73,298`** (`reasoning_tokens=0`).
  - Inspected `dsh-session.jsonl` and Turn-2 wire input: the `exec` `function_call` argument started normally (`{"code":"text(await tools.exec_command({cmd:`pwd; ls -la /app; ...`}))`) and then **degenerated into 146,628 characters of ` . . . . . . . .`** before terminating with ` // end "}`.
  - That single turn inflated subsequent turns' prompt size to ~82k–87k input tokens (still 98%+ cached).
- **Calls `seq=2..12`**: Completed in **59.9s** (32.1s LLM + 25.2s inter-call gaps), closely matching native `codex-cli`'s 60.78s total, and passed verification.

### 4.3 `mteb-leaderboard` (325.70s vs native 109.72s — 3.0× slower, PASS)
- **Anomaly at `seq=19` (`06:43:13Z`)**:
  - `ttft=0.3s`, **`duration=204.3s`**, `input_tokens=27,262`, **`output_tokens=18,182`** (`reasoning_tokens=0`).
  - Inspected `dsh-session.jsonl`: the `exec` `function_call` recorded malformed/truncated JSON arguments `{"code":"text(await tools.write_stdin({session_id:16,chars:"}` (unescaped `"` inside the JSON `"code"` string).
- **Calls `seq=1..18, 20..28`**: Completed in **121.4s** (98.4s LLM + 20.4s inter-call gaps), closely tracking native `codex-cli`'s 109.72s (25 calls), and passed verification.

### 4.4 `pytorch-model-cli` (Both FAIL in ~72s)
- Both native `codex-cli` (72.88s, 15 calls) and `dsh-codex-mode` (72.40s, 11 calls) passed 5/6 verifier tests and failed the exact same assertion (`test_cli_tool_output`).

### 4.5 Plausible Contributing Factors (Hypothesis, Not Isolated Single-Factor Proof)
The 3 runaway generations occurred exclusively in `dsh-codex-mode` (`3/134` calls vs `0/142` in native), and in both preserved bodies (`sqlite-with-gcov` `seq=1` and `mteb-leaderboard` `seq=19`) occurred inside `exec` JSON-string function arguments. Plausible leading contributors include:
1. **`exec` wire format**: `type: "function"` with JSON-escaped `{"code": "..."}` (requiring double/triple escaping of quotes, backticks, regexes, and heredocs) vs native `type: "custom"` with a Lark freeform text grammar (`custom_tool_call`).
2. **Generation control & reasoning parameters**: `dsh-codex-mode` omits `text: {"verbosity": "low"}`, sends `reasoning: {"effort": "high", "summary": "auto"}` instead of `{"effort": "high", "context": "all_turns"}`, and explicitly sends `max_output_tokens: 128000` (omitted by native).
3. **Co-varying prompt/schema/provider differences** and stochastic sampling variance, which cannot be fully separated without controlled ablation runs.

---

## 5. Systematic 1:1 `/v1/responses` Wire-Request Diff

### 5.1 Base Instructions (`instructions` / `GPT_6_BASE_INSTRUCTIONS`)
- **Transport**: Neither harness sets the top-level `instructions` field (absent in all 142 native and 134 DSH calls); both send `GPT_6_BASE_INSTRUCTIONS` as a `role: "developer"` message in `input`.
- **Byte-Level Diff**:
  - Native `codex-cli`: `input[1].content[0].text` = **18,141 Unicode characters / 18,161 UTF-8 bytes** (`type: "message"`, `role: "developer"`, `content: [{type: "input_text", text: ...}]`).
  - `dsh-codex-mode`: `input[0].content` = **18,141 Unicode characters / 18,161 UTF-8 bytes** (`role: "developer"`, `content: "<string>"`).
  - **Result**: **`exact_equal = True` (0 bytes different)**.

### 5.2 Top-Level API Parameters & HTTP Headers

| Field / Header | Native `codex-cli 0.177.4` | Worktree `dsh-codex-mode 0.177.4` | Classification |
|---|---|---|---|
| `model` | `"gpt-6.3-astra"` | `"gpt-6.3-astra"` | Identical |
| `stream` | `true` | `true` | Identical |
| `store` | `false` | `false` | Identical |
| `include` | `["reasoning.encrypted_content"]` | `["reasoning.encrypted_content"]` | Identical |
| `prompt_cache_key` | `"<uuid>"` | `"session-<uuid>"` | Intentional env diff |
| `reasoning` | `{"effort": "high", "context": "all_turns"}` | `{"effort": "high", "summary": "auto"}` | **Fidelity gap (P1)** |
| `text` | `{"verbosity": "low"}` | *absent* | **Fidelity gap (P1)** |
| `parallel_tool_calls` | `false` | *absent* | **Fidelity gap (P2)** |
| `tool_choice` | `"auto"` | *absent* | **Fidelity gap (P2)** |
| `max_output_tokens` | *absent* | `128000` | **Fidelity gap (P2)** |
| `tools` (top-level) | *absent* (sent in `input[0]` `additional_tools`) | 12 flat `type: "function"` tools | **Fidelity gap (P0)** |
| `client_metadata` | Present (`turn_id`, `session_id`, `x-codex-turn-metadata`, …) | *absent* | Intentional env/telemetry diff |
| HTTP `x-codex-*` headers | `x-openai-internal-codex-responses-lite: true`, `x-codex-exclude: tools,usage.attribution`, `x-codex-beta-features: remote_compaction_v2`, `x-codex-exclude-stream-fields` | *absent* (standard OpenAI JS SDK `x-stainless-*` headers) | Host SDK diff (coupled with `additional_tools`) |

### 5.3 `tools` Array — Transport, Namespaces, Schemas & Descriptions

- **Native `codex-cli 0.177.4`** sends **3 `type: "namespace"` objects** inside `input[0]` (`type: "additional_tools", role: "developer"`), containing **12 inner tools**:
  1. `functions` (`desc=""`):
     - `exec` (**`type: "custom"`**, `format: {type: "grammar", syntax: "lark", definition: "pragma_source | plain_source"}`, desc 10,413 chars)
     - `wait` (`type: "function"`, `strict: false`, desc 769 chars)
     - `request_user_input_async` (`type: "function"`, `strict: false`, desc 556 chars)
     - `send_message_to_user_async` (`type: "function"`, `strict: false`, desc 613 chars)
     - `list_agent_models` (`type: "function"`, `strict: false`, desc 145 chars)
  2. `clock` (`desc="Tools for reading and waiting on time."`):
     - `sleep` (`type: "function"`, `strict: false`, desc 143 chars)
  3. `collaboration` (`desc="Tools for spawning and managing sub-agents."`):
     - `followup_task` (232), `interrupt_agent` (136), `list_agents` (88), `send_message` (105), `spawn_agent` (1,130), `wait_agent` (383) — all `type: "function"`, `strict: false`.

- **Worktree `dsh-codex-mode 0.177.4`** sends **12 flat `type: "function"` tools** in top-level `body.tools` (alphabetically sorted, `strict` omitted):
  - **9 of 11 shared tools have 100% byte-identical descriptions**: `followup_task`, `interrupt_agent`, `list_agents`, `request_user_input_async`, `send_message`, `send_message_to_user_async`, `sleep`, `wait`, `wait_agent`.
  - **Concrete wire diffs**:
    1. **`exec` tool type & grammar (P0)**: `type: "function"` (`parameters: {code: string}`) instead of `type: "custom"` + Lark grammar (`format`).
    2. **`exec` CodeMode helper & `tools.*` declarations (11,660 vs 10,413 chars) (P1)**:
       - Candidate `image(...)` helper signature is **extended** (adds optional `detail?: "auto" | "low" | "high" | "original" | null` and `_meta: { "codex/imageDetail": "original" }` guidance) compared to native's simpler `image(imageUrlOrItem)` signature.
       - Candidate includes all 6 collaboration tools (`followup_task`, `interrupt_agent`, `list_agents`, `send_message`, `spawn_agent`, `wait_agent`) inside `exec`'s `tools.*` declarations, whereas native intentionally excludes them from `exec`.
       - Candidate `exec_command` declaration omits `justification`, `prefix_rule`, and `sandbox_permissions`; `view_image` exposes extra `detail`/result metadata; `apply_patch` return type differs (`Promise<string>` vs `Promise<unknown>`).
       - Candidate omits MCP resource tools (`list_mcp_resources`, `list_mcp_resource_templates`, `read_mcp_resource`) and places `## clock` alphabetically after `apply_patch` rather than at the end.
    3. **Tool set mismatch (P1)**: Native exposes `list_agent_models` and omits synchronous `request_user_input` in CodeMode; `dsh-codex` exposes `request_user_input` and omits `list_agent_models`.
    4. **`spawn_agent` description (2,695 vs 1,130 chars) (P1)**: `dsh-codex` inlines a 10-model catalog into `spawn_agent`'s description instead of deferring to `list_agent_models`, and omits the sentence `"Spawned agents inherit your current model by default. Do not set the \`model\` field unless the user explicitly asks for a different model."`.
    5. **Schema constraints & collaboration fields (P2)**: Native sets `strict: false`, `additionalProperties: false`, **`minItems: 1`** on both `request_user_input_async` arrays, and **`encrypted: true`** on collaboration message fields; `dsh-codex` drops `strict`, `minItems: 1`, and `encrypted: true`.

### 5.4 `input` World-State Blocks (Turn 1)

| Block / Item | Native `codex-cli 0.177.4` | Worktree `dsh-codex-mode 0.177.4` | Exact Size / Diff |
|---|---|---|---|
| Message role & splitting | `input[2..4]` are **3 separate `role: "developer"` messages**; `input[5]` (`<environment_context>`) is `role: "user"` | All world-state blocks concatenated into **1 `role: "user"` message** (`input[1]`) | **Fidelity gap (P1)** — developer vs user role |
| `<permissions instructions>` | 278 UTF-8 bytes (`role: "developer"`) | 278 UTF-8 bytes (`role: "user"`) | **100% byte-identical** |
| `<multi_agent_mode>` | 271 UTF-8 bytes (`role: "developer"`) | 271 UTF-8 bytes (`role: "user"`) | **100% byte-identical** |
| `<multi_agent_role>` | **2,162 UTF-8 bytes** (`role: "developer"`) | **1,657 UTF-8 bytes** (`role: "user"`) | **Missing 1 paragraph (505 bytes)** warning that collaboration tools cannot be called inside `functions.exec` (**P1**) |
| `<environment_context>` | 329 bytes (`<timezone>Etc/UTC</timezone>`) | 325 bytes (`<timezone>UTC</timezone>`) | Minor env diff (`Etc/UTC` vs `UTC`) |
| `<skills_instructions>` | 575 bytes (`role: "developer"`, advertises 4 system skills) | *absent* | **Fidelity gap (P2)** — absence not proved inert |
| `<tools>` (deferred namespaces) | 121 bytes (`goals`, `message_user`) | *absent* | Env/feature diff (no deferred namespaces in headless) |
| `<collaboration_mode>` | *absent* | **920 bytes** (`# Collaboration Mode: Default` + `request_user_input` availability section) | **Fidelity gap (P2)** — extra block not emitted by native `codex exec` |
| `<system-reminder>` | *absent* | 130 bytes appended as `input[3]` AFTER user prompt (`Current working directory: "/app".`) | **Fidelity gap (P1)** — stray DSH built-in reminder duplicates `<environment_context>` |

### 5.5 Multi-Turn Wire Items & Multimodal Image Fidelity (`code-from-image`)

- **Reasoning & message item envelopes**: Both preserve `type: "message"`, `role: "assistant"`, `phase: "commentary"`, `status: "completed"`, but envelope metadata differs (native includes `annotations: []`, `logprobs: []` and omits `id` on assistant messages; DSH includes synthetic `id: "msg_..."` and omits `logprobs`; reasoning item fields also differ).
- **Tool call & output items**:
  - Native `codex-cli`: `type: "custom_tool_call"` (`name: "exec"`, raw JS `input` string) + `type: "custom_tool_call_output"` (`output` is an array of content parts, e.g., `input_text` / `input_image`).
  - `dsh-codex-mode`: `type: "function_call"` (`name: "exec"`, JSON-encoded `arguments`) + `type: "function_call_output"` (`output` is a string for text-only turns, or an array of content parts when returning images).
- **Multimodal Image Wire Fidelity (`code-from-image`, both PASS in 10.8s vs 12.4s)**:
  - **Native `codex-cli`**: transmits the original **95,041-byte lossless PNG** (`image/png`, `1160×804`, `detail: null`, SHA-256 `f4d03304...`).
  - **`dsh-codex-mode`**: re-encodes the image as a **43,006-byte lossy VP8 WebP** (`image/webp`, `1160×804`, **`detail: "auto"`**, SHA-256 `a0f4812d...`), even though the model explicitly called `detail: "original"`.
  - No score difference was observed on this single task (`code-from-image`), but lossy WebP transcoding and dropping `detail: "original"` are concrete **multimodal wire-fidelity gaps (P1)** that could degrade dense-text or pixel-exact vision tasks.

---

## 6. Isolation & Operational Verification

- **Live DSH Continuity**: The existing host DSH web process (PID `1565536`, started Dec 9, listening on port `8090`, responding HTTP 401 auth-required) remained running with no observed restart or deployment impact. No eval or proxy processes remain running.
- **Configuration Isolation**: All Harbor Docker bind mounts were read-only; host `~/.dsh` was not mounted into any container (`DSH_HOME` was container-local `/logs/agent/dsh-home`); `/home/gongrui/.local/bin/codex` remained untouched at `0.164.0`; and the isolated `0.177.4` binary was staged under `/tmp/codex-cli-01774-bin`.
- **Repository Scope**: The scoped `plugins/dsh-codex-mode` diff in main checkout `/home/gongrui/projects/oh-my-dsh` is empty (note: the main checkout has unrelated pre-existing session-title plugin edits outside `dsh-codex-mode`, so no global `diff=0` claim is made).
- **Disclosed Verification Limit**: Because no pre-run baseline snapshot/hash of host `~/.dsh` was captured before `t1`, zero modification to every file under `~/.dsh` cannot be retrospectively certified; isolation is supported by read-only/unmounted configuration and verified live-process continuity.
- **Container Cleanup**: All 20 scored task containers were deleted by Harbor (`delete: true`), and the single attributable leftover smoke container (`d96769bcac3a`, `regex-log__agvrvkn__env-main-1`, created `06:34:40Z`) has been removed.

---

## 7. Classification & Prioritized Action Plan

| Priority | Category | Wire-Level Difference | Observed Evidence / Risk | Recommended Fix |
|---|---|---|---|---|
| **P0 (Critical)** | Real Fidelity Gap | `exec` exposed as `type: "function"` (JSON `{"code": "..."}`) instead of `type: "custom"` (Lark freeform grammar) | Plausible leading contributor to 3/134 DSH runaway/malformed `exec` generations (`large-scale-text-editing` 128k-token timeout, `sqlite-with-gcov` 808s loop, `mteb-leaderboard` 204s broken JSON) vs 0/142 in native | Add `custom` tool support (`custom_tool_call` / `custom_tool_call_output` + Lark `format`) in DSH's `openai-responses` adapter and register `exec` as `type: "custom"`. |
| **P1 (High)** | Real Fidelity Gap | Missing `text: {"verbosity": "low"}` and `reasoning.context: "all_turns"` (sends `reasoning.summary: "auto"`, `max_output_tokens: 128000`) | Co-varying generation-control drift that may compound verbosity/runaway generation and multi-turn reasoning drift | Pass `text: { verbosity: "low" }` and `reasoning: { effort, context: "all_turns" }` for `gpt-6*` models; omit `max_output_tokens` when matching Codex defaults. |
| **P1 (High)** | Real Fidelity Gap | Multimodal image transcoding (`43,006 B` lossy VP8 WebP + `detail: "auto"`) vs native (`95,041 B` lossless PNG) | Discards `detail: "original"` and introduces lossy compression (no score impact on `code-from-image`, risk on fine-grained vision tasks) | Preserve lossless PNG passthrough and honor `detail: "original"` in `view_image` / `image()` wire output. |
| **P1 (High)** | Real Fidelity Gap | Stray DSH `<system-reminder>` appended after user prompt (`input[3]`) + world-state blocks sent as `role: "user"` instead of `role: "developer"` | Duplicates `<cwd>` and weakens developer-role authority for `<permissions instructions>` / `<multi_agent_role>` | Suppress DSH's working-directory `<system-reminder>` in `codex-mode` and emit `<permissions instructions>`, `<multi_agent_role>`, `<multi_agent_mode>` with `role: "developer"`. |
| **P1 (High)** | Real Fidelity Gap | Collaboration tools listed inside `exec`'s `tools.*` description, missing 505 B `<multi_agent_role>` direct-call warning, `spawn_agent` inlines 10-model catalog instead of `list_agent_models`, plus `exec_command`/`view_image`/`apply_patch` declaration diffs | Extra prompt overhead and 0.177.4 tool-contract drift | Exclude collaboration tools from `exec` description, restore the 505 B `<multi_agent_role>` paragraph, expose `list_agent_models`, remove sync `request_user_input` in CodeModeOnly, and align `exec` helper/tool declarations. |
| **P2 (Medium)** | Real Fidelity Gap | Tool namespaces (`additional_tools` with `functions`/`clock`/`collaboration`), `parallel_tool_calls: false`, `tool_choice: "auto"`, `strict: false`, `minItems: 1`, `encrypted: true`, extra 920 B `<collaboration_mode>`, absent `<skills_instructions>`, reasoning/message envelope fields | Schema/envelope drift; impact not isolated on this 10-task run | Align `parallel_tool_calls`, `tool_choice`, `strict`, `minItems`, `encrypted`, omit `<collaboration_mode>` in headless default mode, and evaluate `additional_tools` namespace support. |
| **P2 (Ops)** | Harness Lifecycle | Post-timeout stream continuation (`267.39s`) + `ENOENT` on deleted session file (`large-scale-text-editing`) | Contributes to long post-timeout trial teardown tail (`583.67s`) and drops final-turn telemetry | Abort active HTTP SSE stream cleanly on SIGTERM/timeout before removing `DSH_HOME`. |
| **Info** | Host/Env Diff | `prompt_cache_key` prefix (`session-`), `Etc/UTC` vs `UTC`, `user-agent` / `x-stainless-*` vs `x-codex-*` telemetry headers, `client_metadata` | Host SDK / container environment differences (not proved inert, but expected across distinct runtimes) | Keep as-is unless upstream proxy requires specific headers. |
