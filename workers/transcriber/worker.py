"""FreeFrame Whisper worker.

A standalone Celery worker with one task, `freeframe.transcribe_audio`. The
FreeFrame API sends it a presigned link to a version's audio; it extracts the
audio with FFmpeg, runs Whisper, and returns the segments. FreeFrame attached a
callback to the job, so the result travels back to the NAS on its own.

It never sees FreeFrame's database or storage credentials: only the Redis URL
(to receive jobs) and short-lived download links.

Backend: MLX (Apple GPU) on Apple Silicon, faster-whisper (CPU) elsewhere.

Run:  celery -A worker worker -Q transcription -c 1 --loglevel=info
Env:  FREEFRAME_REDIS_URL   redis://[:password@]nas-address:6379/0  (required)
      WHISPER_BACKEND       mlx | faster-whisper   (default: mlx on Apple Silicon)
"""
import logging
import os
import platform
import shutil
import subprocess
import tempfile
import time

from celery import Celery

log = logging.getLogger("freeframe.transcriber")

REDIS_URL = os.environ.get("FREEFRAME_REDIS_URL", "").strip()
if not REDIS_URL:
    raise SystemExit("FREEFRAME_REDIS_URL is not set (see ~/.freeframe-transcriber.env)")

APPLE_SILICON = platform.system() == "Darwin" and platform.machine() == "arm64"
BACKEND = os.environ.get("WHISPER_BACKEND") or ("mlx" if APPLE_SILICON else "faster-whisper")

# FreeFrame names a model generically; each backend publishes it under its own name.
MLX_REPOS = {
    "tiny": "mlx-community/whisper-tiny-mlx",
    "base": "mlx-community/whisper-base-mlx",
    "small": "mlx-community/whisper-small-mlx",
    "medium": "mlx-community/whisper-medium-mlx",
    "large-v3": "mlx-community/whisper-large-v3-mlx",
    "large-v3-turbo": "mlx-community/whisper-large-v3-turbo",
}
DEFAULT_MODEL = "large-v3-turbo"
# A long feature at large-v3 on CPU can take hours; anything past this is stuck.
JOB_TIME_LIMIT = int(os.environ.get("TRANSCRIBE_TIME_LIMIT_SECONDS", str(5 * 3600)))

app = Celery("freeframe_transcriber", broker=REDIS_URL)
app.conf.update(
    task_serializer="json",
    accept_content=["json"],
    result_serializer="json",
    task_ignore_result=True,
    # One job at a time holds the GPU; don't reserve the next one meanwhile.
    worker_prefetch_multiplier=1,
    task_acks_late=True,
    task_reject_on_worker_lost=True,
    # A job may run for hours: keep Redis from handing it to a second worker.
    broker_transport_options={"visibility_timeout": JOB_TIME_LIMIT + 3600},
    broker_connection_retry_on_startup=True,
)


def _ca_bundle() -> str | None:
    """A CA certificate file for FFmpeg's TLS.

    Homebrew's FFmpeg links its own OpenSSL, which does not read the macOS
    keychain and, on some installs, finds no CA store at all, so every https
    link fails with "certificate verify failed". Hand it a bundle explicitly.
    """
    candidates = [os.environ.get("SSL_CERT_FILE")]
    try:
        import certifi
        candidates.append(certifi.where())
    except ImportError:
        pass
    candidates += ["/opt/homebrew/etc/ca-certificates/cert.pem", "/etc/ssl/cert.pem"]
    return next((c for c in candidates if c and os.path.isfile(c)), None)


def _extract_audio(url: str, out_path: str) -> None:
    """16 kHz mono WAV, which is what Whisper works on."""
    ffmpeg = shutil.which("ffmpeg") or "/opt/homebrew/bin/ffmpeg"
    tls = []
    ca = _ca_bundle()
    if ca and url.startswith("https://"):
        tls = ["-ca_file", ca]
    proc = subprocess.run(
        [ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
         *tls, "-i", url, "-vn", "-ac", "1", "-ar", "16000", "-f", "wav", out_path],
        capture_output=True, text=True, timeout=JOB_TIME_LIMIT,
    )
    if proc.returncode != 0:
        # Never echo the URL back: it is a working download link.
        msg = (proc.stderr or "").replace(url, "<link>").strip().splitlines()
        raise RuntimeError("FFmpeg could not read the audio: " + (msg[-1] if msg else f"exit {proc.returncode}"))


