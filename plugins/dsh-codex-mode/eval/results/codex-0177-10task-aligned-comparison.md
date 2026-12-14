# FrontierHarness 10-Task Wire-Alignment Before/After Report (`codex-cli 0.177.4` vs `dsh-codex-mode`)

- **Date**: 2026-12-14
- **Model / Effort**: `gpt-6.3-astra` / `reasoning_effort=high`
- **Endpoint**: `http://localhost:4141/v1` via per-job HTTP wire-capture bridge (`docker-proxy-bridge.mjs`)
- **Dataset**: FrontierHarness v1.1.0 (`eval/tasks-10.txt`, identical 10 tasks across all 3 runs)
- **Jobs compared**:
  1. **Native baseline**: `codex-01774-10` (OpenAI Codex CLI `rust-v0.177.4`, ran in parallel with pre-fix DSH at `-n 3` each = 6 total concurrent trials against `localhost:4141`)
  2. **Pre-fix DSH Codex**: `dsh-codex-01774-10` (`dsh-codex-mode` before wire alignment, ran in parallel with native Codex at `-n 3` each = 6 total concurrent trials against `localhost:4141`)
  3. **Wire-aligned DSH Codex**: `dsh-codex-01774-aligned-10` (`dsh-codex-mode` after P0/P1/P2 fixes, ran solo at `-n 6` = 6 total concurrent trials against `localhost:4141`, total wall time `4m 54s`, `125/125` HTTP 200, `0` 403/429 aborts)

> **Methodology & Variance Caveat**: Each configuration reflects a **single 10-task run** (`n = 1` per task), so per-task latency and turn counts are subject to normal LLM stochasticity and upstream load variance. In addition, `codex-01774-10` and pre-fix `dsh-codex-01774-10` ran concurrently at `-n 3` each (sharing the 6-concurrency budget), whereas `dsh-codex-01774-aligned-10` ran solo at `-n 6` (same 6-concurrency ceiling on `localhost:4141`, different scheduling/packing). Timing comparisons below should therefore be read as directional single-run observations rather than controlled multi-seed benchmarks.

---

## 1. Executive Summary (3-Way Aggregate Metrics)

| Metric | Native `codex-cli 0.177.4` (`codex-01774-10`) | Pre-fix `dsh-codex-mode` (`dsh-codex-01774-10`) | Wire-aligned `dsh-codex-mode` (`dsh-codex-01774-aligned-10`) | Aligned vs Pre-fix | Aligned vs Native |
|---|---:|---:|---:|---:|---:|
| **Pass Rate** | **9 / 10 (90.0%)** | 8 / 10 (80.0%) | **9 / 10 (90.0%)** | **+10.0 pp (+1 task)** | **Exact 10/10 match** |
| **Timeouts / Exceptions** | 0 / 0 | 1 (`AgentTimeoutError`) | **0 / 0** | **-1 timeout** | **Match (0)** |
| **Mean Agent Time** | 88.5 s | 308.1 s | **76.2 s** | **-75.3% (4.04× faster)** | **-13.9% (faster)** |
| **Median Agent Time** | 66.8 s | 89.3 s | **69.1 s** | **-22.6%** | +3.4% (+2.3 s) |
| **Sum Agent Time (10 tasks)** | 885.2 s | 3,081.1 s | **762.0 s** | **-2,319.1 s (-75.3%)** | -123.2 s (-13.9%) |
| **Total `/v1/responses` Requests** | 142 | 134 | **125** | -9 (-6.7%) | -17 (-12.0%) |
| **Degeneration Loops (`>=10k` out/turn)** | **0** | 3 (`73.3k`, `128k`, `18.2k`) | **0** | **-3 (0 observed)** | **Match (0)** |
| **Incomplete Responses** | **0** | 1 (`large-scale-text-editing`) | **0** | **-1 (0 observed)** | **Match (0)** |
| **Max Single-Turn Output Tokens** | 3,197 | 128,000 | **3,423** | **-97.3%** | +7.1% |
| **Full-Wire Input Tokens** | 2,326,726 | 3,391,857 | **1,754,745** | -48.3% | -24.6% |
| **Full-Wire Cached Tokens (Hit Rate)** | 2,215,340 (**95.21%**) | 3,180,826 (93.78%) | **1,659,515 (94.57%)** | **+0.79 pp** | -0.64 pp |
| **Full-Wire Output Tokens** | 36,231 | 260,414 | **32,585** | **-87.5%** | -10.1% |
| **Harbor ATIF Input Tokens** | 2,326,726 | 3,377,846 | **1,754,745** | -48.1% | -24.6% |
| **Harbor ATIF Cached Tokens (Hit Rate)** | 2,215,340 (**95.21%**) | 3,168,638 (93.81%) | **1,659,515 (94.57%)** | **+0.76 pp** | -0.64 pp |
| **Harbor ATIF Output Tokens** | 36,231 | 132,414* | **32,585** | -75.4% | -10.1% |
| **Stray `<system-reminder>` on Wire** | 0 | 134 (every turn) | **0** | **-134 (0 observed)** | **Match (0)** |
| **`code-from-image` Wire Image** | Lossless PNG (`95,041` binary bytes; `126,746`-char base64 data URL, `sha256:f27ad9f44f31f2d1`, `detail: None`) | Lossy WebP (`43,006` binary bytes; `57,367`-char base64 data URL, `detail: "auto"`) | **Lossless PNG (`95,041` binary bytes; `126,746`-char base64 data URL, `sha256:f27ad9f44f31f2d1`, `detail: None`)** | **Lossless PNG restored** | **Byte-identical** |

