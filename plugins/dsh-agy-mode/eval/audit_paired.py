"""Compare matched Harbor jobs without exporting prompts, traces or provider signatures."""
from __future__ import annotations

import argparse
from collections import Counter
from datetime import datetime
from hashlib import sha256
import os
import json
import math
from pathlib import Path
import re
from statistics import mean, median

HERE = Path(__file__).resolve().parent
MODEL = 'gemini-4-hydrogen'
EFFORT = 'xhigh'
UUID = re.compile(r'(?m)^Conversation ID: ([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$')
TIME = re.compile(r'The current local time is: (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)\.')


def require(ok, error):
    if not ok:
        raise ValueError(error)


def seconds(record):
    return round((datetime.fromisoformat(record['finished_at']) -
                  datetime.fromisoformat(record['started_at'])).total_seconds(), 3)


def digest(value):
    return sha256(json.dumps(value, ensure_ascii=False, separators=(',', ':'), sort_keys=True).encode()).hexdigest()


def normalize(request):
    """Normalize the documented transport field equivalents and dynamic locations only."""
    body = dict(request)
    require(body['model'] == MODEL and body['reasoning_effort'] == EFFORT, 'wrong model or reasoning effort')
    require(body['stream'] is True and body['stream_options'] == {'include_usage': True}, 'unexpected streaming settings')
    if 'store' in body:
        require(body.pop('store') is False, 'expected store=false')
    if 'max_completion_tokens' in body:
        require('max_tokens' not in body, 'conflicting output limits')
        body['max_tokens'] = body.pop('max_completion_tokens')
    require(body['max_tokens'] == 65536, 'wrong output limit')
    system, user = body['messages']
    require(system['role'] == 'system' and user['role'] == 'user', 'initial role order')
    prompt = system['content']
    ids = UUID.findall(prompt)
    require(len(ids) == 1 and prompt.count(ids[0]) == 2 and
            '/brain/' + ids[0] in prompt, 'conversation/artifact ID mismatch')
    require(user['content'].startswith('<USER_REQUEST>\n') and
            '\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\n' in user['content'], 'missing task')
    clocks = TIME.findall(user['content'])
    require(len(clocks) == 1, 'missing or duplicate timestamp')
    datetime.fromisoformat(clocks[0])
    require(len(body['tools']) == 15, 'incorrect tool count')
    body['messages'] = [
        {**system, 'content': prompt.replace(ids[0], '<session>')},
        {**user, 'content': user['content'].replace(clocks[0], '<time>', 1)},
    ]
    return body


# Match the raw Gemini / Chat Completions terminal code. Validate
# rejected candidates independently of how many tool deltas arrived.
# The expected feedback comes from the pinned native probes.
ACCEPTED = {'STOP', 'END', 'TOOL_CALLS', 'FUNCTION_CALL', 'FINISH_REASON_UNSPECIFIED',
            'MISSING_THOUGHT_SIGNATURE'}
LENGTH_STOPS = {'LENGTH', 'MAX_TOKENS', 'CONTINUATION'}
POLICY_STOPS = {'SAFETY', 'PROHIBITED_CONTENT', 'RECITATION', 'BLOCKLIST', 'SPII', 'ESCALATION',
                'MODEL_ARMOR', 'PUP_LIMITED_DISABLED', 'IMAGE_SAFETY', 'IMAGE_OTHER',
                'IMAGE_RECITATION', 'IMAGE_PROHIBITED_CONTENT', 'CONTENT_FILTER'}
MALFORMED_STOPS = {'MALFORMED_FUNCTION_CALL', 'UNEXPECTED_TOOL_CALL'}
LENGTH_FEEDBACK = (
    'Error: A response attempt was discarded because its combined reasoning and output exceeded the output token limit\n'
    'Please keep your reasoning and response shorter\nRetries remaining: '
)
POLICY_FEEDBACK = (
    'Error: A response attempt was blocked by content safety filters\n'
    'Please provide a response that complies with content policies, or briefly explain to the user why you cannot help with this request\n'
    'Retries remaining: '
)
MALFORMED_FEEDBACK = (
    'Error: A response attempt was discarded because it contained an improperly formatted function call\n'
    'Please use a properly formatted function call\nRetries remaining: '
)


def disposition(row):
    if row.get('errorStatus') or not row.get('finishReason'):
        return 'transport'
    code = row['finishReason'].upper().replace('-', '_')
    if code in ACCEPTED:
        return 'accepted'
    if code in LENGTH_STOPS:
        return 'length'
    if code in POLICY_STOPS:
        return 'policy'
    if code in MALFORMED_STOPS:
        return 'malformed'
    return 'silent'


