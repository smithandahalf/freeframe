# Frame rates

FreeFrame keeps every frame rate as an exact fraction: 24 is 24/1 and 23.976
is 24000/1001. The two are never treated as the same rate. A frame's time is
always worked out from its frame number, so stepping and seeking don't drift,
even two hours into a reel.

## Supported rates

23.976, 24, 25, 29.97 (drop-frame and non-drop-frame), 30, 47.952, 48, 50,
59.94 (drop-frame and non-drop-frame), 60, 100, 119.88 and 120. Other
constant rates work too, kept to the thousandth of a frame per second.

## Three rates, kept apart

- **Media rate:** the file's own rate, read from its video stream and stored
  per version. Nothing assumes a project-wide rate. Each version steps,
  scrubs and remembers its playhead at its own rate.
- **Timecode base:** the whole number that timecode counts in. That is 24
  for both 23.976 and 24, and 30 for both 29.97 and 30. Drop-frame (`;`)
  exists only at 29.97 and 59.94. It skips frame numbers 00–01 (00–03 at
  59.94) at the start of every minute except every tenth minute. From 100 fps
  up, frame numbers have three digits (HH:MM:SS:FFF).
- **AAF rate:** the server currently keeps an AAF's rate as its timecode base.
  For example, a 23.976 sequence is stored as "24". Where a version's media
  rate has the same base, the web app uses the media rate, so a 23.976 cut's
  frames line up exactly with the picture and a true 24 cut's do too.

## Placing an AAF in a picture

The rules are in `apps/web/lib/record-clock.ts`. Review's panels and the
standalone tools use the same rules:

- **Same timecode base** (a "24" AAF with a 23.976 or 24 picture): each AAF
  frame is one picture frame, at the picture's exact rate.
- **Different bases** (a 25 fps copy of a 24 fps cut): the copy either keeps
  the running time (10 s into the cut is 10 s into the copy) or was
  speed-conformed frame for frame (the copy plays 4% fast).
  - FreeFrame uses the copy's length as evidence only when it rules one
    mapping out. That happens when the copy is clearly too short to hold
    what comes before the cut (a leader, the picture sync) plus the cut up
    to its last picture cut, under that mapping.
  - A copy longer than both proves nothing, because a tail, credits or a
    slate can make up the 4%. In that case FreeFrame assumes running time
    and the tools say so on screen.
  - Review and the standalone tools read the same length from the version's
    file details.
- **Timecode origins:** the picture's own start timecode places the cut's
  start within it, so leaders, slates and source offsets are kept.
  - This applies only when the picture's start is within ten minutes of the
    cut's start.
  - When the start is further away (for example a review copy reset to
    00:00:00:00), or the picture has no start timecode, the picture is
    taken to begin with the cut. The tools say so when they set a
    timecode aside.
- **Picture sync and each tool's nudge** apply on top of these, unchanged.

Until the server stores an AAF's exact edit rate (a later change that needs
a database migration), an AAF placed by running time in a picture with a
different base is counted at its whole-number rate. For example, a 23.976
sequence would be counted at 24, about 0.1% off. Same-base pictures, the
usual case, are exact.

## Missing information

- **No rate in a file's details** (files uploaded before rates were recorded):
  FreeFrame uses 24 until the version's timecode information arrives.
- **No start timecode in the file:** times count from 00:00:00:00, and an
  AAF's frames are measured from the sequence's own start.

## Variable frame rate

Phone and screen recordings often have no single frame length. FreeFrame uses
their nominal rate, so frame numbers and timecode on them are close but not
frame-exact. Transcoding a variable-frame-rate source to a constant rate
before upload makes it frame-exact.
