"""Overlap-aware 10 ms grid scoring with no forgiveness collar."""
from collections import Counter
import numpy as np
from scipy.optimize import linear_sum_assignment


def matrix(rows, keys, field, duration):
    t = (np.arange(round(duration*100))+.5)/100
    m = np.zeros((len(t),len(keys)),dtype=bool)
    for r in rows:
        m[:,keys.index(r[field])] |= (t>=r['start']) & (t<r['end'])
    return m


def voice_metrics(rows, turns, duration, calibration):
    actors = sorted({r['actor'] for r in rows})
    groups = sorted({r['group'] for r in turns})
    ref = matrix(rows,actors,'actor',duration)
    hyp = matrix(turns,groups,'group',duration)
    cut = round(calibration*100)
    def align(start,stop):
        shared = ref[start:stop].astype(int).T @ hyp[start:stop]
        a,g = linear_sum_assignment(-shared)
        return [(i,j) for i,j in zip(a,g) if shared[i,j]]
    # Frozen slate mapping for speaker identification. A separate, optimal
    # permutation on held-out audio measures anonymous diarization only.
    fitted = align(0,cut)
    labels = {'V'+str(groups[j]):actors[i] for i,j in fitted}
    best = align(cut,None)
    ref,hyp = ref[cut:],hyp[cut:]
    n,m = ref.sum(1), hyp.sum(1)
    def correct(mapping):
        return sum((ref[:,i] & hyp[:,j] for i,j in mapping), np.zeros(len(n),dtype=int))
    miss = np.maximum(0,n-m).sum()
    false = np.maximum(0,m-n).sum()
    confusion = (np.minimum(n,m)-correct(best)).sum()
    overlap = n>1
    return labels, dict(groups=len(groups),reference_s=n.sum()/100,miss_s=miss/100,
                        false_alarm_s=false/100,confusion_s=confusion/100,
                        DER=(miss+false+confusion)/n.sum(),
                        overlap_s=overlap.sum()/100,
                        overlap_both_correct=np.mean(correct(fitted)[overlap]==n[overlap]),
                        identity_recall=correct(fitted).sum()/n.sum())


def face_labels(rows, faces, calibration):
    # Each calibration slate has exactly one visible actor. Unknown clusters
    # stay unlabeled. No evaluation frames can supply a character name.
    votes = {}
    for row in rows:
        if row['end']>calibration:
            continue
        for hit in faces:
            if row['start']<=hit['at']<row['end']:
                votes.setdefault('F'+str(hit['group']),Counter())[row['actor']]+=1
    return {g:next(iter(c)) for g,c in votes.items() if len(c)==1 and sum(c.values())>=3}
