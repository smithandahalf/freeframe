# Live Room: performance, versions and hardware encoding (fork)

This page records where the Live Room's performance starts from, how to measure it on the NAS, which MediaMTX is running, and the plan for the NAS's Quick Sync. Nothing here changes a running service.

## Measuring on the NAS

`deploy/live-check.sh` only reads from the running services. It doesn't restart, pull or change anything. Run it from the FreeFrame folder on the NAS:

```bash
sudo bash deploy/live-check.sh version            # which MediaMTX and ffmpeg are running
sudo bash deploy/live-check.sh baseline 30        # sample a real session for 30 minutes
sudo bash deploy/live-check.sh hwenc [clip.mp4]   # can the iGPU encode? (outside sessions only)
```

Each writes its results next to it (`live-check-*`).

**Which containers.** The script finds MediaMTX and the API by their Docker Compose labels: the project named after the folder it's run from (or `LIVE_CHECK_PROJECT=…`) and the `mediamtx` and `api` services. If either is missing, or more than one matches, it stops and lists what it found rather than guessing. MediaMTX's container must also be running a MediaMTX image.

**baseline** samples every 10 s and, at the end (or on Ctrl-C), writes a summary (`.txt`), every interval (`.csv`) and the raw samples (`.jsonl`):

- **Traffic** comes from MediaMTX's own per-session byte counters, differenced between samples over the actual time between them. Docker's NetIO can't be used: MediaMTX shares the host's network, so Docker doesn't see its traffic.
  - Each session is tracked by a short hash of its id. Sessions joining, leaving and restarting their counters are handled and counted. A session's bytes after its last sample can't be seen, and the summary says how many sessions left.
  - **Routes** come from the ICE candidate pair MediaMTX selected for each session, not from its `remoteAddr`. That address is where the signalling came from, which here is Cloudflare's tunnel, Traefik and the live-http forwarder: a Docker address for everyone. Each session is one of:
    - **home network**: a direct route to a private address;
    - **internet, direct**: a direct route to a public address;
    - **internet, through TURN**: either end is a relay;
    - **unknown**: MediaMTX reported no selected pair, or the address can't be placed (an mDNS name, carrier-grade NAT, a reserved range). Unknown is never counted as home network.
  - The summary gives **all Live Room outbound** and, separately, **estimated internet outbound** (direct plus TURN), with an upper bound that also counts the unknown sessions.
  - Byte counters a session doesn't report are **unavailable**, left out and counted, never zero.
  - Addresses, tokens and project ids are never written down.
  - A sample that couldn't be taken is recorded as missing, never as zero. The next interval spans the gap and says so.
- **Context**: the NAS's own network interface (all of the NAS's traffic, not just the Live Room), MediaMTX's and the API's CPU, the NAS's load, and how many encoders are running.
- The summary gives the mean, median, 95th percentile and maximum of each, and how many measurements were missing.

Run it once during a normal session **before** a Live Room change is deployed, and again after, with the same people and the same kind of material.

**hwenc** encodes for several minutes on the NAS's CPU and iGPU. **Run it when nobody is in the Live Room**: its container is throwaway, but it shares the NAS's processor, graphics and memory, so a live session would slow it and be slowed by it. It asks for a "yes" first.

It starts a throwaway copy of the *running* MediaMTX image with `/dev/dri` passed in, adds Intel's VA-API drivers inside that copy only, and runs `deploy/live-check-hwenc.sh`:

- **Inputs:** a synthetic 1080p23.976 H.264 picture with moving grain, about like OBS's feed (a clean test pattern flatters encoders). With a clip (`hwenc clip.mp4`, ideally real 1080p23.976 H.264 from OBS or the cut), that too.
- **Pipelines,** each at 1080p, 720p and 480p with today's bitrates and keyframes:
  - the software encoder, as now (libx264), and Data saver and Cellular at once;
  - **iGPU encode only**: decoded and scaled in software, then uploaded and encoded on the iGPU;
  - **iGPU throughout**: decoded, scaled and encoded on the iGPU (needs H.264 input). The production change may use this, so it's tested separately.
  - each iGPU pipeline with all three sizes at once.
- **Every encode is checked:** ffmpeg's exit status, then the output is decoded and its frames counted against the input's. A failed or short encode is reported as **FAILED** with ffmpeg's last lines, never as a timing, and is left out of the quality scores. "Faster than real time" is claimed for encodes run at once only when every one of them succeeded. The run ends with a count and fails if anything failed.
- **Speed** is measured against the length of what was actually encoded, taken from the decoded frames' own timestamps (first frame's start to last frame's end), not ffmpeg's progress clock, which differs between builds. A clip shorter than the 20 s asked for is timed against its own length, and if the length can't be measured no real-time claim is made.
- **Encodes run at once** are timed from their start until the last one finishes encoding. Checking their outputs happens afterwards and isn't part of that time.
- Reported: encoding time, CPU time, speed against real time, and picture quality (SSIM against the input).
- Not measured: the encoders' latency. The test measures how much work they can do; the live encoders run at the feed's own pace.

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

## The home upload estimate

Every live room on the server plans its upgrades against one figure for the
home upload, kept under 85% of it, learned from the rooms themselves and
never from a speed test (`apps/api/services/live_upload.py`):

- **Start:** `LIVE_UPLOAD_KBPS` (20,000). **Most:** `LIVE_UPLOAD_MAX_KBPS` (35,000).
- **One upload, every room:** traffic, the upgrade turn and the evidence
  come from all active rooms together; the figure and a host's fixed figure
  apply to all of them.
- **Confirmed vs provisional:** when an upgrade is refused for room after a
  clean minute, a probe allows enough more for that upgrade (a quality step
  is a jump: HD is about 6.4 Mbps more), at least 10% and at most 30% over
  the confirmed figure. The higher figure is confirmed only once at least
  1 Mbps (or 5%) more traffic has actually been carried cleanly for a minute
  of fresh observations, and what's confirmed is what was carried (divided
  by 0.85), not what was allowed. If the extra never comes within three
  minutes of observation, the probe lapses: nothing learned.
- **Counted in observations, not time:** reports more than 10 s apart, an
  empty room or stale reports end a probe and restart the calm count. A
  stretch of trouble restarts a probe's count; one good sample confirms
  nothing.
- **A probe fails** on congestion judged against the confirmed figure (so a
  one-to-one director session at 14 Mbps fails a probe that would otherwise
  hide it), or on anyone outside in trouble while the extra is in flight:
  straight back, and the next try waits twice as long (2 → 30 minutes).
- **Down at once on shared congestion:** at least two people outside the
  home (people, not windows: one person's two windows are one piece of
  evidence), and at least half of them, in trouble together; or the only
  person outside in trouble while the rooms send 70% of the figure or more.
  Below the start if need be (never under 4,000), then holds, and climbs
  back 1,000 per 30 s of observed calm.
- **Not the upload:** one person in trouble among several; people at home
  in trouble too (the source: OBS, the encoder, the NAS).
- **Shedding, one step at a time:** over 85%, the server asks one thing to
  step down and gives the measurements 10 s to show it before asking the
  next: the webcam costing the upload most first, then the heaviest program
  feed outside the home, never the same window again within a minute.
  Severe congestion (most people outside in trouble, or over the figure
  while congested) still steps everything down at once. Sound never sheds.
  Coming back, the program first: a webcam upgrade waits while anyone
  outside wants their program back up.
- **By hand:** a host can fix the figure in Room Health (Home upload, all
  live rooms), or go back to Auto.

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
