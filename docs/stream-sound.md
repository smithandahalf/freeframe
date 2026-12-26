# Sound against picture in review streams

This is about files uploaded after this change. Nothing already stored is touched.

## What was wrong

**Sound 21 ms late.** AAC is encoded in blocks of 1024 samples, and the encoder puts one block of its own ahead of the programme. Our streams are fragmented MP4 whose picture starts at 0 with no edit list, so players took that block for programme and played everything after it a block late: 21.3 ms at 48 kHz, 23.2 ms at 44.1 kHz, at every frame rate. The download copy is made from the stream and had the same.

**Sound drifting after quality switches.** The same block put each segment's first sound 21 to 42 ms after its first picture. Switching quality clears the buffer at a picture boundary, which removed one block of sound the next segment didn't bring back. Chrome doesn't fill a gap that small, so the sound ran 21 ms further ahead with every switch: four frames at 24 fps after about eight.

**Sound 23 ms early in Safari's own player.** With nothing said about the encoder's samples, Apple's player assumes there are 2112 of them and skips that many, 1088 too many. So Quick Look in Safari and the Mac app, and the download copy in WebKit, played the sound about 23 ms early and lost the start of it, while the viewer, which uses hls.js, played it 21 ms late.

**Sound that starts late played early.** The muxer starts every track at 0, so where a file's sound begins after its picture, the wait was lost.

## What changed

- **The header says where the programme starts.** An edit list on the sound alone skips the encoder's 1024 samples. No sound is cut, the picture's track is unchanged, and the segments are byte for byte what they were.
- **A late start is written as silence.** Files whose sound starts with the picture, or before it, are encoded exactly as before.
- **The download copy gets the same edit list.**
- **A stream copied without encoding** (`TRANSCODER_SOURCE_COPY`) uses what the upload says about its own encoder. If sound and picture start apart, it's encoded instead.

With the edit list, a segment's sound starts 0 to 21 ms after its picture, always less than a block, so a switch leaves no gap.

## Why not cut the first 1024 samples

Upstream's #731 does. It gives the same timing, but the first 21 ms of the programme is gone, and here a mark in the first 5 ms of a file was lost. Dropping only the encoder's own block damages the same 21 ms, because each block is decoded against the one before it.

## What stays as it was

- A picture that starts after the sound: ffmpeg holds its first frame from 0 until its time. If it starts between two frames, it lands on the nearest one.
- Frame numbers, timecode, comments and exports.
- Streams and downloads already stored. Their header is a small file of its own, so they could be corrected later without encoding anything again. That isn't part of this change.
