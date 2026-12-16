"""Offline controls for paired-trace comparisons."""
from copy import deepcopy
from unittest import TestCase, main

from audit_paired import (
    LENGTH_FEEDBACK, MALFORMED_FEEDBACK, POLICY_FEEDBACK,
    audit_transition, check_step, digest, normalize,
)


def request():
    key = '0d04b044-fc50-4ff1-b12a-15871846e979'
    return {
        'model': 'gemini-4-hydrogen',
        'reasoning_effort': 'xhigh',
        'stream': True,
        'stream_options': {'include_usage': True},
        'max_tokens': 65536,
        'messages': [
            {'role': 'system', 'content': 'Conversation ID: ' + key + '\nArtifact Directory Path: /brain/' + key},
            {'role': 'user', 'content': '<USER_REQUEST>\nSample\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\n'
                'The current local time is: 2026-12-14T16:35:00Z.\n</ADDITIONAL_METADATA>'},
        ],
        'tools': [{'type': 'function', 'function': {'name': 'item_' + str(i)}} for i in range(15)],
    }


class Controls(TestCase):
    def test_only_documented_equivalents(self):
        a, b = request(), request()
        b['max_completion_tokens'] = b.pop('max_tokens')
        b['store'] = False
        b['messages'][1]['content'] = b['messages'][1]['content'].replace('16:35', '18:09')
        self.assertEqual(normalize(a), normalize(b))
        b['messages'][1]['content'] = b['messages'][1]['content'].replace('Sample', 'Changed')
        self.assertNotEqual(digest(normalize(a)), digest(normalize(b)))
        for field, value in [('store', True), ('reasoning_effort', 'low'), ('tools', []),
                             ('max_tokens', 1234), ('stream', False)]:
            with self.subTest(field=field), self.assertRaises(ValueError):
                normalize({**a, field: value})
        b = request()
        b['tools'].reverse()
        self.assertNotEqual(digest(normalize(a)), digest(normalize(b)))

    def test_incomplete_calls_require_the_exact_retry(self):
        first = request()
        cut = {'openAIRequest': first, 'finishReason': 'length', 'done': True,
               'toolCalls': [{'id': 'partial', 'name': 'write_file'}]}
        next_request = deepcopy(first)
        feedback = {'role': 'user', 'content': LENGTH_FEEDBACK + '3'}
        next_request['messages'].append(feedback)
        after = {'openAIRequest': next_request}
        self.assertEqual(check_step(cut, after), 0)
        for replacement in ([], [{**feedback, 'role': 'assistant'}],
                            [{**feedback, 'content': LENGTH_FEEDBACK + '2'}],
                            [{**feedback, 'content': 'incomplete'}],
                            [{'role': 'assistant', 'tool_calls': []}, feedback],
                            [feedback, {'role': 'tool', 'tool_call_id': 'partial', 'content': 'Created file.'}]):
            with self.subTest(replacement=replacement), self.assertRaises(ValueError):
                check_step(cut, {'openAIRequest': {**first, 'messages': first['messages'] + replacement}})
        for bad in ({'finishReason': 'tool_calls'}, {'streamError': True}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                check_step({**cut, **bad}, after)
        with self.assertRaises(ValueError):
            check_step(cut, after, prior_output_retries=4)
        after['openAIRequest']['messages'][-1] = {**feedback, 'content': LENGTH_FEEDBACK + '2'}
        self.assertEqual(check_step(cut, after, prior_output_retries=1), 0)

    def test_shared_budget_rejects_reset_after_mixed_stops(self):
        snap = request()
        used = 0
        for code, prefix, kind, remaining in [
            ('length', LENGTH_FEEDBACK, 'length', 3),
            ('SAFETY', POLICY_FEEDBACK, 'policy', 2),
            ('length', LENGTH_FEEDBACK, 'length', 1),
            ('MALFORMED_FUNCTION_CALL', MALFORMED_FEEDBACK, 'malformed', 0),
        ]:
            before = {'openAIRequest': snap, 'finishReason': code, 'toolCalls': [{'id': 'cut', 'name': 'item_0'}]}
            after = {'openAIRequest': deepcopy(snap)}
            after['openAIRequest']['messages'].append({'role': 'user', 'content': prefix + str(remaining)})
            if remaining != 3:
                reset = deepcopy(after)
                reset['openAIRequest']['messages'][-1]['content'] = prefix + '3'
                with self.assertRaisesRegex(ValueError, 'invalid .* retry'):
                    audit_transition(before, reset, used)
            used, replayed, discarded, reason = audit_transition(before, after, used)
            self.assertEqual((used, replayed, discarded, reason), (4 - remaining, 0, 1, kind))
            snap = after['openAIRequest']
        with self.assertRaisesRegex(ValueError, 'budget exceeded'):
            audit_transition({'openAIRequest': snap, 'finishReason': 'OTHER'}, {'openAIRequest': snap}, used)
        end = {'openAIRequest': snap, 'finishReason': 'stop'}
        self.assertEqual(audit_transition(end, end, used), (0, 0, 0, None))

    def test_empty_stop_enters_posthook_after_reset(self):
        first = request()
        first['messages'].append({'role': 'user', 'content': LENGTH_FEEDBACK + '3'})
        empty = {'openAIRequest': first, 'finishReason': 'stop'}
        retry = deepcopy(first)
        retry['messages'].append({'role': 'user', 'content': 'Error: model output error: model output must '
                                  'contain either output text or tool calls, these cannot both be empty, please try again'})
        cut = {'openAIRequest': retry, 'finishReason': 'length'}
        used, _, _, _ = audit_transition(empty, cut, 1)
        self.assertEqual(used, 0)
        again = deepcopy(retry)
        again['messages'].append({'role': 'user', 'content': LENGTH_FEEDBACK + '3'})
        self.assertEqual(audit_transition(cut, {'openAIRequest': again}, used), (1, 0, 0, 'length'))
        again['messages'][-1]['content'] = LENGTH_FEEDBACK + '2'
        with self.assertRaisesRegex(ValueError, 'invalid length retry'):
            audit_transition(cut, {'openAIRequest': again}, used)

    def test_silent_retry_preserves_history_and_spends_the_same_budget(self):
        snap = request()
        cut = {'openAIRequest': snap, 'finishReason': 'MALFORMED_RESPONSE',
               'toolCalls': [{'id': 'cut', 'name': 'write_file'}]}
        self.assertEqual(audit_transition(cut, cut, 2), (3, 0, 1, 'silent'))
        leak = deepcopy(cut)
        leak['openAIRequest']['messages'].append({'role': 'assistant', 'content': 'partial'})
        with self.assertRaisesRegex(ValueError, 'changed history'):
            audit_transition(cut, leak, 2)
        self.assertEqual(audit_transition({'openAIRequest': snap, 'errorStatus': 429}, cut, 2), (2, 0, 0, None))

    def test_replay_links_and_prefix(self):
        snapshot = request()
        source = {'openAIRequest': snapshot, 'finishReason': 'tool_calls',
                  'toolCalls': [{'id': 'first', 'name': 'item_1'}]}
        target = deepcopy(snapshot)
        target['messages'] += [
            {'role': 'assistant', 'reasoning_opaque': 'dummy', 'content': None,
             'tool_calls': [{'id': 'first', 'function': {'name': 'item_1'}}]},
            {'role': 'tool', 'tool_call_id': 'first', 'content': 'ok'},
        ]
        self.assertEqual(check_step(source, {'openAIRequest': target}), 1)
        for change in ('prefix', 'result', 'name', 'signature', 'declaration', 'disappear'):
            bad = deepcopy(target)
            if change == 'prefix':
                bad['messages'][1]['content'] = ''
            if change == 'result':
                bad['messages'][-1]['tool_call_id'] = 'wrong'
            if change == 'name':
                bad['messages'][2]['tool_calls'][0]['function']['name'] = 'other'
            if change == 'signature':
                bad['messages'][2].pop('reasoning_opaque')
            if change == 'declaration':
                bad['tools'].pop()
            if change == 'disappear':
                bad['messages'].pop()
            with self.subTest(change=change), self.assertRaises(ValueError):
                check_step(source, {'openAIRequest': bad})


if __name__ == '__main__':
    main()
