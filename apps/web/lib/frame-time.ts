/**
 * The video's time for a frame from requestVideoFrameCallback (fork).
 *
 * Chrome reports `mediaTime` on the element's own clock (currentTime). Safari,
 * and so the Mac app, playing HLS natively, reports it on the stream's clock,
 * which starts where the stream's timestamps do (1.4 s and up), so a page
 * comparing it with currentTime saw every frame as outside the shot: the
 * quick look stayed black and never stopped. The difference is learned from
 * the first frame and taken off.
 */
export function frameClock(video: HTMLVideoElement): (mediaTime: number) => number {
  // Only the browser's own HLS player (Safari) does it: with hls.js the
  // element plays a blob of the stream, on the element's clock.
  if (!isPlaylistSrc(video)) return (t) => t
  let shift: number | null = null
  return (mediaTime: number) => {
    const d = mediaTime - video.currentTime
    // Learned again whenever it stops fitting (fork): the first frame can be
    // one from before a seek (the quick look jumps to its shot as it opens),
    // which taught it a shift of minutes and kept every later frame "outside
    // the shot", under the black cover. And streams made since the fMP4
    // change start at 0, so there's often nothing to take off at all.
    if (shift === null || Math.abs(d - shift) > 0.25) {
      // More than a few frames apart: two clocks, not a frame in flight.
      shift = Math.abs(d) > 0.25 ? d : 0
    }
    return mediaTime - shift
  }
}

/** Playing a playlist itself, through the browser's own HLS player (by its address, or one made in the page: lib/hls-master). */
export function isPlaylistSrc(video: HTMLVideoElement): boolean {
  return /\.m3u8|^data:application\/vnd\.apple\.mpegurl/i.test(video.currentSrc || video.src || '')
}
