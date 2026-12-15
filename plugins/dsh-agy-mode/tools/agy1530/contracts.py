"""Rebuild the implementation evidence from the pinned CLI, without executing it.

PCs and function-table indices are meaningful only for the SHA-256 below.
Other builds are used solely for by-name instruction and Python API diffs.
"""
import argparse
import ast
from collections import Counter, defaultdict
from hashlib import sha256
import json
from pathlib import Path
from struct import unpack_from

from decode import FAMILIES, analyze, decode, inventory, short
from metadata import AgY, ONE, JET, require
from schema import compare_schemas, literal_return

ROOT = Path(__file__).resolve().parents[2]

# Direct calls, including both sides of virtual dispatch where applicable.
# An interface call is never inferred just because a method has the same name.
EDGES = {
    157917: [157832], 157832: [157867, 157858], 157867: [107377],
    157858: [157783, 157863, 157862], 157783: [157784],
    157784: [157786, 157785, 157793], 158072: [157859], 157859: [100947, 100948],
    100947: [100870, 100948], 100948: [100872, 100906],
    100906: [100875, 100910, 100946, 100882, 100907, 100894, 100895],
    100875: [100883, 100899, 100915, 100898], 100886: [100977, 100888, 100887],
    100977: [100978, 100976, 100981, 100982, 100980, 101034, 100987],
    100887: [100891, 100876], 100888: [100891, 100892, 100945, 100953],
    100876: [100952, 100953, 100950, 100878, 100877],
    100907: [100908, 100913], 100913: [100914, 100918], 100918: [100990, 100876],
    100915: [100995, 100989, 101034, 100987, 100916, 100917],
    100917: [101034, 100916], 101034: [101040], 101040: [101041], 101041: [101042],
    100895: [100897, 100896], 100900: [100877], 151426: [151401, 151402, 151409],
    217237: [217342], 217342: [217344], 217244: [217345],
    107377: [107379, 107263], 107400: [107380], 107342: [107264],
    107264: [107242, 107246, 107265, 107276, 107247, 107277, 107278, 101019],
    107265: [107274, 107269, 107268], 107282: [99474, 99476, 107283],
    107421: [107423, 107377], 107434: [107425, 107420, 107426, 107429],
    107426: [100944], 107429: [94650, 94651, 95007, 107427, 107428, 95006, 84912],
    107293: [94653, 94654, 107289, 107294, 107290, 94649],
    94655: [94672, 43191, 43189], 239290: [239289, 239291, 239293],
    239291: [239292, 239293], 239298: [196570],
    151806: [151801, 151812, 151814, 151815, 151816, 151817], 151812: [151813, 82515],
    151814: [151921, 151812, 151920], 151664: [151668, 151667, 151923, 151670, 151672, 151682],
    151670: [151674, 151675, 151671], 151923: [151920], 151920: [151921, 151922],
    151933: [151936, 151937, 151682], 151937: [151923, 151674, 151675],
    151828: [151846, 151832], 151832: [151850, 151836, 151838, 151834],
    151759: [151770, 151764, 151769, 151765, 151763], 151765: [151768, 151766],
    151863: [151858, 151867, 151865], 151865: [151873, 151872, 151874, 151871, 100847],
    151867: [151869, 151870], 151868: [77737, 151869, 151870], 151869: [77735],
    77735: [77736], 151897: [151627, 151631, 151633],
    151650: [151516, 151653, 151654], 151720: [151724, 151726, 151735],
    151724: [151723], 151726: [151901, 151732], 151733: [145779],
    151743: [95007, 151750, 151748], 151748: [151749],
    156433: [156439, 156437, 156438], 156440: [156481, 156487, 156539],
    156451: [156452], 156452: [156453, 156454], 156463: [156462, 156465],
    156489: [156490, 156454], 156526: [156529],
    151154: [151163, 151175, 151176, 151188, 151170, 151160],
    151163: [151190, 151219, 151172, 151168, 151171, 151164],
    151190: [151191, 151189], 151191: [151192], 151187: [150824],
    151175: [151156, 151186, 151187, 151185, 151196, 151193],
    151176: [151156, 151219, 151186, 151184, 151216, 151177],
    151177: [151184, 151178], 151184: [151182, 151183],
    151234: [151286, 151235, 150790, 151037], 151253: [151286, 151256, 151259, 151044],
    151294: [151286, 151041, 151295], 157675: [157674, 157678], 151642: [151643, 151644],
    151702: [151708, 151712, 151711], 151885: [151890, 151891, 151889],
    156354: [156360], 151694: [151522, 151676],
    151682: [151925, 151924, 84940, 85012], 151667: [151685], 151936: [151685, 84947],
    151685: [84940, 84941, 84930], 85012: [84995], 84947: [84939],
    85014: [85011, 84926, 84913], 107289: [107234, 107232],
    107343: [107344], 107346: [107344, 107348], 156519: [156521],
    151795: [82492], 151816: [82516, 82493, 151592], 82516: [82517, 82523, 82524],
    82493: [82518, 82519], 82521: [82518, 82519], 82523: [79957],
}

