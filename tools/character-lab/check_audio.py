"""Check overlap-aware scoring and slate-only identity calibration."""
from voice_metrics import voice_metrics, face_labels

rows = [dict(actor=a,start=s,end=e) for a,s,e in
        [('A',0,1),('B',1,2),('A',2,4),('B',3,5)]]
turns = [dict(group={'A':7,'B':2}[r['actor']],start=r['start'],end=r['end']) for r in rows]
labels,m = voice_metrics(rows,turns,6,2)
assert labels=={'V7':'A','V2':'B'} and m['DER']==0 and m['overlap_both_correct']==1
_,m = voice_metrics(rows,turns[:-1],6,2)
assert m['miss_s']==2 and m['DER']==.5 and m['overlap_both_correct']==0
_,m = voice_metrics(rows,turns[:2]+[dict(t,group=9-t['group']) for t in turns[2:]],6,2)
assert m['DER']==0 and m['identity_recall']==.5  # IDs swapped after calibration
_,m = voice_metrics(rows,turns+[dict(group=3,start=5,end=6)],6,2)
assert m['false_alarm_s']==1 and m['DER']==.25
assert face_labels(rows,[dict(group=1,at=t) for t in (.1,.2,.3,3,3.2,3.3)],2)=={'F1':'A'}
print('OK overlap, missed speech, permutation, identity drift, false alarm and calibration')
