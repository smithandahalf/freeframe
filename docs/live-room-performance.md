# Live Room: performance, versions and hardware encoding (fork)

This page records where the Live Room's performance starts from, how to measure it on the NAS, which MediaMTX is running, and the plan for the NAS's Quick Sync. Nothing here changes a running service.

## Measuring on the NAS

`deploy/live-check.sh` only reads from the running services. It doesn't restart, pull or change anything. Run it from the FreeFrame folder on the NAS:

```bash
sudo bash deploy/live-check.sh version        # which MediaMTX and ffmpeg are running
sudo bash deploy/live-check.sh baseline 30    # sample a real session for 30 minutes
sudo bash deploy/live-check.sh hwenc          # can the iGPU encode? (a throwaway container)
```

Each writes its results next to it (`live-check-*.txt` or `.csv`).

- **baseline** writes one CSV row every 10 s. Each row holds:
  - MediaMTX's CPU, memory and network totals;
  - the API's CPU and the NAS's load;
  - MediaMTX's WebRTC session count, with the bytes sent and received across all sessions;
  - how many encoders (ffmpeg) are running.

  Run it once during a normal session **before** a Live Room change is deployed, and again after, with the same people and the same kind of material.
- **hwenc** starts a throwaway copy of the *running* MediaMTX image, with `/dev/dri` passed in and Intel's VA-API drivers added inside that copy only. It then encodes 20 s of a 1080p test picture at 720p, 480p and 1080p:
  - with the current software encoder (libx264, the same settings as now);
  - with the iGPU (h264_vaapi);
  - with all three iGPU encodes at once.

  It reports CPU time, wall time and a picture-quality score (SSIM). The live container isn't touched.

## Starting point (from the code, before the reliability work)

These figures are worked out from the code. The script above measures the real ones.

- **Polling**
  - Every person in a room polls every 4 s: 15 requests a minute each.
  - Each poll made one request to MediaMTX's control API, plus one database lookup per member camera on air.
  - After PR A, one MediaMTX request serves every poll in an API process for 1.5 s, and names come from one query.
- **An API hiccup:** the poll answered with an empty list, and every picture and camera in the room was torn down. After PR A, the last good list (up to 30 s old) stands in, and the poll says it couldn't check.
- **Webcams:** 1280×720 at 30 fps, with no bitrate cap. MediaMTX sends each camera to every other person, so the NAS uploads each camera once per viewer.
- **Camera off:** the camera's track is disabled, not removed, so the browser keeps sending a black picture. (PR B fixes this.)
- **Stats:** each shown stream reads its connection stats once a second. The jitter buffer is averaged over the whole session; loss and bitrate are per interval.

## MediaMTX version

`docker-compose.live.yml` names `bluenviron/mediamtx:latest-ffmpeg`. `nas-update.sh` builds and runs `up -d` without pulling, so the image on the NAS stays whatever was first pulled. It changes only if that image is removed, or if someone pulls by hand.

To make that explicit, run `deploy/live-check.sh version`. It prints the exact version and digest. The compose file will then name that version (for example `bluenviron/mediamtx:1.x.y-ffmpeg@sha256:…`), so no update or new machine can quietly upgrade it. Upgrading becomes a deliberate change, tested first.

## Hardware encoding on the DS920+ (Celeron J4125, UHD Graphics 600)

- **VA-API, not QSV:**
  - The J4125 (Gemini Lake) encodes H.264 in hardware.
  - FFmpeg's QSV path now uses Intel's oneVPL, which supports only newer chips (Tiger Lake on). On this chip, Quick Sync is reached through VA-API: `h264_vaapi`, with Intel's `iHD` driver (or the older `i965`).
  - The test above tries both drivers.
- **Container:**
  - The MediaMTX image needs the iGPU passed in (`devices: [/dev/dri:/dev/dri]`) and Intel's VA driver installed (Alpine: `intel-media-driver`). That means a small image built on the pinned MediaMTX image.
  - `/dev/dri/renderD128` can be shared: Synology Photos, Video Station or Plex/Jellyfin using it at the same time is normal.
- **The planned encoder change** comes after the test and after your go-ahead:
  - The lighter copies would be made by a small script that MediaMTX starts on demand, as now.
  - With hardware encoding off (the default), the script runs exactly today's ffmpeg command.
  - With it on, the script decodes, scales and encodes on the iGPU with the same bitrates and keyframes.
  - If the iGPU encoder can't start, the script falls back to the software command by itself.
  - The OBS feed is never re-encoded. Stereo sound is copied as now (Data saver) or encoded as now (Cellular). Encoding stays on demand.
- **Rollback** (once that change exists): set `LIVE_HWENC=` (empty) in `.env.prod` and run Update now. The lighter copies go back to the software encoder on their next start. To undo it completely, revert the compose and `live/` changes and update.

## Testing plan

- **Automated (CI):**
  - unit tests for the room's retry, back-off and stream-list logic, and for the server's path cache;
  - the player tests in Safari's engine and Chrome.
- **Simulated (in a browser's developer tools):**
  - offline and online;
  - network throttling;
  - blocking `/live/streams` responses to imitate an API failure.
- **Real (on the NAS, with people in the room)**, each measured with `baseline`:
  - the sessions listed in the Live Room review;
  - OBS stopping and starting;
  - Wi-Fi drops;
  - sleep and wake.

These are reported separately: what CI tested, what was simulated, and what was measured for real.