*\*Note on pre-fix ATIF vs Full-Wire output tokens*: In `dsh-codex-01774-10`, `large-scale-text-editing` timed out mid-stream while the un-aborted upstream SSE connection continued generating `128,000` output tokens (`260,414` full-wire vs `132,414` recorded in ATIF). In `dsh-codex-01774-aligned-10`, full-wire and Harbor ATIF token totals match **to the exact token** (`1,754,745` in / `1,659,515` cached / `32,585` out).

---

## 2. Per-Task 3-Way Comparison Table

| # | Task | Native Outcome (Time / Turns) | Pre-fix Outcome (Time / Turns) | Aligned Outcome (Time / Turns) | Full-Wire Cache Hit (Native / Pre-fix / Aligned) | Max Single-Turn Out Tokens (Native / Pre-fix / Aligned) |
|---:|---|---|---|---|---:|---:|
| 1 | `hf-model-inference` | PASS (54.2 s / 10t) | PASS (55.7 s / 10t) | **PASS (50.9 s / 11t)** | 95.3% / 94.4% / **95.5%** | 501 / 610 / 545 |
| 2 | `pypi-server` | PASS (44.8 s / 12t) | PASS (47.8 s / 8t) | **PASS (40.3 s / 9t)** | 95.6% / 92.6% / **94.6%** | 456 / 901 / 466 |
| 3 | `pytorch-model-cli` | FAIL (72.9 s / 15t) | FAIL (72.4 s / 11t) | FAIL (79.7 s / 14t) | 95.0% / 92.8% / **94.6%** | 1,006 / 1,289 / 1,087 |
| 4 | `sqlite-with-gcov` | PASS (60.8 s / 13t) | PASS (868.0 s / 12t) | **PASS (66.9 s / 14t)** | 95.1% / 91.5% / **94.9%** | 154 / **73,298** / **173** |
| 5 | `adaptive-rejection-sampler` | PASS (286.7 s / 25t) | PASS (353.4 s / 30t) | **PASS (226.1 s / 18t)** | 95.0% / 95.7% / **93.6%** | 3,197 / 3,505 / 3,423 |
| 6 | `large-scale-text-editing` | PASS (120.3 s / 14t) | TIMEOUT (1,200.2 s / 7t) | **PASS (88.5 s / 12t)** | 96.8% / 93.0% / **96.4%** | 631 / **128,000** / **502** |
| 7 | `cancel-async-tasks` | PASS (30.6 s / 5t) | PASS (39.2 s / 5t) | **PASS (28.1 s / 5t)** | 94.1% / 94.2% / **94.0%** | 720 / 774 / 813 |
| 8 | `mteb-leaderboard` | PASS (109.7 s / 25t) | PASS (325.7 s / 28t) | **PASS (71.3 s / 17t)** | 94.8% / 94.3% / **92.8%** | 439 / **18,182** / **381** |
| 9 | `code-from-image` | PASS (10.8 s / 5t) | PASS (12.4 s / 4t) | **PASS (12.7 s / 5t)** | 95.9% / 93.2% / **95.7%** | 125 / 172 / 118 |
| 10 | `dna-insert` | PASS (94.5 s / 18t) | PASS (106.2 s / 19t) | **PASS (97.4 s / 20t)** | 95.7% / 95.5% / **96.3%** | 403 / 563 / 539 |

