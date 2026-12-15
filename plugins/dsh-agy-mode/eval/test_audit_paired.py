"""Offline controls for paired-trace comparisons."""
from copy import deepcopy
from unittest import TestCase, main

from audit_paired import LENGTH_FEEDBACK, check_step, digest, normalize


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
            check_step(cut, after, prior_length_retries=4)
        after['openAIRequest']['messages'][-1] = {**feedback, 'content': LENGTH_FEEDBACK + '2'}
        self.assertEqual(check_step(cut, after, prior_length_retries=1), 0)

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
