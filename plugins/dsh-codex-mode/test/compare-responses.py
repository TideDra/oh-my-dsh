"""Check pairs of <model>-<case>-{native,dsh}.json HTTP captures. No network."""
import argparse
import copy
import concurrent.futures
import subprocess
import hashlib
import json
import re
from pathlib import Path

MODELS = ('gpt-6.3-astra', 'gpt-6.1-sol', 'gpt-6.1-terra')
CASES = 'tools single exec sessions nested phase reason trunc module error list clock image patch settle workspace ultra persistent encrypted fork latefork processfork implicit unqualified plaintext question notify'.split()
REQUIRED_HEADERS = {'thread-id', 'session-id', 'x-codex-turn-metadata', 'x-codex-window-id',
                    'x-openai-internal-codex-responses-lite', 'content-type'}
ID_PREFIX = {'additional_tools': 'at_', 'message': 'msg_', 'agent_message': 'amsg_',
             'function_call_output': 'fco_', 'custom_tool_call_output': 'ctco_'}


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def normalized(rows, case, model):
    """Retain item order and call references. Child and parent can race on the wire."""
    result = []
    root = rows[0]['body']['client_metadata']
    for row in rows:
        require(REQUIRED_HEADERS <= set(row['headers']), 'missing Responses headers')
        require(row['url'].endswith('/responses'), 'unexpected endpoint')
        body = copy.deepcopy(row['body'])
        meta = body.pop('client_metadata')
        require(body['model'] == model, 'model mismatch')
        require(meta['root_turn_id'] == root['turn_id'] and meta['session_id'] == root['session_id'],
                'broken root correlation')
        require(meta['x-codex-window-id'].startswith(meta['thread_id'] + ':'), 'window identity')
        child = meta['thread_id'] != root['thread_id']
        if child:
            require(meta['parent_turn_id'] == root['turn_id'] and
                    meta['x-codex-parent-thread-id'] == root['thread_id'] and
                    meta['x-openai-subagent'] == 'collab_spawn', 'child correlation')
        else:
            require(meta['turn_id'] == root['turn_id'], 'turn changed during tool replay')
        body['prompt_cache_key'] = bool(body['prompt_cache_key'])
        ids = set()
        for item in body['input']:
            kind = item['type']
            if kind in ID_PREFIX and item.get('role') != 'assistant':
                key = item.pop('id')
                require(key.startswith(ID_PREFIX[kind]) and key not in ids, 'invalid or duplicate ' + kind + ' id')
                ids.add(key)
            if kind == 'message':
                parts = item['content']
                # Host-installed skills and sandbox policies are provider specific.
                if item['role'] == 'developer':
                    parts[:] = [p for p in parts if not p.get('text', '').startswith('<skills_instructions>')]
                for part in parts:
                    text = part.get('text', '')
                    if text.startswith('<permissions instructions>'):
                        mode = 'workspace-write' if case == 'workspace' else 'danger-full-access'
                        require(mode in text, 'wrong sandbox mode')
                        text = '<permissions instructions>' + mode
                    if text.startswith('<environment_context>'):
                        text = text.replace('<entry access="write"><special>:tmpdir</special></entry>', '')
                    if case in ('sessions', 'processfork') and text.startswith('<command_sessions>'):
                        text = re.sub(r'running [0-9]+', 'running <id>', text)
                    if case == 'persistent' and text.startswith(('<developer_instructions>', '<current_time_reminder>')):
                        text = re.sub(r'\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC', '<time>', text)
                    if 'text' in part:
                        part['text'] = text
            if kind == 'custom_tool_call_output':
                for part in item['output']:
                    if part['type'] != 'input_text':
                        continue
                    text = re.sub(r'Wall time \d+\.\d+ seconds', 'Wall time <elapsed> seconds', part['text'])
                    if case in ('nested', 'trunc') and text.startswith('{'):
                        obj = json.loads(text)
                        require(isinstance(obj.pop('wall_time_seconds'), (int, float)) and obj.pop('chunk_id'), 'exec metadata')
                        text = json.dumps(obj, sort_keys=True)
                    if case == 'clock':
                        text = re.sub(r'\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC', '<time>', text)
                    part['text'] = text
            if kind == 'function_call_output' and case == 'tools':
                title, *lines = item['output'].splitlines()
                filtered = [line for line in lines if line.split(chr(96))[1] in MODELS]
                require(len(filtered) == 3, 'missing maintained models')
                item['output'] = [title, *sorted(filtered)]
        result.append((child, body))
    return sorted(result, key=lambda row: row[0])


