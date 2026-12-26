"""Generated media only. Run from the repo root on macOS with FFmpeg installed."""
from array import array
import errno
import json
import os
from pathlib import Path
import re
import socket
from statistics import median
import subprocess
import sys
from tempfile import TemporaryDirectory
from time import perf_counter

BASE = Path(__file__).resolve().parent
OFFLINE = ["/usr/bin/sandbox-exec", "-f", BASE / "offline.sb"]
SECONDS = 30


def check_denial():
    for kind in (socket.SOCK_STREAM, socket.SOCK_DGRAM):
        try:
            with socket.socket(socket.AF_INET, kind) as sock:
                sock.connect(("127.0.0.1", 1))
        except OSError as exc:
            if exc.errno in (errno.EPERM, errno.EACCES):
                continue
            raise
        raise RuntimeError("network access allowed")
    print("TCP and UDP loopback denied")


def verify_report(job, report, stderr, payload):
    # Use the app importer outside the measured interval. Pass the key by pipe.
    key = re.search(rb"(?m)^([A-Za-z0-9+/]{43}=)$", stderr)
    if not key:
        raise RuntimeError("missing report key")
    subprocess.run([*OFFLINE, "node", "--experimental-strip-types", "--input-type=module",
                    "-e", """
        import {strict as assert} from 'node:assert'
        import {readFileSync as read} from 'node:fs'
        import {unlock} from '../../apps/web/lib/character-lab.ts'
        const [job, report] = process.argv.slice(1)
        const [key, turns] = read(0,'utf8').split('\\n')
        const result = await unlock(new File([read(report)],'test.ffcast'), key,
                                    JSON.parse(read(job,'utf8')))
        assert.equal(result.voiceEnabled, Boolean(turns))
        assert.deepEqual(result.voices, JSON.parse(turns || '[]'))
        assert.equal(result.faces.length, 0)
    """, job, report], cwd=BASE, input=key[1] + b"\n" + payload, check=True)


def measure(label, args, payload=b"", pcm=False):
    times, memory = [], []
    for _ in range(3):
        start = perf_counter()
        result = subprocess.run(["/usr/bin/time", "-l", *OFFLINE, *args],
                                input=payload, capture_output=True)
        times.append(perf_counter() - start)
        # stderr also contains the report key. Never print or persist it.
        if result.returncode:
            failure = re.search(rb"Analysis stopped: [^\n]+", result.stderr)
            raise RuntimeError(failure[0].decode() if failure else label + " failed")
        rss = re.search(rb"(\d+)\s+maximum resident set size", result.stderr)
        memory.append(int(rss[1]) / 2**20)
        if pcm:
            # AVFoundation may pad the last resampled buffer by a few ms.
            samples = array("h", result.stdout)
            if abs(len(samples) - SECONDS * 16000) > 80:
                raise RuntimeError(f"unexpected PCM length: {len(result.stdout)} bytes")
            crossings = sum(a <= 0 < b for a, b in zip(samples, samples[1:]))
            if abs(crossings - 440 * SECONDS) > 5:
                raise RuntimeError(f"unexpected tone: {crossings} rising crossings")
        else:
            report = args[-1]
            verify_report(args[-2], report, result.stderr, payload)
            report.unlink()
    print(f"{label}: {median(times):.3f}s median ({min(times):.3f}–{max(times):.3f}), "
          f"{SECONDS / median(times):.2f}x realtime, peak RSS {max(memory):.1f} MiB",
          flush=True)


def benchmark(work):
    subprocess.run([*OFFLINE, sys.executable, "-I", __file__, "--probe"], check=True)
    scanner, movie, job, report = (work / name for name in
                                   ("scanner", "fixture.mov", "job", "result.ffcast"))
    subprocess.run(["swiftc", "-O", "-target", os.uname().machine + "-apple-macosx14.0",
                    BASE / "main.swift", "-o", scanner], check=True)
    subprocess.run([*OFFLINE, "ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                    "testsrc2=size=1920x1080:rate=24", "-f", "lavfi", "-i",
                    "sine=frequency=440:sample_rate=48000", "-t", str(SECONDS),
                    "-c:v", "libx264", "-preset", "veryfast", "-ac", "2",
                    "-c:a", "pcm_s16le", movie], check=True)
    measure("PCM", [scanner, "pcm", movie], pcm=True)
    for label, end in [("Sparse picture", 1), ("Dense picture", SECONDS)]:
        job.write_text(json.dumps(dict(project="test", asset="generated", version="1",
                                       spans=[[0, end]])))
        measure(label, [scanner, "picture", movie, job, report])
    turns = [dict(start=i, end=i+1, group=i % 2) for i in range(SECONDS)]
    measure("Dense + synthetic turns", [scanner, "combined", movie, job, report],
            json.dumps(turns).encode())


if __name__ == "__main__":
    if sys.argv[1:] == ["--probe"]:
        check_denial()
    else:
        os.umask(0o077)
        with TemporaryDirectory() as tmp:
            benchmark(Path(tmp))
