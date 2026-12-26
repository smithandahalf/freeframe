"""Paired comparison on synthetic edits. Evaluation truth is opened after prediction."""
import argparse
from collections import Counter,defaultdict
import json
import os
from pathlib import Path
import resource
import secrets
import sys
import tempfile
import time

sys.path.insert(0,str(Path(__file__).resolve().parent))
import numpy as np
from scipy.optimize import linear_sum_assignment
from local_cast import (BASE,audio,check_denial,compile_scanner,embeddings,enroll,
                        load,measure,parse_faces,picture,suggest,vault)
from voice_metrics import matrix,voice_metrics


def baseline(data,turns,path,key):
    slates = [dict(actor=s['speaker'],start=s['start'],end=s['end']) for s in data['segments'][:24]]
    actors = sorted({r['actor'] for r in slates})
    groups = sorted({t['group'] for t in turns})
    end = slates[-1]['end']
    shared = matrix(slates,actors,'actor',end).astype(int).T @ matrix(turns,groups,'group',end)
    labels = {'V'+str(groups[j]):actors[i] for i,j in zip(*linear_sum_assignment(-shared)) if shared[i,j]}
    payload = dict(data,ensemble=True,slates=slates,turns=turns,key=key,voiceLabels=labels,
                   modes=['combined','voice'])
    p,seconds,peak = measure(['node','--experimental-strip-types',BASE/'score_dialogue.mjs',path],
                             json.dumps(payload).encode())
    return json.loads(p.stdout),seconds,peak


def metrics(rows,names):
    if len(rows)!=len(names):
        raise ValueError('Line count mismatch')
    identities = defaultdict(set)
    for r,name in zip(rows,names):
        if name:
            identities[r['actor']].add(name)
    correct = sum(r['actor']==n for r,n in zip(rows,names))
    assigned = sum(bool(n) for n in names)
    return dict(correct=correct,false=assigned-correct,missed=len(rows)-assigned,
                precision=round(correct/assigned,4) if assigned else None,
                recall=round(correct/len(rows),4),coverage=round(assigned/len(rows),4),
                extra_identities=sum(len(x)-1 for x in identities.values()),
                represented=len(identities))


def timing(seconds,peak,duration):
    return dict(seconds=round(seconds,3),peak_process_mib=round(peak,1),
                realtime=round(duration/seconds,2),feature_minutes=round(120*seconds/duration,2))


def run(args,work):
    check_denial()
    os.environ.update(FF_VOICE_DEVICE=args.device,PYTORCH_ENABLE_MPS_FALLBACK='0')
    folder = args.folder
    data = load(folder)
    job,segments = data['job'],data['segments']
    assert job['project'] in ('ensemble-dev','ensemble-test')
    assert all(s.get('speaker_manual') for s in segments[:24])
    assert not any(s.get('speaker_manual') for s in segments[24:])
    duration = data['duration']
    stock = compile_scanner(work,False)
    scanner = compile_scanner(work,True)
    pcm,turns,a,ap = audio(stock,folder,args.model)
    print('shared audio',a,ap,len(turns),flush=True)
    _,b,bp,path,key = picture(stock,folder,work,turns)
    old,c,cp = baseline(data,turns,path,key)
    print('stock picture',b,'scoring',c,flush=True)
    voices,d,dp,device = embeddings(pcm,segments,args.model)
    raw,e,ep,_,_ = picture(scanner,folder,work,turns)
    start = time.perf_counter()
    faces = parse_faces(raw)
    password = secrets.token_urlsafe(32)
    store = work/'vault'
    with vault(store,job['project'],password,True) as records:
        enroll(records,job,segments,voices,faces,range(24),'voice')
        for i in range(24):
            try:
                enroll(records,job,segments,voices,faces,[i],'face')
            except ValueError:
                print('Skipping ambiguous face slate',i)
        enrolled = Counter(r['source'][-1] for r in records)
    with vault(store,job['project'],password) as records:
        decisions = list(suggest(segments,data['script'],turns,voices,faces,records))[24:]
    f = time.perf_counter()-start
    parent = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/2**20
    # Diagnostic ablations run outside the combined wall time.
    voice = list(suggest([dict(start=s['start'],end=s['end'],text='') for s in segments],
                         [],turns,voices,[],records))[24:]
    rows = json.loads((folder/'truth.json').read_text())
    _,diarization = voice_metrics(rows,turns,duration,segments[23]['end'])
    rows = rows[24:]
    prev = old['combined']['decisions'][24:]
    choices = dict(previous_voice=[r['name'] for r in old['voice']['decisions'][24:]],
                   previous_all=[r['name'] for r in prev],
                   previous_high=[r['name'] if r['confidence']=='high' else None for r in prev],
                   voice_high=[r['name'] for r in voice],combined_high=[r['name'] for r in decisions],
                   medium_only=[r['possible'] for r in decisions])
    results = dict(device=device,lines=len(rows),seconds=duration,references=enrolled,
                   previous=timing(a+b+c,max(ap,bp,cp),duration),
                   current=timing(a+d+e+f,max(ap,dp,ep,parent),duration),
                   stages=dict(audio=a,old_picture=b,old_score=c,embedding=d,picture=e,identify=f),
                   diarization={k:round(float(v),4) for k,v in diarization.items()},
                   levels=Counter(r['level'] for r in decisions),
                   methods={k:metrics(rows,v) for k,v in choices.items()})
    print(json.dumps(results,indent=2),flush=True)
    results['cases'] = [dict(expected=r['actor'],kind=r['kind'],style=r['style'],old=o,new=n)
                        for r,o,n in zip(rows,prev,decisions)]
    with args.output.open('x') as out:
        json.dump(results,out,indent=2,allow_nan=False)


if __name__=='__main__':
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument('folder',type=Path)
    parser.add_argument('output',type=Path)
    parser.add_argument('--device',choices=['cpu','mps','auto'],default='mps')
    parser.add_argument('--model',type=Path,default=Path.home()/'models/community-1')
    with tempfile.TemporaryDirectory() as tmp:
        run(parser.parse_args(),Path(tmp))