**Key takeaway**: All 3 pre-fix degeneration-loop outliers (`sqlite-with-gcov` 868.0 s -> 66.9 s, `large-scale-text-editing` 1,200.2 s timeout -> 88.5 s PASS, `mteb-leaderboard` 325.7 s -> 71.3 s) did not recur in this 10-task run after restoring `exec` as `type: "custom"` (Lark grammar), `text.verbosity: "low"`, `reasoning.context: "all_turns"`, and omitting hard-coded `max_output_tokens: 128000`. Task-by-task pass/fail outcomes in this run match native `codex-cli 0.177.4` **10/10** (both pass the exact same 9 tasks and both fail `pytorch-model-cli`).

---

## 3. Field-by-Field `/v1/responses` Wire Diff (`cancel-async-tasks` Turn 1 & Multi-Turn Replay)

Status below reflects what was **observed across all 125 requests in this 10-task run** (plus the `t1` SIGTERM E2E abort test for P2):

| Wire Field / Behavior | Priority | Native `codex-cli 0.177.4` | Pre-fix `dsh-codex-mode` | Wire-aligned `dsh-codex-mode` | Status (Observed in 125-req Run) |
|---|---|---|---|---|---|
| `exec` tool definition | **P0** | `type: "custom"`, `format: { type: "grammar", syntax: "lark", definition: "\nstart: pragma_source \| plain_source..." }` inside `input[0]` `additional_tools` | Top-level `tools[]` `type: "function"` with JSON `{ code: string }` | `type: "custom"`, **byte-identical** Lark grammar inside `input[0]` `additional_tools` (`functions` namespace) | **Verified closed** |
| Tool container (`additional_tools`) | **P0** | `input[0]` `{ type: "additional_tools", role: "developer", tools: [functions, clock, collaboration] }`; no top-level `tools` | Top-level flat `tools: [...]` (12 function tools) | `input[0]` `{ type: "additional_tools", role: "developer", tools: [functions, clock, collaboration] }` with prompt-cache-stable ID; no top-level `tools` | **Verified closed** |
| Multi-turn `exec` replay | **P0** | `custom_tool_call` + `custom_tool_call_output` | `function_call` + `function_call_output` | `custom_tool_call` + `custom_tool_call_output` (`leftover_fn_exec = 0` across all 125 requests) | **Verified closed** |
| `text` | **P1** | `{ "verbosity": "low" }` | Omitted (`None`) | `{ "verbosity": "low" }` | **Verified closed** |
| `reasoning` | **P1** | `{ "effort": "high", "context": "all_turns" }` | `{ "effort": "high", "summary": "auto" }` | `{ "effort": "high", "context": "all_turns" }` (no stray `summary`) | **Verified closed** |
| `max_output_tokens` | **P1** | Omitted (`None`) | Hard-coded `128000` | Omitted (`None`) | **Verified closed** |
| `parallel_tool_calls` | **P1** | `false` | Omitted (`None`) | `false` | **Verified closed** |
| `tool_choice` | **P1** | `"auto"` | Omitted (`None`) | `"auto"` | **Verified closed** |
| `store` / `stream` / `include` | **P1** | `store: false`, `stream: true`, `include: ["reasoning.encrypted_content"]` | Same | Same | **Matched** |
| Base instructions (`input[1]`) | **P1** | `type: "message"`, `role: "developer"`, `18,141` B | `type: None`, `role: "developer"`, `18,141` B | `type: "message"`, `role: "developer"`, `18,141` B (**byte-identical**) | **Verified closed** |
| WorldState `role` splitting | **P1** | Policy/mode/role blocks as `role: "developer"`; `<environment_context>` as `role: "user"` | All WorldState lumped into 1 `role: "user"` message | Policy/mode/role blocks (`<permissions instructions>`, `<collaboration_mode>`, `<multi_agent_role>`, `<multi_agent_mode>`) split into `role: "developer"`; `<environment_context>` as `role: "user"` | **Verified closed** |
| `<multi_agent_role>` & `<multi_agent_mode>` | **P1** | `2,160` B & `271` B | Divergent length/wording | `2,160` B & `271` B (**byte-identical**) | **Verified closed** |
| Tool surface (`gpt-6.3-astra`) | **P1** | 12 tools (includes `list_agent_models` & `send_message_to_user_async`) | Missing `list_agent_models`, extra `spawn_agent` catalog dump | **Exact 12/12 tool set match**; 8/12 tools byte-identical | **Verified closed** |
| Stray `<system-reminder>` | **P1** | `0` | Injected on every turn (134 times) | **`0`** observed across all 125 requests in this 10-task run | **Verified closed** |
| `code-from-image` image encoding | **P1** | Lossless PNG (`95,041` binary bytes; `126,746`-char `data:image/png;base64,...`, `sha256:f27ad9f44f31f2d1`, `detail: None`) inside `custom_tool_call_output` | Lossy WebP (`43,006` binary bytes; `57,367`-char `data:image/webp;base64,...`, `detail: "auto"`) + DSH handle boilerplate | Lossless PNG (`95,041` binary bytes; `126,746`-char `data:image/png;base64,...`, `sha256:f27ad9f44f31f2d1`, `detail: None`) inside `custom_tool_call_output` (**byte-identical**) | **Verified closed** |
| Timeout / SIGTERM stream abort | **P2** | Aborts upstream SSE immediately | Continued streaming past Harbor timeout (128k leak) | Immediate `AbortSignal`/`SIGTERM`/`SIGINT`/`SIGHUP`/`EPIPE` cancellation + Harbor `pkill -TERM` (verified 10 ms socket close / 94 ms exit in `t1` E2E test; 0 timeouts occurred in this 10-task run) | **Verified in E2E (not triggered in 10-task run)** |