def check_step(previous, current, *, prior_output_retries=0):
    old = previous['openAIRequest']
    new = current['openAIRequest']
    n = len(old['messages'])
    require(new['messages'][:n] == old['messages'], 'history prefix changed')
    require({k: v for k, v in new.items() if k != 'messages'} ==
            {k: v for k, v in old.items() if k != 'messages'}, 'settings/tools changed')
    kind = disposition(previous)
    if kind == 'transport':
        return 0
    if kind != 'accepted':
        require(not previous.get('streamError'), 'terminal rejection with a stream error')
        require(0 <= prior_output_retries < 4, 'output retry budget exceeded')
        if kind == 'silent':
            require(new['messages'] == old['messages'], 'silent retry changed history')
            return 0
        template = {'length': LENGTH_FEEDBACK, 'policy': POLICY_FEEDBACK, 'malformed': MALFORMED_FEEDBACK}[kind]
        detail = previous.get('finishMessage')
        if detail:
            template = template.replace('\n', ': ' + detail + '\n', 1)
        feedback = template + str(3 - prior_output_retries)
        require(new['messages'][n:] == [{'role': 'user', 'content': feedback}],
                f'invalid {kind} retry or leaked candidate/tool result')
        return 0
    expected = previous.get('toolCalls', [])
    if not expected:
        require(not any(m.get('tool_calls') for m in new['messages'][n:]), 'unrecorded tool calls')
        return 0
    delta = new['messages'][n:]
    require(delta and delta[0]['role'] == 'assistant', 'missing assistant')
    calls = delta[0].get('tool_calls', [])
    ids = [item['id'] for item in expected]
    require(all(ids) and len(set(ids)) == len(ids), 'empty or duplicate call id')
    require([(c['id'], c['function']['name']) for c in calls] ==
            [(c['id'], c['name']) for c in expected], 'wrong call replay')
    require([m['tool_call_id'] for m in delta if m['role'] == 'tool'] == ids, 'lost/reordered tool result')
    require(bool(delta[0].get('reasoning_opaque')) and 'reasoning_text' not in delta[0],
            'incorrect Gemini signature or thought replay')
    return len(calls)


def audit_transition(prev, current, used):
    replayed = check_step(prev, current, prior_output_retries=used)
    kind = disposition(prev)
    if kind == 'transport':
        return used, 0, 0, None
    if kind == 'accepted':
        return 0, replayed, 0, None
    return used + 1, 0, len(prev.get('toolCalls', [])), kind


def load_job(path, names, partial, dataset=None):
    data = json.loads((path / 'result.json').read_text())
    if not partial:
        require(data.get('finished_at') and data['n_total_trials'] == len(names), 'unfinished or wrong size')
    results = {}
    for f in path.glob('*/result.json'):
        trial = json.loads(f.read_text())
        name = trial['task_name'].split('/')[-1]
        require(name in names and name not in results, 'unexpected or duplicate task ' + name)
        cfg = trial['config']['agent']
        require(cfg['model_name'].split('/')[-1] == MODEL and cfg['kwargs']['reasoning_effort'] == EFFORT
                and cfg['max_timeout_sec'] == 1800, name + ' wrong runner settings')
        results[name] = {
            'checksum': trial['task_checksum'], 'trial': trial['trial_name'],
            'peak_tokens': 0, 'checkpoint_calls': 0, 'main_http_errors': 0,
            'reward': ((trial.get('verifier_result') or {}).get('rewards') or {}).get('reward'),
            'exception': (trial.get('exception_info') or {}).get('exception_type'),
            'agent_s': seconds(trial['agent_execution']), 'total_s': seconds(trial),
            'version': trial['agent_info']['version'],
            'requests': 0, 'auxiliary': 0, 'http_errors': Counter(), 'sse_incomplete': 0,
            'flags_after_finish': 0, 'done_frames': 0, 'missing_usage': 0, 'tool_calls': 0, 'replayed_calls': 0,
            'discarded_calls': 0, 'output_retries': Counter(),
            'prompt': 0, 'cached': 0, 'output': 0, 'tools': Counter(), 'steps_checked': 0,
        }
    if not partial:
        require(set(results) == set(names), 'missing tasks')
    conversations = {}
    output_retries = Counter()
    seen = set()
    captures = path / '_wire_captures' / 'bridge-captures.jsonl'
    with captures.open() as file:
        for line in file:
            row = json.loads(line)
            tag = row['trialId']
            name = tag.split('__')[0]
            if partial and name not in results:
                continue
            trial = results[name]
            require(tag == trial['trial'], 'unmatched trial id ' + tag)
            trial['requests'] += 1
            req = row['openAIRequest']
            if row.get('errorStatus'):
                code = str(row['errorStatus'])
                trial['http_errors'][req['model'] + ':' + code] += 1
            elif not row.get('finishReason'):
                trial['sse_incomplete'] += 1
            elif row.get('closedAfterFinish') or row.get('streamError'):
                trial['flags_after_finish'] += 1
            if row.get('done'):
                trial['done_frames'] += 1
            usage = row.get('usage') or row.get('finalUsageMetadata')
            if usage:
                total = usage.get('total_tokens', usage.get('totalTokenCount', 0))
                trial['peak_tokens'] = max(trial['peak_tokens'], total)
                trial['prompt'] += usage.get('prompt_tokens', usage.get('promptTokenCount', 0))
                trial['cached'] += (usage.get('prompt_tokens_details') or {}).get('cached_tokens',
                                    usage.get('cachedContentTokenCount', 0))
                trial['output'] += usage.get('completion_tokens',
                                    usage.get('candidatesTokenCount', 0) + usage.get('thoughtsTokenCount', 0))
            elif not row.get('errorStatus'):
                trial['missing_usage'] += 1
            if req['model'] != MODEL:
                trial['auxiliary'] += 1
                continue
            if row.get('errorStatus'):
                trial['main_http_errors'] += 1
            if req.get('max_tokens', req.get('max_completion_tokens')) in (16384, 32768):
                trial['checkpoint_calls'] += 1
            session = UUID.search(req['messages'][0]['content']).group(1)
            if session not in conversations:
                require(name not in seen, name + ' unexpected extra main-model thread')
                seen.add(name)
                first = normalize(req)
                task_text = req['messages'][1]['content'].split('\n</USER_REQUEST>\n', 1)[0].removeprefix('<USER_REQUEST>\n')
                require(task_text, 'empty task input ' + name)
                if dataset is not None:
                    expected = (dataset / name / 'instruction.md').read_text()
                    require(expected == task_text, 'task text differs from instruction.md for ' + name)
                trial['instruction_sha256'] = sha256(task_text.encode()).hexdigest()
                trial['first_sha256'] = digest(first)
                trial['tools_sha256'] = digest(first['tools'])
            else:
                prev = conversations[session]
                require(prev['trialId'] == tag, 'conversation identity reused')
                used, replayed, discarded, reason = audit_transition(prev, row, output_retries[session])
                output_retries[session] = used
                trial['replayed_calls'] += replayed
                trial['discarded_calls'] += discarded
                if reason:
                    trial['output_retries'][reason] += 1
                trial['steps_checked'] += 1
            trial['tools'].update(c['name'] for c in row.get('toolCalls', []))
            trial['tool_calls'] += len(row.get('toolCalls', []))
            conversations[session] = row
    for name, trial in results.items():
        require(trial.get('first_sha256'), name + ' lacks requests')
        trial['unreplayed_at_exit'] = trial['tool_calls'] - trial['replayed_calls'] - trial['discarded_calls']
        if not trial['exception']:
            require(trial['unreplayed_at_exit'] == 0, name + ' has unsettled tool calls')
        trial.pop('trial')
    return results


