"""Development diagnostic on generated Station and Ensemble development edits only."""
import json
from pathlib import Path
import subprocess
import sys
import time

sys.path.insert(0,str(Path(__file__).resolve().parent))
import numpy as np
from benchmark import check_denial, BASE
from embeddings import acoustic,slices
from av_benchmark import measure


def compare(rows,n,pcm,model):
    spans = [(r['start'],r['end']) for r in rows]
    actors = np.array([r['actor'] for r in rows])
    names = sorted(set(actors[:n]))
    p,elapsed,rss = measure([sys.executable,'-IB',BASE/'embeddings.py',model],
                            json.dumps(spans).encode()+b'\n'+pcm)
    data = json.loads(p.stdout)
    print(data['device'],data['seconds'],elapsed,rss)
    x = np.array(data['vectors'])
    print('slate cosine',np.round(x[:len(names)]@x[:len(names)].T,2))
    for method in ('embedding','acoustic'):
        if method=='acoustic':
            start = time.perf_counter()
            x = np.array(acoustic(slices(np.frombuffer(pcm,dtype='<i2').astype('f')/32768,spans)))
            print('acoustic seconds',time.perf_counter()-start)
            x /= np.maximum(x[:n].std(0),.4)
        scores = []
        for a in names:
            refs = x[:n][actors[:n]==a]
            if method=='embedding':
                sims = x[n:]@refs.T
                scores.append(.5*sims.max(1)+.5*sims.mean(1))
            else:
                scores.append(-np.square(x[n:]-refs.mean(0)).mean(1))
        scores = np.array(scores).T
        best = scores.max(1)
        gap = best-np.sort(scores)[:,-2]
        matches = np.array(names)[scores.argmax(1)]
        print(method,sum(matches==actors[n:]),len(matches))
        for r,m,v,g in zip(rows[n:],matches,best,gap):
            if method=='embedding':
                print(r['kind'],r.get('style',''),r['actor'],m,round(v,3),round(g,3))


if __name__=='__main__':
    check_denial()
    if len(sys.argv)>3:
        import os
        os.environ['FF_VOICE_DEVICE'] = sys.argv[3]
    for arg,n in zip(sys.argv[1:],(6,24)):
        folder = Path(arg)
        rows = json.loads((folder/'truth.json').read_text())
        pcm = subprocess.check_output(['ffmpeg','-v','error','-i',folder/'edit.mov','-f','s16le','-'])
        compare(rows,n,pcm,Path.home()/'models/community-1')
