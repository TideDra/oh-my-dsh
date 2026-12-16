"""Disassemble the Go implementation of the AGY harness and index direct calls.

Only compare functions in the pinned OneHarness and Jetski families. Address
normalization is for triage; globals, interfaces and inline bodies still need
source-line and behavior checks. No binaries are modified or downloaded.
"""
import re
from hashlib import sha256
from pathlib import Path

from capstone import Cs, CS_ARCH_X86, CS_MODE_64

from metadata import AgY, ONE, JET, require

RIP = re.compile(r'\[rip ([+-]) (0x[0-9a-f]+|\d+)\]')
FAMILIES = (
    ONE, JET + 'cortex/core/tools/', JET + 'cortex/core/native_swarm/',
    JET + 'cortex/utils/media/', JET + 'cortex/command/command.',
    JET + 'cortex/core/systemprompt/', JET + 'cortex/core/tooldecorators/',
    JET + 'cortex/core/stophooks/', JET + 'cortex/core/prehooks/', JET + 'cortex/core/posthooks/',
    JET + 'cortex/shared/shared.', JET + 'cortex/agent_state_component/', JET + 'cortex/customizations/customizations.',
    JET + 'cortex/core/components/', JET + 'cortex/shared/providers/', JET + 'model_api/',
    JET + 'cortex/customizations/agentname/', JET + 'cortex/messages/sendmessage/',
    JET + 'cortex/workspaces/', JET + 'cortex/artifacts/artifacts.', JET + 'mediastore/mediastore.',
    JET + 'go_utils/go_utils.Truncat', JET + 'go_utils/go_utils.(*TruncationOutput)',
    JET + 'cortex/core/core.', JET + 'cortex/config/config.', JET + 'cortex/utils/utils.',
    JET + 'cli/store/store.', JET + 'cli/backend/backend.', JET + 'cortex/handlers/handlers.',
)
# Include the exact helpers reached by go_utils.Truncate in the
# decision study. Keep the original multi-version inventory stable.
TRUNCATION = {JET + 'go_utils/go_utils.' + name for name in
              ('truncate', 'truncateFromEnd', 'truncateFromStart', 'CutOffEnd', 'CutOffStart')}
CS = Cs(CS_ARCH_X86, CS_MODE_64)


def short(name):
    return name.removeprefix(ONE).removeprefix(JET)


def slot(pc, size, op):
    ref = RIP.search(op)
    if ref:
        return pc + size + int(ref[2], 0) * (-1 if ref[1] == '-' else 1)


def decode(g, i):
    name = g.names[i]
    require(name.startswith(FAMILIES) or name in TRUNCATION, 'outside inspected harness packages')
    code = g.text_bytes(i)
    start = g.entries[i]
    insns = list(CS.disasm_lite(code, start))
    require(insns and sum(size for _, size, _, _ in insns) == len(code), 'incomplete decode ' + name)
    while insns and insns[-1][2] == 'int3':
        insns.pop()
    return insns


def analyze(g, i):
    insns = decode(g, i)
    norm, calls, refs = [], [], []
    entry = g.entries[i]
    for pc, size, op, arg in insns:
        if op == 'call' or op.startswith('j'):
            if arg.startswith('0x'):
                dest = int(arg, 16)
                target = g.locate(dest)
                if target == i:
                    arg = '@' + hex(dest - entry)
                elif target is not None:
                    arg = short(g.names[target]) + '+' + str(dest-g.entries[target])
                    calls.append((pc, op, target))
                else:
                    arg = '<external>'
        if '[rip' in arg:
            ref = slot(pc, size, arg)
            if ref is not None:
                refs.append((pc, ref))
            arg = RIP.sub('[rip + ref]', arg)
        norm.append(op + ' ' + arg)
    return {
        'sha256': sha256(g.text_bytes(i)).hexdigest(),
        'normalized_sha256': sha256('\n'.join(norm).encode()).hexdigest(),
        'insns': len(insns), 'calls': calls, 'refs': refs,
    }


def listing(g, i, mode='all'):
    """Show annotated Intel assembly of one selected AGY implementation."""
    source, line = g.source(i)
    print(f'{i} {short(g.names[i])} {source}:{line} {g.entries[i]:#x}..{g.entries[i+1]:#x}')
    ranges = iter(g.line_map(i))
    loc = next(ranges, None)
    for pc, size, op, arg in decode(g, i):
        while loc and pc >= loc[1]:
            loc = next(ranges, None)
        label = str(loc[3]) if loc else '?'
        if loc and loc[2] != source:
            label = Path(loc[2]).name + ':' + label
        if op == 'call' and arg.startswith('0x'):
            j = g.locate(int(arg, 16))
            if j is not None:
                arg = f'#{j} {short(g.names[j])}'
        if mode == 'calls' and (op != 'call' or 'runtime.' in arg):
            continue
        if mode == 'flow' and not (op in ('call', 'cmp', 'test', 'ret') or op.startswith('j')):
            continue
        ref = slot(pc, size, arg)
        if ref is not None:
            arg += f'  @0x{ref:x}'
        print(f'{pc:08x} {label:>9} {op:7} {arg}')


def inventory(g):
    return {name: i for i, name in enumerate(g.names)
            if name.startswith(FAMILIES) and '[' not in name}


if __name__ == '__main__':
    from argparse import ArgumentParser
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('cli', type=Path)
    parser.add_argument('name', nargs='*', help='function-table indices or exact Go names')
    parser.add_argument('--find', help='regex on harness function names')
    parser.add_argument('--mode', choices=['all', 'calls', 'flow'], default='all')
    args = parser.parse_args()
    binary = AgY(args.cli)
    if args.find:
        rx = re.compile(args.find, re.I)
        for name, i in inventory(binary).items():
            if rx.search(name):
                source, line = binary.source(i)
                print(i, hex(binary.entries[i]), short(name), f'{source}:{line}')
    for key in args.name:
        idx = int(key) if key.isdigit() else binary.lookup[key]
        listing(binary, idx, args.mode)
