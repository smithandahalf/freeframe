"""Project-bound encrypted, manually curated examples. No source media in storage."""
from contextlib import contextmanager
import fcntl
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import tempfile


def crypt(project,password,**fields):
    request = dict(project=project,passphrase=password,**fields)
    p = subprocess.run(['node',Path(__file__).with_name('vault.mjs')],
                       input=json.dumps(request,allow_nan=False).encode(),capture_output=True)
    if p.returncode:
        raise ValueError('Cannot unlock or seal references. Check passphrase, project and integrity.')
    return json.loads(p.stdout)


@contextmanager
def vault(folder,project,password,create=False):
    if not isinstance(project,str) or not project.strip() or len(password)<14:
        raise ValueError('Project and a strong passphrase of at least 14 characters required')
    folder.mkdir(mode=0o700,parents=True,exist_ok=True)
    fd = os.open(folder,os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        stat = os.fstat(fd)
        if stat.st_uid!=os.getuid() or stat.st_mode & 0o077:
            raise PermissionError('Choose a private directory (0700)')
        fcntl.flock(fd,fcntl.LOCK_EX)
        path = folder/(sha256(project.encode()).hexdigest()+'.ffrefs')
        if path.is_symlink():
            raise PermissionError('Invalid vault path')
        if path.exists():
            records = crypt(project,password,box=json.loads(path.read_bytes()))
        elif create:
            records = []
        else:
            raise FileNotFoundError('No references for this project')
        before = records.copy()
        yield records
        if records==before:
            return
        if not records:
            path.unlink()
            return
        box = crypt(project,password,records=records)
        with tempfile.NamedTemporaryFile(dir=folder,delete=False) as f:
            try:
                f.write(json.dumps(box).encode())
                f.flush()
                os.fsync(f.fileno())
                os.replace(f.name,path)
            finally:
                Path(f.name).unlink(missing_ok=True)
    finally:
        os.close(fd)


def confirmed(s):
    return s.get('speaker_manual') is True or s.get('speaker_confidence')==1


def enroll(records,job,segments,voices,faces,indices,kind):
    for i in indices:
        if not 0<=i<len(segments):
            raise ValueError('Invalid line')
        s = segments[i]
        if not confirmed(s) or not s.get('speaker','').strip():
            raise ValueError('Explicitly confirm the character before enrolling')
        start,end = s['start'],s['end']
        source = [job['asset'],job['version'],start,end,kind]
        if kind=='voice':
            if any(j!=i and t['start']<end and t['end']>start for j,t in enumerate(segments)):
                raise ValueError('Select a clean solo line')
            vector = voices[i]
        elif kind=='face':
            # Independent editor selection. Only accept a single visible track.
            samples = [f for f in faces if start<=f['at']<end]
            if len({f['group'] for f in samples})!=1:
                raise ValueError('Select an isolated view')
            vector = samples[len(samples)//2]['vector'].tolist()
        else:
            raise ValueError('Unknown modality')
        if vector is None:
            raise ValueError('No usable sample')
        # Replace the exact corrected reference, never duplicate its vote.
        records[:] = [r for r in records if r['source']!=source]
        records.append(dict(source=source,name=s['speaker'].strip(),vector=vector))
