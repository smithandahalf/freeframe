# Checking VFX shot endings in Review

With Clip info enabled, watch the source name, timecodes and selected row through the end of playback. They should stay on the last picture until you step forward. Press Right once and verify that the next clip appears immediately.

In Cut List, Opticals and Related, turn sound on before double-clicking a row. Compare the ending with continuous playback from the same first frame. Try a seven-frame shot, a 71-frame shot and a replay. The picture should stop at the last frame of each shot. A manual pause or a jump to another row should cancel the previous stop.

For Review on Mac, compare a short VFX shot with sound on in the inline player and Quick Look. Listen for the same ending on first play and replay. The inline player leaves combined audio and video streams intact in WebKit while holding the final picture. The final timecode alone cannot verify audio. Test with looping off first, then on.

For picture checks, use numbered test frames. Check the first visible frame on each play, every picture near the cut, and the final still after the player settles. Include 59.94 fps with stream trimming unavailable. A decoded frame can lead the playhead clock. After a simulated stream reset during a shot, verify that the same frame remains visible and playback stays paused.
