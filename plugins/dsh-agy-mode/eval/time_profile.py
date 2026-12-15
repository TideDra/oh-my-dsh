"""Attribute elapsed time using existing private gateway and session clocks.

This is supplementary to audit_paired.py. It requires one chronological
main-model stream per trial. Never infer provider-only latency from these
intervals. The native and DSH gateway timestamps mark different endpoints.
"""
import argparse
from collections import defaultdict
from datetime import datetime
import json
from pathlib import Path
from statistics import mean

from audit_paired import MODEL, UUID, require


def epoch(s):
    timestamp = datetime.fromisoformat(s)
    require(timestamp.tzinfo is not None, 'missing time zone')
    return timestamp.timestamp()


def measure(native, agent_start, agent_end, calls, steps):
    """Use only matched response counts, output usage, and event timestamps."""
    require(calls and len(calls) == len(steps), 'main request and step counts differ')
    require(len({r[2] for r in calls}) == 1, 'multiple main conversations')
    require([r[1] for r in calls] == [s[1] for s in steps], 'per-step output token mismatch')
    starts, ends = [], []
    previous_end = agent_start
    for (gateway, _, _), (event, _) in zip(calls, steps, strict=True):
        if native:
            # Native stores the planner creation time at second precision.
            # The gateway records upstream end. Constrain the uncertain
            # creation instant to this second and the adjacent end events.
            low, high = max(event, previous_end), min(event + 1, gateway)
            require(low < event + 1, 'no admissible creation time in this second')
            end = gateway
        else:
            # DSH gateway time precedes reading the request body. The
            # assistant event is committed by the loop after generation.
            low = high = gateway
            end = event
        require(previous_end <= low <= high <= end <= agent_end, 'non-serial or unaligned clocks')
        starts.append((low, high))
        ends.append(end)
        previous_end = end
    slices = []
    for j in (0, 1):
        first = starts[0][j] - agent_start
        active = sum(t - s[j] for t, s in zip(ends, starts, strict=True))
        between = sum(s[j] - t for t, s in zip(ends[:-1], starts[1:], strict=True))
        final = agent_end - ends[-1]
        require(abs(first + active + between + final - (agent_end - agent_start)) < 1e-4, 'unaccounted time')
        slices.append(dict(first=first, active=active, between=between, final=final))
    return {
        'responses': len(calls),
        'output': sum(r[1] for r in calls),
        'wall_s': round(agent_end - agent_start, 3),
        **{key + '_s': sorted(round(r[key], 3) for r in slices) for key in slices[0]},
    }


def load(folder, native, baseline):
    requests = defaultdict(list)
    with (folder / '_wire_captures/bridge-captures.jsonl').open() as raw:
        for line in raw:
            row = json.loads(line)
            req = row['openAIRequest']
            if req['model'] != MODEL:
                continue
            require(not row.get('errorStatus') and row.get('finishReason'), 'unsettled generation')
            session = UUID.search(req['messages'][0]['content'])
            require(session, 'missing conversation')
            if native:
                usage = row['finalUsageMetadata']
                output = usage.get('candidatesTokenCount', 0) + usage.get('thoughtsTokenCount', 0)
            else:
                output = row['usage']['completion_tokens']
            requests[row['trialId']].append((epoch(row['ts']), output, session[1]))
    result = {}
    for path in sorted(folder.glob('*/result.json')):
        trial = json.loads(path.read_text())
        task = trial['task_name'].split('/')[-1]
        require(task not in result and task in baseline, 'unexpected job member')
        reference = baseline[task]['native' if native else 'candidate']
        require(trial['task_checksum'] == reference['checksum'], 'task checksum changed')
        timing = trial['agent_execution']
        events = path.parent / 'agent' / ('antigravity-cli.trajectory.jsonl' if native else 'dsh-session.jsonl')
        steps = []
        with events.open() as file:
            for row in map(json.loads, file):
                if native and row['type'] == 'PLANNER_RESPONSE':
                    require(row['created_at'].endswith('Z') and '.' not in row['created_at'], 'unexpected precision')
                    steps.append((epoch(row['created_at']), row['output_tokens']))
                elif not native and row['type'] == 'assistant/message':
                    steps.append((row['time'] / 1000, row['data']['usage']['outputTokens']))
        stats = measure(native, epoch(timing['started_at']), epoch(timing['finished_at']),
                        requests.pop(trial['trial_name']), steps)
        require(stats['responses'] == reference['requests'] - reference['auxiliary'], 'request count changed')
        require(abs(stats['wall_s'] - reference['agent_s']) <= 0.0011, 'wall time changed')
        result[task] = stats
    require(not requests and result.keys() == baseline.keys(), 'unmatched trial')
    return result


def average(rows):
    keys = ['first_s', 'active_s', 'between_s', 'final_s']
    return {k: [round(mean(r[k][i] for r in rows), 3) for i in (0, 1)] for k in keys}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('native', type=Path)
    p.add_argument('candidate', type=Path)
    p.add_argument('paired', type=Path)
    p.add_argument('--out', type=Path, required=True)
    args = p.parse_args()
    report = json.loads(args.paired.read_text())
    require(report['dataset_checked'] and report['summary']['matched'] == 10, 'complete matched run required')
    baseline = report['tasks']
    require(len(baseline) == 10, 'expected all ten trials')
    jobs = {name: load(path, name == 'native', baseline)
            for name, path in [('native', args.native), ('candidate', args.candidate)]}
    result = {
        'unit': 'seconds, [lower, upper] from event timestamps, inclusive of the network',
        'native': 'Planner creation second to upstream end, constrained by prior end and agent start.',
        'candidate': 'Gateway request arrival to durable DSH assistant message.',
        'mean_all_tasks': {name: average(list(rows.values())) for name, rows in jobs.items()},
        'tasks': {t: {name: rows[t] for name, rows in jobs.items()} for t in sorted(baseline)},
    }
    args.out.write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps(result['mean_all_tasks']))


if __name__ == '__main__':
    main()