# A small set of branch/data-flow sentinels on top of the direct edges.
# Check both the containing function and the instruction at the indicated PC.
SITES = {
    0x0aefd9a0: (100952, 'cmp', 'rdx, 8'),
    0x0aefdb55: (100952, 'cmp', 'qword ptr [rax + 0x40], 0'),
    0x0aefdc0c: (100952, 'cmp', 'rcx, rbx'),
    0x0aefdc0f: (100952, 'jle', '0xaefdce4'),
    0x0aefdc29: (100952, 'sub', 'rcx, rbx'),
    0x0aefdc2c: (100952, 'dec', 'rcx'),
    0x0aef4ec9: (100900, 'movq', 'qword ptr [rcx + 0x38], xmm15'),
    0x0aeef354: (100876, 'inc', 'qword ptr [rax + 0x38]'),
    0x0bec9533: (151426, 'jle', '0xbec9565'),
    0x0bec9538: (151426, 'jle', '0xbec9543'),
    0x0c29a109: (157859, 'mov', 'rdi, qword ptr [rdi + 0xf0]'),
    0x0c29a1d9: (157859, 'mov', 'qword ptr [rax + 0x58], rsi'),
    0x0aef86a0: (100915, 'cmp', 'r10, 1'),
    0x0aef86a4: (100915, 'jle', '0xaef86e5'),
    0x0aef9106: (100917, 'cmp', 'r8, rdx'),
    0x0af0f7c5: (101041, 'cmp', 'rbx, 0xa'),
    0x0af0f7d9: (101041, 'lea', 'rax, [rbx - 0xa]'),
    0x0bf0dbf7: (151812, 'cmp', 'rdx, 0x10000'),
    0x0bf0dd6f: (151812, 'cmp', 'word ptr [rax], 0xbbef'),
    0x0bf11756: (151817, 'cmovg', 'rdx, rcx'),
    0x0bf1177b: (151817, 'jge', '0xbf11785'),
    0x0beefe93: (151674, 'cmp', 'rax, rdx'),
    0x0bf138d9: (151828, 'cmp', 'rdx, 0x1f4'),
    0x0bf138ea: (151828, 'cmp', 'rdx, 0x2710'),
    0x0bed1b13: (151516, 'cmp', 'rbx, 0x40'),
    0x0bf1a61b: (151858, 'cmp', 'byte ptr [rax + 0x40], 0'),
    0x0bf1a627: (151858, 'cmp', 'byte ptr [rax + 0x41], 0'),
    0x0bf1d71a: (151869, 'cmp', 'byte ptr [rdi + 0x41], 0'),
    0x0a559efc: (77735, 'movabs', 'rdx, 0xcbf29ce484222325'),
    0x0a559f1e: (77735, 'movabs', 'rdi, 0x100000001b3'),
    0x0a559f3c: (77735, 'div', 'rcx'),
    0x0a55a1ae: (77736, 'movabs', 'rax, 0xdf8475800'),
    0x0df3db6a: (239291, 'mov', 'ecx, 0x3e8'),
    0x0df3db7a: (239291, 'mov', 'ecx, 0xf4240'),
    0x0cefcdae: (196570, 'imul', 'rcx, rax, 0x3e8'),
    0x0ac3e4f2: (94664, 'cmp', 'rsi, 0x9c40'),
    0x0ac3e532: (94664, 'cmp', 'edx, 0x4000'),
    0x0ac3e5aa: (94664, 'mov', 'dword ptr [rax], 4'),
    0x0ac3e787: (94664, 'mov', 'dword ptr [rax + 0x18], 0xa'),
    0x0ac3e78e: (94664, 'mov', 'dword ptr [rax + 0x28], 0x14'),
    0x0b0f63e2: (107420, 'inc', 'rcx'),
    0x0b0f7b1e: (107426, 'cmp', 'qword ptr [rax + 0x18], 0'),
    0x0b0f7b60: (107426, 'cmp', 'r12, rdx'),
    0x0b0f7b63: (107426, 'jg', '0xb0f75b6'),
    0x0ac3f948: (94672, 'dec', 'r8'),
    0x0c16e619: (156462, 'mov', 'rcx, qword ptr [rax + 0x18]'),
    0x0c16e629: (156462, 'add', 'rcx, qword ptr [rax + 0x28]'),
    0x0c16e631: (156462, 'mov', 'rbx, qword ptr [rax + 0x38]'),
    0x0c183c33: (156542, 'mov', 'ecx, 0x30d40'),
    0x0a707b12: (82518, 'mov', 'eax, 0x5f5e100'),
    0x0a707b29: (82518, 'cmp', 'rcx, 0x8000'),
    0x0a707b32: (82518, 'cmp', 'rdi, 0x8000'),
    0x0be9b3f1: (151163, 'cmp', 'rcx, 0x40000'),
    0x0bea76c9: (151190, 'cmp', 'rdx, rcx'),
    0x0bea8a95: (151192, 'cmp', 'rbx, 0x18'),
    0x0b0e39a0: (107289, 'cmp', 'rbx, rcx'),
    0x0bf26140: (151925, 'cmp', 'r8b, 0x80'),
    0x0bf1bae4: (151865, 'imul', 'rdi, rdx, 0x3b9aca00'),
    0x0bf1cfb3: (151868, 'jle', '0xbf1d168'),
}

