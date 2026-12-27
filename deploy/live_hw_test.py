#!/usr/bin/env python3
"""The Live Room's lighter copies, measured as a viewer gets them (fork).

`live-check.sh live` runs this inside a throwaway copy of MediaMTX's image,
with its own network: the live one isn't touched. It starts MediaMTX with the
real live/mediamtx.yml and live/encode.sh, sends it a program feed whose
frames are numbered in the picture and that flashes and beeps once a second,
and watches HD, Data saver and Cellular at once, two viewers of each copy.

For each way of encoding it reports:
  first picture  from asking for the copy to its first frame
  delay          how much later a frame arrives in the copy than in HD
  pacing         the time between frames: usual, 95th percentile, longest
  lost           frames that never came
  sound          how far the beep is from the flash, against HD's
  cpu, memory    of the encoders alone, and the whole machine's CPU

Python's standard library only.
"""
import argparse
import http.server
import json
import os
import re
import shutil
import signal
import statistics as st
import subprocess
import sys
import threading
import time
import urllib.parse

PID = "00000000-0000-0000-0000-0000000000aa"
BASE = f"rtsp://127.0.0.1:8554/live-media/p/{PID}"
COPIES = {"lite": "Data saver", "cell": "Cellular"}
CELLS = 13  # 12 bits of the frame's number, and the flash
FPS = 24000 / 1001
QUIET = ["-hide_banner", "-nostdin", "-loglevel", "error"]


def barcode_filter() -> str:
    """The frame's number along the bottom, in 120-pixel cells; the 13th cell
    lights on every 24th frame."""
    parts = [f"drawbox=x=0:y=1020:w={CELLS * 120}:h=60:color=black:t=fill"]
    for k in range(12):
        parts.append(f"drawbox=x={k * 120}:y=1020:w=120:h=60:color=white:t=fill:enable='mod(floor(n/{2 ** k}),2)'")
    parts.append("drawbox=x=1440:y=1020:w=120:h=60:color=white:t=fill:enable='eq(mod(n,24),0)'")
    return ",".join(parts)


STRIP = f"crop=iw*{CELLS}/16:ih/18:0:ih*17/18,scale={CELLS}:1:flags=area,format=gray"


def number(px: bytes) -> int:
    return sum(1 << k for k in range(12) if px[k] > 128)


def make_feed(path: str, seconds: int, clip: str | None, sound: tuple[str, ...] = ("-vbr", "off")) -> None:
    """Like OBS's: 1080p23.976 H.264 High, 12 Mbps, stereo Opus, no B-frames.
    A plain beep with a variable bitrate makes packets of sound too big to
    send on, which stopped Data saver: `sound` is for asking for that."""
    if clip:
        src = ["-stream_loop", "-1", "-i", clip]
        vf = "fps=24000/1001,scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:-1:-1,"
    else:
        src = ["-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=24000/1001"]
        vf = "noise=alls=12:allf=t,"
    beep = "if(lt(mod(t\\,1.001)\\,0.05)\\,0.5*sin(2*PI*1000*t)\\,0)"
    subprocess.run(
        ["ffmpeg", *QUIET, "-y", *src, "-f", "lavfi", "-i", f"aevalsrc=exprs={beep}|{beep}:s=48000", "-t", str(seconds),
         "-map", "0:v:0", "-map", "1:a:0", "-vf", vf + barcode_filter(), "-c:v", "libx264", "-preset", "veryfast",
         "-profile:v", "high", "-pix_fmt", "yuv420p", "-b:v", "12M", "-maxrate", "12M", "-bufsize", "12M", "-g", "48", "-bf", "0",
         "-c:a", "libopus", "-b:a", "256k", *sound, path],
        check=True,
    )


class Api:
    """Stands in for the API on MediaMTX's loopback: says which way to
    encode, lets everything through, and keeps what each publish said."""

    def __init__(self) -> None:
        self.mode = "automatic"
        self.said: dict[str, dict] = {}
        api = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):  # noqa: D102 - quiet
                pass

            def _answer(self, text: str) -> None:
                self.send_response(200)
                self.send_header("Content-Length", str(len(text)))
                self.end_headers()
                self.wfile.write(text.encode())

            def do_GET(self):  # noqa: N802
                self._answer(api.mode)

            def do_POST(self):  # noqa: N802
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or "{}")
                if body.get("action") == "publish":
                    q = urllib.parse.parse_qs(body.get("query") or "")
                    api.said[(body.get("path") or "").rsplit("/", 1)[-1]] = {
                        "encoder": (q.get("encoder") or ["?"])[0].split("/")[0],
                        "why": (q.get("why") or ["?"])[0].split("/")[0],
                    }
                self._answer("")

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 18000), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()


