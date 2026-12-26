"""Generated-only multivoice edit. No evaluation labels in the editor input."""
import argparse
import json
import os
from pathlib import Path
import random
import subprocess
import sys
import tempfile
import wave
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from PIL import Image, ImageEnhance

sys.path.insert(0, str(Path(__file__).resolve().parent))
from benchmark import check_denial
from face_fixture import PALETTE, head

CAST = dict(zip('ABCDEFGH', ['Samantha','Daniel','Moira','Karen','Tessa','Rishi',
                             'Eddy (English (US))','Flo (English (US))']))
PALETTE.update(D=((205,138,95),'#d9bd81','#176060',1.15),
               E=((109,65,49),'#322633','#546296',.88),
               F=((184,119,79),'#151315','#435249',1.02),
               G=((253,204,181),'#ae6d33','#592332',.85),
               H=((228,159,107),'#665345','#997620',1.20))
RATE = 16000
FPS = 12
SLATES = ['The river runs behind the garden wall.',
          'Please hurry, we are running out of time!',
          'I wish you had stayed for dinner.']
PLACES = 'harbor cinema bakery bookstore gallery market hospital school mill mine tower chapel embassy airport park library pier tavern museum stadium depot church warehouse bank factory garage hotel office cafe ranch quarry court'.split()
PHRASES = ['I left the parcel at the', 'Nobody was waiting outside the',
           'Did you call the', 'We need a ride to the', 'Meet me behind the',
           'Someone saw the car near the', 'Why are they searching the',
           'There was a fire at the']
EDITS = ['sync','reaction','sync','J-cut','sync','offscreen','L-cut','ADR',
         'sync','overlap','sync','sync','interruption']
STYLES = ['plain']*5 + ['urgent','quiet','whisper','shout','sad']


def plan(split):
    rng = random.Random(291 if split=='dev' else 9137)
    places = PLACES[:6] if split=='dev' else PLACES[6:]
    phrases = PHRASES
    if split=='performance':
        rng = random.Random(428103)
        places = ('observatory boathouse cathedral university conservatory waterfall '
                  'stadium lighthouse vineyard courthouse restaurant aquarium bridge '
                  'monastery windmill fountain shipyard refinery tunnel farmhouse '
                  'castle distillery station greenhouse theatre reservoir').split()
        phrases = ['Our driver just passed the', 'They saw smoke above the',
                   'Can you see lights near the', 'Who has the keys to the',
                   'The letter was sent from the', 'I found another path to the',
                   'Get everyone away from the', 'We lost contact beyond the']
    lines = [p+' '+loc+('?' if p.startswith(('Did','Why','Can','Who')) else '.')
             for p in phrases for loc in places]
    rng.shuffle(lines)
    actors = list(CAST)*len(places)
    rng.shuffle(actors)
    rows = [dict(actor=a,text=t,kind='slate',style=['plain','urgent','sad'][i])
            for i,t in enumerate(SLATES) for a in CAST]
    for i,text in enumerate(lines):
        kind = EDITS[i%len(EDITS)]
        if kind in ('overlap','interruption') and actors[i]==actors[i-1]:
            j = next(j for j in range(i+1,len(actors)) if actors[j]!=actors[i])
            actors[i],actors[j] = actors[j],actors[i]
        rows.append(dict(actor=actors[i],text=text,kind=kind,style=rng.choice(STYLES)))
    return rows


def synth(pair):
    i,r = pair
    style = r['style']
    speed = dict(urgent=215,quiet=164,sad=146,shout=190).get(style,178)
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp)/'line.aiff'
        subprocess.run(['say','-v',CAST[r['actor']],'-r',str(speed),'-o',path,r['text']],check=True)
        raw = subprocess.check_output(['ffmpeg','-v','error','-i',path,'-ar',str(RATE),
                                       '-ac','1','-f','f32le','pipe:1'])
    x = np.frombuffer(raw,dtype='<f4')
    active = np.flatnonzero(abs(x)>.005)
    x = x[active[0]:active[-1]+1]
    factor = dict(urgent=1.035,sad=.96,shout=1.06).get(style,1)
    x = np.interp(np.arange(0,len(x),factor),np.arange(len(x)),x)
    x /= np.sqrt(np.mean(x*x))
    if style=='whisper':
        # A breathy proxy, with noise following the speech envelope.
        envelope = np.sqrt(np.convolve(x*x,np.ones(240)/240,'same'))
        x = .018*(x+.45*envelope*np.random.default_rng(i).normal(size=len(x)))
    elif style=='shout':
        x = .22*np.tanh(1.6*x)
    else:
        x *= .032 if style=='quiet' else .073
    return x


