"""Frame-numbered ladders, one per rate (fork, #386): each frame shows its own
number in 12 bands, white for a 1 bit (band b = bit b), as frames.m3u8 does.
Packaged as the server packages a film: a master playlist over two renditions
(384x64 and 192x32), fMP4, 2 s segments, a keyframe every 2 s, no B-frames.
12 s each, so a far jump, a step back and a restored playhead all cross
segment boundaries that aren't buffered.  python3 make.py <out dir>
r24s is r24 with sound, packaged the same way: each segment's sound starts
26-37 ms after its picture, as a film's does, which Safari's engine counts as
not playable yet."""
import os, subprocess, sys
W, H, SECONDS = 384, 64, 12
RATES = {'23976': (24000, 1001), '24': (24, 1), '25': (25, 1), '2997': (30000, 1001), '30': (30, 1), '5994': (60000, 1001), '60': (60, 1)}
out_root = sys.argv[1]
for name, (num, den) in RATES.items():
    d = os.path.join(out_root, 'r' + name)
    for v in ('0', '1'):
        os.makedirs(os.path.join(d, v), exist_ok=True)
    n = (SECONDS * num) // den
    p = subprocess.Popen(['ffmpeg', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', f'{W}x{H}', '-framerate', f'{num}/{den}', '-i', '-',
        '-filter_complex', '[0:v]split=2[a][b];[b]scale=192:32:flags=neighbor[b2]', '-map', '[a]', '-map', '[b2]',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30', '-pix_fmt', 'yuv420p', '-bf', '0', '-force_key_frames', 'expr:gte(t,n_forced*2)',
        '-b:v:0', '200k', '-b:v:1', '60k',
        '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4', '-hls_flags', 'independent_segments',
        '-master_pl_name', 'master.m3u8', '-var_stream_map', 'v:0 v:1',
        '-hls_segment_filename', os.path.join(d, '%v', 'seg_%03d.m4s'), os.path.join(d, '%v', 'playlist.m3u8')], stdin=subprocess.PIPE)
    band = W // 12
    for f in range(n):
        row = bytearray(W)
        for b in range(12):
            if f >> b & 1: row[b * band:(b + 1) * band] = b'\xff' * band
        p.stdin.write(bytes(row) * H)
    p.stdin.close(); assert p.wait() == 0
    print(name, n, 'frames')
d = os.path.join(out_root, 'r24')
s = os.path.join(out_root, 'r24s')
os.makedirs(s, exist_ok=True)
subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-i', f'{d}/0/playlist.m3u8', '-i', f'{d}/1/playlist.m3u8',
    '-f', 'lavfi', '-i', f'sine=frequency=330:sample_rate=48000:duration={SECONDS}',
    '-map', '0:v', '-map', '2:a', '-map', '1:v', '-map', '2:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '48k', '-ac', '1', '-shortest',
    '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod', '-hls_flags', 'independent_segments', '-hls_segment_type', 'fmp4',
    '-hls_fmp4_init_filename', 'init.mp4', '-hls_segment_options', 'movflags=+negative_cts_offsets:use_editlist=0',
    '-master_pl_name', 'master.m3u8', '-var_stream_map', 'v:0,a:0 v:1,a:1',
    '-hls_segment_filename', f'{s}/%v/seg_%03d.m4s', f'{s}/%v/playlist.m3u8'], check=True)
