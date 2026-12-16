"""Triage the selected 1.5.30 decisions against 1.5.31. No code is executed."""
import argparse
from collections import Counter
import json
from pathlib import Path

from contracts import source_position
from decode import analyze, decode, short
from logic import SELECTED, enum_values
from metadata import AgY, require


def compare(ref, patch):
    require((ref.version, patch.version) == ('1.5.30', '1.5.31'), 'wrong build pair')
    changed = []
    missing = []
    for i in SELECTED:
        name = ref.names[i]
        j = patch.lookup.get(name)
        if j is None:
            missing.append([i, short(name)])
            continue
        a, b = analyze(ref, i), analyze(patch, j)
        if a['normalized_sha256'] == b['normalized_sha256']:
            continue

        def counts(g, index):
            return Counter(op for _, _, op, _ in decode(g, index) if op != 'nop')

        before, after = counts(ref, i), counts(patch, j)
        changed.append({'name': short(name), 'index': [i, j], 'instructions': [a['insns'], b['insns']],
                        'opcodes_added': dict(after - before), 'opcodes_removed': dict(before - after)})
    fields = []
    for g, addr in [(ref, 0x10ed9070), (patch, 0x11336028)]:
        require(g.type_name(addr) == 'serializers.SerializerConfig', 'wrong config type')
        fields.append({k: hex(v[0]) for k, v in g.fields(addr).items()})
    fork = 0x110f1970
    require(patch.type_name(fork) == 'cortex_go_proto.CortexTrajectoryReference', 'wrong reference type')
    layout = patch.fields(fork)
    kind = layout['ReferenceType'][1].rsplit('.', 1)[-1]
    enum = enum_values(patch, kind)['CORTEX_TRAJECTORY_REFERENCE_TYPE_SUBAGENT_FORK']
    require([layout[k][0] for k in ('StepIndex', 'ReferenceType')] == [0x1c, 0x24] and enum == 6,
            'unexpected fork descriptor')
    fork_code = {pc: (op, args) for pc, _, op, args in decode(patch, 159180)}
    require(fork_code[0xc573a8a] == ('cmp', 'dword ptr [rax + 0x24], 6'), 'fork type check')
    require(fork_code[0xc573a90] == ('movsxd', 'rax, dword ptr [rax + 0x1c]'), 'fork index load')
    calls = []
    for src, dst in [(152902, 152903), (152894, 152918), (152898, 152918),
                     (152905, 152918), (152906, 152918), (159181, 159180), (159181, 159189)]:
        pcs = [pc for pc, op, target in analyze(patch, src)['calls'] if op == 'call' and target == dst]
        require(pcs, f'missing call {src} to {dst}')
        calls.append({'source': short(patch.names[src]), 'target': short(patch.names[dst]),
                      'locations': [[hex(pc), source_position(patch, src, pc)] for pc in pcs]})
    return {'base': ref.sha, 'patch': patch.sha, 'selected': len(SELECTED),
            'same_normalized_code': len(SELECTED) - len(changed) - len(missing),
            'changed_normalized_code': changed, 'missing_names': missing, 'serializer_config_offsets': fields,
            'subagent_fork_type': enum, 'patch_calls': calls}


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('reference', type=Path)
    p.add_argument('patch', type=Path)
    p.add_argument('--check', type=Path)
    args = p.parse_args()
    record = compare(AgY(args.reference), AgY(args.patch))
    if args.check:
        require(record == json.loads(args.check.read_text()), 'patch comparison changed')
        print(record['selected'], 'reference functions checked against 1.5.31')
    else:
        print(json.dumps(record, indent=2))
