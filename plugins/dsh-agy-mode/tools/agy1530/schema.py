"""Validate model-visible AGY argument names and shapes against Go
reflection tags. Descriptions computed at runtime still need wire probes.
"""
import json
import re

from decode import decode, slot
from metadata import require

# These Go type descriptors are specific to the accepted 1.5.30 hash.
# E.g. edit_file selects the parallel edits + artifact schema in this preset.
TYPES = {
    'read_file': (0x107e55e0, 'tools.readFileArgs'),
    'run_command': (0x107e52e0, 'tools.asyncRunCommandWithSandboxArgs'),
    'manage_task': (0x1061daf8, 'tools.manageTaskArgs'),
    'update_steps': (0x101dfc28, 'tools.updateStepsArgs'),
    'send_message': (0x103ce6c8, 'tools.sendMessageArgs'),
    'schedule': (0x10b9ad60, 'tools.scheduleArgs'),
    'invoke_subagent': (0x10c6a8b8, 'tools.invokeSubagentArgs'),
    'define_subagent': (0x10a98988, 'tools.defineSubagentArgs'),
    'manage_subagents': (0x103ce128, 'tools.manageSubagentsArgs'),
    'write_file': (0x103ce878, 'tools.writeFileArgsWithArtifact'),
    'edit_file': (0x103ce2d8, 'tools.parallelEditFileArgsWithArtifact'),
    'search_web': (0x103ce638, 'tools.searchWebArgs'),
    'run_workflow': (0x10a9b598, 'runworkflow.runWorkflowArgs'),
    'swarm': (0x10dfd8a8, 'nativeswarm.manageSwarmArgs'),
    'ask_question': (0x101dbd58, 'tools.askQuestionArgs'),
}
TAG = re.compile(r'(\w+):("(?:[^"\\]|\\.)*")')
KIND = {1: 'boolean', 2: 'integer', 3: 'integer', 4: 'integer', 5: 'integer', 6: 'integer',
        7: 'integer', 8: 'integer', 9: 'integer', 10: 'integer', 11: 'integer',
        21: 'object', 23: 'array', 24: 'string', 25: 'object'}


def check_shape(g, address, prop, group, path):
    kind = g.raw[g.offset(address)+23] & 31
    if kind == 22:  # pointer
        return check_shape(g, g.ptr(address+48), prop, group, path)
    require(KIND[kind] == prop.get('type'), 'wrong JSON type ' + path)
    if kind == 23:
        check_shape(g, g.ptr(address+48), prop['items'], group, path + '[]')
    elif kind == 25:
        check_fields(g, address, prop, group, path + '.')


def check_fields(g, address, schema, group, prefix=''):
    fields = {}
    for name, typ, addr, tag in g.tagged_fields(address):
        tags = {k: json.loads(v) for k, v in TAG.findall(tag)}
        wire = tags.get('json', name).split(',')[0] or name
        require(wire not in fields, 'duplicate JSON property')
        fields[wire] = (name, typ, addr, tags)
    for key, prop in schema['properties'].items():
        path = prefix + key
        require(key in fields, 'no corresponding Go field for ' + path)
        name, typ, addr, tags = fields[key]
        group['fields'][path] = [name, typ]
        check_shape(g, addr, prop, group, path)
        rules = tags.get('jsonschema', '').split(',')
        # '-' fields can be re-added by a dynamic schema builder. The Go
        # type still applies. Do not derive required flags in that case.
        if 'required' in rules:
            require(key in schema.get('required', []), 'missing required ' + path)
            group['required'].append(path)
        enums = [x[5:] for x in rules if x.startswith('enum=')]
        if enums:
            require(enums == prop.get('enum'), 'enum mismatch ' + path)
            group['constraints'][path + '.enum'] = enums
        for rule in rules:
            name, _, value = rule.partition('=')
            if name in ('minItems', 'maxItems', 'minLength', 'minimum'):
                require(int(value) == prop[name], name + ' mismatch ' + path)
                group['constraints'][path + '.' + name] = int(value)
        if tags.get('jsonschema_description') == prop.get('description') and prop.get('description'):
            group['static_description_matches'].append(path)


def literal_return(g, i):
    ops = decode(g, i)
    if [op for _, _, op, _ in ops] != ['lea', 'mov', 'ret'] or not ops[1][3].startswith('ebx, '):
        return None
    pc, size, _, arg = ops[0]
    ref = slot(pc, size, arg)
    if ref is None:
        return None
    address = g.offset(ref)
    n = int(ops[1][3][5:], 0)
    return g.raw[address:address+n].decode()


def compare_schemas(g, definitions, implementations):
    require(list(TYPES) == [spec['name'] for spec in definitions], 'main preset declaration order')
    result = {}
    for spec in definitions:
        key = spec['name']
        address, name = TYPES[key]
        require(g.type_name(address) == name, 'wrong descriptor for ' + key)
        data = {'type': name, 'at': hex(address), 'fields': {}, 'required': [],
                'constraints': {}, 'static_description_matches': []}
        check_fields(g, address, spec['parametersJsonSchema'], data)
        for impl in implementations[key]:
            literal = literal_return(g, impl['Description'])
            if literal is not None:
                require(literal == spec['description'], 'literal description mismatch ' + key)
                data['constant_description'] = impl['Description']
        result[key] = data
    return result
