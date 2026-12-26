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
        if BASE/'score_dialogue.mjs' in args:
            print(p.stderr.decode(errors='replace')[:600],file=sys.stderr)
        raise RuntimeError(f'{Path(args[0]).name} exited {p.returncode}')
    rss = int(re.search(rb'(\d+)\s+maximum resident set size',p.stderr)[1])/2**20
    return p,elapsed,rss


def summary(name, times, memory):
    total = median(times)
    print(f'{name} median {total:.3f}s, {SECONDS/total:.2f}x, peak {max(memory):.1f} MiB, '
          f'linear 2h estimate {total*120/SECONDS:.2f} min',flush=True)
    return total


def score(rows, decisions):
    if len(rows)!=len(decisions):
        raise RuntimeError('decision count mismatch')
    results=[]
    for row,d in zip(rows,decisions):
        if row['start']<CALIBRATION:
            continue
        status = 'missed' if not d['name'] else 'correct' if d['name']==row['actor'] else 'false'
        results.append(dict(shot=row['shot'],kind=row['kind'],expected=row['actor'],
                            status=status,**d))
    if len(results)!=19:
        raise RuntimeError('expected 19 evaluation lines')
    if any(r['name'] or not r['review'] for r in results if r['kind'] in ('overlap','interruption')):
        raise AssertionError('Overlapping dialogue requires review')
    return results


def evaluate(movie,job,rows,passes,work,scanner,decode_s,decode_rss):
    slates = [dict(start=r['start'],end=r['end'],actor=r['actor']) for r in rows if r['end']<=CALIBRATION]
    segments = [{k:r[k] for k in ('start','end','text','speaker','speaker_confidence') if k in r}
                for r in rows]
    data=dict(slates=slates,job=json.loads(job.read_text()),duration=SECONDS,segments=segments,
              script=json.loads((movie.parent/'script.json').read_text()))
    scores={}
    for mode in ('voice','picture','combined'):
        times, peaks, decision_times = [],[],[]
        for i,(turns,labels,voice_s,voice_rss) in enumerate(passes):
            data.update(voiceLabels=labels,turns=turns)
            report = work/f'{mode}-{i}.ffcast'
            args = ['node','--experimental-strip-types',BASE/'score_dialogue.mjs']
            elapsed,peak = 0,0
            data['modes'] = ['av','combined'] if mode=='combined' else [mode]
            if mode!='voice':
                process,elapsed,peak = measure([scanner,mode,movie,job,report],
                    json.dumps(turns).encode() if mode=='combined' else b'')
                key = re.search(rb'(?m)^([A-Za-z0-9+/]{43}=)$',process.stderr)
                if key is None:
                    raise RuntimeError('no report key')
                data['key'] = key[1].decode()
                args.append(report)
            result,seconds,rss = measure(args,json.dumps(data).encode())
            data.pop('key',None)
            if report.exists():
                report.unlink()
            output = json.loads(result.stdout)
            for label,stats in output.items():
                lines=score(rows,stats['decisions'])
                counts={key:sum(r['status']==key for r in lines) for key in ('correct','false','missed')}
                counts.update(total=len(lines),accuracy=round(counts['correct']/len(lines),4),
                              review=sum(r['review'] for r in lines))
                if label in scores and scores[label]['counts']!=counts:
                    print('Assignment counts changed in run',i+1,label,counts,flush=True)
                scores[label]=dict(counts=counts,lines=lines)
            # Stages execute sequentially. This is peak per process, not combined system memory.
            audio = mode!='picture'
            times.append(elapsed+seconds+(voice_s+decode_s if audio else 0))
            peaks.append(max(peak,rss,voice_rss if audio else 0,decode_rss if audio else 0))
            decision_times.append(output[mode]['ms'])
        for label in data['modes']:
            print(label,scores[label]['counts'],flush=True)
        wall = summary(mode,times,peaks)
        scores[mode]['timing'] = dict(seconds=wall,estimated_2h_minutes=wall*120/SECONDS,
            peak_child_mib=max(peaks),index_suggest_ms=median(decision_times))
    return scores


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
        if args.known_count:
            count = len({r['actor'] for r in rows if r['end']<=CALIBRATION})
            voice.extend(['--num-speakers',str(count)])
            name += f' (given {count} speakers)'
    else:
        if args.known_count:
            raise ValueError('--known-count requires --model')
        if args.device!='cpu':
            raise ValueError('MPS testing requires Community-1')
        voice = [sys.executable,'-I',BASE/'acoustic_reference.py',json.dumps(slates)]
        name = 'Acoustic reference (supervised, one dominant speaker)'
    os.environ['FF_VOICE_DEVICE'] = args.device
    if args.model:
        os.environ['FF_VOICE_TIMING'] = '1'
        os.environ['PYTORCH_ENABLE_MPS_FALLBACK'] = '0'
    times, memory, passes, inference = [], [], [], []
    for _ in range(args.runs):
        process,elapsed,rss = measure(voice,pcm)
        if args.model:
            marker = re.search(rb'FF_INFERENCE_SECONDS=([0-9.]+)',process.stderr)
            if not marker:
                raise RuntimeError('Missing model timing')
            inference.append(float(marker[1]))
            print(f'Inference {inference[-1]:.3f}s, process {elapsed:.3f}s, peak {rss:.1f} MiB')
        turns = json.loads(process.stdout)
        labels,metrics = voice_metrics(rows,turns,SECONDS,CALIBRATION)
        passes.append((turns,labels,elapsed,rss))
        print(name, {k:round(float(v),4) for k,v in metrics.items()},flush=True)
        times.append(elapsed)
        memory.append(rss)
    if inference:
        print(f'Loaded pipeline median {median(inference):.3f}s')
    voice_time = summary(name,times,memory)
    if not args.voice_only:
        scores=evaluate(movie,job,rows,passes,work,scanner,decode_s,decode_rss)
        # These checks apply only to our fixed acoustic reference. Real model
        # runs must report errors and abstentions without hiding failed results.
        if not args.model:
            combined=scores['combined']['lines']
            if any(r['status']=='false' for r in combined):
                raise AssertionError('incorrect reference assignment')
            for r in combined:
                if r['kind'] in ('reaction','offscreen','voiceover') and r['status']!='correct':
                    raise AssertionError('offscreen voice lost')
                if r['kind'] in ('false motion','transcript conflict','script conflict') and not r['review']:
                    raise AssertionError('conflict was not flagged')
        if args.results:
            with args.results.open('x') as out:
                json.dump(dict(method=name,voice={k:float(v) for k,v in metrics.items()},
                               voice_seconds=voice_time,voice_mib=max(memory),modes=scores,
                               inference_seconds=inference,voice_process_seconds=times),out,indent=2)


if __name__=='__main__':
    os.umask(0o077)
    parser=argparse.ArgumentParser()
    parser.add_argument('fixture',type=Path)
    parser.add_argument('--model',type=Path)
    parser.add_argument('--device',choices=['cpu','mps'],default='cpu')
    parser.add_argument('--runs',type=int,choices=range(1,11),default=3)
    parser.add_argument('--results',type=Path,help='New local JSON path for generated results')
    parser.add_argument('--known-count',action='store_true',help='Diagnostic only: supply the number of speakers from the slates')
    parser.add_argument('--voice-only',action='store_true')
    with tempfile.TemporaryDirectory() as tmp:
        run(parser.parse_args(),Path(tmp))
