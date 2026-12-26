"""Fixture-only CPU baseline. Classify one dominant voice per speech region.

This deliberately simple reference uses the first six solo slates as examples.
It receives no test dialogue, timings, screenplay, faces or evaluation labels.
It cannot output simultaneous speakers. Do not use as a scanner fallback.
"""
import json
import sys

import numpy as np
from scipy.fft import dct
from scipy.ndimage import binary_closing, binary_opening


def features(pcm):
    # 25 ms frames with 10 ms hops. Spectral features and harmonicity.
    frames = np.lib.stride_tricks.sliding_window_view(pcm,400)[::160]
    energy = np.mean(frames**2,axis=1)
    spectrum = abs(np.fft.rfft(frames*np.hanning(400),512))**2
    freq = np.fft.rfftfreq(512,1/16000)
    edges = 700*np.expm1(np.linspace(np.log1p(70/700),np.log1p(7600/700),35))
    weights = np.array([np.maximum(0,np.minimum((freq-a)/(b-a),(c-freq)/(c-b)))
                        for a,b,c in zip(edges,edges[1:],edges[2:])])
    bands = np.log(1e-7+spectrum@weights.T)
    mfcc = dct(bands,norm='ortho')[:,1:19]
    corr = np.fft.irfft(spectrum,512)
    lag = 45+np.argmax(corr[:,45:200],axis=1)
    return energy, mfcc, np.log(16000/lag)


def predict(pcm, slates):
    energy, mfcc, pitch = features(pcm)
    active = energy > .00035
    def describe(start, end):
        idx = np.flatnonzero(active[start:end])+start
        values = mfcc[idx]
        return np.r_[values.mean(0),values.std(0),np.percentile(pitch[idx],[25,50,75])]
    examples = np.array([describe(round(s*100),round(e*100)) for s,e in slates])
    scale = np.maximum(examples.std(0),.4)
    scale[-3:] = .12
    means = (examples[:3]+examples[3:])/2
    regions = binary_closing(binary_opening(active,iterations=2),iterations=15)
    edges = np.where(np.diff(np.r_[0,regions,0]))[0]
    turns = []
    for start,end in edges.reshape(-1,2):
        if end-start < 24:
            continue
        value = describe(start,end)
        distance = (((means-value)/scale)**2).mean(axis=1)
        turns.append(dict(start=float(start/100),end=float(end/100),group=int(distance.argmin())))
    return turns


if __name__=='__main__':
    slates = json.loads(sys.argv[1])
    if len(slates)!=6 or any(t>18 for _,t in slates):
        raise ValueError('Expected the six generated reference slates')
    pcm = np.frombuffer(sys.stdin.buffer.read(),dtype='<i2').astype(np.float32)/32768
    json.dump(predict(pcm,slates),sys.stdout,allow_nan=False)
