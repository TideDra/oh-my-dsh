"""Checks and negative controls for the AGY 1.5.30 decision snapshot."""
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch
import json
import sys
import unittest

from logic import AgY, Decisions, SELECTED, SWITCHES


class LogicTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.g = AgY(CLI)
        cls.tested = Decisions(cls.g).evidence()

    @classmethod
    def tearDownClass(cls):
        cls.g.raw.close()

    def test_snapshot(self):
        path = Path(__file__).resolve().parents[2] / 'docs/analysis/agy-1.5.30-logic.json'
        self.assertEqual(json.loads(path.read_text()), self.tested)

    def test_graph(self):
        rows = self.tested['functions']
        self.assertEqual(set(map(int, rows)), set(SELECTED))
        self.assertFalse(any(row['unresolved_jumps'] for row in rows.values()))
        self.assertEqual({i: len(rows[str(i)]['switch'][1]) for i in SWITCHES},
                         {100906: 16, 100952: 9, 107359: 16, 217345: 26})
        for row in rows.values():
            self.assertEqual(row['experiments'], sum(n for _, _, n in row.get('entry_exit_counts', [])))

    def test_rejects_invalid_table_target(self):
        probe = Decisions(self.g)
        table = probe.reference(100952, SWITCHES[100952][0])
        real = self.g.ptr
        with patch.object(self.g, 'ptr', lambda addr: real(addr)+1 if addr == table else real(addr)):
            with self.assertRaisesRegex(ValueError, 'invalid switch'):
                probe.switch(100952)

    def test_rejects_unreviewed_code_and_calls(self):
        probe = Decisions(self.g)
        with self.assertRaisesRegex(ValueError, 'unreviewed'):
            probe.insns(0)
        with self.assertRaisesRegex(ValueError, 'unaligned'):
            probe.branch(100952, self.g.entries[100952] + 1, {})
        # Stop before appendErrorStep. No Go side effect may run in a test.
        with self.assertRaisesRegex(ValueError, 'unmodelled call'):
            probe.branch(100876, 0xaeef343, {0xaeef37e: None})

    def test_missing_budget_exit_is_rejected(self):
        probe = Decisions(self.g)
        values = deepcopy(probe.insns(100952))
        # Mutate only a scratch copy of one instruction's descriptor.
        # Removing the intended exit must not count as observed evidence.
        del values[0xaefdc2f]
        with patch.object(probe, 'insns', return_value=values):
            with self.assertRaisesRegex(ValueError, 'unaligned'):
                probe.output()

    def test_invocation_and_output_budget_are_independent(self):
        data = self.tested
        self.assertEqual(data['after_generate']['GENERATE_retry_1'], 'advance')
        self.assertEqual(data['after_generate']['GENERATE_retry_0'], 'yield')
        self.assertEqual(data['hooks']['pre_invocation']['EXECUTOR_TERMINATION_REASON_UNSPECIFIED'],
                         ['phase', 'GENERATE', 4, 4, 0, 0, -1])
        self.assertEqual(data['hooks']['post_invocation']['EXECUTOR_TERMINATION_REASON_EARLY_CONTINUE'],
                         ['phase', 'PRE_INVOCATION', 5, 5, 3, 7, 11])
        self.assertEqual(data['output']['used_0_through_5']['6'], ['retry-silent']*4 + ['exhausted']*2)
        self.assertEqual(data['output']['parse_error_fail_off_on']['1'], ['accept', 'parse-failure'])

    def test_dispatch_boundaries(self):
        data = self.tested
        self.assertEqual(data['dispatch']['parallel_caps']['1'], 'single')
        self.assertEqual(data['dispatch']['parallel_caps']['2'], 'check-tool')
        self.assertEqual(data['dispatch']['status']['CORTEX_STEP_STATUS_ERROR'][:2], [False, 'skip-tools'])
        self.assertEqual(data['dispatch']['status']['CORTEX_STEP_STATUS_DONE'][:2], [True, 'build-tools'])
        self.assertEqual(data['tool_loop']['resolve_next_generic']['CORTEX_STEP_STATUS_INVALID'], 'skip')
        self.assertEqual(data['continuation']['result_132_4_finish'], 'older')
        self.assertEqual(data['continuation']['result_132_3_finish'], 'decode')
        self.assertEqual(data['tool_loop']['batches']['done_then_invalid'], 'terminal')

    def test_background_and_workflow(self):
        cancel = {int(n) for n, row in self.tested['commands']['linux_signals'].items() if row[1] == 'cancel'}
        self.assertEqual(cancel, {1, 2, 15})
        self.assertEqual(self.tested['commands']['linux_signals']['9'][2], 137)
        self.assertEqual(self.tested['background']['termination']['6'], ['was canceled', 'cancel', True])
        self.assertEqual(self.tested['workflow']['encoded_bytes']['16777214+2+0'], [16777216, 'append'])
        self.assertEqual(self.tested['workflow']['encoded_bytes']['10+16777206+1'], [16777217, 'stop'])
        for maximum, header, marker, usable, left, right in self.tested['truncation']['max_header_marker_budget_head_tail']:
            self.assertEqual(usable, max(0, maximum-header-marker-2))
            self.assertEqual((left, right), (usable//2, usable//2))

    def test_history(self):
        data = self.tested
        self.assertEqual(data['pairing']['after_pruning']['unpaired_calls'], 'drop')
        self.assertEqual(data['pairing']['after_pruning']['thinking'], 'keep')
        self.assertEqual(data['history']['merge']['structured_prompt'], 'separate')
        self.assertEqual(data['history']['merge']['adjacent'], 'merge')
        self.assertFalse(data['same_byom']['second'][-1])
        self.assertTrue(data['same_byom']['left_empty'][-1])
        self.assertFalse(data['same_byom']['right_empty'][-1])


if __name__ == '__main__':
    CLI = Path(sys.argv.pop(1))
    unittest.main()