def check(directory, model, case):
    key = model + '-' + case
    pairs = [json.loads((directory / (key + '-' + side + '.json')).read_text()) for side in ('native', 'dsh')]
    expected = 4 if case in ('latefork', 'processfork') else 3 if case in ('sessions', 'encrypted', 'fork', 'implicit', 'unqualified', 'plaintext') else 1 if case in ('single', 'workspace', 'ultra', 'persistent') else 2
    # Copilot may omit the namespace entirely. Native rejects that shape;
    # check this extension separately, never count it as native equivalence.
    counts = [len(rows) for rows in pairs]
    require(counts == ([2, 3] if case == 'unqualified' else [expected, expected]), 'unexpected request count')
    a, b = [rows[0]['body'] for rows in pairs]
    report = {'requests': expected, 'body_hashes': [[digest(r['body']) for r in rows] for rows in pairs],
              'base': a['input'][1]['content'] == b['input'][1]['content'],
              'tools': a['input'][0]['tools'] == b['input'][0]['tools'],
              'reasoning': a['reasoning'] == b['reasoning'], 'raw_input': a['input'] == b['input']}
    left, right = [normalized(rows, case, model) for rows in pairs]
    if case == 'sessions':
        for rows in [left, right]:
            commands = [p['text'] for i in rows[-1][1]['input'] for p in i.get('content') or []
                        if p.get('text', '').startswith('<command_sessions>')]
            require(commands == ['<command_sessions>running <id></command_sessions>',
                                 '<command_sessions>none</command_sessions>'], 'command lifecycle')
    if case.endswith('fork'):
        for rows in pairs:
            root = rows[0]['body']
            child = next(r['body'] for r in rows if 'parent_turn_id' in r['body']['client_metadata'])
            require(child['input'][:len(root['input'])] == root['input'], 'fork prefix changed')
            require(child['prompt_cache_key'] == root['prompt_cache_key'], 'fork cache mismatch')
    if case == 'notify' and model.startswith('gpt-6.1'):
        # Negative control: both providers reject this unadvertised tool.
        for rows, error in zip((left, right), ('unsupported call: send_message_to_user_async',
                                               'Error: unknown tool "send_message_to_user_async"')):
            output = rows[-1][1]['input'][-1]
            require(output['output'] == error, 'unexpected unsupported-tool behavior')
            output['output'] = '<unsupported>'
    if case == 'unqualified':
        require(left[1][1]['input'][-1]['output'] == 'unsupported call: spawn_agent', 'native routing changed')
        require(right[-1][0], 'missing Copilot child')
        child = right[-1][1]['input'][-1]
        require(child['type'] == 'agent_message' and child['recipient'] == '/root/audit', 'wrong recipient')
        require(child['content'][-1] == {'type': 'encrypted_content', 'encrypted_content': 'opaque_fixture_42'},
                'unqualified Copilot call lost encrypted payload')
        require(report['base'] and report['tools'] and report['reasoning'], 'initial contract mismatch')
        require(left[0] == right[0], 'initial requests differ')
        return {**report, 'requests': counts, 'comparison': 'Copilot extension: native rejected, DSH delivered',
                'differences': []}
    if case in ('encrypted', 'fork', 'latefork', 'processfork', 'implicit', 'plaintext'):
        require(left[-1][0] and right[-1][0], 'missing child request')
    report['differences'] = []
    for index, ((ca, x), (cb, y)) in enumerate(zip(left, right)):
        require(ca == cb, 'role mismatch')
        for field in sorted(set(x) | set(y)):
            if field == 'input':
                for i in range(max(len(x[field]), len(y[field]))):
                    if x[field][i:i+1] != y[field][i:i+1]:
                        report['differences'].append(f'{index}.input[{i}]')
            elif x.get(field) != y.get(field):
                report['differences'].append(f'{index}.{field}')
    return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--capture', action='store_true', help='generate fresh pairs against the loopback fixture')
    args = parser.parse_args()
    if args.capture:
        args.directory.mkdir(parents=True, exist_ok=True)
        def capture(pair):
            command = ['timeout', '-k', '4', '45', 'node', str(Path(__file__).with_name('capture-pair.mjs')),
                       *pair, str(args.directory.resolve())]
            subprocess.run(command, check=True)
        pairs = [(m, c) for m in MODELS for c in CASES if c != 'persistent' or m == MODELS[0]]
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(capture, pairs))
    results = {}
    for model in MODELS:
        for case in CASES:
            if case == 'persistent' and model != MODELS[0]:
                continue
            try:
                row = check(args.directory, model, case)
            except (OSError, ValueError, KeyError, IndexError, TypeError) as exc:
                row = {'differences': [str(exc)]}
            results[model + '-' + case] = row
    args.out.write_text(json.dumps(results, indent=2) + '\n')
    failed = {k: v['differences'] for k, v in results.items() if v['differences']}
    extensions = sum('comparison' in v for v in results.values())
    print(f'{len(results)} cases, including {extensions} Copilot extensions, {len(failed)} outside policy')
    for key, diffs in failed.items():
        print(key, diffs)
    raise SystemExit(bool(failed))
