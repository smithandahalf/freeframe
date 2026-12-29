"""Two cuts of one film (fork), for Picture changes' two players: every frame
shows the number of the picture it is, as the ladders do (12 bands, white for a
1 bit), so the same picture reads the same in both cuts, wherever it sits.
With a tone, packaged as the server does: fMP4, 2 s segments, no B-frames.
The changes, in frames (e2e/players/gang.spec.ts has the same list):
  A, 8 taken off its tail · B as it was · N put in · C · R taken out · D ·
  X in place of W, and longer · E         python3 make.py <out dir>"""
import os, subprocess, sys
W, H = 384, 64
RATES = {'23976': (24000, 1001), '24': (24, 1), '25': (25, 1), '2997': (30000, 1001), '5994': (60000, 1001)}
A, B, N, C, R, D, X, Y, E = [range(a, b) for a, b in ((1000, 1080), (2000, 2070), (3000, 3048), (100, 200), (500, 540),
                                                    (700, 820), (1500, 1530), (1600, 1650), (2500, 2600))]
CUTS = {'old': [A, B, C, R, D, X, E], 'new': [A[:72], B, N, C, D, Y, E]}
# Optional decoder stress fixture. Keep CI's small cuts unchanged by default.
hd = '--1080p' in sys.argv[2:]
for name, (num, den) in RATES.items():
    if hd and name != '24':
        continue
    # The test reads the centre row. Place the same picture code across
    # the middle of a full-size moving pattern and retain each side's tone.
    pattern = [
        '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=24',
        '-filter_complex', '[0:v]scale=1920:80:flags=neighbor[bar];[2:v][bar]overlay=0:500:shortest=1[out]',
        '-map', '[out]', '-map', '1:a',
    ] if hd else []
    for cut, shots in CUTS.items():
        d = os.path.join(sys.argv[1], f'{cut}{name}')
        os.makedirs(d, exist_ok=True)
        frames = [p for s in shots for p in s]
        p = subprocess.Popen(['ffmpeg', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', f'{W}x{H}', '-framerate', f'{num}/{den}', '-i', '-',
            '-f', 'lavfi', '-i', f"sine=f={440 if cut == 'old' else 660}:r=48000", *pattern, '-shortest',
            '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19' if hd else '32', '-pix_fmt', 'yuv420p', '-bf', '0', '-force_key_frames', 'expr:gte(t,n_forced*2)',
            '-c:a', 'aac', '-ac', '1', '-b:a', '24k',
            '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4', '-hls_flags', 'independent_segments',
            # As the server does: without it the picture starts 21 ms late, after the sound's priming.
            '-hls_segment_options', 'movflags=+negative_cts_offsets:use_editlist=0',
            '-hls_segment_filename', os.path.join(d, 'seg_%02d.m4s'), os.path.join(d, 'cut.m3u8')], stdin=subprocess.PIPE)
        band = W // 12
        for f in frames:
            row = bytearray(W)
            for b in range(12):
                if f >> b & 1: row[b * band:(b + 1) * band] = b'\xff' * band
            p.stdin.write(bytes(row) * H)
        p.stdin.close(); assert p.wait() == 0
        print(cut, name, len(frames), 'frames')
