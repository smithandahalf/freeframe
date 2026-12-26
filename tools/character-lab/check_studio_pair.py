"""Synthetic manifest tests. No model, film or vault required."""
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from studio_pair import load


class PairTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name)
        scope = dict(project='p', asset='a', version='v', revision='r', origin='https://test.invalid')
        self.job = dict(scope, spans=[[1, 2]])
        self.editor = dict(scope, segments=[dict(start=1, end=2, scene='B', text='Test dialogue')])

    def read(self, job, editor, review=True):
        for name, doc in [('job', job), ('editor', editor)]:
            (self.path / (name+'.json')).write_text(json.dumps(doc))
        return load(self.path, review=review)

    def test_valid(self):
        self.assertEqual(self.read(self.job, self.editor)['segments'][0]['scene'], 'B')

    def test_mismatch(self):
        for key in ('origin', 'revision', 'project', 'asset', 'version'):
            with self.subTest(key=key):
                for value in ('wrong', None, ''):
                    with self.assertRaises(ValueError):
                        self.read(dict(self.job, **{key: value}), self.editor)
                for doc in (self.job, self.editor):
                    with self.assertRaises(ValueError):
                        self.read(*[{k:v for k,v in d.items() if k!=key or d is not doc}
                                    for d in (self.job, self.editor)])
        with self.assertRaises(ValueError):
            self.read(dict(self.job, spans=[[1, 3]]), self.editor)

    def test_legacy_only_for_local_fixtures(self):
        for doc in (self.job, self.editor):
            del doc['origin'], doc['revision']
        self.read(self.job, self.editor, review=False)
        with self.assertRaises(ValueError):
            self.read(self.job, self.editor)


if __name__ == '__main__':
    unittest.main()
