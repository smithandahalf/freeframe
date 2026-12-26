"""Score only the known, generated fixture from face_fixture.py."""
import argparse
import collections
import itertools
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
sys.path.insert(0, str(BASE))
import face_fixture as baseline
from face_fixture import FPS, LENGTH
from benchmark import check_denial


def evaluate(trace, lines, fixture):
    shots = fixture.SHOTS
    shot_at = fixture.SHOT_AT
    by_mode = collections.defaultdict(collections.Counter)
    detections = collections.defaultdict(list)
    for row in trace.splitlines():
        t, x, y, group, mouth = map(float, row.split())
        frame = round(t*FPS)
        assert frame % 3 == 0 and 0 <= frame < LENGTH*FPS
        detections[frame].append((x*1920, (1-y)*1080, int(group), mouth))
    counts = collections.defaultdict(collections.Counter)
    misses, extra = collections.Counter(), 0
    locations = collections.defaultdict(collections.Counter)
    measured = 0
    appearances = collections.defaultdict(list)
    # At 24 fps, the scanner's 120 ms interval samples every third frame.
    for f in range(0, LENGTH*FPS, 3):
        hits = detections[f].copy()
        stats = by_mode[fixture.MODES[f//96]]
        for who, x, y, scale, _ in fixture.layout(f):
            stats['expected'] += 1
            # Disjoint gates: central portion of each generated head.
            candidates = [h for h in hits if abs(h[0]-x)<150*scale and abs(h[1]-y)<175*scale]
            if not candidates:
                misses[(shot_at[f]+1,who)] += 1
                continue
            hit = min(candidates, key=lambda h: (h[0]-x)**2+(h[1]-y)**2)
            hits.remove(hit)
            counts[who][hit[2]] += 1
            appearances[who,hit[2]].append(f/FPS)
            locations[shot_at[f],who][hit[2]] += 1
            stats["hits"] += 1
            measured += hit[3]>=0
        stats["extra"] += len(hits)
        extra += len(hits)
    total = sum(map(sum, (c.values() for c in counts.values())))
    expected = sum(len(shots[i][0]) for i in shot_at[::3])
    assert total + sum(misses.values()) == expected
    groups = sum(counts.values(), collections.Counter())
    # Assign at most one distinct cluster per actor, penalizing splits and merges.
    # With three actors, one of each actor's top three groups is always
    # available after assigning the other two.
    choices = [[g for g,_ in counts[a].most_common(3)]+[-i-1] for i,a in enumerate('ABC')]
    best, assignment = max((sum(counts[a][g] for a,g in zip('ABC',perm)),perm)
                           for perm in itertools.product(*choices) if len(set(perm))==3)
    mapping = dict(zip('ABC',assignment))
    for (actor,group), frames in appearances.items():
        if group != mapping[actor]:
            print('Fragment',actor,group,'sample times',frames)
    def pairs(n):
        return n*(n-1)//2
    same = sum(pairs(n) for c in counts.values() for n in c.values())
    predicted = sum(map(pairs,groups.values()))
    actual = sum(pairs(sum(c.values())) for c in counts.values())
    print('Matched / expected / extra:',total,expected,extra,'misses:',dict(misses))
    print('Identity by group:', {a:dict(c) for a,c in counts.items()})
    print('One-to-one correct:',best,'of',total,'matched,',expected,'expected')
    print('Correct pairs / predicted same / actual same:',same,predicted,actual)
    mixed = sum(sum(counts[a][g] > 0 for a in counts) > 1 for g in groups)
    print('False pairs / mixed groups:',predicted-same,mixed)
    if any(len(rows) != len({row[2] for row in rows}) for rows in detections.values()):
        raise AssertionError('one group assigned to multiple simultaneous faces')
    print('Mouth measurements:',measured)
    outcomes = collections.Counter()
    assert len(lines)==len(shots)
    for i, ((cast, active), moving) in enumerate(zip(shots,lines)):
        stats = by_mode[fixture.MODES[int(fixture.SPANS[i][0]//4)]]
        for who in cast:
            stats['correct'] += locations[i,who][mapping[who]]
            # Attribute the app's motion flags to the dominant group in each shot.
            dominant = locations[i,who].most_common(1)
            flag = bool(dominant and 'F'+str(dominant[0][0]) in moving)
            result = ('TP' if flag else 'FN') if who in active else ('FP' if flag else 'TN')
            outcomes[result] += 1
            stats[result] += 1
        print('Shot',i+1,cast or '-',active or '-',moving)
    print('Actor-shot motion:',dict(outcomes))
    print('Groups:',len(groups),'global mapping',mapping)
    if fixture.MODES[0] == 'baseline' and (best != total or total < 317 or extra or mixed):
        raise AssertionError('baseline detection or grouping regression')
    if fixture.MODES[0] == 'cuts':
        if best != total or total < 0.95*expected or extra or len(groups) != 3:
            raise AssertionError('lost or mixed identities across same-position cuts')
    for name, stats in by_mode.items():
        print(name,dict(stats))
    if fixture.MODES[0] == 'control':
        # Compare with the short-fragment checkpoint. Fewer groups must not come
        # from discarding difficult detections or conflating different actors.
        if total < 325 or extra or by_mode['combined']['hits'] < 52:
            raise AssertionError('stress detection regression')
        if predicted != same or mixed:
            raise AssertionError('stress identities merged')
        if by_mode['occlusion']['correct'] < 49 or by_mode['combined']['correct'] < 42:
            raise AssertionError('occlusion or combined-stress grouping regression')
        if best < 315 or len(groups) > 7 or same < 17548:
            raise AssertionError('stress fragmentation did not improve')


def run(work, movie, fixture=baseline, scoring_runs=1):
    check_denial()
    if movie.exists():
        raise FileExistsError('Choose a new fixture output path')
    fixture.render(movie)
    job = work/'job'
    job.write_text(json.dumps(dict(project='test',asset='cast',version='1',
                                   spans=fixture.SPANS)))
    times, memory = [], []
    for iteration in range(1-scoring_runs,4):
        trace = iteration <= 0
        binary = work/('instrumented' if trace else 'normal')
        if not binary.exists():
            flags = ['-D','CHARACTER_LAB_FIXTURE'] if trace else []
            subprocess.run(['swiftc','-O','-target',os.uname().machine+'-apple-macosx14.0',
                            *flags,BASE/'main.swift','-o',binary],check=True)
        report = work/'result'
        start = time.perf_counter()
        proc = subprocess.run(['/usr/bin/time','-l',binary,'picture',movie,job,report],
                              capture_output=True,check=True)
        elapsed = time.perf_counter()-start
        rss = int(re.search(rb'(\d+)\s+maximum resident set size',proc.stderr)[1])/2**20
        key = re.search(rb'(?m)^([A-Za-z0-9+/]{43}=)$',proc.stderr)[1]
        data = subprocess.check_output(['node','--experimental-strip-types','--input-type=module',
            '-e',"""
            import {readFileSync as read} from 'node:fs'
            import {unlock,indexReport} from '../../apps/web/lib/character-lab.ts'
            const [job,file] = process.argv.slice(1)
            const r = await unlock(new File([read(file)],'test.ffcast'),read(0,'utf8'),
                                   JSON.parse(read(job,'utf8')))
            console.log(JSON.stringify([r.faces,indexReport(r).lines.map(l=>l.moving)]))
            """,job,report],cwd=BASE,input=key)
        report.unlink()
        faces, lines = json.loads(data)
        if trace:
            reference = faces, lines
            assert len(faces)==len(proc.stdout.splitlines())
            evaluate(proc.stdout, lines, fixture)
        else:
            def samples(rows):
                return {(f['at'],f['group']):f.get('mouth',-1) for f in rows}
            ref, observed = samples(reference[0]),samples(faces)
            shared = ref.keys() & observed.keys()
            delta = max((abs(ref[k]-observed[k]) for k in shared),default=0)
            changed = sum(set(a)!=set(b) for a,b in zip(lines,reference[1]))
            print(f'{len(faces)} hits, {len(shared)} shared time/group pairs, '
                  f'{changed} changed motion sets, max aperture difference {delta:.6g}')
            times.append(elapsed)
            memory.append(rss)
            print(f'Normal run {iteration}: {elapsed:.3f}s, {rss:.1f} MiB')
    print(f'Median {median(times):.3f}s, {LENGTH/median(times):.2f}x realtime, '
          f'peak RSS {max(memory):.1f} MiB')


if __name__ == '__main__':
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument('output',type=Path,nargs='?')
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--cuts',action='store_true',help='Check same-position cuts and seat swaps')
    modes.add_argument('--compare',action='store_true',help='Also score the six stress sections')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        if args.cuts:
            baseline.MODES = ['cuts']*6
            baseline.SHOTS = [(cast,'') for cast in
                              ('A','C','B','A','B','C','AB','BA','AC','CA','BC','CB')]
            run(work,args.output.resolve() if args.output else work/'cuts.mp4')
        elif args.compare:
            import stress_fixture
            run(work,work/'baseline.mp4')
            movie = work/'stress.mp4'
            run(work,movie,stress_fixture,scoring_runs=3)
            if args.output:
                with args.output.open('xb') as out:
                    out.write(movie.read_bytes())
        else:
            run(work,args.output.resolve() if args.output else work/'cast.mp4')
