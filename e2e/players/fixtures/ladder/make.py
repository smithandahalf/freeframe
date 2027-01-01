"""Frame-numbered ladders, one per rate (fork, #386): each frame shows its own
number in 12 bands, white for a 1 bit (band b = bit b), as frames.m3u8 does.
Packaged as the server packages a film: a master playlist over two renditions
(384x64 and 192x32), fMP4, 2 s segments, a keyframe every 2 s, no B-frames.
12 s each, so a far jump, a step back and a restored playhead all cross
segment boundaries that aren't buffered.  python3 make.py <out dir>"""
import os, subprocess, sys
W, H, SECONDS = 384, 64, 12
RATES = {'23976': (24000, 1001), '24': (24, 1), '25': (25, 1), '2997': (30000, 1001), '30': (30, 1), '5994': (60000, 1001), '60': (60, 1)}
out_root = sys.argv[1]
# For the optional shot timing pass, write a separate temporary ladder.
audio = '--audio' in sys.argv[2:]
if audio:
    from pathlib import Path
    sys.path.insert(0, str(Path(__file__).resolve().parents[4] / 'packages/transcoder'))
    from sound_timing import fix_stream_headers
for name, (num, den) in RATES.items():
    d = os.path.join(out_root, 'r' + name)
    for v in ('0', '1'):
        os.makedirs(os.path.join(d, v), exist_ok=True)
    n = (SECONDS * num) // den
    tone = 'sine=frequency=600:duration=12:sample_rate=48000'
    if '--bursts' in sys.argv:
        # VFX fixture out frames. A louder final 20 ms makes a missing
        # audio ending distinguishable from a correct final picture.
        marks = '+'.join(f'between(t,{frame*den/num-.020},{frame*den/num})' for frame in (48,60,96,110,132,144,176,192,200,240))
        tone = f"aevalsrc='sin(2*PI*600*t)*(0.06+0.7*({marks}))':s=48000:d=12"
    p = subprocess.Popen(['ffmpeg', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', f'{W}x{H}', '-framerate', f'{num}/{den}', '-i', '-',
        *(['-f', 'lavfi', '-i', tone] if audio else []),
        '-filter_complex', '[0:v]split=2[a][b];[b]scale=192:32:flags=neighbor[b2]', '-map', '[a]', '-map', '[b2]',
        *(['-map', '1:a', '-map', '1:a', '-c:a', 'aac', '-ar', '48000', '-ac', '2',
           '-hls_segment_options', 'movflags=+negative_cts_offsets:use_editlist=0'] if audio else []),
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30', '-pix_fmt', 'yuv420p', '-bf', '3' if '--b-frames' in sys.argv else '0', '-force_key_frames', 'expr:gte(t,n_forced*2)',
        '-b:v:0', '200k', '-b:v:1', '60k',
        '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4', '-hls_flags', 'independent_segments',
        '-master_pl_name', 'master.m3u8', '-var_stream_map', 'v:0,a:0 v:1,a:1' if audio else 'v:0 v:1',
        '-hls_segment_filename', os.path.join(d, '%v', 'seg_%03d.m4s'), os.path.join(d, '%v', 'playlist.m3u8')], stdin=subprocess.PIPE)
    band = W // 12
    for f in range(n):
        row = bytearray(W)
        for b in range(12):
            if f >> b & 1: row[b * band:(b + 1) * band] = b'\xff' * band
        p.stdin.write(bytes(row) * H)
    p.stdin.close(); assert p.wait() == 0
    print(name, n, 'frames')
    if audio:
        assert fix_stream_headers(Path(d), 1024 / 48000) == 2
