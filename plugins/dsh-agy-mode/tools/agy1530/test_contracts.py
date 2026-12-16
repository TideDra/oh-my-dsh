"""Negative controls for the pinned build. Run using Python, without an LLM."""
from copy import deepcopy
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import contracts
from metadata import AgY

RECORD = contracts.ROOT / 'docs/analysis/agy-1.5.30-source.json'


class CheckEvidence(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.image = AgY(CLI)
        cls.data = json.loads(RECORD.read_text())

    @classmethod
    def tearDownClass(cls):
        cls.image.raw.close()

    def test_primary(self):
        result = contracts.records(self.image)
        expected = {key: self.data[key] for key in result}
        self.assertEqual(json.loads(json.dumps(result)), expected)
        self.assertEqual(contracts.prelude(self.image, True), self.data['reference']['prelude'])

    def test_identity(self):
        with TemporaryDirectory() as sandbox:
            file = Path(sandbox) / 'wrong-build'
            file.write_bytes(b'not a pinned image')
            with self.assertRaisesRegex(ValueError, 'verified agy'):
                AgY(file)

    def test_wire_property_shape(self):
        declarations = json.loads((contracts.ROOT / 'src/agy-main-15-tools.json').read_text())
        implementations = self.data['core_tool']['main']
        for case in ('wrong_type', 'lost_required', 'edited_enum'):
            items = deepcopy(declarations)
            by_name = {spec['name']: spec['parametersJsonSchema'] for spec in items}
            if case == 'wrong_type':
                by_name['read_file']['properties']['StartLine']['type'] = 'string'
            elif case == 'lost_required':
                by_name['edit_file']['properties']['Edits']['items']['required'].remove('Replacement')
            else:
                by_name['manage_task']['properties']['Action']['enum'].append('invented')
            with self.subTest(case=case), self.assertRaises(ValueError):
                contracts.compare_schemas(self.image, items, implementations)

    def test_wrong_field(self):
        changed = deepcopy(contracts.STRUCTS)
        changed[0x10db0770][1]['OutputRetryCount'] = 0x40
        with patch.object(contracts, 'STRUCTS', changed):
            with self.assertRaisesRegex(ValueError, 'OutputRetryCount offset'):
                contracts.records(self.image)

    def test_bad_call_target(self):
        # Substituting the code for transport failures for a successful
        # generation must fail the retry call-graph check.
        with patch.dict(contracts.EDGES, {100887: [100888]}):
            with self.assertRaisesRegex(ValueError, 'missing direct call'):
                contracts.records(self.image)

    def test_bad_branch(self):
        pc = 0x0aef86a0
        with patch.dict(contracts.SITES, {pc: (100915, 'cmp', 'r10, 2')}):
            with self.assertRaisesRegex(ValueError, 'instruction mismatch'):
                contracts.records(self.image)


if __name__ == '__main__':
    CLI = Path(sys.argv.pop(1))
    unittest.main()