STRUCTS = {
    0x10895238: ('media.CompressConfig', {'MaxBytes': 0, 'MaxSide': 8, 'JPEGQuality': 16, 'TranscodeMinBytes': 24}),
    0x10b8ab90: ('core.Machine', {'input': 8, 'state': 32}),
    0x10db0770: ('core.LoopState', {'OutputRetryCount': 56, 'GenerateRetry': 64,
                                    'CurrentToolStepIdx': 72, 'LastStopReason': 80}),
    0x10d22300: ('core.RunInput', {'APIRetry': 32, 'OutputRetry': 72, 'ToolRuntime': 88}),
    0x10c5d898: ('core.ToolRuntime', {'MaxParallelTools': 88}),
    0x10600470: ('core.OutputRetryConfig', {'MaxRetries': 0, 'FailOnToolParseError': 8, 'FeedbackMode': 12}),
    0x10e23808: ('core.streamResult', {'StopReason': 32, 'ToolParseErr': 40, 'StopMessage': 56}),
    0x10cfea90: ('tools.ReadFileTool', {'maxLinesPerRead': 16, 'maxBytesPerRead': 24, 'maxFileSizeBytes': 48}),
    0x107e52e0: ('tools.asyncRunCommandWithSandboxArgs', {'WaitMsBeforeAsync': 40, 'NotificationTimeoutSeconds': 56}),
    0x10b9ad60: ('tools.scheduleArgs', {'DurationSeconds': 0, 'CronExpression': 8, 'MaxIterations': 24,
                                        'TimerCondition': 32, 'IsDaemon': 64, 'ExactTiming': 65}),
    0x10f04e00: ('cortex_go_proto.CascadeExecutorConfig', {'MaxConsecutiveEmptyOutputRetries': 184,
                                                           'MaxParallelTools': 240}),
    0x10f1b720: ('cortex_go_proto.CheckpointConfig', {'MaxOutputTokens': 16, 'MaxUserRequests': 24,
                                                     'MaxUserRequestBytes': 28, 'MaxSubagentSnapshots': 40,
                                                     'IncludeRunningTaskSnapshots': 104, 'TokenThreshold': 200}),
    0x10e69a98: ('codeium_common_go_proto.ModelUsageStats', {'InputTokens': 16, 'OutputTokens': 24,
                                                           'ThinkingOutputTokens': 32, 'ResponseOutputTokens': 40,
                                                           'CacheReadTokens': 56}),
}