_faster_models: dict = {}


# Settings that keep Whisper honest:
#  * word timestamps, so a line starts when its first word is spoken rather
#    than where Whisper's 30-second window happened to put it (lines drifted
#    away from their moment after music or long pauses);
#  * no conditioning on the previous text, and a silence threshold for
#    hallucinations: together they stop the "same line over and over" loops
#    that music and silence otherwise set off;
#  * the usual compression-ratio / no-speech guards.
QUALITY = dict(
    word_timestamps=True,
    condition_on_previous_text=False,
    hallucination_silence_threshold=2.0,
    compression_ratio_threshold=2.4,
    no_speech_threshold=0.6,
)


def _timed(start, end, words) -> tuple[float, float]:
    """A line's span from its words when Whisper gave them."""
    if words:
        starts = [w["start"] if isinstance(w, dict) else w.start for w in words]
        ends = [w["end"] if isinstance(w, dict) else w.end for w in words]
        return min(starts), max(ends)
    return start, end


def _transcribe(path: str, model: str, language: str | None, prompt: str | None = None) -> dict:
    if BACKEND == "mlx":
        import mlx_whisper

        repo = MLX_REPOS.get(model, model if "/" in model else MLX_REPOS[DEFAULT_MODEL])
        kwargs = dict(path_or_hf_repo=repo, language=language, initial_prompt=prompt, verbose=None)
        try:
            out = mlx_whisper.transcribe(path, **kwargs, **QUALITY)
        except TypeError:
            # An older mlx-whisper without some of these options.
            log.warning("mlx-whisper lacks some quality options; update it (install.sh)")
            out = mlx_whisper.transcribe(path, **kwargs)
        segments = []
        for s in out.get("segments", []):
            start, end = _timed(s["start"], s["end"], s.get("words"))
            segments.append({"start": start, "end": end, "text": s["text"]})
        return {"language": out.get("language"), "model": repo, "segments": dedupe(segments)}

    from faster_whisper import WhisperModel

    name = model or DEFAULT_MODEL
    if name not in _faster_models:
        _faster_models[name] = WhisperModel(name, device="auto", compute_type="int8")
    segs, info = _faster_models[name].transcribe(
        path, language=language, initial_prompt=prompt, vad_filter=True, **QUALITY,
    )
    segments = []
    for s in segs:
        start, end = _timed(s.start, s.end, s.words)
        segments.append({"start": start, "end": end, "text": s.text})
    return {"language": info.language, "model": f"faster-whisper/{name}", "segments": dedupe(segments)}


def _norm(text: str) -> str:
    return " ".join("".join(c for c in text.lower() if c.isalnum() or c.isspace()).split())


def dedupe(segments: list[dict]) -> list[dict]:
    """Drop Whisper's repeat loops: a line identical to the one before it, a
    line already said twice in the last 30 seconds, and lines that are one
    word over and over ("you you you you")."""
    out: list[dict] = []
    for s in segments:
        n = _norm(s["text"])
        if not n:
            continue
        words = n.split()
        if len(words) >= 4 and len(set(words)) == 1:
            continue
        if out and _norm(out[-1]["text"]) == n:
            continue
        repeats = 0
        for o in reversed(out):
            if s["start"] - o["start"] > 30:
                break
            if _norm(o["text"]) == n:
                repeats += 1
        if repeats >= 2:
            continue
        out.append(s)
    return out


# Long audio is transcribed in windows of about this many seconds, and each
# window's lines are sent back as soon as it is done, so the Transcript tab
# fills in while the job runs instead of all at the end.
CHUNK_SECONDS = int(os.environ.get("TRANSCRIBE_CHUNK_SECONDS", "300"))


