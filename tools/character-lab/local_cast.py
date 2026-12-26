"""Standalone editor workflow. Run inside offline.sb with a local cut directory."""
import argparse
import base64
import getpass
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import wave

sys.path.insert(0,str(Path(__file__).resolve().parent))
import numpy as np
from av_benchmark import measure
from benchmark import BASE, check_denial
from enrollment import enroll, vault
from identify import clean_span, suggest


def load(folder):
    job = json.loads((folder/'job.json').read_text())
    data = json.loads((folder/'editor.json').read_text())
    segments = data['segments']
    if any(data[k]!=job[k] for k in ('project','asset','version')):
        raise ValueError('Wrong project or cut')
    if job['spans']!=[[s['start'],s['end']] for s in segments]:
        raise ValueError('Wrong transcript timing')
    data.update(job=job,script=data.get('script',[]))
    return data


def compile_scanner(work,references):
    path = work/('references' if references else 'stock')
    flags = ['-D','CHARACTER_LAB_REFERENCES'] if references else []
    subprocess.run(['swiftc','-O','-suppress-warnings','-target',os.uname().machine+'-apple-macosx14.0',
                    *flags,BASE/'main.swift','-o',path],check=True)
    return path


def audio(scanner,folder,model):
    p,decode,decode_peak = measure([scanner,'pcm',folder/'edit.mov'])
    v,seconds,peak = measure([sys.executable,'-IB',BASE/'voices.py',model],p.stdout)
    return p.stdout,json.loads(v.stdout),decode+seconds,max(peak,decode_peak)


def embeddings(pcm,segments,model):
    spans = [clean_span(s,segments) for s in segments]
    start = time.perf_counter()
    p,_,peak = measure([sys.executable,'-IB',BASE/'embeddings.py',model],
                       json.dumps(spans).encode()+b'\n'+pcm)
    data = json.loads(p.stdout)
    return data['vectors'],time.perf_counter()-start,peak,data['device']


def picture(scanner,folder,work,turns):
    path = work/(scanner.name+'.ffcast')
    p,seconds,peak = measure([scanner,'combined',folder/'edit.mov',folder/'job.json',path],
                             json.dumps(turns).encode())
    key = re.search(rb'(?m)^([A-Za-z0-9+/]{43}=)$',p.stderr)
    if not key:
        raise RuntimeError('Missing report key')
    return p.stdout,seconds,peak,path,key[1].decode()


def parse_faces(raw):
    faces = []
    for line in raw.splitlines():
        at,group,mouth,data = line.split()
        x = np.frombuffer(base64.b64decode(data,validate=True),dtype='<f4')
        norm = np.linalg.norm(x)
        if norm>0 and np.isfinite(norm):
            faces.append(dict(at=float(at),group=int(group),mouth=float(mouth),vector=x/norm))
    return faces


def analyze(folder,model,data,work):
    scanner = compile_scanner(work,True)
    pcm,turns,_,_ = audio(scanner,folder,model)
    voices,*_ = embeddings(pcm,data['segments'],model)
    raw,*_ = picture(scanner,folder,work,turns)
    return turns,voices,parse_faces(raw)


def read_takes(folder,segments,indices):
    """Read selected independent performances from a local mono slate reel."""
    with wave.open(str(folder/'takes.wav'),'rb') as reel:
        if (reel.getnchannels(),reel.getsampwidth(),reel.getframerate())!=(1,2,16000):
            raise ValueError('Expected mono signed 16-bit PCM at 16 kHz')
        parts,windows = [],[]
        cursor = 0
        for i in indices:
            if not 0<=i<len(segments):
                raise ValueError('Invalid take')
            s = segments[i]
            start,end = round(s['start']*16000),round(s['end']*16000)
            if not 0<=start<end<=reel.getnframes() or not 9600<=end-start<=160000:
                raise ValueError('Select a complete isolated take between 0.6 and 10 seconds')
            reel.setpos(start)
            clip = reel.readframes(end-start)
            if len(clip)!=2*(end-start):
                raise ValueError('Truncated slate reel')
            parts.append(clip)
            windows.append(dict(start=cursor/16000,end=(cursor+end-start)/16000))
            cursor += end-start
    return b''.join(parts),windows


