"""A quickly cut scene in two versions (fork): 34 shots of 12 to 70 frames, most
trimmed by a few at one end, some taken out, some put in, two extended. Frames
numbered as in make.py. Writes the streams and quick.json: each cut's shots as
[first picture, frames], for the pages and tests to work out what goes with what.
python3 quick.py <out dir> <quick.json>"""
import json, os, random, subprocess, sys
W, H = 384, 64
r = random.Random(7)
old, new = [], []
for i in range(34):
    first, long = 100 * i + 20, r.choice([12, 14, 16, 18, 20, 24, 24, 30, 30, 36, 44, 56, 70])
    how = r.choice(['same', 'tail', 'tail', 'head', 'head', 'out', 'in', 'longer', 'both'])
    cut = r.choice([1, 2, 3, 4, 6])
    if i == 0: how = 'same'
    a = (first, long)
    b = {'same': a, 'tail': (first, long - cut), 'head': (first + cut, long - cut), 'both': (first + cut, long - 2 * cut),
         'longer': (first, long + 8), 'out': None, 'in': a}[how]
    if how == 'in': new.append((3500 + 12 * i, 10))
    old.append(a)
    if b: new.append(b)
json.dump({'old': old, 'new': new}, open(sys.argv[2], 'w'))
for name, (num, den) in {'24': (24, 1), '23976': (24000, 1001), '5994': (60000, 1001)}.items():
    for cut, shots in (('old', old), ('new', new)):
        d = os.path.join(sys.argv[1], f'q{cut}{name}')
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
        print(cut, name, sum(n for _, n in shots), 'frames', len(shots), 'shots')