class Viewer(threading.Thread):
    """Watches one stream, noting when each numbered frame arrives."""

    def __init__(self, path: str) -> None:
        super().__init__(daemon=True)
        self.path, self.seen, self.asked = path, [], time.monotonic()
        # One thread: ffmpeg's frame threading would hold frames back.
        self.p = subprocess.Popen(
            ["ffmpeg", *QUIET, "-threads", "1", "-fflags", "nobuffer", "-flags", "low_delay", "-rtsp_transport", "tcp",
             "-i", f"{BASE}/{path}", "-map", "0:v:0", "-vf", STRIP, "-fps_mode", "passthrough", "-f", "rawvideo", "-"],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        )
        self.start()

    def run(self) -> None:
        while True:
            px = self.p.stdout.read(CELLS)
            if len(px) < CELLS:
                return
            self.seen.append((time.monotonic(), number(px)))

    def stop(self) -> None:
        self.p.kill()
        self.p.wait()


def record(path: str, seconds: int, out: str) -> subprocess.Popen:
    return subprocess.Popen(
        ["ffmpeg", *QUIET, "-y", "-rtsp_transport", "tcp", "-i", f"{BASE}/{path}", "-map", "0", "-c", "copy", "-t", str(seconds), out],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )


def sync(rec: str) -> float | None:
    """How long after the flash the beep comes, ms (the middle one)."""
    try:
        v = subprocess.run(
            ["ffmpeg", *QUIET, "-i", rec, "-map", "0:v:0", "-vf",
             f"crop=iw/16:ih/18:iw*12/16:ih*17/18,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-", "-f", "null", "-"],
            capture_output=True, text=True, timeout=300).stdout
        a = subprocess.run(
            ["ffmpeg", "-hide_banner", "-nostdin", "-i", rec, "-map", "0:a:0", "-af", "silencedetect=noise=-30dB:d=0.3", "-f", "null", "-"],
            capture_output=True, text=True, timeout=300).stderr
    except (OSError, subprocess.TimeoutExpired):
        return None
    flashes, at = [], None
    for line in v.splitlines():
        m = re.search(r"pts_time:([\d.]+)", line)
        if m:
            at = float(m[1])
        elif "YAVG=" in line and at is not None and float(line.split("=")[1]) > 128:
            flashes.append(at)
    beeps = [float(x) for x in re.findall(r"silence_end: ([\d.]+)", a)]
    offs = [min((b - f for b in beeps), key=abs) for f in flashes[1:-1] if beeps]
    offs = [o * 1000 for o in offs if abs(o) < 0.4]
    return st.median(offs) if offs else None


HZ = os.sysconf("SC_CLK_TCK")


def encoders() -> dict[str, tuple[float, float]]:
    """Each running encoder's CPU seconds and memory (MB), by copy."""
    out = {}
    for pid in filter(str.isdigit, os.listdir("/proc")):
        try:
            with open(f"/proc/{pid}/cmdline", "rb") as f:
                cmd = f.read().decode(errors="replace")
            m = re.search(r"program-(lite|cell)\?encoder=", cmd)
            if not m or not cmd.startswith("ffmpeg"):
                continue
            with open(f"/proc/{pid}/stat") as f:
                stat = f.read().rsplit(")", 1)[1].split()
            with open(f"/proc/{pid}/status") as f:
                rss = re.search(r"VmHWM:\s+(\d+)", f.read())
            out.setdefault(m[1], []).append(((int(stat[11]) + int(stat[12])) / HZ, int(rss[1]) / 1024 if rss else 0.0))
        except (OSError, IndexError, ValueError):
            continue
    return out


def machine() -> tuple[float, float]:
    with open("/proc/stat") as f:
        v = [int(x) for x in f.readline().split()[1:9]]
    return sum(v) - v[3] - v[4], sum(v)


def pct(xs: list[float], q: float) -> float:
    xs = sorted(xs)
    return xs[min(len(xs) - 1, int(q * len(xs)))]


def f1(x: float | None, unit: str = "") -> str:
    return "?" if x is None else f"{x:.0f}{unit}"


def start_mediamtx(args, env: dict[str, str]) -> subprocess.Popen:
    p = subprocess.Popen([args.mediamtx, args.config], env={**os.environ, "MTX_WEBRTCADDITIONALHOSTS": "127.0.0.1", **env}, stdout=open(f"{args.dir}/mediamtx.log", "ab"), stderr=subprocess.STDOUT)
    time.sleep(2)
    if p.poll() is not None:
        sys.exit("MediaMTX didn't start:\n" + open(f"{args.dir}/mediamtx.log").read()[-2000:])
    return p


