# Checking VFX shot endings in Review

For Review on Mac, compare a short VFX shot with sound on in the inline player and Quick Look. Listen for the same ending on first play and replay. The inline player leaves combined audio and video streams intact in WebKit while holding the final picture. The final timecode alone cannot verify audio. Test with looping off first, then on.

For picture checks, use numbered test frames. Check the first visible frame on each play, every picture near the cut, and the final still after the player settles. Include 59.94 fps with stream trimming unavailable. A decoded frame can lead the playhead clock. After a simulated stream reset during a shot, verify that the same frame remains visible and playback stays paused.
