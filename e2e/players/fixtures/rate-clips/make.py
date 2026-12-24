"""Frame-numbered test clips, one per rate (fork): each frame shows its own
number in 12 bands, white for a 1 bit (band b = bit b), as frames.m3u8 does.
fMP4 HLS like the server's: 2 s segments, keyframes every 2 s, no B-frames."""
import os, subprocess, sys
W, H, SECONDS = 384, 64, 4
RATES = {'23976': (24000, 1001), '24': (24, 1), '25': (25, 1), '2997': (30000, 1001), '30': (30, 1), '5994': (60000, 1001), '60': (60, 1)}
out_root = sys.argv[1]
for name, (num, den) in RATES.items():
    d = os.path.join(out_root, 'r' + name); os.makedirs(d, exist_ok=True)
    n = (SECONDS * num) // den
    p = subprocess.Popen(['ffmpeg', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', f'{W}x{H}', '-framerate', f'{num}/{den}', '-i', '-',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30', '-pix_fmt', 'yuv420p', '-bf', '0', '-force_key_frames', 'expr:gte(t,n_forced*2)',
        '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', 'frames_init.mp4',
        '-hls_segment_filename', os.path.join(d, 'frames%d.m4s'), os.path.join(d, 'frames.m3u8')], stdin=subprocess.PIPE)
    band = W // 12
    for f in range(n):
        row = bytearray(W)
        for b in range(12):
            if f >> b & 1: row[b * band:(b + 1) * band] = b'\xff' * band
        p.stdin.write(bytes(row) * H)
    p.stdin.close(); assert p.wait() == 0
    print(name, n, 'frames')
