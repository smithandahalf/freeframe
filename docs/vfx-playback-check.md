# Checking VFX shot endings in Review

Start muted, turn sound on halfway through a shot, then replay. Check that the end is audible and the picture stays in range. A stream reset can retry the trim once. If that fails, the player uses the playback clock to stop.

To check older combined streams, generate a temporary ladder with `python3 e2e/players/fixtures/ladder/make.py "$OUT" --audio --b-frames` from the repository root. Set `SHOT_B_FRAME_LADDER` to that absolute output directory when running the Chromium Quick Look ending tests at 24 and 23.976 fps. On first play and replay, check frames 72–95 and 120–143 inclusive. Opening partway through the film must give the same frames as playing from zero.

With Clip info enabled, watch the source name, timecodes and selected row through the end of playback. They should stay on the last picture until you step forward. Press Right once and verify that the next clip appears immediately.

In Cut List, Opticals and Related, turn sound on before double-clicking a row. Compare the ending with continuous playback from the same first frame. Try a seven-frame shot, a 71-frame shot and a replay. The picture should stop at the last frame of each shot. A manual pause or a jump to another row should cancel the previous stop.

For Review on Mac, compare a short VFX shot with sound on in the inline player and Quick Look. Listen for the same ending on first play and replay. The inline player leaves combined audio and video streams intact in WebKit while holding the final picture. The final timecode alone cannot verify audio. Test with looping off first, then on.

For picture checks, use numbered test frames. Check the first visible frame on each play, every picture near the cut, and the final still after the player settles. Include 59.94 fps with stream trimming unavailable. A decoded frame can lead the playhead clock. After a simulated stream reset during a shot, verify that the same frame remains visible and playback stays paused.

For the short AAC shots, open VFX from Review, Music, ADR and Continuity. Watch the entire transition to pause for a black flash over the held picture. The synthetic check samples the cover as well as the video and still. A reported refresh gap helps diagnose a missed picture or late stop. It does not excuse a failed check.
