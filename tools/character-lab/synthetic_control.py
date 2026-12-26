"""Matched clean synthetic slates. Vary cast, hold text and delivery fixed."""
import json
from pathlib import Path
import sys
import wave

sys.path.insert(0,str(Path(__file__).resolve().parent))
import numpy as np
from av_benchmark import measure
from benchmark import check_denial, BASE
from voice_metrics import matrix
from scipy.optimize import linear_sum_assignment


def main(folder):
    check_denial()
    if json.loads((folder/'job.json').read_text())['project']!='ensemble-dev':
        raise ValueError('Use the development fixture')
    with wave.open(str(folder/'mix.wav')) as f:
        pcm = np.frombuffer(f.readframes(f.getnframes()),dtype='<i2')
    slates = json.loads((folder/'truth.json').read_text())[:24]
    for cast in ('ABC','ADC','BFG'):
        audio,rows = [],[]
        pos = 0
        for r in slates:
            if r['actor'] not in cast:
                continue
            clip = pcm[round(r['start']*16000):round(r['end']*16000)]
            audio.extend([np.zeros(8000,dtype='<i2'),clip])
            pos += 8000
            rows.append(dict(actor=r['actor'],start=pos/16000,end=(pos+len(clip))/16000))
            pos += len(clip)
        p,seconds,peak = measure([sys.executable,'-IB',BASE/'voices.py',Path.home()/'models/community-1'],
                                 np.concatenate(audio).tobytes())
        turns = json.loads(p.stdout)
        keys = sorted({t['group'] for t in turns})
        shared = matrix(rows,list(cast),'actor',pos/16000).astype(int).T @ matrix(turns,keys,'group',pos/16000)
        best = linear_sum_assignment(-shared)
        print(cast,len(keys),'groups, shared seconds',shared/100,'optimal matched seconds',
              shared[best].sum()/100,'wall',seconds,'MiB',peak)


if __name__=='__main__':
    main(Path(sys.argv[1]))
