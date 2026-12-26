"""Run under offline.sb. Only the generated station fixture is supported."""
import argparse
import json
import os
from pathlib import Path
import re
from statistics import median
import subprocess
import sys
import tempfile
import time

BASE = Path(__file__).resolve().parent
sys.path.insert(0,str(BASE))
from av_fixture import CALIBRATION, SECONDS
from benchmark import check_denial
from voice_metrics import voice_metrics


def measure(args, payload=b''):
    start = time.perf_counter()
    p = subprocess.run(['/usr/bin/time','-l',*args],input=payload,capture_output=True)
    elapsed = time.perf_counter()-start
    if p.returncode:
        # Never emit the native scanner's stderr, which can contain a report key.
        if BASE/'voices.py' in args:
            print(p.stderr.decode(errors='replace').split(' real ')[0][-1300:],file=sys.stderr)
        raise RuntimeError(f'{Path(args[0]).name} exited {p.returncode}')
    rss = int(re.search(rb'(\d+)\s+maximum resident set size',p.stderr)[1])/2**20
    return p,elapsed,rss


def summary(name, times, memory):
    total = median(times)
    print(f'{name} median {total:.3f}s, {SECONDS/total:.2f}x, peak {max(memory):.1f} MiB, '
          f'linear 2h estimate {total*120/SECONDS:.2f} min',flush=True)
    return total


def run(args, work):
    check_denial()
    folder = args.fixture.resolve()
    movie = folder/'edit.mov'
    job = folder/'job.json'
    rows = json.loads((folder/'truth.json').read_text())
    slates = [t for t in json.loads(job.read_text())['spans'] if t[1]<=CALIBRATION]
    scanner = work/'scanner'
    subprocess.run(['swiftc','-O','-suppress-warnings','-target',os.uname().machine+'-apple-macosx14.0',
                    BASE/'main.swift','-o',scanner],check=True)
    decoder,decode_s,decode_rss = measure([scanner,'pcm',movie])
    pcm = decoder.stdout
    if abs(len(pcm)-SECONDS*32000)>160:
        raise RuntimeError('unexpected edit duration')
    print(f'Decode {decode_s:.3f}s, {decode_rss:.1f} MiB',flush=True)
    if args.model:
        voice = [sys.executable,'-I',BASE/'voices.py',args.model.resolve(strict=True)]
        name = 'Community-1 '+args.device
    else:
        if args.device!='cpu':
            raise ValueError('MPS testing requires Community-1')
        voice = [sys.executable,'-I',BASE/'acoustic_reference.py',json.dumps(slates)]
        name = 'Acoustic reference (supervised, one dominant speaker)'
    os.environ['FF_VOICE_DEVICE'] = args.device
    times, memory = [], []
    for _ in range(args.runs):
        process,elapsed,rss = measure(voice,pcm)
        turns = json.loads(process.stdout)
        labels,metrics = voice_metrics(rows,turns,SECONDS,CALIBRATION)
        print(name, {k:round(float(v),4) for k,v in metrics.items()},flush=True)
        times.append(elapsed)
        memory.append(rss)
    voice_time = summary(name,times,memory)
    if args.voice_only:
        return


if __name__=='__main__':
    os.umask(0o077)
    parser=argparse.ArgumentParser()
    parser.add_argument('fixture',type=Path)
    parser.add_argument('--model',type=Path)
    parser.add_argument('--device',choices=['cpu','mps'],default='cpu')
    parser.add_argument('--runs',type=int,choices=range(1,11),default=3)
    parser.add_argument('--voice-only',action='store_true')
    with tempfile.TemporaryDirectory() as tmp:
        run(parser.parse_args(),Path(tmp))
