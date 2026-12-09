import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock

from nivram.desktop import DesktopApi


class LegacyCopyTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        self.api = DesktopApi(root / 'profile')
        for resource in (self.api._images, self.api._batch, self.api._reference_exports):
            self.addCleanup(resource.close)
        self.original = root / 'current.nivram'
        self.original.write_bytes(b'protected active file')
        self.api._path = self.original
        self.api._server = SimpleNamespace(api_token='test-local-session')
        self.destination = root / 'legacy.nivram'
        self.chooser = Mock(return_value=str(self.destination))
        self.api._window = SimpleNamespace(create_file_dialog=self.chooser)
        self.project = {'schema':'nivram/1','graph':{'atoms':[], 'bonds':[]}}

    def save(self):
        return self.api.save_legacy_copy(self.project, 'test-local-session')

    def test_writes_separate_legacy_copy_and_retains_destination(self):
        self.assertEqual(self.save()['status'], 'saved')
        result = json.loads(self.destination.read_bytes())
        self.assertEqual(result['schema'], 'nivram/1')
        self.assertEqual(result['graph'], self.project['graph'])
        self.assertNotIn('sourceAppearance', result)
        self.assertEqual(self.api._path, self.original)
        self.assertEqual(self.original.read_bytes(), b'protected active file')

    def test_existing_and_cancelled_destinations_are_untouched(self):
        self.chooser.return_value = str(self.original)
        self.assertEqual(self.save()['status'], 'conflict')
        self.assertEqual(self.original.read_bytes(), b'protected active file')
        self.chooser.return_value = None
        self.assertEqual(self.save()['status'], 'cancelled')
        self.assertFalse(self.destination.exists())

    def test_forbidden_input_stops_before_chooser(self):
        with self.assertRaises(PermissionError):
            self.api.save_legacy_copy(self.project, 'wrong-session')
        self.project['schema'] = 'nivram/2'
        with self.assertRaises(ValueError):
            self.save()
        self.chooser.assert_not_called()
