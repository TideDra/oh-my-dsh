# FrontierHarness matched evaluation

This suite targets **Antigravity CLI 1.5.30** and **DSH 0.2.3-alpha.4**. The [decision study](results/agy-1.5.30-logic.md) reuses the verified native captures. The [source-alignment report](results/agy-1.5.30-source.md) adds two new DSH builds and a fresh native run. The [earlier report](results/agy-1.5.30.md) uses the ten Linux tasks in [tasks-10.txt](tasks-10.txt). Historical 30-task results remain in [results](results). This short set uses the same task names as the Codex upgrade workflow.

## Requirements

- Harbor 0.22.0, Docker with the task images, a local FrontierHarness v1.1.0 dataset, Linux x64 and Node 26.
- A verified native CLI. The [official Linux manifest](https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json) identifies the current release. Use the exact pinned executable for this comparison. [Acceptance notes](../docs/agy-1.5.30.md) contain the release-specific hash.
- A local relay supporting streaming Chat Completions on `127.0.0.1:4141/v1` and `gemini-4-hydrogen` with `xhigh`. The runner uses the repository's local test identity. Raw captures include task inputs, outputs and opaque provider signatures. Keep them private.
- Run from the plugin root. The host gateway defaults to Docker's `172.17.0.1`. Set `BRIDGE_LISTEN_HOST` to the local Docker bridge address when it differs.

## Reproduce

```bash
set -eu
umask 077
export AGY_BIN=/absolute/path/to/agy-1.5.30
export DSH_RUNTIME_ROOT=/absolute/path/to/installed/dsh
export FRONTIER_DATASET_PATH=/absolute/path/to/frontier-harness-eval
export EVAL_RG_PATH=/absolute/path/to/rg
jobs=$(mktemp -d)
mapfile -t tasks < eval/tasks-10.txt
common=(--jobs-dir "$jobs" --model gemini-4-hydrogen --reasoning-effort xhigh
        --max-timeout-sec 1800 --capture-wire -n 3 --tasks "${tasks[@]}")
python3 eval/run_eval.py --target agy-native --job-name native "${common[@]}" --print-only
python3 eval/run_eval.py --target dsh-agy --job-name candidate "${common[@]}" --print-only
python3 eval/run_eval.py --target agy-native --job-name native "${common[@]}"
python3 eval/run_eval.py --target dsh-agy --job-name candidate "${common[@]}"
python3 eval/audit_paired.py "$jobs/native" "$jobs/candidate" --out "$jobs/summary.json"
```

Each run starts its own local gateway with an upstream connection limit equal to `-n`. The commands above run sequentially. If running both together, keep their combined concurrency at six or less, including any other online tests.

`run_eval.py` freezes the AGY runtime in a directory named by the SHA-256 of its sorted file manifest. Only `src/`, `builtin/`, `package.json`, `headless.patch.yml` and `eval/local-proxy.patch.yml` enter that mount. A pre-frozen directory may also be supplied via `DSH_EVAL_BUNDLE`. The jobs directory lives outside the mount. Root-level tasks are isolated in Docker and use unrestricted file operations inside their own containers. Docker deletes the environment after verification.

## Interpretation

The CLI uses [gemini-bridge-proxy.mjs](gemini-bridge-proxy.mjs) to translate Gemini v1beta to the local model protocol. DSH uses [docker-proxy-bridge.mjs](docker-proxy-bridge.mjs) for per-trial capture and streaming. Neither gateway scores responses. Both retain the request body and only the current response's tool IDs, tool names, usage and completion metadata for the audit. The CLI capture includes the original Gemini request as well.

[audit_paired.py](audit_paired.py) checks matching task checksums, model, reasoning effort, limits and the entire normalized first request. With `FRONTIER_DATASET_PATH` set, it also checks the entire user task against the original instruction file. It verifies subsequent histories by conversation ID, including immutable prefixes, call order, tool results and Gemini signatures. It counts new calls once and separates missing usage, HTTP errors, missing terminal frames and connections closed after completion. A partial audit with `--partial` only counts pairs that have finished. Use a full audit for reporting.

Test the translator separately with `node eval/test-gemini-bridge.mjs`. This calls the local model relay and compares token accounting with the native transcript.


## Rejected candidates

The paired auditor counts every new tool-call record in the response stream.
If a candidate ends at the length limit, with a policy rejection or with a
malformed call, the next request must retain the full prior prefix and add
only the matching retry feedback. An unspecified rejection requires an
unchanged request. Four rejections share one allowance. A normal stop,
including an empty STOP before its separate recovery hook, resets it.
Validated discarded records are counted separately from replayed calls.
Missing ordinary tool results still fail the audit.

The live recorder has names and call IDs. It checks result order and the
presence of a Gemini signature on the following request. Use the scripted
tests for direct comparisons of argument objects and signatures. Run
`python3 eval/test_audit_paired.py` for the negative controls.

## Offline timing and gateway controls

For the [decision-study results](results/agy-1.5.30-logic.md), run these
commands from the plugin root with the same verified binaries as above.

```bash
bash test/terminal-docker.sh --measure > "$jobs/loop-control.json"
node eval/replay-gemini.mjs "$jobs/native/_wire_captures/bridge-captures.jsonl"
```

The first command runs six independent pairs in a disposable four-CPU
container with external networking disabled. Each pair alternates launch
order and compares all 17 normalized requests and the final file contents.
It reports raw millisecond samples and medians. The first interval runs from
test setup to entry at the first local responder, including profile and
process startup. Later intervals run between consecutive responder entries.
The last interval includes the final scripted response and process exit.

The second command reprojects every archived Gemini request and compares
the entire serialized JSON value against the previously recorded OpenAI
request. A mismatch returns nonzero. For a run with a non-default image cap,
pass the recorded cap as a second argument. The source captures are private
and are never written into the report. In this study, `parametersJsonSchema`
and `responseJsonSchema` retain native JSON Schema semantics. Only legacy
Gemini OpenAPI `parameters` and `responseSchema` go through type conversion.
The root dialect marker is stripped from JSON Schema for the relay.

## Compare the recorded clocks

Use `python3 eval/time_profile.py "$jobs/native" "$jobs/candidate" "$jobs/summary.json" --out "$jobs/clock.json"`
after a complete paired run. `python3 eval/test_time_profile.py` checks the
timestamp bounds and deliberate input mismatches. The parser requires
one ordered main-model conversation per trial, matching request counts and
per-response output tokens, and a complete reference report checked
against the dataset. Parallel conversations and partial runs fall outside
this comparison.

The native gateway records the end of an upstream response. Native planner
creation times have second resolution. The native active interval ranges
from the latest to the earliest possible creation instant in that second,
bounded by adjacent responses and the trial start. The DSH gateway records
request arrival. The other endpoint is the timestamp of the durable
assistant message. Both spans include network and host work. The intervals
between replies and subsequent requests also include tool execution,
external processes, waiting and request construction. These clocks cannot
isolate model inference time.
