import copy
import json
from pathlib import Path
import tempfile
import unittest

from nivram.persistence import ProjectStore, UnsupportedRecovery, _decode_recovery, validate_project
from nivram.source_appearance import legacy_project_copy

FIXTURE = json.loads(Path(__file__).with_name('source-appearance-storage-fixture.json').read_bytes())['evidence']


def project():
    e = copy.deepcopy(FIXTURE)
    return {'schema': 'nivram/2', **e['basis'], 'sourceAppearance': {
        'version': 1, 'revision': 0, 'basis': copy.deepcopy(e['basis']), 'source': e['source'],
        'observations': e['observations'], 'stale': []}}


class AppearanceStorageTests(unittest.TestCase):
    def test_old_and_new_save_reopen_and_independent_legacy_copy(self):
        p = project()
        self.assertEqual(validate_project(p), p)
        legacy = legacy_project_copy(p)
        self.assertEqual(legacy['schema'], 'nivram/1')
        self.assertNotIn('sourceAppearance', legacy)
        legacy['graph']['atoms'][0]['x'] = 7
        self.assertEqual(p['graph']['atoms'][0]['x'], 0)
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            store = ProjectStore(root / 'recovery')
            original = json.dumps(legacy).encode()
            old = root / 'old.nivram'
            old.write_bytes(original)
            self.assertEqual(store.open(old)['document'], legacy)
            self.assertEqual(old.read_bytes(), original)
            path = root / 'paired.nivram'
            saved = store.save(path, p)
            loaded = store.open(path)
            self.assertEqual(loaded['document'], p)
            self.assertEqual(loaded['disk_hash'], saved['disk_hash'])

    def test_recovery_stores_graph_and_lineage_atomically(self):
        with tempfile.TemporaryDirectory() as root:
            store = ProjectStore(Path(root) / 'recovery')
            p = project()
            p['sourceAppearance'].update(stale=['atom:b'], revision=3)
            p['graph']['atoms'][0]['x'] = 7
            gen = store.recovery_context()['generation']
            self.assertEqual(store.autosave(p, gen, 4)['status'], 'recovered-copy-saved')
            files = list((Path(root) / 'recovery').glob('*.json'))
            self.assertEqual(len(files), 1)
            saved = store.recover(files[0].stem)['document']
            self.assertEqual(saved['graph'], p['graph'])
            self.assertEqual(saved['sourceAppearance']['stale'], ['atom:a', 'atom:b'])
            self.assertEqual(saved['sourceAppearance']['revision'], 3)
            self.assertEqual(saved['sourceAppearance']['observations'], p['sourceAppearance']['observations'])

    def test_unknown_future_evidence_retains_original_and_recovery(self):
        p = project()
        p['sourceAppearance']['version'] = 7
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / 'future.nivram'
            data = json.dumps(p).encode()
            path.write_bytes(data)
            with self.assertRaises(ValueError):
                ProjectStore(Path(root) / 'rec').open(path)
            self.assertEqual(path.read_bytes(), data)
        with self.assertRaises(UnsupportedRecovery):
            _decode_recovery(json.dumps({'schema':'nivram-recovery/1', 'created_ns': 1, 'document':p}))

    def test_input_validation_and_recomputed_source_dependency(self):
        for mutate in [lambda a: a.update(version=3),lambda a: a['source'].update(crop=[0, 1, 99, 99]),
                       lambda a: a.update(stale=['atom:other']), lambda a: a['observations'][0].update(dependencies=[]),
                       lambda a: a['observations'][0].update(atomId='other'),lambda a: a.update(authoredSource=None),
                       lambda a: a['observations'][0].update(bounds=[1, 1, float('nan'), 9]),
                       lambda a: a['observations'][0].update(fontResource='https://unused.invalid')]:
            with self.subTest(mutate=mutate):
                p=project(); mutate(p['sourceAppearance'])
                with self.assertRaises(ValueError):
                    validate_project(p)
        p=project()
        p['graph']['atoms'].pop()
        self.assertEqual(validate_project(p)['sourceAppearance']['stale'], ['atom:b', 'coverage'])
        p=project()
        p['style']['color']=False
        self.assertEqual(validate_project(p)['sourceAppearance']['stale'], ['style'])
        self.assertEqual(p['sourceAppearance']['stale'], [])

    def test_v2_normal_batch_worker_preserves_evidence_and_graph(self):
        from nivram.import_preparation import ImportPreparationService
        p = project()
        result = ImportPreparationService().prepare_batch(json.dumps(p), '.nivram', {})
        self.assertEqual(result['project']['schema'], 'nivram/2')
        self.assertEqual(result['graph'], p['graph'])
        self.assertEqual(result['project']['sourceAppearance'], p['sourceAppearance'])

    def test_v1_cannot_smuggle_evidence_and_v2_requires_record(self):
        p = project(); p['schema']='nivram/1'
        with self.assertRaises(ValueError): validate_project(p)
        p=project(); p.pop('sourceAppearance')
        with self.assertRaises(ValueError): validate_project(p)
