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