def tool_table(g):
    """Follow itab entries for core.Tool. An interface method has a name
    offset and a type offset. Resolve slots from method names, never from
    a presumed order of methods within the client or its tools.
    """
    declarations = json.loads((ROOT / 'src/agy-main-15-tools.json').read_text())
    need = [entry['name'] for entry in declarations]
    table = defaultdict(list)
    interface = g.ptr(0x10fecfa8)
    require(g.type_name(interface) == 'core.Tool', 'tool interface')
    pos = g.offset(interface)
    require(g.raw[pos+23] & 31 == 20, 'interface kind')
    methods = g.ptr(interface + 56)
    count = unpack_from('<Q', g.raw, pos+64)[0]
    signatures = {}
    for n in range(count):
        off, typ = unpack_from('<ii', g.raw, g.offset(methods) + 8*n)
        signatures[g.name_at(g.types + off)] = g.type_name(g.types + typ)
    require(set(signatures) == {'Name', 'Description', 'Execute', 'ParameterSchema'}, 'core.Tool method set')
    for base, ref in zip(g.reladdr, g.relval):
        if ref != interface:
            continue
        concrete = g.ptr(base + 8)
        if not concrete:
            continue
        if unpack_from('<I', g.raw, g.offset(concrete)+16)[0] != unpack_from('<I', g.raw, g.offset(base)+16)[0]:
            continue
        funcs = {}
        for n, key in enumerate(signatures):
            method = g.ptr(base + 24 + n*8)
            idx = g.locate(method) if method else None
            if idx is None or g.entries[idx] != method:
                break
            funcs[key] = idx
        if len(funcs) != count:
            continue
        if not g.names[funcs['Name']].startswith(FAMILIES):
            continue
        # Decode only simple Name methods returning a Go string literal.
        # Dynamic names and external implementations are outside this check.
        name = literal_return(g, funcs['Name'])
        if name not in need + ['finish', 'generate_image', 'post_message', 'read_board', 'swarm_wait']:
            continue
        for key, idx in funcs.items():
            require(g.names[idx].endswith('.' + key), f'{name}: wrong {key} slot')
        table[name].append({'type': g.type_name(concrete), 'itab': hex(base), **funcs})
    require(len(need) == len(set(need)) == 15 and set(need) <= set(table), 'missing tool implementation')
    return {'interface': hex(interface), 'methods': signatures,
            'argument_checks': compare_schemas(g, declarations, table), 'main': {k: table[k] for k in need},
            'conditional': {k: v for k, v in table.items() if k not in need}}


def prelude(g, verify_api=False):
    """Inspect only the Python program used by runPythonWorkflow.
    Resolve its Go string (ptr, len) by xref, parse without exec/import.
    """
    i = g.lookup[JET + 'cortex/core/tools/runworkflow/runworkflow.runPythonWorkflow']
    for pc, va in analyze(g, i)['refs']:
        data = g.ptr(va)
        if not data:
            continue
        n = unpack_from('<Q', g.raw, g.offset(va)+8)[0]
        if not 10000 < n < 100000:
            continue
        code = g.raw[g.offset(data):g.offset(data)+n]
        if b'def trajectory(' not in code or b'_PRIMITIVES' not in code:
            continue
        tree = ast.parse(code)
        exports = next(node.value for node in tree.body if isinstance(node, ast.Assign)
                       and ast.unparse(node.targets[0]) == '_PRIMITIVES')
        primitives = [ast.literal_eval(k) for k in exports.keys]
        public = primitives + ['call_tool', 'ToolError']
        definitions = {n.name: n for n in tree.body
                       if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))}
        api = {}
        for name in public:
            node = definitions[name]
            api[name] = {'lines': [node.lineno, node.end_lineno],
                         'kind': type(node).__name__,
                         'args': ast.unparse(node.args) if hasattr(node, 'args') else None}
        if verify_api:
            for owner, method in [('_Agent', '_run_single'), ('_TurnPromise', '_run')]:
                fn = next(node for node in definitions[owner].body
                          if isinstance(node, ast.AsyncFunctionDef) and node.name == method)
                guarded = next(node for node in fn.body if isinstance(node, ast.If)
                               and "reply.get('error')" in ast.unparse(node.test))
                require('_raise_reply_error(reply)' in ast.unparse(guarded) and
                        isinstance(fn.body[-1], ast.Return) and
                        '_unwrap_agent_result' in ast.unparse(fn.body[-1]) and
                        guarded.lineno < fn.body[-1].lineno,
                        f'{owner}: failed replies must precede result accounting')
            require(sha256(code).hexdigest() == '61e1e0cc1f26919f7750d7e96b851e794550e40dece96d42f4a2e3b7dba9f210',
                    'unexpected workflow program')
            script = (ROOT / 'src/workflow-python.js').read_text()
            js = script.split('String.raw' + chr(96), 1)[1].rsplit(chr(96), 1)[0]
            candidate = ast.parse(js)
            available = {n.name: n for n in candidate.body
                         if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))}
            for name, meta in api.items():
                local = available[name]
                require(type(local).__name__ == meta['kind'], f'{name} callable kind')
                if meta['args'] is not None:
                    require(ast.unparse(local.args) == meta['args'], f'{name} calling convention')
        return {'referenced_at': hex(pc), 'descriptor': hex(va), 'data': hex(data), 'bytes': n,
                'sha256': sha256(code).hexdigest(), 'primitives': primitives, 'api': api}
    raise ValueError('workflow program not found')


