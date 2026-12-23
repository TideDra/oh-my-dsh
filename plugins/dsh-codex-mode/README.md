# dsh-codex-mode

English | [简体中文](./README.zh.md)

An adaptation of the **OpenAI Codex CLI (`codex-rs` `rust-v0.177.4`)** agent harness packaged as an isolated **DeepSeek Harness (DSH)** Agent Preset bundle (`preset-codex`) and isomorphic CLI headless overlay (`headless.patch.yml`).

Installing this bundle adds a first-class **`Codex`** preset alongside `Standard` and `Creator` — with **zero modifications** to global model selectors or other presets.

Maintained models: `gpt-6.1-sol`, `gpt-6.1-terra` and `gpt-6.3-astra`. Earlier benchmarks below are historical. Ultra maps to `xhigh` for these models. Persistent on GPT-6.3 maps to `disabled` with a separate turn budget. The DSH provider owns WebSocket connection management, retries and fallback.

[Wire comparison and replay instructions](docs/wire-recheck-1.1.1.md)

The Responses adapter keeps hosted `web_search` in the top-level `tools` array, including on continuation requests. Local functions still use the existing `additional_tools` namespaces. The model provider controls whether search is offered.

The Host compatibility entry also upgrades the shared transport retained by existing Codex sessions after hot reload. Hosted search remains at the request root while local tools keep their namespaces and existing cancellation and history handling.

---

## Key Features

- In `workspace-write` mode, `.git` inherits workspace permissions. DSH enforces the effective sandbox policy.
- **Model-Aware Dual Tool Modes (`CodeModeOnly` & `Direct`)**:
  - **GPT-6.1 / GPT-6.3 (`CodeModeOnly`)**: Exposes Codex's async JavaScript orchestration cell (`exec`, `wait`, `sleep`, `request_user_input`, `request_user_input_async`) with nested `tools.exec_command`, `tools.write_stdin`, `tools.apply_patch`, `tools.view_image`, and `tools.clock__curr_time` — enabling single-step `Promise.all` parallel reads and edits.
  - **General Models (`Direct` Mode)**: Automatically routes non-CodeMode models (DeepSeek, Claude, Gemini, etc.) to Codex's clean orthogonal direct toolset (`exec_command`, `write_stdin`, `apply_patch`, `view_image`) + verbatim `prompt.md`.
- **Multi-Agent V2 (`collaboration.*`) + Scoped `Ultra` Switch (Default OFF)**:
  - Full implementation of `spawn_agent` (`fork_turns: "all" | "none"`), `send_message`, `followup_task` (cold-resume), `wait_agent` (bidirectional parent/child/sibling wake), `interrupt_agent`, and `list_agents` with automatic non-blocking step-boundary mailbox draining (`agent/pre-step`).
  - Renders a dedicated **`⚡ Ultra`** pill switch in the DSH Web composer bar **exclusively when the `Codex` preset is active** (default **OFF**, toggleable via UI click or `/ultra [on|off|status]`).
- **Unified PTY & Pipe Execution (`exec_command` + `write_stdin`)**:
  - Supports both clean pipes (`tty: false`) and real interactive `node-pty` sessions (`tty: true`), 10 non-interactive anti-hang environment variables (`UNIFIED_EXEC_ENV`), bundled `@vscode/ripgrep` (`rg`) PATH fallback, and strict process-group (`killpg`) anti-orphan cleanup.
- **V4A Fuzzy Patch Editing (`apply_patch`)**:
  - Powered by DSH's built-in 4-pass fuzzy line matcher (`@deepseek-ai/dsh-fs-patch`), atomic multi-file preflight verification, and automatic interception of shell `apply_patch <<'EOF'` heredocs.
- **Cache-Preserving Incremental `WorldState` & Symmetric Truncation**:
  - Verbatim Codex system prompts + hash-diffed `<permissions instructions>`, `<collaboration_mode>`, `<multi_agent_role>`, `<multi_agent_mode>`, and `<environment_context>` (>90% Prompt Cache hit rate).
  - 1 MiB `HeadTailBuffer` (512 KiB head + 512 KiB tail) + 10,000-token 50%/50% middle truncation, paired with Codex's 90% context compaction prompt.
  - For Copilot, automatic compaction starts at 90% of the smaller of the advertised prompt cap (when available) and the context window minus the model’s maximum output. A smaller per-request output cap does not expand this budget.

---

## FrontierHarness Benchmark Results (30 High-Discrimination Tasks)

Evaluated on 30 high-discrimination Linux engineering tasks sampled from `frontier-harness-eval@v1.1.0` under identical container, timeout, and concurrency budgets (see [`docs/benchmark-report.md`](./docs/benchmark-report.md)):

| Configuration | Model & Effort | Tool Mode | Pass Rate (30 Tasks) | Median Task Time | Cache Hit Rate |
| :--- | :--- | :---: | :---: | :---: | :---: |
| Baseline: DSH `Creator` (`preset-cordis`) | `gpt-6-luna` (`high`) | 35 mixed tools | `40.00%` (12/30) | `235.7s` | `95.81%` |
| Reference: Native `codex-cli 0.164.0` | `gpt-6-luna` (`high`) | `CodeModeOnly` | `50.00%` (15/30) | `239.4s` | `96.10%` |
| **`dsh-codex-mode` (Single-Agent)** | `gpt-6-luna` (`high`) | `CodeModeOnly` | **`56.67%` (17/30)** | **`224.4s`** | **`97.23%`** |
| Reference: Native `codex-cli 0.164.0` | `gpt-6.1-sol` (`ultra`) | `CodeModeOnly` | `73.33%` (22/30) | `135.6s` | `95.88%` |
| **`dsh-codex-mode` (Ultra Multi-Agent V2)** | `gpt-6.1-sol` (`ultra`) | `CodeModeOnly` | **`83.33%` (25/30)** | **`162.5s`** *(co-passed)* | **`95.42%`** |