---

## 4. Remaining Intentional / Residual Wire Differences

For full audit transparency, the following 6 residual differences remain between `codex-01774-10` and `dsh-codex-01774-aligned-10`. While no regression was observed across all 125 requests in this 10-task run, prompt-level differences (#2, #4) can still subtly affect token counts or prompt-cache boundaries on other workloads:

1. **Top-level `client_metadata`**: Native Codex CLI sends `client_metadata` (CLI telemetry metadata); DSH omits it.
2. **Unconfigured MCP declarations in `exec.description`**: Native Codex CLI includes 3 MCP resource stubs (`list_mcp_resource_templates`, `list_mcp_resources`, `read_mcp_resource`) in `exec.description` (`10,413` chars) even when no MCP servers are configured. `dsh-codex-mode` intentionally declares only active nested tools (`apply_patch`, `exec_command`, `view_image`, `write_stdin`, `clock__curr_time` — `8,732` chars).
3. **`required` array key order in 3 collaboration tool schemas**: `followup_task`, `send_message`, and `spawn_agent` list `["message", "target"]` / `["message", "task_name"]` vs native `["target", "message"]` / `["task_name", "message"]`. JSON Schema `required` is an unordered set; properties and descriptions are identical.
4. **Developer WorldState block set & `<environment_context>`**: Native omits `<permissions instructions>` / `<collaboration_mode>` under its Harbor `codex-config.toml` and emits `<skills_instructions>` (`976` B); aligned emits `<permissions instructions>` (`278` B) and `<collaboration_mode>` (`920` B) as `role: "developer"` items, and `<environment_context>` differs by 4 bytes (`325` B vs `329` B).
5. **Input `message` item `id` field**: Native attaches an `id: "msg_<uuid>"` to every `type: "message"` input item (`developer` and `user`), whereas `dsh-codex-mode` omits `id` on `message` items (keeping deterministic `id` values on `additional_tools` (`at_...`) and `custom_tool_call_output` (`ctco_...`)).
6. **Raw user message `type` field**: The final user prompt item from DSH's `dsh-llm-pi-ai` omits `"type": "message"` (sending `{ role: "user", content: [...] }`), whereas native explicitly includes `"type": "message"`. The Responses API accepted both with HTTP 200 across all 125 requests in this run.

---

## 5. Conclusion

Observed across all 125 `/v1/responses` requests in this 10-task run (plus the `t1` SIGTERM E2E abort test), every P0, P1, and P2 wire-level and timeout-lifecycle gap identified in the initial 10-task audit was verified closed:
- **Pass rate** recovered from `8/10` to **`9/10`**, matching native `codex-cli 0.177.4` on every task in this run (`10/10` agreement).
- **Degeneration loops** dropped from `3` (`260,414` full-wire output tokens, 1 timeout) to **`0`** (`32,585` output tokens, `-87.5%`).
- **Mean execution time** improved from `308.1 s` to **`76.2 s`** (native `88.5 s` mean; median `69.1 s` vs native `66.8 s`), subject to the single-run and `-n 3` parallel vs `-n 6` solo caveats noted above.
- **Image fidelity** on `code-from-image` matched native byte-for-byte as lossless PNG (`95,041` binary bytes; `126,746`-char base64 data URL, `sha256:f27ad9f44f31f2d1`).
