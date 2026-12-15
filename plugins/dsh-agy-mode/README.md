# dsh-agy-mode

[简体中文](README.zh.md) · [Decision study](docs/agy-1.5.30-logic.md) · [Implementation evidence](docs/agy-1.5.30-source.md) · [Rebuild the checks](tools/agy1530/README.md) · [Paired results](eval/results/agy-1.5.30-logic.md) · [Earlier acceptance](docs/agy-1.5.30.md)

The **Antigravity** preset targets Google Antigravity CLI **1.5.30**. It runs in DSH Web, Desktop and Headless. The verified host is DSH `0.2.3-alpha.4` on Linux x64. Development revisions keep package version `1.0.1` and use Git commits to identify builds.

The follow-up review used Go function and line metadata, interface tables, struct tags and the embedded Python workflow program. The fixes cover pre-dispatch validation, file encodings and bounds, workflow budgets, task cancellation, Swarm ownership and model selection, checkpoints and replay. The [implementation report](docs/agy-1.5.30-source.md) distinguishes verifiable code paths from host-specific behavior. The [1.5.31 comparison](docs/analysis/agy-1.5.31-delta.json) is separate.

The latest comparison traces stop reasons, retries, batches, task settlement and workflow history through both implementations. The [offline viewer](tools/agy1530/README.md#reproduce-the-decision-study) links the native branches to the DSH handlers and regression tests.

## Use the preset

From the plugin directory, install the bundle into the intended profile.

```bash
dsh plugin --profile web add "$PWD"
```

Start a new session with **Antigravity**. Choose a model through the regular DSH selector. **AGY Auto** is the default. The composer switch and `/agy-mode plan`, `/agy-mode auto` and `/agy-mode status` share session state. Plan applies the native `/plan` prefix and expansion on the outgoing request. DSH stores the original user text for titles, search and display.

For one headless call with an already configured provider, use the overlay.

```bash
dsh --profile headless --patch ./headless.patch.yml "Review the changes in this workspace"
```

## What crosses the provider boundary

The standard root declares 15 tools in native order, including `update_steps`. A JSON schema adds `finish`. Research gets six native tools. Swarm workers receive their own instructions and board tools. Native definitions, assistant signatures, call IDs, user envelopes, checkpoints and tool results have dedicated regression tests. See the [scope of the comparison](docs/agy-1.5.30.md) for normalization and host differences.

- DSH owns authentication, model routing, permissions, durable sessions and the Web question composer. Existing transport hooks keep control of their streams. The preset does not install a global fetch interceptor.
- The optional [compatibility plugin](../dsh-agy-compat) integrates Exa, AgentTeams, DSH skills and schedule tools. The [progress plugin](../dsh-agy-progress) is independent. Tests for native parity use the unextended preset.
- `run_command` and Python workflows use the host execution policy. Explicit daemon commands can survive CLI exit. Other tasks and temporary workflow checkouts are cleaned up when their owner exits.
- New Web and Desktop conversations use the profile's `agy/` directory. Existing native-path artifacts and explicit `AGY_APP_DATA_DIR` overrides remain usable. Headless defaults to `~/.gemini/antigravity-cli`. The test runner sets separate temporary homes.
- `AGY_CLI_AUTO_COMPACT_OVERRIDE` accepts a token limit, `800K`, `0.5M` or a percentage such as `80%`. The five verified Gemini routes default to 512,000 tokens on large windows. DSH still enforces context headroom and balanced tool history. `AGY_JSON_SCHEMA` expects a JSON object schema with local references. Use the DSH `--json` event stream and read `tool_result.result` for the `finish` call. Text-only mode can be blank when the model emits only a tool call.
- Available providers determine supported model tiers, search and image generation. A missing image backend reports an error. This plugin does not bundle Google's image service.

When DSH retires a preset, open conversations and their children stay on their existing revision until they close. For installations with both modes, update AGY Mode, AGY Compat and Codex Compat together. Restart the Web backend once when upgrading from a build that still holds the old prompt hooks.

## Verify

Run from this directory with Node 22 or newer, DSH, Python 3 and Git. Set `DSH_RUNTIME_ROOT` if DSH is installed outside PATH. Docker enables the real PTY checks. Playwright and Chromium are required for browser tests.

```bash
export AGY_BIN=/absolute/path/to/agy-1.5.30
AGY_REQUIRE_NATIVE=1 npm test
npm run test:pty
npm run test:browser
```

In the full repository, `npm run test:lifecycle` runs an isolated DSH Web profile with both modes, both compatibility plugins and Auto. It checks retained sessions, plugin removal, the Schedule tools on the first request after switching and the result of a local `schedule_list` call.

Run `npm run test:logic` for decisions, replay and structured output. Run `npm run test:source` for the tool, workflow, summary, Swarm and artifact suites. The PTY comparison requires Linux x64, Docker, `DSH_RUNTIME_ROOT` and the `python:3.13-slim-bookworm` image. It uses a read-only container without external networking. The [static verification guide](tools/agy1530/README.md) documents the pinned binaries and independent Go checks.

`npm test` also works without the reference executable and labels DSH-only coverage. `npm run test:native` requires the exact version. Set `PLAYWRIGHT_CORE_PATH`, `CHROMIUM_PATH` and optionally `SCREENSHOT_DIR` for external installations. The optional online tests `npm run test:smoke`, `npm run test:live-web` and `node eval/test-gemini-bridge.mjs` use the local model relay on port 4141. The online Web test loads the sibling Copilot adapter with an isolated test identity.

The [historical 30-task results](docs/benchmark-report.md) refer to an earlier CLI. The [new 10-task evaluation](eval/README.md) records exact versions, elapsed time, cache usage and per-request checks.

[MIT](LICENSE)