def measure(args, api: Api, name: str, mode: str, env: dict[str, str]) -> dict:
    print(f"\n== {name}", flush=True)
    api.mode, api.said = mode, {}
    shutil.rmtree(f"{args.dir}/state", ignore_errors=True)
    mtx = start_mediamtx(args, {"LIVE_ENCODER_STATE": f"{args.dir}/state", **env})
    feed = subprocess.Popen(["ffmpeg", *QUIET, "-re", "-i", f"{args.dir}/feed.mkv", "-c", "copy", "-f", "rtsp", "-rtsp_transport", "tcp", f"{BASE}/program"])
    out: dict = {"name": name, "copies": {}, "ok": True}
    viewers: dict[str, list[Viewer]] = {}
    try:
        time.sleep(2)
        viewers["program"] = [Viewer("program")]
        time.sleep(2)
        # Two people on each lighter copy, all at once.
        for c in COPIES:
            viewers[c] = [Viewer(f"program-{c}"), Viewer(f"program-{c}")]
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline and not all(v.seen for c in COPIES for v in viewers[c]):
            time.sleep(0.1)
        time.sleep(3)
        recs = {c: f"{args.dir}/rec-{c}.mkv" for c in ("program", *COPIES)}
        ps = [record("program" if c == "program" else f"program-{c}", args.seconds, r) for c, r in recs.items()]
        cpu0, m0, t0 = encoders(), machine(), time.monotonic()
        time.sleep(args.seconds)
        cpu1, m1, t1 = encoders(), machine(), time.monotonic()
        out["machine"] = 100 * (m1[0] - m0[0]) / max(1, m1[1] - m0[1])
        for p in ps:
            try:
                p.wait(20)
            except subprocess.TimeoutExpired:
                p.kill()
        hd: dict[int, float] = {}
        for t, n in viewers["program"][0].seen:
            hd.setdefault(n, t)
        hd_sync = sync(recs["program"])
        for c, label in COPIES.items():
            v = viewers[c][0]
            rows = [(t, n) for t, n in v.seen if t0 <= t <= t1]
            how = api.said.get(f"program-{c}", {})
            if len(rows) < args.seconds * 12 or not all(x.seen for x in viewers[c]):
                print(f"{label}: FAILED ({len(rows)} frames came in {args.seconds} s; encoder: {how or 'never published'})")
                out["ok"] = False
                continue
            gaps = [(b[0] - a[0]) * 1000 for a, b in zip(rows, rows[1:])]
            lags = [(t - hd[n]) * 1000 for t, n in rows if n in hd]
            lost = sum(max(0, (b[1] - a[1]) % 4096 - 1) for a, b in zip(rows, rows[1:]) if (b[1] - a[1]) % 4096 < 2000)
            s = sync(recs[c])
            running = cpu1.get(c, [])
            r = {
                "encoder": how.get("encoder"), "why": how.get("why"),
                "first": (v.seen[0][0] - v.asked) * 1000,
                "delay": st.median(lags) if lags else None, "delay95": pct(lags, 0.95) if lags else None,
                "gap": st.median(gaps), "gap95": pct(gaps, 0.95), "gapmax": max(gaps), "lost": lost, "frames": len(rows),
                "sound": None if s is None or hd_sync is None else s - hd_sync,
                "encoders": len(running),
                "cpu": 100 * (running[0][0] - cpu0[c][0][0]) / (t1 - t0) if len(running) == 1 and len(cpu0.get(c, [])) == 1 else None,
                "mem": running[0][1] if running else None,
            }
            out["copies"][c] = r
            print(f"{label}: made by {r['encoder']} ({r['why']}), {r['encoders']} encoder for 2 viewers")
            print(f"  first picture {f1(r['first'], ' ms')}; delay after HD {f1(r['delay'], ' ms')} (95%: {f1(r['delay95'], ' ms')})")
            print(f"  between frames {r['gap']:.1f} ms (95%: {r['gap95']:.1f}, longest {r['gapmax']:.0f}); lost {lost} of {len(rows) + lost}")
            print(f"  sound against HD's {f1(r['sound'], ' ms')}; encoder CPU {f1(r['cpu'], '% of one core')}, memory {f1(r['mem'], ' MB')}")
            if r["encoders"] != 1:
                out["ok"] = False
                print("  FAILED: there should be one encoder for a copy, however many watch it")
        print(f"The whole machine's CPU: {out['machine']:.0f}% (the test's feed and viewers are most of it)")
    finally:
        for vs in viewers.values():
            for v in vs:
                v.stop()
        feed.kill()
        feed.wait()
        mtx.send_signal(signal.SIGINT)
        try:
            mtx.wait(15)
        except subprocess.TimeoutExpired:
            mtx.kill()
        time.sleep(1)
        left = encoders()
        if left:
            out["ok"] = False
            print(f"FAILED: encoders still running after everyone left: {list(left)}")
    return out