def passed(t):
    return t['reward'] == 1 and not t['exception']


def summarize(rows):
    times = [t['agent_s'] for t in rows]
    totals = {k: sum(t[k] for t in rows) for k in ('requests', 'steps_checked', 'tool_calls',
        'replayed_calls', 'discarded_calls', 'prompt', 'cached', 'output', 'sse_incomplete', 'flags_after_finish',
        'done_frames', 'missing_usage', 'auxiliary', 'checkpoint_calls', 'main_http_errors')}
    totals['output_retries'] = dict(sum((row['output_retries'] for row in rows), Counter()))
    return dict(totals, clean=sum(passed(t) for t in rows), score=sum(t['reward'] or 0 for t in rows),
                peak_tokens=max(t['peak_tokens'] for t in rows),
                mean_s=round(mean(times), 2), median_s=round(median(times), 2),
                cache_pct=round(100 * totals['cached'] / max(1, totals['prompt']), 2))


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('native', type=Path)
    p.add_argument('candidate', type=Path)
    p.add_argument('--tasks', type=Path, default=HERE / 'tasks-10.txt')
    p.add_argument('--out', type=Path)
    p.add_argument('--partial', action='store_true')
    p.add_argument('--dataset', type=Path, default=os.environ.get('FRONTIER_DATASET_PATH'))
    args = p.parse_args()
    names = args.tasks.read_text().split()
    jobs = {k: load_job(folder, names, args.partial, args.dataset) for k, folder in
            [('native', args.native), ('candidate', args.candidate)]}
    matched = [n for n in names if all(n in job for job in jobs.values())]
    require(matched, 'no completed pairs')
    require({v['version'] for v in jobs['native'].values()} == {'1.5.30'}, 'wrong reference version')
    ratios = []
    for name in matched:
        a, b = (job[name] for job in jobs.values())
        require(a['checksum'] == b['checksum'], 'different dataset ' + name)
        require(a['first_sha256'] == b['first_sha256'], 'different normalized initial request ' + name)
        if passed(a) and passed(b):
            ratios.append(b['agent_s'] / a['agent_s'])
    summary = {k: summarize([job[name] for name in matched]) for k, job in jobs.items()}
    summary.update(matched=len(matched), both_passed=len(ratios),
        geomean_time_ratio=round(math.exp(mean(map(math.log, ratios))), 4) if ratios else None)
    print(json.dumps(summary, indent=2))
    if args.out:
        report = {'model': MODEL, 'effort': EFFORT, 'dataset_checked': args.dataset is not None,
                  'summary': summary,
                  'tasks': {n: {k: job[n] for k, job in jobs.items()} for n in matched}}
        args.out.write_text(json.dumps(report, indent=2) + '\n')


if __name__ == '__main__':
    main()
