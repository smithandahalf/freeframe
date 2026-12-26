import json
import os
from pathlib import Path
import secrets
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parent))
from enrollment import crypt,enroll,vault
from ensemble_fixture import plan
from identify import clean_span,screenplay,suggest
from voices import run_device

JOB = dict(project='project',asset='a',version='1')
LINE = dict(start=0,end=2,text='The boat is on the river.')
VOICE = [1.,0.]
REFS = [dict(name=name,source=['a','1',i,i+1,'voice'],vector=v)
        for i,(name,v) in enumerate([('A',VOICE),('A',VOICE),('B',[0.,1.])])]


def decide(s=LINE,voice=VOICE,records=REFS,script=(),faces=()):
    return next(suggest([s],script,[dict(start=0,end=2,group=2)],[voice],faces,records))


class Checks(unittest.TestCase):
    def test_project(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = Path(tmp)
            pw = secrets.token_urlsafe()
            with vault(store,'one',pw,True) as records:
                records.extend(REFS)
            path, = store.iterdir()
            self.assertEqual(path.stat().st_mode&0o777,0o600)
            box = json.loads(path.read_text())
            with self.assertRaises(ValueError):
                crypt('two',pw,box=box)
            box['tag'] = 'AAAAAAAAAAAAAAAAAAAAAA=='
            with self.assertRaises(ValueError):
                crypt('one',pw,box=box)
            with self.assertRaises(FileNotFoundError):
                with vault(store,'two',pw):
                    pass
            with vault(store,'one',pw) as records:
                self.assertEqual(records,REFS)
                records.pop()
            with vault(store,'one',pw) as records:
                self.assertEqual(len(records),2)
                records.clear()
            self.assertFalse(path.exists())

    def test_correction(self):
        records = []
        with self.assertRaises(ValueError):
            enroll(records,JOB,[LINE],[VOICE],[],[0],'voice')
        for name in ('A','B'):
            s = dict(LINE,speaker_manual=True,speaker=name)
            enroll(records,JOB,[s],[VOICE],[],[0],'voice')
        self.assertEqual(len(records),1)
        self.assertEqual(records[0]['name'],'B')
        self.assertEqual(decide(s)['name'],'B')
        self.assertTrue(decide(dict(LINE,speaker_confidence=1))['locked'])

    def test_review(self):
        self.assertEqual(decide()['level'],'high')
        self.assertEqual(decide(voice=None)['level'],'low')
        self.assertEqual(decide(records=REFS[:2])['level'],'medium')
        d = decide(script=[dict(LINE,speaker='B')])
        self.assertEqual(d['conflicts'],['script'])
        self.assertIsNone(d['name'])
        self.assertTrue(d['review'])
        self.assertEqual(decide(dict(LINE,speaker='B'))['level'],'medium')

    def test_presence(self):
        faces = [dict(at=i*.2,group=1,vector=VOICE,mouth=.1) for i in range(7)]
        refs = [dict(r,source=['x','1',i,i+1,'face']) for i,r in enumerate(REFS)]
        d = decide(voice=None,records=refs,faces=faces)
        self.assertEqual(d['presence'],['A'])
        self.assertEqual(d['level'],'low')

    def test_cut(self):
        other = dict(LINE,start=1.2,end=3)
        self.assertEqual(clean_span(LINE,[LINE,other]),(0,1.2))
        self.assertEqual(clean_span(LINE,[LINE,dict(LINE)]),(0,0))

    def test_context(self):
        a,b = [dict(LINE,speaker=n,scene=n) for n in 'AB']
        self.assertIsNone(next(screenplay([LINE],[a,b])))
        self.assertEqual(next(screenplay([dict(LINE,scene='B')],[a,b]))['name'],'B')
        self.assertIsNone(next(screenplay([LINE],[dict(type='scene',text='foo',omitted=True),a])))
        x = dict(text='Please wait a moment here.',speaker='X')
        self.assertEqual(list(screenplay([x,LINE],[dict(x,scene='B'),b,a]))[1]['name'],'B')

    def test_splits(self):
        dev,test = plan('dev'),plan('test')
        self.assertEqual(len({s['text'] for s in test[24:]}),208)
        self.assertFalse({s['text'] for s in dev} & {s['text'] for s in test[24:]})
        self.assertEqual(len({s['actor'] for s in test[24:]}),8)

    def test_device(self):
        from unittest.mock import MagicMock
        torch = MagicMock()
        def operation(device):
            if device=='mps':
                raise NotImplementedError()
            return device
        with patch.dict(os.environ,FF_VOICE_DEVICE='auto'):
            self.assertEqual(run_device(torch,operation),'cpu')
        with patch.dict(os.environ,FF_VOICE_DEVICE='mps'):
            with self.assertRaises(NotImplementedError):
                run_device(torch,operation)


if __name__=='__main__':
    unittest.main()
