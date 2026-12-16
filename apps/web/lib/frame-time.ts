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
  if (!/\.m3u8/i.test(video.currentSrc || video.src || '')) return (t) => t
  let shift: number | null = null
  return (mediaTime: number) => {
    if (shift === null) {
      const d = mediaTime - video.currentTime
      // More than a few frames apart: two clocks, not a frame in flight.
      shift = Math.abs(d) > 0.25 ? d : 0
    }
    return mediaTime - shift
  }
}
