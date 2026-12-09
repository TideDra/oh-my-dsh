# dsh-agy-mode

English | [简体中文](./README.zh.md)

A 1:1 byte-faithful replica of the **Google Antigravity CLI (`agy` `1.5.9`–`1.5.12`, internal engine `jetski/cortex`)** agent harness packaged as a strictly isolated **DeepSeek Harness (DSH)** Agent Preset bundle (`preset-agy`) and isomorphic CLI headless overlay (`headless.patch.yml`).

Installing this bundle adds a first-class **`Antigravity`** preset alongside `Standard`, `Creator`, and `Codex` — with **zero modifications** to global model selectors or other presets.

---

## Key Features

- **100% Verbatim XML `systemInstruction` & Turn Envelopes**:
  - Assembles Antigravity's exact 10/11-section XML `systemInstruction` (`<identity>`, `<artifacts>`, `<conversation_transcript>`, `<guidelines>`, `<communication_style>`, `<slash_commands>`, `<messaging>`, `<subagents>`, `<skills>`, optional `<user_rules>`, and `<user_information>`) byte-for-byte with zero private prompt additions.
  - Wraps human turns in `<USER_REQUEST>` + `<ADDITIONAL_METADATA>` + conditional `<USER_SETTINGS_CHANGE>` on the wire (>95.6% Prompt Cache hit rate), while keeping Web Chat user bubbles clean and tag-free.
  - Renders a dedicated **`AGY Auto / AGY Plan`** switch in the DSH Web composer bar **exclusively when the `Antigravity` preset is active** (toggleable via UI click or `/agy-mode [auto|plan|status]`).
- **Exact 14 Native `agy` Tools (+ Conditional 15th `finish` Tool)**:
  - Preserves every tool's exact name, ordering, and mixed `PascalCase` / `camelCase` / `snake_case` JSON Schema (`read_file`, `run_command`, `manage_task`, `send_message`, `schedule`, `invoke_subagent`, `define_subagent`, `manage_subagents`, `write_file`, `edit_file`, `search_web`, `run_workflow`, `swarm`, `ask_question`, plus `--json-schema` `finish`).
  - **Smart Host Plugin Integration**: Automatically yields `search_web` to `mcp__exa__*` when Exa MCP is mounted, and yields `swarm` to `agent_teams_*` when `@nanmicoder/dsh-agent-teams` is mounted, while keeping all Host global tools accessible in Web UI.
- **Multimodal `read_file` & Disassembled `media.CompressMedia` Parity**:
  - Dual `800`-line / `46,080`-byte UTF-8 lossless `ByteOffset` pagination, plus exact `media.CompressMedia` (`maxWireBytes = 5 MiB`, `maxSide = 2000`, `Q = 85`, `128 KiB` non-transparent PNG-to-JPEG `<= 3/4` rule) and `max-media-attachments = 15`.
- **Interactive PTY, `IsDaemon: true` Survival & Reactive `<SYSTEM_MESSAGE>` Wakeup**:
  - `run_command` + `manage_task` with real `node-pty` line-buffered execution (`128 + signum` signal exit codes), kernel-FD detached `IsDaemon: true` background server survival across session/CLI exit, and strict `-pgid` process-group reaping (`SIGTERM` -> `SIGKILL`) for non-daemon tasks.
  - Reactive turn parking & `<SYSTEM_MESSAGE>` wakeup for background commands, `schedule` timers, Python 3 `run_workflow`, and subagents (`self`, 6-tool read-only `research`, `image-generator`, custom definitions).
- **Resilient Recovery & Checkpointer Compaction**:
  - Automatic 3-retry `MAX_TOKENS` continuation (`Retries remaining: 3 -> 2 -> 1`), verbatim `ERROR_MESSAGE` empty-output recovery, and Checkpointer 7-section `<summary>` -> `<CONTEXT_SUMMARY>` compaction (`/compact`) backed by dual `transcript.jsonl` / `transcript_full.jsonl` logs and `10,240`-byte symmetric Head+Tail middle truncation.

---

## FrontierHarness Benchmark Results (30 High-Discrimination Tasks)

Evaluated on the same 30 high-discrimination Linux engineering tasks from `frontier-harness-eval@v1.1.0` targeting **`gemini-4-hydrogen` (`reasoning_effort = xhigh`)** under identical container, timeout, and `<= 6` concurrency budgets (see [`docs/benchmark-report.md`](./docs/benchmark-report.md) and [`eval/results/r2-variance-verification.md`](./eval/results/r2-variance-verification.md)):

| Configuration | Model & Effort | Pass Rate (30 Tasks) | Non-DNA Engineering (28 Tasks) | Median Task Time | Cache Hit Rate |
| :--- | :---: | :---: | :---: | :---: | :---: |
| Baseline: DSH `Creator` (`preset-cordis`) | `gemini-4-hydrogen` (`xhigh`) | `50.00%` (15/30) | `53.57%` (15/28) | `815.1s` | `94.08%` |
| Cross-Preset Ref: `dsh-codex-mode` (`Direct`) | `gemini-4-hydrogen` (`xhigh`) | `63.33%` (19/30) | `67.86%` (19/28) | `629.5s` | `91.85%` |
| Reference: Native `agy 1.5.9` (Paired Run 2) | `gemini-4-hydrogen` (`xhigh`) | `86.67%` (26/30) | **`85.71%` (24/28)** | `517.5s` | `95.75%` |
| **`dsh-agy-mode` (Paired Run 2, Zero Heuristics)** | `gemini-4-hydrogen` (`xhigh`) | **`80.00%`–`83.33%`** (24–25/30) | **`85.71%` (24/28, 28/28 100% match)** | **`486.6s`** (`0.989x` geo-mean) | **`95.60%`** |

---

## Installation & Usage

### 1. Install into DSH Web / Desktop Profile

Clone this repository and install it into your `web` profile via `dsh plugin`:

```bash
git clone https://github.com/TideDra/dsh-agy-mode.git
dsh plugin --profile web add /path/to/dsh-agy-mode
```

*(Or ask the DSH Creator agent to install `/path/to/dsh-agy-mode` via `plugin_manager`.)*

Once installed:
1. If DSH Web UI was already open in your browser during CLI installation, refresh the browser tab (`F5`) once so the frontend UI module loads.
2. Start a **New Session** in DSH Web UI and select the **`Antigravity`** preset (recommended with **`gemini-4-hydrogen`** `xhigh`).
3. Use the **`AGY Auto / AGY Plan`** switch at the bottom-left of the composer bar (or `/agy-mode plan` / `/agy-mode auto`) to toggle Antigravity's artifact-backed `<PLAN>` mode.

### 2. Run One-Shot CLI / Headless Tasks

Mount the exact same Antigravity harness in `dsh headless` without modifying any profile:

```bash
dsh --profile headless --patch ./headless.patch.yml "Inspect failing tests, fix root causes, and verify"
```

---

## Verification

```bash
npm test
```

---

## License

[MIT](./LICENSE)
