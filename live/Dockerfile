# MediaMTX with Intel's VA-API driver (fork), for docker-compose.live-gpu.yml.
# Built by nas-update.sh from the MediaMTX image already on this machine
# (BASE), so MediaMTX and ffmpeg stay exactly the versions they were.
ARG BASE=freeframe-mediamtx-base:local
FROM ${BASE}
# iHD: the driver the hardware test passed with on the DS920+ (docs/live-room-performance.md).
RUN apk add --no-cache intel-media-driver
