"""Read-only suggestions. Inputs contain no unconfirmed ground truth."""
from collections import Counter, defaultdict
from difflib import SequenceMatcher
import re
import unicodedata

import numpy as np
from enrollment import confirmed


def words(value):
    return re.findall(r'\w+',unicodedata.normalize('NFKC',value).casefold())


def screenplay(segments,script):
    cues = []
    scene,actor,omitted = None,'',False
    for row in script:
        kind = row.get('type','dialogue')
        if kind=='scene':
            scene,actor,omitted = row['text'],'',row.get('omitted',False)
        elif kind=='character':
            actor = row['text'].split('(')[0].strip()
        elif kind=='dialogue' and not omitted:
            name = row.get('speaker',actor)
            if name:
                cues.append((name,row.get('scene',scene),words(row['text'])))
        elif kind!='parenthetical':
            actor = ''
    frequency = Counter(w for _,_,tokens in cues for w in set(tokens))
    lines = [words(s['text']) for s in segments]
    for i,line in enumerate(lines):
        candidates = []
        for j,(name,loc,target) in enumerate(cues):
            if min(len(target),len(line))<4:
                continue
            similarity = SequenceMatcher(None,line,target,autojunk=False).ratio()
            # Generic boilerplate with a different distinctive word is a
            # dangerous near-match even when the scene is known.
            if similarity<1 and not any(frequency[w]<=max(1,len(cues)*.08)
                                        for w in set(target).intersection(line)):
                continue
            if similarity<.82:
                continue
            nearby = sum(0<=i+k<len(lines) and 0<=j+k<len(cues) and
                         cues[j+k][1]==loc and lines[i+k]==cues[j+k][2] for k in (-1,1))
            scene_match = bool(loc and segments[i].get('scene')==loc)
            if similarity<.94 and not (nearby or scene_match):
                continue
            candidates.append((similarity+.065*scene_match+.065*nearby,name,
                               dict(similarity=round(similarity,3),scene=scene_match,neighbors=nearby)))
        candidates.sort(key=lambda c:c[0],reverse=True)
        if not candidates or any(c[1]!=candidates[0][1] and candidates[0][0]-c[0]<.06
                                 for c in candidates[1:]):
            yield None
        else:
            yield dict(name=candidates[0][1],**candidates[0][2])


def clean_span(segment,segments):
    # Take the longest uncontested interval. Never concatenate across another line.
    intervals = [(segment['start'],segment['end'])]
    for other in segments:
        if other is segment:
            continue
        a,b = other['start'],other['end']
        intervals = [(x,y) for left,right in intervals
                     for x,y in ((left,min(right,a)),(max(left,b),right)) if y>x]
    return max(intervals,key=lambda p:p[1]-p[0],default=(0,0))


def rank(vector,refs):
    if vector is None or not refs:
        return None
    scores = []
    for name,examples in refs.items():
        sims = np.asarray(examples) @ vector
        top = np.sort(sims)[-3:]
        scores.append((float(.5*top[-1]+.5*top.mean()),name,len(top)))
    scores.sort(reverse=True)
    best,name,n = scores[0]
    return dict(name=name,score=round(best,4),references=n,
                gap=round(best-scores[1][0],4) if len(scores)>1 else None)


def picture(samples,refs):
    tracks = defaultdict(list)
    for f in samples:
        tracks[f['group']].append(f)
    visible,moving = set(),set()
    for track in tracks.values():
        v = np.mean([f['vector'] for f in track],axis=0)
        result = rank(v/max(np.linalg.norm(v),1e-8),refs)
        if not result or result['score']<.94 or (result['gap'] or 0)<.025:
            continue
        name = result['name']
        visible.add(name)
        changes = [min(.35,abs(a['mouth']-b['mouth'])) for a,b in zip(track,track[1:])
                   if b['at']-a['at']<=.24 and min(a['mouth'],b['mouth'])>=0]
        if len(changes)>=3 and np.mean(changes)>.055:
            moving.add(name)
    return sorted(visible),sorted(moving)


def suggest(segments,script,turns,voices,faces,records):
    refs = {k:defaultdict(list) for k in ('voice','face')}
    for r in records:
        refs[r['source'][-1]][r['name']].append(r['vector'])
    for i,(s,cue) in enumerate(zip(segments,screenplay(segments,script))):
        if confirmed(s):
            yield dict(locked=True,name=s.get('speaker'),review=False)
            continue
        start,end = clean_span(s,segments)
        groups = sorted({t['group'] for t in turns if min(t['end'],end)-max(t['start'],start)>=.15})
        window = [f for f in faces if s['start']<=f['at']<s['end']]
        seen,mouth = picture(window,refs['face'])
        if (start,end)!=(s['start'],s['end']):
            # Keep presence for the full shot. Count articulation only during
            # this speaker's uncontested interval, never the interrupter's.
            _,mouth = picture([f for f in window if start<=f['at']<end],refs['face'])
        voice = rank(voices[i],refs['voice'])
        sources = dict(transcript=s.get('speaker'),script=cue and cue['name'])
        if mouth:
            sources['motion'] = mouth[0]
        if voice and voice['score']>=.30 and (voice['gap'] is None or voice['gap']>=.035):
            sources['voice'] = voice['name']
        candidate = sources.get('voice') or sources.get('motion') or sources['script'] or sources['transcript']
        conflict = [k for k,v in sources.items() if v and words(v)!=words(candidate)]
        overlap = end-start < s['end']-s['start']-.15
        flags = []
        if overlap:
            flags.append('simultaneous lines')
        if len(groups)!=1:
            flags.append('ambiguous speech boundaries')
        if len(mouth)>1:
            flags.append('multiple moving mouths')
        if conflict:
            flags.append('conflicting evidence')
        support = [k for k,v in sources.items() if v and k not in conflict]
        strong = ('voice' in support and voice['references']>=2 and
                  voice['score']>=.45 and (voice['gap'] or 0)>=.085 and end-start>=.85)
        corroborated = ('voice' in support and len(support)>=2 and
                        voice['references']>=2 and voice['score']>=.33 and
                        (voice['gap'] or 0)>=.08 and end-start>=.7)
        # A diarizer can split one voice. Require independent support when
        # boundaries are uncertain, and a strong clean match for overlaps.
        boundary_ok = len(groups)==1 or (corroborated and end-start>=1.2)
        isolated = (corroborated and voice['score']>=.50 and voice['gap']>=.14)
        safe = (boundary_ok and not conflict and len(mouth)<=1 and
                (not overlap or isolated))
        level = 'high' if safe and (strong or corroborated) else 'medium' if candidate else 'low'
        yield dict(level=level,name=candidate if level=='high' else None,
                   possible=candidate if level=='medium' else None,review=level!='high',
                   support=support,conflicts=conflict,flags=flags,voice=voice,groups=groups,
                   presence=seen,motion=mouth,script=cue,transcript=s.get('speaker'),
                   cleanSeconds=round(end-start,3))