def soundtrack(folder,rows):
    cursor = 0
    with ThreadPoolExecutor(4) as pool:
        clips = list(pool.map(synth,enumerate(rows)))
    for i,(r,x) in enumerate(zip(rows,clips)):
        if r['kind'] in ('overlap','interruption'):
            prev = rows[i-1]
            cursor -= min(.95 if r['kind']=='overlap' else .46,
                          (prev['end']-prev['start'])*.55)
        else:
            cursor += .42
        pos = round(cursor*RATE)
        cursor = (pos+len(x))/RATE
        r.update(start=pos/RATE,end=cursor)
    duration = int(cursor)+2
    mix = np.zeros(duration*RATE)
    for r,x in zip(rows,clips):
        pos = round(r['start']*RATE)
        mix[pos:pos+len(x)] += x
    for i,pos in enumerate(range(round(rows[24]['start']*RATE),len(mix)-RATE,RATE//2)):
        t = np.arange(RATE)/RATE
        freq = [110,165,220,262,147,196,294,330][i%8]
        mix[pos:pos+RATE] += .012*np.sin(2*np.pi*freq*t)*np.sin(np.pi*t)**2
        if i%17==0:
            mix[pos:pos+RATE] += .16*np.random.default_rng(i).normal(size=RATE)*np.exp(-18*t)
    with wave.open(str(folder/'mix.wav'),'wb') as out:
        out.setparams((1,2,RATE,0,'NONE',''))
        out.writeframes((np.clip(mix,-1,1)*32767).astype('<i2').tobytes())
    return duration


def render(folder,rows,duration):
    args = ['ffmpeg','-v','error','-f','rawvideo','-pix_fmt','rgb24','-s','768x432',
            '-r',str(FPS),'-i','pipe:0','-i',folder/'mix.wav','-c:v','libx264','-preset',
            'veryfast','-crf','18','-pix_fmt','yuv420p','-c:a','pcm_s16le','-n',folder/'edit.mov']
    poses = {}
    i = 0
    with subprocess.Popen(args,stdin=subprocess.PIPE) as proc:
        for f in range(duration*FPS):
            t = f/FPS
            while i+1<len(rows) and rows[i+1]['start']<=t:
                i += 1
            r = rows[i]
            kind,a = r['kind'],r['actor']
            other = chr(65+(ord(a)-65+1+i%7)%8)
            cast = a
            if kind=='offscreen':
                cast = ''
            elif (kind=='reaction' or (kind=='J-cut' and t<r['start']+.6)
                  or (kind=='L-cut' and t>r['end']-.7)):
                cast = other
            elif kind in ('overlap','interruption'):
                cast = rows[i-1]['actor']+a
            elif kind=='sync' and i%3==0:
                cast += other
            frame = Image.new('RGB',(768,432),['#253947','#61473d','#355552'][i%3])
            for j,who in enumerate(cast):
                delay = .55 if kind=='ADR' else 0
                talking = any(s['actor']==who and s['start']+delay<=t<s['end']+delay
                              for s in rows[max(0,i-1):i+1])
                level = round(6*np.sin(.92*f+j)**2) if talking else 0
                angle = (i//8 if kind=='slate' else i)%3-1
                key = who,level,angle
                if key not in poses:
                    im = head(who,level).resize((288,413)).rotate(6*angle)
                    poses[key] = ImageEnhance.Brightness(im).enhance(1+.16*angle)
                im = poses[key]
                frame.paste(im,(round(768*(j+.5)/len(cast)-144),14),im)
            proc.stdin.write(frame.tobytes())
    if proc.returncode:
        raise RuntimeError('encode failed')


def generate(folder,split):
    check_denial()
    folder.mkdir(mode=0o700)
    rows = plan(split)
    duration = soundtrack(folder,rows)
    script,segments = [],[]
    for i,r in enumerate(rows):
        a = r['actor']
        s = {k:r[k] for k in ('start','end','text')}
        if i<24:
            s.update(speaker=a,speaker_manual=True)
        else:
            s['scene'] = str(i//8)
            other = chr(65+(ord(a)-64)%8)
            if i%4==1:
                s.update(speaker=other if i%28==1 else a,speaker_confidence=.75)
            if i%5:
                text = r['text'] if i%3 else 'Listen, '+r['text']
                script.append(dict(scene=s['scene'],text=text,speaker=other if i%19==0 else a))
        segments.append(s)
    script = script[len(script)//2:]+[dict(scene='removed',speaker='A',text='The tide is rising.')]+script[:len(script)//2]
    job = dict(project='ensemble-'+split,asset='cut',version='1',spans=[[s['start'],s['end']] for s in segments])
    for name,data in [('truth',rows),('job',job),('editor',dict(segments=segments,script=script,duration=duration,project=job["project"],asset="cut",version="1"))]:
        (folder/(name+'.json')).write_text(json.dumps(data,indent=2))
    print(split,len(rows)-24,'held out, seconds',duration,flush=True)
    render(folder,rows,duration)


if __name__=='__main__':
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument('folder',type=Path)
    parser.add_argument('split',choices=['dev','test','performance'])
    args = parser.parse_args()
    generate(args.folder,args.split)