def big_sound(args, api: Api) -> dict:
    """One packet of sound too big to send used to stop Data saver, again
    and again. Now it comes back, and stays."""
    print("\n== Data saver, with packets of sound too big to send", flush=True)
    make_feed(f"{args.dir}/loud.mkv", 40, None, ())
    api.mode, api.said = "software", {}
    shutil.rmtree(f"{args.dir}/state", ignore_errors=True)
    mtx = start_mediamtx(args, {"LIVE_ENCODER_STATE": f"{args.dir}/state"})
    feed = subprocess.Popen(["ffmpeg", *QUIET, "-re", "-i", f"{args.dir}/loud.mkv", "-c", "copy", "-f", "rtsp", "-rtsp_transport", "tcp", f"{BASE}/program"])
    tries, best = 0, 0
    try:
        time.sleep(2)
        while tries < 4 and best < 200:
            # A viewer that's cut off asks again, as the page does.
            tries += 1
            v = Viewer("program-lite")
            v.join(18 if tries < 4 else 12)
            best = max(best, len(v.seen))
            v.stop()
    finally:
        feed.kill()
        feed.wait()
        mtx.send_signal(signal.SIGINT)
        mtx.wait(15)
    ok = best >= 200
    print(f"{'ok' if ok else 'FAILED'}: {best} frames without a break, on try {tries}")
    return {"name": "Big packets of sound", "ok": ok, "copies": {}}


def main() -> int:
    a = argparse.ArgumentParser()
    a.add_argument("--seconds", type=int, default=40)
    a.add_argument("--dir", default="/tmp/live-hw")
    a.add_argument("--config", default="/live/mediamtx.yml")
    a.add_argument("--mediamtx", default="/mediamtx")
    a.add_argument("--clip")
    a.add_argument("--hardware", choices=("auto", "expect", "skip"), default="auto")
    args = a.parse_args()
    os.makedirs(args.dir, exist_ok=True)
    print(f"Making a {args.seconds + 40} s program feed (1080p23.976, 12 Mbps{', from your clip' if args.clip else ''})...", flush=True)
    make_feed(f"{args.dir}/feed.mkv", args.seconds + 40, args.clip)
    api = Api()
    runs = [measure(args, api, "Software (as it always was)", "software", {})]
    if args.hardware != "skip":
        hw = measure(args, api, "Hardware", "hardware", {})
        runs.append(hw)
        ways = {c["encoder"] for c in hw["copies"].values()}
        if args.hardware == "expect" and ways != {"full"}:
            hw["ok"] = False
            print(f"FAILED: expected everything on the iGPU; got {ways or 'nothing'}")
        if ways == {"full"}:
            runs.append(measure(args, api, "Hardware, one frame at a time (-async_depth 1: less delay?)", "hardware", {"LIVE_ENCODER_HW_OPTS": "-async_depth 1"}))
    # A driver that can't start: the copies must come anyway, in software.
    fake = f"{args.dir}/no-such-gpu"
    open(fake, "w").close()
    broken = measure(args, api, "Hardware asked for, and broken on purpose", "hardware", {"LIVE_ENCODER_DEVICE": fake})
    if any(c["encoder"] != "software" or c["why"] not in ("failed", "no-encoder") for c in broken["copies"].values()) or len(broken["copies"]) != 2:
        broken["ok"] = False
        print("FAILED: software should have taken over")
    runs.append(broken)
    # The graphics device gone, as after a change to the NAS.
    gone = measure(args, api, "The graphics device gone (Automatic)", "automatic", {"LIVE_ENCODER_SYS": f"{args.dir}/gone"})
    if any(c["encoder"] != "software" or c["why"] != "no-device" for c in gone["copies"].values()) or len(gone["copies"]) != 2:
        gone["ok"] = False
        print("FAILED: software should have been used at once")
    runs.append(gone)
    runs.append(big_sound(args, api))
    with open(f"{args.dir}/results.json", "w") as f:
        json.dump(runs, f, indent=1)
    bad = [r["name"] for r in runs if not r["ok"]]
    print("\n== Summary\n" + (f"FAILED: {'; '.join(bad)}" if bad else f"all {len(runs)} ways ok"))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
