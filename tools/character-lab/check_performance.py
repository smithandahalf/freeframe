"""Regression checks for the audio-only enrollment path."""
from pathlib import Path
import sys
import tempfile
import unittest
import wave

sys.path.insert(0,str(Path(__file__).resolve().parent))
from local_cast import read_takes
from performance_benchmark import validate_split
from enrollment import enroll


class PerformanceTests(unittest.TestCase):
    def test_fresh(self):
        validate_split()

    def test_selection(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)
            with wave.open(str(path/'takes.wav'),'wb') as out:
                out.setparams((1,2,16000,0,'NONE',''))
                out.writeframes(b'a'*32000 + b'b'*32000 + b'c'*32000)
            lines = [dict(start=i,end=i+1,speaker='A',speaker_manual=True) for i in range(3)]
            pcm,windows = read_takes(path,lines,[2,0])
            self.assertEqual(pcm,b'c'*32000+b'a'*32000)
            self.assertEqual(windows,[dict(start=0,end=1),dict(start=1,end=2)])
            for ix in (-1,3):
                with self.assertRaises(ValueError):
                    read_takes(path,lines,[ix])
            with self.assertRaises(ValueError):
                read_takes(path,[dict(start=2,end=4)],[0])
            job = dict(asset='takes',version='1')
            records = []
            enroll(records,job,lines,{2:[1],0:[2]},[],[2,0],'voice')
            self.assertEqual(records[0]['source'],['takes','1',2,3,'voice'])
            lines[1]['speaker_manual'] = False
            with self.assertRaises(ValueError):
                enroll(records,job,lines,{1:[1]},[],[1],'voice')
            lines[1]['start'] = .8
            with self.assertRaises(ValueError):
                enroll(records,job,lines,{0:[1]},[],[0],'voice')


if __name__=='__main__':
    unittest.main()
