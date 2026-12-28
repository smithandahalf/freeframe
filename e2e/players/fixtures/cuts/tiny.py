"""Shots of one to eight frames in two versions (fork): each with its
neighbours trimmed, so that it goes with a place of its own; one frame put in,
one taken out; and a run of shots of one to four frames. Frames numbered, and
written, as in quick.py. python3 tiny.py <out dir> <tiny.json>"""
import json, os, subprocess, sys
W, H = 384, 64
old, new = [], []
n = 0
def shot(was, now=None):
    """(from, frames) of a new camera set-up, in each cut; None: not in it."""
    global n
    first = 60 * n + 20
    n += 1
    for cut, s in ((old, was), (new, now)):
        if s: cut.append((first + s[0], s[1]))
shot((0, 48), (0, 48))
shot(None, (0, 1))            # one frame put in
shot((0, 30), (0, 30))
shot((0, 1), None)            # one frame taken out
shot((0, 34), (0, 30))
for k in (1, 2, 3, 4, 6, 8):  # a short one between longer ones, all of it kept
    shot((0, k), (0, k))
    shot((0, 30), (2, 24))
for k in (2, 1, 3, 1, 1, 2, 4, 2, 1, 3): shot((0, k + 1), (0, k))   # a run of them
shot((0, 48), (0, 48))
json.dump({'old': old, 'new': new}, open(sys.argv[2], 'w'))
for name, (num, den) in {'24': (24, 1), '23976': (24000, 1001), '5994': (60000, 1001)}.items():
    for cut, shots in (('old', old), ('new', new)):
        d = os.path.join(sys.argv[1], f't{cut}{name}')
        os.makedirs(d, exist_ok=True)
        p = subprocess.Popen(['ffmpeg', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', f'{W}x{H}', '-framerate', f'{num}/{den}', '-i', '-',
            '-f', 'lavfi', '-i', f"sine=f={440 if cut == 'old' else 660}:r=48000", '-shortest',
            '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '32', '-pix_fmt', 'yuv420p', '-bf', '0', '-force_key_frames', 'expr:gte(t,n_forced*2)',
            '-c:a', 'aac', '-ac', '1', '-b:a', '24k', '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4', '-hls_flags', 'independent_segments',
            '-hls_segment_options', 'movflags=+negative_cts_offsets:use_editlist=0',
            '-hls_segment_filename', os.path.join(d, 'seg_%02d.m4s'), os.path.join(d, 'cut.m3u8')], stdin=subprocess.PIPE)
        for f in (first + k for first, long in shots for k in range(long)):
            row = bytearray(W)
            for b in range(12):
                if f >> b & 1: row[b * 32:(b + 1) * 32] = b'\xff' * 32
            p.stdin.write(bytes(row) * H)
        p.stdin.close(); assert p.wait() == 0
        print(cut, name, sum(m for _, m in shots), 'frames', len(shots), 'shots')
