// A change selected before the streams open must wait for both pictures.
// React owns cancellation on a new selection, navigation or cut change.
export function whenPicturesReady(videos: HTMLVideoElement[], apply: () => void) {
  const events = ['loadeddata', 'canplay', 'seeked'] as const
  const cancel = () => {
    for (const video of videos) for (const event of events) video.removeEventListener(event, check)
  }
  function check() {
    if (videos.some(video => video.readyState < 2 || video.error)) return
    cancel()
    apply()
  }
  for (const video of videos) for (const event of events) video.addEventListener(event, check)
  check()
  return cancel
}
