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