def source_position(g, i, pc):
    _, _, path, line = next(r for r in g.line_map(i) if r[0] <= pc < r[1])
    return f'{Path(path).name}:{line}'


def records(g):
    """Small, reviewable proof points in the 1.5.30 evaluator."""
    require(g.version == '1.5.30', 'the primary input must be 1.5.30')
    schemas = {}
    for addr, (name, offsets) in STRUCTS.items():
        require(g.type_name(addr) == name, f'wrong type {name}')
        fields = g.fields(addr)
        schemas[name] = {'address': hex(addr), 'layout': {}}
        for key, off in offsets.items():
            actual, field_name, _ = fields[key]
            require(off == actual, f'{name}.{key} offset')
            schemas[name]['layout'][key] = [hex(off), field_name]
    tools = tool_table(g)
    ids = set(EDGES)
    for targets in EDGES.values():
        ids.update(targets)
    ids.update(i for i, op, arg in SITES.values())
    for group in [tools['main'], tools['conditional']]:
        for implementations in group.values():
            for row in implementations:
                ids.update(row[k] for k in tools['methods'])
    for extra in [151800, 151830, 151884, 157673, 156348]:
        instructions = [(op, arg) for _, _, op, arg in decode(g, extra)]
        require(instructions == [('mov', 'eax, 1'), ('ret', '')], 'CanRunConcurrently flag')
        ids.add(extra)
    refs = {}
    functions = {}
    for i in sorted(ids):
        src, line = g.source(i)
        meta = analyze(g, i)
        refs[i] = meta
        functions[i] = {'name': short(g.names[i]), 'source': f'{src}:{line}',
                        'pc': hex(g.entries[i]), 'end_exclusive': hex(g.entries[i+1]),
                        'instructions': meta['insns'], 'byte_sha256': meta['sha256']}
    calls = []
    for src, required in EDGES.items():
        targets = defaultdict(list)
        for pc, op, dest in refs[src]['calls']:
            if op == 'call':
                targets[dest].append(hex(pc))
        for dst in required:
            require(targets[dst], f'missing direct call {src} -> {dst}')
            calls.append([src, dst, targets[dst]])
    sites = []
    cache = {}
    for pc, (i, op, arg) in SITES.items():
        if i not in cache:
            cache[i] = {p: (m, a) for p, _, m, a in decode(g, i)}
        require(g.locate(pc) == i and cache[i].get(pc) == (op, arg), f'instruction mismatch at {hex(pc)}')
        sites.append([i, hex(pc), source_position(g, i, pc), op, arg])
    # Resolve the indirect switch in run.go:262 from the instruction and relocations.
    table = dict(refs[100952]['refs'])[0xaefd9aa]
    switch = [g.ptr(table + 8*n) for n in range(9)]
    require(switch == [0xaefd9b4, 0xaefd9b4, 0xaefda5b, 0xaefda67, 0xaefda85, 0xaefdaa5,
                       0xaefdac5, 0xaefdad8, 0xaefdb35], 'output switch jump table')
    for pc in switch:
        require(pc in cache[100952], 'case does not target an instruction boundary')
    config = dict(refs[82492]['refs'])[0xa703f20]
    values = list(unpack_from('<4Q', g.raw, g.offset(config)))
    require(values == [5242880, 2000, 85, 131072], 'image compression defaults')
    return {'layout': schemas, 'core_tool': tools, 'functions': functions,
            'compression_defaults': {'address': hex(config), 'values': values},
            'calls_from_to_sites': calls, 'branch_sites': sites,
            'output_switch': {'address': hex(table), 'targets_by_enum': [hex(v) for v in switch]}}


