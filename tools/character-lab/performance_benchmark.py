"""One paired, generated-only test of additional confirmed performances."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import resource
import secrets
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
import numpy as np
from ensemble_fixture import CAST, RATE, plan, synth
from ensemble_benchmark import metrics, timing
from local_cast import (audio, check_denial, compile_scanner, embeddings, enroll,
                        load, parse_faces, picture, suggest, vault)
from identify import clean_span

# Independent recordings of the same prompts for every identity. No per-line
# style label, evaluation stem or test dialogue is available to the matcher.
TAKES = [
    ('shout','Get back from the edge right now!'),
    ('shout','Somebody open that door!'),
    ('shout','Turn off the engine before it explodes!'),
    ('whisper','There is a light under the stairs.'),
    ('whisper','Keep your head down and follow me.'),
    ('whisper','I think he can hear us.'),
    ('plain','Try again.'),
    ('plain','Stay here.'),
    ('urgent','Take cover!'),
]


def validate_split():
    old = {r['text'] for s in ('dev','test') for r in plan(s)}
    rows = plan('performance')[24:]
    new = {r['text'] for r in rows}
    if len(new)!=208 or new & (old | {t for _,t in TAKES}):
        raise ValueError('Holdout must use unseen lines')
    if any(sum(r['actor']==a for r in rows)!=26 for a in CAST):
        raise ValueError('Unbalanced cast')


def extra_examples(model):
    rows = [dict(actor=a,style=style,text=t) for style,t in TAKES for a in CAST]
    clips,segments = [],[]
    cursor = 0
    with ThreadPoolExecutor(4) as pool:
        for row,x in zip(rows,pool.map(synth,enumerate(rows,10000))):
            segments.append(dict(start=cursor/RATE,end=(cursor+len(x))/RATE,
                                 speaker=row['actor'],speaker_manual=True))
            clips.append(x)
            cursor += len(x)
    pcm = (np.clip(np.concatenate(clips),-1,1)*32767).astype('<i2').tobytes()
    vectors,seconds,peak,_ = embeddings(pcm,segments,model)
    indices = [i for i,v in enumerate(vectors) if v is not None]
    records = []
    enroll(records,dict(asset='voice-takes',version='1'),segments,vectors,[],indices,'voice')
    return records,dict(accepted=len(indices),seconds=seconds,peak_mib=peak)


def subsets(segments,rows,names):
    indices = {'all':range(len(rows))}
    for style in ('shout','whisper'):
        indices[style] = [i for i,r in enumerate(rows) if r['style']==style]
    indices['overlapping'] = []
    for i,s in enumerate(segments[24:]):
        a,b = clean_span(s,segments)
        if s['end']-s['start']-(b-a)>.15:
            indices['overlapping'].append(i)
    return {k:metrics([rows[i] for i in ix],[names[i] for i in ix])
            for k,ix in indices.items()}


def run(args,work):
    check_denial()
    validate_split()
    os.environ.update(FF_VOICE_DEVICE='mps',PYTORCH_ENABLE_MPS_FALLBACK='0')
    data = load(args.folder)
    job,segments = data['job'],data['segments']
    if job['project']!='ensemble-performance' or len(segments)!=232:
        raise ValueError('Use a generated performance edit')
    if any(s.get('speaker_manual') or s.get('speaker_confidence')==1 for s in segments[24:]):
        raise ValueError('Evaluation labels must not be confirmed')
    extra,setup = extra_examples(args.model)
    print('Separate enrollment',setup)
    scanner = compile_scanner(work,True)
    pcm,turns,a,ap = audio(scanner,args.folder,args.model)
    voices,b,bp,device = embeddings(pcm,segments,args.model)
    raw,c,cp,_,_ = picture(scanner,args.folder,work,turns)
    start = time.perf_counter()
    faces = parse_faces(raw)
    base = []
    enroll(base,job,segments,voices,faces,range(24),'voice')
    for i in range(24):
        try:
            enroll(base,job,segments,voices,faces,[i],'face')
        except ValueError:
            print('Skipping ambiguous face slate',i)
    shared = a+b+c+time.perf_counter()-start
    results = dict(device=device,duration=data['duration'],setup=setup,base_count=len(base))
    predictions = {}
    for mode,items in [('previous',base),('additional',base+extra)]:
        start = time.perf_counter()
        password = secrets.token_urlsafe(32)
        store = work/mode
        with vault(store,job['project'],password,True) as records:
            records.extend(items)
        with vault(store,job['project'],password) as records:
            decisions = list(suggest(segments,data['script'],turns,voices,faces,records))[24:]
        peak = max(ap,bp,cp,resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/2**20)
        results[mode] = timing(shared+time.perf_counter()-start,peak,data['duration'])
        predictions[mode] = decisions
    rows = json.loads((args.folder/'truth.json').read_text())[24:]
    for mode,decisions in predictions.items():
        results[mode]['high'] = subsets(segments,rows,[d['name'] for d in decisions])
        results[mode]['medium'] = metrics(rows,[d['possible'] for d in decisions])
    print(json.dumps(results,indent=2))
    results['decisions'] = predictions
    with args.output.open('x') as f:
        json.dump(results,f,indent=2,allow_nan=False)


if __name__=='__main__':
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument('folder',type=Path)
    parser.add_argument('output',type=Path)
    parser.add_argument('--model',type=Path,default=Path.home()/'models/community-1')
    with tempfile.TemporaryDirectory() as tmp:
        run(parser.parse_args(),Path(tmp))
