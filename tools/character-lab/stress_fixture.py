"""Deterministic relief-rendered synthetic cast. No models or downloaded images."""
import ctypes
from functools import lru_cache
from math import sin, cos, pi
from pathlib import Path
import subprocess

import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from face_fixture import FPS, PALETTE, head

MODES = ['control','turn','light','occlusion','fast','combined']
LENGTH = 24
SHOTS, SPANS, SHOT_AT = [], [], []
for mode in MODES:
    repeats = 4 if mode in ('fast','combined') else 1
    for cycle in range(repeats):
        for frames, cast, speaker in [(36,'AB','A'),(24,'C','C'),(36,'CA','C')]:
            if cycle % 2:
                cast = cast[::-1]
            start = len(SHOT_AT)
            SHOT_AT.extend([len(SHOTS)]*(frames//repeats))
            SPANS.append([start/FPS,len(SHOT_AT)/FPS])
            SHOTS.append((cast,speaker))


def layout(frame):
    cast, talking = SHOTS[SHOT_AT[frame]]
    for i, who in enumerate(cast):
        x = 1920*(i+.5)/len(cast)+22*sin(frame%96*.09+i)
        y = 460+11*sin(frame%96*.14+i)
        level = round(6*cos(frame%96*.48+i)**2) if who in talking else 0
        yield who, round(x), round(y), 1.07 if len(cast)==2 else 1.3, level


@lru_cache(None)
def surface(who, level):
    skin, hair, _, width = PALETTE[who]
    rng = np.random.default_rng(ord(who))
    y,x = np.mgrid[-360:500,-300:300].astype(np.float32)
    x /= width
    def lobe(a,b,w,h):
        return np.exp(-((abs(x)-a)/w)**2-((y-b)/h)**2)
    r = (x/(200-.17*np.maximum(y-60,0)))**2+((y+22)/(287+2*level))**2
    z = 168*np.sqrt(np.maximum(0,1-r))
    z += 48*lobe(0,58,31,35)+29*lobe(0,8,23,80)+14*lobe(24,73,14,12)
    z += 15*lobe(76,-54,58,28)-19*lobe(75,-12,49,26)+16*lobe(104,49,57,46)
    z += 17*lobe(0,135,80,35)+18*lobe(0,204+2*level,67,37)
    z += 7*lobe(0,126,50,8)+8*lobe(0,143+level*5,50,9)
    dy,dx = np.gradient(z)
    norm = np.sqrt(1+dx*dx+dy*dy)
    mesh = np.ascontiguousarray(np.stack([z,-dx/norm,-dy/norm,1/norm],axis=-1),np.float32)
    im = head(who,level).copy()
    d = ImageDraw.Draw(im)
    # Individual hair strands, eyebrows, eyelid folds and iris highlights.
    for _ in range(3300):
        a,b = rng.uniform(0,pi),rng.uniform(.12,1)
        u,v = 300+int(205*b*cos(a)), 174-int(135*b*sin(a))
        if who=='B' and v<52: continue
        d.line((u,v,u+int(12*cos(a)),v+int(11*sin(a))),tuple(
            int(np.clip(c+rng.normal(0,13),0,255)) for c in im.getpixel((u,v))[:3]),1)
    for s in (-1,1):
        a = 300+s*round(75*width)
        d.arc((a-40,326,a+40,364),195,345,tuple(int(v*.59) for v in skin),2)
        d.arc((a-38,332,a+38,365),182,358,'#301e1a',3)
        d.arc((a-39,331,a+39,372),20,158,tuple(int(v*.7) for v in skin),2)
        for t in range(80):
            u = a+rng.integers(-43,43)
            v = 288+round(.005*(u-a)**2)+rng.integers(-4,5)
            d.line((u,v,u+6*s,v-3),hair,1)
        for t in range(38):
            b = rng.uniform(0,2*pi)
            d.line((a+8*cos(b),348+8*sin(b),a+12*cos(b),348+12*sin(b)),
                   rng.choice(['#675643','#473328','#675f49']),1)
        d.ellipse((a-6,340,a-2,344),'#fff7e8')
        d.arc((300+s*27-13,413,300+s*27+13,442),0,170,tuple(int(v*.6) for v in skin),2)
    for _ in range(350):
        u,v = int(rng.normal(0,65)),int(rng.normal(0,20))
        if abs(u)<138:
            d.point((300+u,406+v),tuple(int(c*.6) for c in skin))
    # Fine skin texture, cheek flush and stubble anchored to the surface.
    pix = np.array(im,dtype=np.float32)
    grain = rng.normal(0,4,r.shape)
    if who=='B':
        grain -= rng.exponential(16,r.shape)*((y>110)&(r<.96)&((abs(x)>70)|(y>186)))
    pix[:,:,:3] += grain[:,:,None]+lobe(101,51,58,34)[:,:,None]*[10,-9,-7]
    return np.clip(pix,0,255).astype('uint8'),mesh


def render(path):
    lib = Path(path).parent/'mesh.dylib'
    subprocess.run(['clang++','-std=c++17','-O3','-dynamiclib',Path(__file__).with_name('turn.cpp'),
                    '-o',lib],check=True)
    turn = ctypes.CDLL(str(lib)).turn
    turn.argtypes = [ctypes.c_void_p]*3+[ctypes.c_float]*3
    turn.restype = None
    bg = Image.new('RGB',(1920,1080),'#354451')
    draw = ImageDraw.Draw(bg)
    for j in range(6):
        draw.rectangle((j*360,0,j*360+180,770),'#bbaca0')
    bg = bg.filter(ImageFilter.GaussianBlur(76))
    with subprocess.Popen(['ffmpeg','-v','error','-f','rawvideo','-pix_fmt','rgb24','-s','1920x1080',
                           '-r','24','-i','pipe:0','-c:v','libx264','-preset','veryfast','-crf','17',
                           '-pix_fmt','yuv420p','-n',path],stdin=subprocess.PIPE) as proc:
        for f in range(FPS*LENGTH):
            mode = MODES[f//96]
            scene = bg.copy()
            for i,(who,x,y,k,level) in enumerate(layout(f)):
                phase = (f%96)*pi/18+i
                angle = .92*sin(phase) if mode in ('turn','combined') else 0
                key,fill = (-.42,1.)
                if mode in ('light','combined'):
                    key,fill = 2.1*sin(phase),.89+.42*cos(phase)
                src,mesh = surface(who,level)
                dst = np.zeros_like(src)
                turn(src.ctypes.data,mesh.ctypes.data,dst.ctypes.data,angle,key,fill)
                actor = Image.fromarray(dst).resize((round(600*k),round(860*k)))
                scene.paste(actor,(round(x-300*k),round(y-360*k)),actor)
                if mode in ('occlusion','combined'):
                    # Moving foreground edge crossing the eyes, nose or mouth.
                    h = round(y+k*(50+124*sin(phase)))
                    ImageDraw.Draw(scene).rounded_rectangle((x-308,h-38,x+308,h+38),18,'#28353b')
            proc.stdin.write(scene.tobytes())
    if proc.returncode:
        raise RuntimeError('encoding failed')
