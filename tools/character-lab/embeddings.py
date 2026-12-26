"""Isolated line-level extraction. Read JSON spans then raw mono s16le on stdin."""
import json
import os
import stat
from pathlib import Path
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from voices import run_device
from benchmark import check_denial
import numpy as np
from acoustic_reference import features


def slices(pcm, spans):
    for start,end in spans:
        # Limit long dialogue, never pad with a neighbour's speech.
        start = round(start*16000)
        x = pcm[start:min(start+160000,round(end*16000))]
        yield x if len(x)>=9600 and np.mean(x*x)>1e-7 else None


def acoustic(clips):
    result = []
    for x in clips:
        if x is None:
            result.append(None)
            continue
        energy, cepstra, pitch = features(x)
        active = energy>energy.max()*.003
        m = cepstra[active]
        result.append(np.r_[m.mean(0),m.std(0),np.percentile(pitch[active],[25,50,75])].tolist())
    return result


def extract(model, clips):
    import torch
    from pyannote.audio.pipelines.speaker_verification import PyannoteAudioPretrainedSpeakerEmbedding
    encoder = PyannoteAudioPretrainedSpeakerEmbedding(str(model.resolve(strict=True)/'embedding'))

    def encode(device):
        encoder.to(torch.device(device))
        if next(encoder.model_.parameters()).device.type!=device:
            raise RuntimeError('device mismatch')
        vectors = []
        start = time.perf_counter()
        for clip in clips:
            if clip is None:
                vectors.append(None)
                continue
            v = encoder(torch.from_numpy(clip).view(1,1,-1))[0]
            norm = np.linalg.norm(v)
            vectors.append((v/norm).tolist() if np.isfinite(norm) and norm>0 else None)
        return dict(vectors=vectors,device=device,seconds=time.perf_counter()-start)
    return run_device(torch,encode)


if __name__=='__main__':
    if not stat.S_ISFIFO(os.fstat(sys.stdout.fileno()).st_mode):
        raise ValueError('private pipe required')
    from contextlib import redirect_stdout
    with redirect_stdout(sys.stderr):
        check_denial()
        spans = json.loads(sys.stdin.buffer.readline())
        pcm = np.frombuffer(sys.stdin.buffer.read(),dtype='<i2').astype('f')/32768
        result = extract(Path(sys.argv[1]),slices(pcm,spans))
    json.dump(result,sys.stdout,allow_nan=False)
