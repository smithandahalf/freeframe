"""Foreground Mac adapter for the workspace preview and the offline scan.sh."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

from cryptography.hazmat.primitives.ciphers.aead import AESGCM


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise ValueError("Redirect blocked")


def origin(url):
    parts = urllib.parse.urlsplit(url)
    if (parts.scheme != 'https' or not parts.hostname or parts.username is not None
            or parts.fragment or '\\' in url):
        raise ValueError("Expected HTTPS")
    return parts.scheme + '://' + parts.netloc


def download(url, allowed, target, stop, progress=None):
    if origin(url) != allowed:
        raise ValueError("Unexpected media host")
    with urllib.request.build_opener(NoRedirect).open(url, timeout=60) as response:
        expected = int(response.headers.get('Content-Length', '0'))
        if response.status != 200 or not 0 < expected <= 100 * 1024**3:
            raise ValueError("Unexpected media size")
        with target.open('xb') as movie:
            while chunk := response.read(1024**2):
                if stop.is_set() or movie.tell() + len(chunk) > expected:
                    raise ValueError("Stopped")
                movie.write(chunk)
                if progress:
                    progress('download', movie.tell() * 100 // expected)
            if movie.tell() != expected:
                raise ValueError("Incomplete download")


def movie_seconds(movie):
    # AVFoundation metadata as reported by macOS. Unknown duration leaves
    # the picture stage indeterminate. Never infer it from the last line.
    try:
        probe = subprocess.run(['/usr/bin/mdls', '-raw', '-name', 'kMDItemDurationSeconds', movie],
                               capture_output=True, timeout=8, check=True)
        duration = float(probe.stdout)
        return duration if 0 < duration < 86400 else None
    except (OSError, subprocess.SubprocessError, ValueError):
        return None


def picture_progress(log, duration, progress):
    marks = re.findall(rb'(?m)^Picture (\d+) s$', log or b'')
    if marks:
        progress('picture', min(99, int(int(marks[-1]) * 100 / duration)) if duration else None)


def run_scan(args, folder, stop, progress=None):
    report = folder / 'scan.ffcast'
    command = ['bash', args.scanner, folder / 'job.json', folder / 'cut.mp4', report]
    if args.model:
        command.append(args.model)
    duration = movie_seconds(folder / 'cut.mp4') if progress else None
    with subprocess.Popen(command, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                          start_new_session=True) as child:
        try:
            while True:
                if stop.is_set():
                    raise ValueError("Stopped")
                try:
                    _, log = child.communicate(timeout=2)
                    break
                except subprocess.TimeoutExpired as exc:
                    if progress:
                        picture_progress(exc.stderr, duration, progress)
        finally:
            if child.poll() is None:
                os.killpg(child.pid, signal.SIGKILL)
        if child.returncode or not 29 <= report.stat().st_size <= 32 * 1024**2:
            raise ValueError("Scanner failed")
        code = base64.b64decode(log.strip().splitlines()[-1], validate=True)
        if len(code) != 32:
            raise ValueError("Missing report key")
        return code + report.read_bytes()


def deliver(post, action, scan, body=b'', headers=None):
    deadline = time.monotonic() + 180
    delay = 2
    while True:
        try:
            return post(action, scan, body, headers or {})
        except urllib.error.HTTPError as exc:
            if exc.code < 500 and exc.code not in (408, 429):
                raise
        except (OSError, urllib.error.URLError):
            pass
        if time.monotonic() + delay >= deadline:
            raise TimeoutError('Preview did not reconnect')
        time.sleep(delay)
        delay = min(15, delay * 2)


def handle(args, cipher, post, scan, packet):
    if not re.fullmatch('[a-f0-9]{64}', scan):
        raise ValueError("Unexpected request")
    message = json.loads(cipher.decrypt(packet[:12], packet[12:], ('request:' + scan).encode()))
    stop = threading.Event()
    status = ('download', 0)

    def progress(stage, percent=None):
        nonlocal status
        status = (stage, percent)

    def update():
        stage, percent = status
        headers = {'X-Stage': stage}
        if percent is not None:
            headers['X-Percent'] = str(percent)
        deliver(post, 'downloading' if stage == 'download' else 'analyzing', scan, headers=headers)

    def heartbeat():
        while not stop.wait(5):
            try:
                update()
            except Exception:
                stop.set()

    thread = threading.Thread(target=heartbeat, daemon=True)
    thread.start()
    try:
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder / 'job.json').write_text(json.dumps(message['job']))
            download(message['url'], args.media, folder / 'cut.mp4', stop, progress)
            progress('voice' if args.model else 'picture')
            update()
            result = run_scan(args, folder, stop, progress)
            progress('finishing')
            update()
    finally:
        stop.set()
        thread.join()
    nonce = os.urandom(12)
    deliver(post, 'complete', scan, nonce + cipher.encrypt(nonce, result, ('result:' + scan).encode()))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('workspace', help='FreeFrame HTTPS origin without a path')
    parser.add_argument('media', help='Trusted media HTTPS origin without a path')
    parser.add_argument('scanner', type=Path, help='Path to Character Lab scan.sh')
    parser.add_argument('--model', type=Path, help='Optional local voice model directory')
    args = parser.parse_args()
    if any(origin(u) != u for u in (args.workspace, args.media)) or not args.scanner.is_file():
        parser.error('Check both origins and the path to scan.sh')
    os.umask(0o077)
    secret = os.urandom(32)
    cipher = AESGCM(secret)

    def post(action, scan='', body=b'', headers=None):
        request = urllib.request.Request(args.workspace + '/workspace-preview/api/character-scan',
                                         data=body, headers={
            **(headers or {}), 'X-Channel': hashlib.sha256(secret).hexdigest(),
            'X-Action': action, 'X-Scan': scan, 'Content-Type': 'application/octet-stream'})
        with urllib.request.build_opener(NoRedirect).open(request, timeout=45) as response:
            if response.status == 204:
                return None
            if action != 'claim' or not response.headers.get('X-Scan'):
                raise ValueError("Check preview URL")
            return response.headers['X-Scan'], response.read(2 * 1024**2 + 1)

    print('Private connection code (paste in Character Lab only):', base64.b64encode(secret).decode())
    while True:
        try:
            claim = post('claim')
        except Exception:
            print('Cannot reach the preview. Retrying in 15 seconds.')
            time.sleep(15)
            continue
        if claim:
            try:
                handle(args, cipher, post, *claim)
                print('Analysis delivered.')
            except Exception:
                print('Analysis stopped. Check the media origin, disk space and offline scanner.')
                try:
                    post('failed', claim[0])
                except Exception:
                    pass
        time.sleep(4)


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        pass