def main():
    os.umask(0o077)
    check_denial()
    parser = argparse.ArgumentParser()
    parser.add_argument('folder',type=Path)
    parser.add_argument('action',choices=['voice','takes','face','list','forget','erase','suggest'])
    parser.add_argument('lines',nargs='*',type=int)
    parser.add_argument('--face-name',help='Visible character confirmed independently of dialogue')
    parser.add_argument('--project',help='Manage a vault without a cut (list, forget, erase)')
    parser.add_argument('--store',type=Path,default=Path.home()/'.character-lab')
    parser.add_argument('--model',type=Path,default=Path.home()/'models/community-1')
    parser.add_argument('--review-out',type=Path,help='Write a NEW encrypted .ffreview for the Characters tab')
    args = parser.parse_args()
    if args.review_out and (args.action!='suggest' or not str(args.review_out).endswith('.ffreview')):
        parser.error('--review-out requires suggest and a new .ffreview path')
    if args.project and args.action not in ('list','forget','erase'):
        parser.error('Matching always uses the cut project')
    data = None if args.project else load(args.folder)
    if not sys.stdin.isatty():
        raise RuntimeError('Interactive terminal required')
    project = args.project or data['job']['project']
    action = args.action
    adding = action in ('voice','takes','face')
    if (adding or action=='forget') and not args.lines:
        parser.error('Select one or more zero-based indices')
    password = getpass.getpass('Project passphrase: ')
    if adding and password!=getpass.getpass('Repeat passphrase: '):
        raise ValueError('Passphrases differ')
    with vault(args.store,project,password,create=adding) as records:
        if action in ('list','forget','erase'):
            for i,r in enumerate(records):
                print(i,r['name'],r['source'])
            if action!='list' and input('Confirm deletion by typing the project ID: ')==project:
                if action=='erase':
                    records.clear()
                else:
                    if not set(args.lines)<=set(range(len(records))):
                        raise ValueError('Invalid reference')
                    records[:] = [r for i,r in enumerate(records) if i not in args.lines]
            return
        if action=='takes':
            segments = data['segments']
            pcm,windows = read_takes(args.folder,segments,args.lines)
            for i in args.lines:
                print(i,segments[i].get('speaker'),data['job']['spans'][i])
            if input('Enroll these clean, confirmed voice takes? Type yes: ')=='yes':
                vectors,*_ = embeddings(pcm,windows,args.model)
                voices = dict(zip(args.lines,vectors))
                enroll(records,data['job'],segments,voices,[],args.lines,'voice')
            return
        with tempfile.TemporaryDirectory() as tmp:
            turns,voices,faces = analyze(args.folder,args.model,data,Path(tmp))
        if adding:
            if action=='face':
                if not args.face_name or not args.face_name.strip():
                    parser.error('Confirm the visible character with --face-name')
                data['segments'] = [dict(s,speaker=args.face_name,speaker_manual=True)
                                    for s in data['segments']]
            for i in args.lines:
                print(i,data['segments'][i].get('speaker'),data['job']['spans'][i])
            if input(f'Confirm these isolated {action} examples? Type yes: ')=='yes':
                enroll(records,data['job'],data['segments'],voices,faces,args.lines,action)
            return
        results = suggest(data['segments'],data['script'],turns,voices,faces,records)
        if args.review_out:
            packet = {k:data[k] for k in ('project','asset','version','origin','revision','segments')}
            packet['results'] = list(results)
            subprocess.run(['node',BASE/'review-report.mjs',args.review_out],
                           input=json.dumps(packet,allow_nan=False).encode(),check=True)
            return
        for i,d in enumerate(results):
            print(i,json.dumps(d,allow_nan=False))


if __name__=='__main__':
    main()
