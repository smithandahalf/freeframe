"""Render original, fictional heads from a shaded height field and animated jaw."""
from functools import lru_cache
from math import sin, pi
import subprocess
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

# Left-to-right cast and moving mouths in each two-second shot.
SHOTS = [('A','A'), ('AB','B'), ('B',''), ('BA','A'), ('',''), ('C','C'),
         ('AC','A'), ('CAB','CB'), ('BC',''), ('ABC','B'), ('A',''), ('CA','C')]
FPS = 24
LENGTH = 2 * len(SHOTS)
SPANS = [[i,i+2] for i in range(0,LENGTH,2)]
SHOT_AT = [f//48 for f in range(FPS*LENGTH)]
MODES = ['baseline']*6
PALETTE = {
    'A': ((242,181,143), '#472722', '#316676', 1.0),
    'B': ((155,96,70), '#201918', '#bd6c38', 1.08),
    'C': ((233,163,127), '#96472b', '#783d54', .92),
}


def layout(frame):
    cast, talking = SHOTS[frame // 48]
    for i, who in enumerate(cast):
        x = 1920 * (i+0.5)/len(cast) + 20*sin(frame*.09+i)
        y = 460 + 10*sin(frame*.14+i)
        level = round(6*(1-sin(frame*.48+i)**2)) if who in talking else 0
        yield who, round(x), round(y), [0, 1.32, 1.06, .91][len(cast)], level


@lru_cache(None)
def head(who, level):
    skin, hair, shirt, width = PALETTE[who]
    jaw = level * 2
    y, x = np.mgrid[-360:500, -300:300].astype(float)
    x /= width
    def bump(cx, cy, w, h):
        return np.exp(-((abs(x)-cx)/w)**2 - ((y-cy)/h)**2)
    r = (x/(192 - .20*np.maximum(y-60,0)))**2 + ((y+22)/(267+jaw))**2
    z = 160*np.sqrt(np.maximum(0,1-r)) + 44*bump(0,57,30,37) + 29*bump(0,8,23,80)
    z += 15*bump(76,-54,58,28) - 23*bump(75,-12,49,26) + 18*bump(104,49,57,46)
    z += 14*bump(0,135,90,38) + 18*bump(0,204+jaw,67,37)
    dy, dx = np.gradient(z)
    light = .43+.62*(1+.43*dx+.53*dy)/np.sqrt(1+dx*dx+dy*dy)
    light -= .22*bump(76,-16,53,28)+.23*bump(0,82,35,10)+.13*bump(0,163+jaw,51,12)
    rgb = light[:,:,None]*skin
    rgb += np.random.default_rng(12).normal(0,2.2,r.shape)[:,:,None]
    face = Image.fromarray(np.clip(rgb,0,255).astype('uint8'))
    im = Image.new('RGBA',face.size)
    d = ImageDraw.Draw(im)
    d.ellipse((-120,670,720,1080),shirt)
    d.rectangle((217,510,383,703),tuple(int(c*.74) for c in skin))
    d.ellipse((217,651,383,748),tuple(int(c*.74) for c in skin))
    if who == 'C':
        d.ellipse((70,38,530,631),hair)
    for s in [-1,1]:
        a = 300+s*int(186*width)
        d.ellipse((a-26,328,a+26,443),tuple(int(c*.84) for c in skin))
    im.paste(face,(0,0),Image.fromarray((255*(r<1)).astype('uint8')))
    d = ImageDraw.Draw(im)
    for s in [-1,1]:
        a = 300+s*round(75*width)
        b = 348
        d.arc((a-55,283,a+50,337),195,345,hair,12 if who=='B' else 9)
        d.ellipse((a-36,b-13,a+36,b+13),'#e7dbcc')
        d.ellipse((a-14,b-14,a+14,b+13),'#302220')
        d.ellipse((a-11,b-11,a+11,b+10),'#49605b' if who=='A' else '#684332')
        d.ellipse((a-7,b-8,a+7,b+7),'#160f12')
        d.ellipse((a-7,b-8,a-2,b-3),'white')
        d.arc((a-38,b-15,a+38,b+17),180,360,'#432727',4)
        d.ellipse((300+s*20-8,434,300+s*20+8,440),'#623326')
        if who=='C':
            d.rounded_rectangle((a-64,311,a+64,391),30,outline='#332129',width=8)
            d.line((285,339,315,339),'#332129',7)
    if who=='B':
        d.ellipse((104,46,496,182),hair)
        d.arc((115,238,485,621),18,162,hair,29)
    else:
        d.pieslice((85,30,515,405),180,360,hair)
        d.polygon([(100,200),(365,186),(127,286),(112,356)],hair)
    h = 3 + level*5
    d.ellipse((234,482,366,508+h),'#994e47' if who!='B' else '#643530')
    d.ellipse((238,492,362,495+h),'#401d24')
    if level>=2:
        d.rounded_rectangle((256,493,344,499),3,'#f0e4d1')
    return im.filter(ImageFilter.GaussianBlur(1.6))


def render(path):
    backgrounds = []
    for color in ('#253947','#61473d','#355552'):
        bg = Image.new('RGB',(1920,1080),color)
        draw = ImageDraw.Draw(bg)
        for j in range(5):
            draw.rectangle((80+j*430,0,200+j*430,810),'#819092')
        backgrounds.append(bg.filter(ImageFilter.GaussianBlur(65)))
    with subprocess.Popen(['ffmpeg','-v','error','-f','rawvideo','-pix_fmt','rgb24',
                           '-s','1920x1080','-r','24','-i','pipe:0','-c:v','libx264',
                           '-preset','veryfast','-crf','17','-pix_fmt','yuv420p','-n',path],
                          stdin=subprocess.PIPE) as proc:
        for f in range(FPS*LENGTH):
            scene = backgrounds[(f//48)%3].copy()
            for who,x,y,k,level in layout(f):
                actor = head(who,level).resize((round(600*k),round(860*k)))
                scene.paste(actor,(round(x-300*k),round(y-360*k)),actor)
            proc.stdin.write(scene.tobytes())
    if proc.returncode:
        raise RuntimeError('encoding failed')


if __name__ == '__main__':
    render(sys.argv[1])
