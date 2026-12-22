import { isWebKitOnly } from '@/lib/hls-bandwidth'
import { rateOf, type Rate } from '@/lib/frame-rate'

/**
 * Pausing on the picture you see (fork, #391).
 *
 * Safari (and so the Mac app) hands the display its next picture a little
 * before that picture's time comes, by up to one refresh of the screen, and
 * doesn't say so. Paused in the last moments of a frame, the time then stops
 * in that frame while the next one may be what's showing: on a Mac Studio at
 * 24 fps every mismatch, in either engine, was a pause in the last 30 % of a
 * frame, and none was earlier in one. Nothing the page can read tells the two
 * apart, and seeking to one of them moves the picture when it's the wrong one.
 *
 * So a pause asked for in those moments waits for the next frame, and stops in
 * the part of it where time and picture are the same frame: well inside it,
 * not at its first moment, because the time Safari stops at can be a little
 * before the time it said (stopping 1 ms into the next frame, every pause that
 * waited fell back into the frame before, with the next one on screen). No
 * seek, nothing moved. Earlier in a frame it's immediate, and so it
 * is wherever a frame is about as short as the screen's own refresh (50 or 60
 * fps on a 60 Hz screen), where there's no such moment to wait for.
 *
 * Other browsers report the picture as it's presented (lib/displayed-frame)
 * and pause at once.
 */
export type PauseMode = 'immediate' | 'delayed' | 'reported' | 'forward'

const MODE_KEY = 'ff-pause-mode'

/** Which way pauses are made to agree. Preview builds can try the others. */
export function pauseMode(): PauseMode {
  if (process.env.NEXT_PUBLIC_PLAYBACK_DIAGNOSTICS === '1') {
    try {
      const m = window.localStorage.getItem(MODE_KEY)
      if (m === 'immediate' || m === 'delayed' || m === 'reported' || m === 'forward') return m
    } catch {
      // Storage blocked: the usual one.
    }
  }
  return isWebKitOnly() ? 'delayed' : 'reported'
}

type Given = number | Rate | null | undefined
const rates = new WeakMap<HTMLVideoElement, () => Given>()

/** The rate of the picture `video` plays, for pausing it (or how to read it, when it can come later). Null: not known, paused at once. */
export function setPictureRate(video: HTMLVideoElement | null, fps: Given | (() => Given)): void {
  if (video) rates.set(video, typeof fps === 'function' ? fps : () => fps)
}

/** The screen's refresh, in seconds: 60 Hz until measured. */
let refresh = 1 / 60
let measuring = false

export function screenRefresh(): number {
  return refresh
}

/** Times a few refreshes of the screen the page is on. A hidden page has none, and is left. */
export function measureRefresh(): void {
  if (measuring || typeof requestAnimationFrame !== 'function') return
  measuring = true
  const gaps: number[] = []
  let last = 0
  const tick = (now: number) => {
    if (last) gaps.push(now - last)
    last = now
    if (gaps.length < 24) {
      requestAnimationFrame(tick)
      return
    }
    measuring = false
    const mid = gaps.sort((a, b) => a - b)[12] / 1000
    if (mid > 1 / 260 && mid < 1 / 45) refresh = mid
  }
  requestAnimationFrame(tick)
}

/** The pause itself takes a moment to reach the player. */
const MARGIN = 0.003

/**
 * Seconds to wait before pausing at `time`: 0 for now. Exported for its tests.
 */
export function waitForFrame(time: number, r: Rate, speed: number, screen: number): number {
  const frame = r.den / r.num
  const lead = (screen + MARGIN) * speed
  if (frame <= lead * 1.5) return 0
  const into = (((time + 1e-6) * r.num) / r.den) % 1
  const left = (1 - into) * frame
  // The middle of the part before those moments come round again.
  return left < lead ? (left + (frame - lead) / 2) / speed : 0
}

interface Pending {
  timer: ReturnType<typeof setTimeout>
  then: (() => void)[]
}
const pending = new WeakMap<HTMLVideoElement, Pending>()

/** A pause asked for and about to happen: to the person it's paused already. */
export function isPausing(video: HTMLVideoElement): boolean {
  return pending.has(video)
}

/** Play was asked for again first (or a seek): the pause is off. */
export function cancelPause(video: HTMLVideoElement): void {
  const p = pending.get(video)
  if (!p) return
  clearTimeout(p.timer)
  pending.delete(video)
}

/**
 * Pauses `video` on the picture showing; `then` runs once it's paused, at
 * once if it is already (a frame step goes from that picture).
 */
export function pausePicture(video: HTMLVideoElement, then?: () => void): void {
  const waiting = pending.get(video)
  if (waiting) {
    if (then) waiting.then.push(then)
    return
  }
  const r = rateOf(rates.get(video)?.())
  const wait =
    !video.paused && !video.seeking && !video.ended && r && pauseMode() === 'delayed'
      ? waitForFrame(video.currentTime, r, video.playbackRate || 1, refresh)
      : 0
  if (wait <= 0) {
    video.pause()
    then?.()
    return
  }
  const p: Pending = {
    then: then ? [then] : [],
    timer: setTimeout(() => {
      pending.delete(video)
      video.pause()
      for (const fn of p.then) fn()
    }, wait * 1000),
  }
  pending.set(video, p)
}

/** Play, taking back a pause that hasn't happened yet. */
export function playPicture(video: HTMLVideoElement): Promise<void> {
  cancelPause(video)
  return video.play()
}
