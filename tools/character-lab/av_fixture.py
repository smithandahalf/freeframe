"""Generate a short, entirely synthetic edit with reference tracks on a Mac."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import wave

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
from benchmark import check_denial
from face_fixture import FPS, head

RATE = 16000
CAST = {'A': 'Samantha', 'B': 'Daniel', 'C': 'Moira'}
# Three-second shots. The first six are isolated reference slates for the editor.
# Each tuple contains the visible cast, edit type and speaker/dialogue pairs.
SHOTS = [
    ('A', 'slate', 'A The gate is closing in five minutes.'),
    ('B', 'slate', 'B We left the spare key by the window.'),
    ('C', 'slate', 'C There is a message on the radio.'),
    ('A', 'slate', 'A I can hear the train from here.'),
    ('B', 'slate', 'B Do you remember the old station?'),
    ('C', 'slate', 'C Please check the light above the door.'),
    ('AB', 'sync', 'A Did you hear the bell just now?'),
    ('A', 'reaction', 'B That was the last train home.'),
    ('B', 'offscreen', 'C Wait for me by the platform.'),
    ('CA', 'sync', 'C I found the envelope upstairs.'),
    ('B', 'J-cut', 'B Put it down before they get here.'),
    ('A', 'L-cut', 'A There is no address on it.'),
    ('ABC', 'overlap', 'A The map is in the other room.', 'B I have the map.'),
    ('BC', 'interruption', 'C I thought we could take a shortcut.', 'B Stop right there!'),
    ('', 'voiceover', 'C That winter we never saw the sun.'),
    ('AC', 'ADR', 'A We should have left before sunrise.'),
    ('B', 'sync', 'B There is a light behind the clock.'),
    ('A', 'false motion', 'C Nobody else knows the signal.'),
    ('AC', 'sync', 'C I can see the bridge from here.'),
    ('', 'effects'),
    ('BC', 'offscreen', 'A The boat is already gone.'),
    ('AB', 'transcript conflict', 'B Leave the tickets on the table.'),
    ('C', 'script conflict', 'C There was a second envelope.'),
    ('ABC', 'sync', 'A We are going to need another plan.'),
]
SECONDS = len(SHOTS)*3
CALIBRATION = 18
# Separate optional editorial evidence, including intentionally stale records.
SCRIPT = [
    ('C','I found the envelope upstairs.'),
    ('B','Put it down before they get here.'),
    ('C','That winter we never saw the sun.'),
    ('A','We should have left before sunrise.'),
    ('C','Nobody else knows the signal.'),
    ('B','There was a second envelope.'),
    ('A','We are going to need another plan.'),
]
ASSIGNED = {8:'C', 11:'A', 16:'B', 21:'A'}


def speech(actor, text, path):
    subprocess.run(['say','-v',CAST[actor],'-r','196','-o',path,text],check=True)
    raw = subprocess.check_output(['ffmpeg','-v','error','-i',path,'-ar',str(RATE),
                                   '-ac','1','-f','f32le','pipe:1'])
    data = np.frombuffer(raw,dtype='<f4')
    active = np.flatnonzero(abs(data) > .007)
    if not len(active):
        raise RuntimeError('No speech from '+CAST[actor])
    data = data[active[0]:active[-1]+1]
    return data * (.065 / np.sqrt(np.mean(data**2)))


def soundtrack(folder):
    audio = np.zeros(SECONDS*RATE)
    rows = []
    for shot, (cast,kind,*dialogue) in enumerate(SHOTS):
        for j,line in enumerate(dialogue):
            actor, text = line.split(' ',1)
            voice = speech(actor,text,folder/f'voice-{shot}-{j}.aiff')
            start = .25 if not j else (.65 if kind=='overlap' else 1.15)
            if kind=='J-cut':
                start = -.65
            if kind=='L-cut':
                start = 1.65
            pos = round((shot*3+start)*RATE)
            end = pos+len(voice)
            if end > len(audio):
                raise ValueError('last line extends beyond edit')
            audio[pos:end] += voice
            row = dict(shot=shot,kind=kind,actor=actor,text=text,start=pos/RATE,end=end/RATE)
            if shot in ASSIGNED:
                row.update(speaker=ASSIGNED[shot],speaker_confidence=.85)
            rows.append(row)
    # Procedural minor-key arpeggio, a station bell and two door impacts.
    for i,pos in enumerate(range(CALIBRATION*RATE,len(audio)-RATE,RATE//2)):
        t = np.arange(RATE)/RATE
        note = (146.83,220,293.66,349.23,130.81,196,261.63,329.63)[i%8]
        audio[pos:pos+RATE] += .017*np.sin(2*np.pi*note*t)*np.sin(np.pi*t)**2
    for pos in (19, 57):
        t = np.arange(RATE)/RATE
        audio[pos*RATE:(pos+1)*RATE] += .07*np.sin(2*np.pi*830*t)*np.exp(-5*t)
    for pos in (40,59):
        t = np.arange(RATE)/RATE
        audio[pos*RATE:(pos+1)*RATE] += .12*np.random.default_rng(pos).normal(size=RATE)*np.exp(-28*t)
    with wave.open(str(folder/'mix.wav'),'wb') as out:
        out.setparams((1,2,RATE,0,'NONE',''))
        out.writeframes((audio/max(1,abs(audio).max()*1.02)*32767).astype('<i2').tobytes())
    return rows


def render(folder, rows):
    args = ['ffmpeg','-v','error','-f','rawvideo','-pix_fmt','rgb24','-s','1280x720',
            '-r',str(FPS),'-i','pipe:0','-i',folder/'mix.wav','-c:v','libx264','-preset',
            'veryfast','-crf','18','-pix_fmt','yuv420p','-c:a','pcm_s16le','-n',folder/'edit.mov']
    poses = {}
    with subprocess.Popen(args,stdin=subprocess.PIPE) as proc:
        for f in range(SECONDS*FPS):
            t = f/FPS
            shot = int(t//3)
            cast, kind, *_ = SHOTS[shot]
            if kind=='L-cut' and t%3>2.4:
                cast='C'
            scene = Image.new('RGB',(1280,720),['#2a4147','#58443a','#384659'][shot%3])
            if not cast:
                d = ImageDraw.Draw(scene)
                for i in range(8):
                    d.rectangle((i*165,90,i*165+105,555),'#9ba09a')
                d.line((0,580,1280,580),'#b8a791',18)
            for i,actor in enumerate(cast):
                # Only the reference stems drive animation. No speaker data is burned in.
                delay = .38 if kind=='ADR' else 0
                talking = any(r['actor']==actor and r['start']+delay<=t<r['end']+delay for r in rows)
                if kind=='false motion':
                    talking = .2<t%3<2.5
                level = round(6*np.sin(.46*f+i)**2) if talking else 0
                k = [0,.91,.76,.64][len(cast)]
                key = actor,level,k
                if key not in poses:
                    poses[key] = head(actor,level).resize((round(600*k),round(860*k)))
                image = poses[key]
                x = round(1280*(i+.5)/len(cast)+10*np.sin(.12*f)-300*k)
                scene.paste(image,(x,round(310-360*k)),image)
            proc.stdin.write(scene.tobytes())
    if proc.returncode:
        raise RuntimeError('fixture encoding failed')


def generate(folder):
    check_denial()
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        rows = soundtrack(work)
        render(work,rows)
        folder.mkdir(mode=0o700)
        # Publish only generated material, never analysis output or keys.
        import shutil
        shutil.copyfile(work/'edit.mov',folder/'edit.mov')
        (folder/'truth.json').write_text(json.dumps(rows,indent=2))
        (folder/'script.json').write_text(json.dumps([dict(speaker=a,text=t) for a,t in SCRIPT],indent=2))
        job=dict(project='generated',asset='station',version='1',spans=[[r['start'],r['end']] for r in rows])
        (folder/'job.json').write_text(json.dumps(job))
        print(SECONDS,'seconds,',len(rows),'lines,',len(CAST),'synthetic voices')


if __name__=='__main__':
    os.umask(0o077)
    parser=argparse.ArgumentParser()
    parser.add_argument('output',type=Path)
    generate(parser.parse_args().output)
