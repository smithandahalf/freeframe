"""Cut pairing checks shared by the offline scanner and standalone tests."""
import json


def load(folder, *, review=False):
    job = json.loads((folder/'job.json').read_text())
    data = json.loads((folder/'editor.json').read_text())
    segments = data['segments']
    fields = ['project', 'asset', 'version']
    # Historical local fixtures predate the web handoff. They may only be
    # used without review export, with both scope fields absent on both sides.
    scoped = ('origin', 'revision')
    if review or any(k in obj for obj in (job, data) for k in scoped):
        fields.extend(scoped)
    for k in fields:
        if not isinstance(job.get(k), str) or not job[k].strip() or job[k] != data.get(k):
            raise ValueError('Missing or mismatched manifest field: ' + k)
    if job['spans'] != [[s['start'], s['end']] for s in segments]:
        raise ValueError('Wrong transcript timing')
    data.update(job=job, script=data.get('script', []))
    return data
