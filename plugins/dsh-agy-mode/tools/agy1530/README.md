# Inspect the AGY 1.5.30 Linux x64 implementation

The primary input is the Linux x64 ELF whose SHA-256 is
`54665b3dac7445b08a0c2807e6db12de03ff5872e3d3adb59f8a0a8b1ead9c78`.
All offsets and function indices in this directory are specific to that build.
Use a local copy of the original executable. No tool here needs a profile, a
model account, a provider API key, a network proxy or a running DSH service.

## Rebuild the evidence

Run in the repository's `plugins/dsh-agy-mode` directory. The static reader
uses Python 3.12 with [pyelftools](https://github.com/eliben/pyelftools)
and [Capstone](https://www.capstone-engine.org/). The independent check ran
with Go 1.23.7 using only standard-library packages.

```bash
set -eu
umask 077
out=$(mktemp -d)
python3 -m venv "$out/venv"
py="$out/venv/bin/python"
"$py" -m pip install -r tools/agy1530/requirements.txt
export AGY_BIN=/path/to/1.5.30/antigravity
"$py" tools/agy1530/contracts.py "$AGY_BIN" --out "$out/core.json"
"$py" tools/agy1530/test_contracts.py "$AGY_BIN" -v
GOPROXY=off go run tools/agy1530/crosscheck.go "$AGY_BIN" "$out/core.json"
```

The unit and negative controls only need 1.5.30. They check the core evidence
in the committed snapshot, including the prelude, without rebuilding the two
optional comparisons. Use both additional inputs to check the entire JSON.

```bash
export OLD_BIN=/path/to/1.5.26/antigravity
export NEXT_BIN=/path/to/1.5.31/antigravity
"$py" tools/agy1530/contracts.py "$AGY_BIN" \
  --previous "$OLD_BIN" --next "$NEXT_BIN" \
  --check docs/analysis/agy-1.5.30-source.json \
  --inventory "$out/names"
```

For an individual decision, find a function and read its disassembly. These
commands show the budget condition and the resulting control flow.

```bash
"$py" tools/agy1530/decode.py "$AGY_BIN" --find 'resolveModelOutput|finishModelOutput'
"$py" tools/agy1530/decode.py "$AGY_BIN" 100876 100952 --mode flow
"$py" tools/agy1530/decode.py "$AGY_BIN" 107434 107426 --mode calls
"$py" tools/agy1530/decode.py "$AGY_BIN" 100917
```

## Reading the report

- `metadata.py` reads the PIE load segments, relative relocations, Go module
  header, function records, compilation units, PC deltas and type metadata.
  The [Go source for debug/gosym](https://go.dev/src/debug/gosym/pclntab.go)
  and [internal/abi](https://go.dev/src/internal/abi/type.go) describe the
  data structures used for the checks.
- `decode.py` scans the packages in `FAMILIES`. Its inventory is keyed by
  unique, non-generic function names, excluding names containing `[`.
  Fingerprints normalize relative branches and RIP operands. Use an instruction
  delta to select code for closer inspection. Compiler changes can move these
  hashes, and a global value can change while the hash stays the same.
- `contracts.py` verifies typed fields, direct call destinations, branch sites,
  case-table targets and the runtime `core.Tool` interface method table. The
  report includes both `search_web` implementations. Only the live provider
  determines which one is selected. Static evidence shows the available paths.
- `schema.py` checks each model-visible JSON name and type against Go tags,
  including embedded structs, pointer fields and nested array items. It checks
  explicit required tags and supported enum and size constraints. Runtime
  decorators also add, hide and describe fields. Use the paired request suite
  for complete schema values and order.
- `prelude` contains the exact digest and function signatures of the embedded
  Python source reached from `runPythonWorkflow`. The scanner calls `ast.parse`
  and never imports or executes that source. The DSH runtime implements the API
  using its own IPC and host agent handles. No extracted program or ELF is
  included in the repository.
- `crosscheck.go` independently reads the symbol and line tables using
  `debug/gosym`, verifies function extents and byte digests, and checks each
  recorded direct call using its target-relative displacement. Detailed opcode
  expectations are checked by `contracts.py`.
- `calls_from_to_sites` rows contain source function index, target index and
  all matching static call sites. `branch_sites` rows identify a pinned
  instruction, including its compiler-attributed file and line. File names on
  inlined calls may differ from the enclosing function's declaration.

## Optional executable comparison

This last step **runs** both originals. It uses fresh temporary homes and a
loopback SSE service with deterministic fixture responses. It starts two
empty local board workers on the same test board, checks each actual request
route and kills the test workers. Only version hashes, changed file names,
changed tool fields and model routes enter the report. No model provider
requests are needed.

```bash
"$py" tools/agy1530/patch_probe.py "$AGY_BIN" "$NEXT_BIN" \
  --check docs/analysis/agy-1.5.31-delta.json
```

The sample compares the first request, the generated built-in files and a
specific Swarm scenario. The primary implementation and regression suite
remain pinned to CLI 1.5.30.

## Browse the evidence offline

Run the following command from the plugin directory. The generated page
contains only the checked JSON evidence, the layout and local navigation.
It works with networking disabled.

```bash
node tools/agy1530/explorer.mjs "$out/agy-implementation-map.html"
```

Choose a tool to inspect its Go entry points, jump to the caller or callee
of a function, or filter the functions by a PC, file name or function index.

## Reproduce the decision study

[Logic report](../../docs/agy-1.5.30-logic.md) · [Decision tables](../../docs/analysis/agy-1.5.30-logic.json) · [Host source locations](../../docs/analysis/agy-1.5.30-host.json)

Run from the plugin root with the Python environment above. The additional
dependency [Unicorn](https://www.unicorn-engine.org/) emulates x86-64
instructions from the single verified Linux build. These offline analysis
tools do not ship with the plugin runtime.

```bash
"$py" tools/agy1530/logic.py "$AGY_BIN" --check docs/analysis/agy-1.5.30-logic.json
"$py" tools/agy1530/test_logic.py "$AGY_BIN" -v
"$py" tools/agy1530/logic.py "$AGY_BIN" --dot 100952 > "$out/resolve-model-output.dot"
node tools/agy1530/host.mjs --check
node tools/agy1530/decisions.mjs "$out/agy-decisions.html"
node tools/agy1530/test_decisions.mjs "$out/agy-decisions.html"
npm run test:logic
```

- `logic.py` checks the ELF digest, reconstructs relative jump tables,
  locates bounded instruction ranges and decodes protobuf enum values from
  the actual binary. Each experiment uses explicit synthetic registers,
  stack inputs and Go object fields at the compiled offsets. It models
  bounded `runtime.memequal` comparisons. No model, process, network,
  allocator, hook, or filesystem operation from the guest is invoked.
  It stops before unmodelled calls. Results cover the particular inputs
  and boundaries recorded in `entry_exit_counts`. The block counts also
  include compiler-generated paths such as stack growth and write barriers.
- `--dot` emits an intraprocedural Graphviz file for a selected function.
  The darker edges were exercised in the synthetic experiments. Unresolved
  indirect calls remain marked with an asterisk. The listed jumps and the
  callback implementations are distinct kinds of evidence.
- The 17 jsonschema/v6 declarations and three arithmetic call sites are
  independent of that graph count. Compare the file names and function
  declaration lines with the [public v6.0.3 archive](https://proxy.golang.org/github.com/santhosh-tekuri/jsonschema/v6/@v/v6.0.3.zip)
  (SHA-256 `79282583888de6fd146e513f01e09bd3b228976942d2114688e97608279b1ebe`).
  The AGY build identifies this dependency's major version. Source positions
  and behavior support the comparison but cannot establish the exact
  vendored patch.
- `host.mjs` uses the installed DSH copy of Acorn and acorn-walk to find
  unambiguous AST locations in the AGY plugin, the host, pi-ai, node-pty
  and the sibling Copilot adapter. It verifies file hashes, node hashes
  and source locations. The snapshot targets exactly the installation
  recorded in the report. For another host, omit `--check` and redirect
  standard output to a separate file to inspect the differences.
- The HTML viewer embeds only the checked metadata and synthetic decisions.
  The optional viewer test needs Playwright and Chromium. The final npm
  command exercises both applications against the same local scripted
  service using fresh profiles. No API account is needed for these checks.

### Check the adjacent patch separately

Use `"$py" tools/agy1530/compare_logic.py "$AGY_BIN" "$NEXT_BIN" --check docs/analysis/agy-1.5.31-logic-delta.json`
to compare the same function names against the verified 1.5.31 executable.
The [static difference record](../../docs/analysis/agy-1.5.31-logic-delta.json)
also verifies the fork reference type and field offsets, task log writer
calls and serializer configuration layout. A matching normalized fingerprint
can still hide changes to referenced data or callees. A changed fingerprint
can result from register allocation or a different struct size. Reproduce
the separate local board scenario with `patch_probe.py` above.
