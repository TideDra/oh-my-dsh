"""Deliberately misaligned gateway events must not produce plausible timings."""
import unittest

from time_profile import epoch, measure


class TraceTimings(unittest.TestCase):
    def test_native_truncation_and_adjacent_calls(self):
        row = measure(True, 0.2, 5.0, [(2.6, 10, 'a'), (4.2, 20, 'a')], [(0, 10), (2, 20)])
        self.assertEqual(row['output'], 30)
        self.assertEqual(row['first_s'], [0.0, 0.8])
        self.assertEqual(row['active_s'], [2.8, 4.0])
        self.assertEqual(row['between_s'], [0.0, 0.4])
        self.assertEqual(row['final_s'], [0.8, 0.8])

    def test_candidate_chronology(self):
        row = measure(False, 0, 9, [(1.1, 12, 'a'), (4.5, 13, 'a')], [(3, 12), (8, 13)])
        self.assertEqual(row['active_s'], [5.4, 5.4])
        self.assertEqual(row['between_s'], [1.5, 1.5])
        self.assertEqual(row['wall_s'], 9)

    def test_unaligned(self):
        captures = [(1, 3, 'a'), (4, 5, 'a')]
        for bad in ([(2, 3)], [(2, 5), (7, 3)], [(5, 3), (8, 5)], [(2, 3), (11, 5)]):
            with self.assertRaises(ValueError):
                measure(False, 0, 10, captures, bad)
        with self.assertRaises(ValueError):
            measure(True, 0, 10, captures, [(0, 3), (0, 5)])
        with self.assertRaises(ValueError):
            measure(False, 0, 10, [(1, 3, 'a'), (4, 5, 'b')], [(2, 3), (7, 5)])
        with self.assertRaises(ValueError):
            epoch('2026-01-01T00:00:00')


if __name__ == '__main__':
    unittest.main()
