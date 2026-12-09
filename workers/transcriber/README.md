# Whisper worker (fork)

Transcribes FreeFrame videos and audio with Whisper. It runs **natively on the
Mac Studio**, outside Docker, so Apple's MLX can use the GPU.

It only ever receives a short-lived download link and returns text. It has no
access to FreeFrame's database or storage keys.

## Install (on the Mac)

```
cd ~/path/to/freeframe/workers/transcriber
./install.sh
```

It installs FFmpeg and Python 3.12 with Homebrew if needed, asks once for the
Redis URL (the same one the Mac's FreeFrame worker uses), and sets the worker
to start at login. Run it again to update. `./install.sh --uninstall` removes it.

Log: `tail -f ~/Library/Logs/freeframe-transcriber.log`

## Turn it on (on the NAS)

In `.env.prod`:

```
TRANSCRIPTION_ENABLED=true
```

then `./nas-update.sh`. New versions are transcribed within a couple of minutes
of finishing processing. Older ones have a **Transcribe** button in the
Transcript panel.

## Settings

| Where | Setting | Default |
| --- | --- | --- |
| NAS `.env.prod` | `WHISPER_MODEL` | `large-v3-turbo` (also `tiny` … `large-v3`) |
| NAS `.env.prod` | `WHISPER_LANGUAGE` | `en` (`auto` = detect; the Transcript tab can pick per run) |
| NAS `.env.prod` | `TRANSCRIPTION_AUTO` | `true` |
| NAS `.env.prod` | `TRANSCRIPTION_TIMEOUT_MINUTES` | `360` |
| Mac `~/.freeframe-transcriber.env` | `WHISPER_BACKEND` | `mlx` on Apple Silicon |