---

## Installation & Usage

### 1. Install into DSH Web / Desktop Profile

Clone this repository and install it into your `web` profile via `dsh plugin`:

```bash
git clone https://github.com/TideDra/dsh-codex-mode.git
dsh plugin --profile web add /path/to/dsh-codex-mode
```

*(Or ask the DSH Creator agent to install `/path/to/dsh-codex-mode` via `plugin_manager`.)*

Once installed:
1. Start a **New Session** in DSH Web UI and select the **`Codex`** preset.
2. Notice the **`⚡ Ultra`** switch at the bottom-left of the composer bar (disabled by default). Click it—or run `/ultra on` / `/ultra off`—anytime to toggle proactive multi-agent delegation.
3. With GPT-6.3 Astra in a root session, click **Persistent** or run `/persistent on`. If Astra is the default, the button appears before you send the first message. Use `/persistent status` to inspect the mode and `/persistent off` to disable it. Persistent is off by default, applies to one session and cannot be active alongside Ultra. Switching to an unsupported model turns it off.

Async questions use the native DSH composer. Choose an option or type a custom answer while Codex keeps working. A reply reaches the next step or starts a new turn if the agent is idle. Collapse the card to answer later. Dismissing it drops the entire batch.

### 2. Run One-Shot CLI / Headless Tasks

You can mount the exact same Codex harness in `dsh headless` without modifying any profile:

```bash
# Single-agent mode
dsh --profile headless --patch ./headless.patch.yml "Fix failing tests and verify"

# Enable proactive Ultra Multi-Agent V2 in headless mode
DSH_REASONING_EFFORT=ultra dsh --profile headless --patch ./headless.patch.yml "Audit and refactor concurrency bugs"
```

When a one-shot headless root finishes, the driver cancels unfinished descendants and waits up to 10 seconds for their cleanup. If the answer depends on a child, use `wait_agent` before submitting it. Web sessions still allow work and follow-ups across turns.

---

## Repository Structure

```text
.
├── package.json            # DSH bundle & Web client module manifest
├── cordis.patch.yml        # Web/Desktop patch declaring `preset-codex` + scoped UI entry
├── headless.patch.yml      # Isomorphic CLI overlay for `dsh --profile headless --patch`
├── client.js               # Mode switches and native transcript views
├── icon.svg                # Bundle & preset SVG artwork
├── locale/                 # English & Simplified Chinese bundle metadata (`en.json`, `zh.json`)
├── src/
│   ├── index.js            # Shared Cordis preset composition plugin
│   ├── ui-entry.js         # No-op Host roster anchor for the Web client bundle
│   ├── async-questions.js  # Native Web question queue and reply delivery
│   ├── ultra-control.js    # Durable `codexUltra` session projection & scoped `/ultra` command
│   ├── prompts.js          # Verbatim Codex `rust-v0.177.4` instruction & tool templates
│   ├── env-context.js      # Incremental hash-diffed Codex `WorldState` injector
│   ├── code-mode.js        # GPT-6 `CodeModeOnly` (`exec` async VM sandbox + `wait`)
│   ├── collab-tools.js     # Multi-Agent V2 (`spawn_agent`, `wait_agent`, step-boundary drain)
│   ├── unified-exec.js     # `exec_command` + `write_stdin` (pipes, `node-pty`, `killpg` cleanup)
│   ├── patch-tool.js       # V4A `apply_patch` tool over `@deepseek-ai/dsh-fs-patch`
│   ├── truncation.js       # 1 MiB `HeadTailBuffer` + 10k-token 50%/50% middle truncation
│   ├── compaction-hook.js  # Verbatim Codex 90% context compaction prompt hook
│   ├── plan-tool.js        # Optional `update_plan` checklist tool
│   ├── view-image.js       # `view_image` multimodal image loader
│   └── dsh-deps.js         # Runtime package resolver across installed & `--patch` modes
├── test/                   # Unit, Web preset isolation, QA simulation & wire-diff test suites
├── eval/                   # Harbor benchmark runner, adapter & summary scorecards
└── docs/                   # Deep-dive architecture comparison & benchmark reports
```

---

## Verification

Run `npm run test:questions` with Playwright Core and Chromium for the isolated browser checks. Set `PLAYWRIGHT_CORE_PATH` and `CHROMIUM_PATH` to their entry files if installed outside the default locations.

Run `npm run test:shutdown` for the isolated one-shot driver checks. Optionally set `CODEX_BINARY_PATH` to the native CLI executable and `DSH_SHUTDOWN_BASELINE` to an older plugin directory for the delayed-child comparison.

With `dsh` available on your `PATH` (or `DSH_RUNTIME_ROOT` pointing to a DSH installation):

```bash
npm test
```

---

## License

[MIT](./LICENSE)