def _wav_seconds(path: str) -> float:
    # 16 kHz, mono, 16-bit PCM: 32000 bytes a second after the 44-byte header.
    return max(0.0, (os.path.getsize(path) - 44) / 32000.0)


def _cut(src: str, dst: str, start: float, length: float) -> None:
    ffmpeg = shutil.which("ffmpeg") or "/opt/homebrew/bin/ffmpeg"
    subprocess.run(
        [ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
         "-ss", f"{start:.3f}", "-t", f"{length:.3f}", "-i", src, "-c", "copy", dst],
        check=True, capture_output=True, timeout=600,
    )


def _transcribe_progressively(wav: str, model: str, language: str | None, report) -> dict:
    """Transcribe in windows, calling report(segments, fraction) after each.

    A window starts where the previous one's last kept line ended, not at a
    fixed mark, so a cut never lands in the middle of a sentence Whisper
    already finished. The language found in the first window is kept for the
    rest.
    """
    total = _wav_seconds(wav)
    if total <= CHUNK_SECONDS * 1.5:
        result = _transcribe(wav, model, language)
        report(result["segments"], 1.0)
        return result

    segments: list[dict] = []
    start = 0.0
    used_model = model
    tmp = wav + ".part.wav"
    while start < total - 0.5:
        length = min(CHUNK_SECONDS + 2.0, total - start)
        _cut(wav, tmp, start, length)
        # No priming with the previous window's text: it encouraged repeat
        # loops. The language found in the first window is kept instead.
        part = _transcribe(tmp, model, language)
        language = language or part.get("language")
        used_model = part["model"]
        last_window = start + length >= total - 0.5
        keep = []
        for s in part["segments"]:
            s0, s1 = s["start"] + start, s["end"] + start
            # Lines starting in the 2 s overlap belong to the next window.
            if not last_window and s["start"] >= CHUNK_SECONDS:
                break
            keep.append({"start": s0, "end": min(s1, total), "text": s["text"]})
        segments.extend(keep)
        report(keep, min(1.0, (start + length) / total) if not last_window else 1.0)
        if last_window:
            break
        # Resume at the end of the last line kept, but always move forward.
        next_start = keep[-1]["end"] if keep else start + CHUNK_SECONDS
        start = max(next_start, start + 30.0)
    try:
        os.unlink(tmp)
    except OSError:
        pass
    return {"language": language, "model": used_model, "segments": dedupe(segments)}


@app.task(name="freeframe.transcribe_audio", time_limit=JOB_TIME_LIMIT + 600, soft_time_limit=JOB_TIME_LIMIT)
def transcribe_audio(
    audio_url: str, model: str = DEFAULT_MODEL, language: str | None = None,
    progress: dict | None = None, **_newer_fields,
) -> dict:
    """Always returns a dict, never raises: FreeFrame's callback only runs on a
    return, so a failure has to come back as {"error": ...} to be seen.

    `progress` ({"version_id", "queue"}) asks for each window's lines to be
    sent back as they are done, as `append_transcript_segments` on `queue`.
    Unknown keyword arguments from a newer FreeFrame are ignored.
    """
    started = time.monotonic()

    def report(segments: list[dict], fraction: float) -> None:
        if not progress or not progress.get("version_id"):
            return
        try:
            app.send_task(
                "append_transcript_segments",
                args=[progress["version_id"], segments, round(fraction, 3)],
                queue=progress.get("queue") or "transcoding",
            )
        except Exception:  # noqa: BLE001 - progress is a nicety; the result still comes
            log.warning("Could not send partial transcript", exc_info=True)

    try:
        with tempfile.TemporaryDirectory(prefix="ff-whisper-") as tmp:
            wav = os.path.join(tmp, "audio.wav")
            _extract_audio(audio_url, wav)
            result = _transcribe_progressively(wav, model or DEFAULT_MODEL, language or None, report)
        log.info("Transcribed %d segments in %.0fs with %s",
                 len(result["segments"]), time.monotonic() - started, result["model"])
        return result
    except Exception as exc:  # noqa: BLE001 - reported to FreeFrame instead
        log.exception("Transcription failed")
        return {"error": f"{type(exc).__name__}: {exc}"[:2000]}