def profile(g):
    inv = inventory(g)
    fingerprints = {}
    count = 0
    for name, i in inv.items():
        info = analyze(g, i)
        count += info['insns']
        fingerprints[short(name)] = (info['normalized_sha256'], info['insns'])
    require(len(inv) == len(fingerprints), 'ambiguous function short name')
    coverage = {'version': g.version, 'sha256': g.sha, 'go': g.compiler, 'pc_header': hex(g.header),
                'go_text': hex(g.text), 'nfunc': g.count, 'nfiles': g.files,
                'oneharness_internal': sum(n.startswith(ONE) for n in g.names),
                'selected_names': len(inv), 'instructions': count,
                'prelude': prelude(g, g.version == '1.5.30')}
    return coverage, fingerprints


def comparison(before, after, selected):
    common = before.keys() & after.keys()
    changed = {key for key in common if before[key][0] != after[key][0]}
    results = Counter(added=len(after.keys()-before.keys()), removed=len(before.keys()-after.keys()),
                      changed=len(changed), stable=len(common - changed))
    for key in sorted(selected):
        require(key in before or key in after, key)
    counts = {k: [before.get(k, (None, None))[1], after.get(k, (None, None))[1]]
              for k in sorted(selected) if k not in common or k in changed}
    return {'normalized_code_triage': dict(results), 'focus_instruction_counts': counts}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('cli', type=Path, help='1.5.30 Linux x64')
    parser.add_argument('--previous', type=Path, help='1.5.26 Linux x64')
    parser.add_argument('--next', type=Path, help='1.5.31 Linux x64, reported separately')
    parser.add_argument('--out', type=Path)
    parser.add_argument('--check', type=Path, help='fail on any difference from a prior record')
    parser.add_argument('--inventory', type=Path, help='optional local by-name hashes and instruction counts')
    opts = parser.parse_args()
    g = AgY(opts.cli)
    report = records(g)
    primary, entries = profile(g)
    report['reference'] = primary
    focus = [row['name'] for row in report['functions'].values()]
    if opts.inventory:
        opts.inventory.mkdir(exist_ok=True, parents=True)
        (opts.inventory / '1.5.30.json').write_text(json.dumps(entries, sort_keys=True))
    for path, version in [(opts.previous, '1.5.26'), (opts.next, '1.5.31')]:
        if not path:
            continue
        other = AgY(path)
        require(other.version == version, 'wrong comparison build')
        meta, data = profile(other)
        if opts.inventory:
            (opts.inventory / (version + '.json')).write_text(json.dumps(data, sort_keys=True))
        diff = comparison(data, entries, focus) if opts.previous == path else comparison(entries, data, focus)
        report[version] = {'build': meta, **diff}
        other.raw.close()
    params = report['core_tool']['argument_checks']
    report['checks'] = {'schema_properties': sum(len(v['fields']) for v in params.values()),
                        'required_tags': sum(len(v['required']) for v in params.values()),
                        'schema_constraints': sum(len(v['constraints']) for v in params.values()),
                        'literal_tool_descriptions': sum('constant_description' in v for v in params.values()),
                        'function_records': len(report['functions']),
                        'direct_edges': len(report['calls_from_to_sites']),
                        'instructions': len(report['branch_sites']),
                        'typed_fields': sum(len(v['layout']) for v in report['layout'].values()),
                        'tool_names': len(report['core_tool']['main']),
                        'python_api': len(primary['prelude']['api'])}
    output = json.dumps(report, sort_keys=True, indent=2, ensure_ascii=False) + '\n'
    if opts.check:
        require(json.loads(opts.check.read_text()) == json.loads(output), 'report differs from checked snapshot')
    if opts.out:
        opts.out.write_text(output)
    print(json.dumps(report['checks']))


if __name__ == '__main__':
    main()
