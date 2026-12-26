/**
 * Temporary playback diagnostics (fork, #389 preview on the Mac Studio).
 *
 * Built in only when NEXT_PUBLIC_PLAYBACK_DIAGNOSTICS=1 (the preview build);
 * everywhere else every function here returns at once and nothing is kept.
 *
 * For each seek: the frame asked for, the frame actually presented (the
 * frame's media time from requestVideoFrameCallback), the player's time, the
 * engine and the picture's size and chosen quality, and whether the picture
 * differs from what was asked. For each double-clicked shot: its first and
 * last frames, every frame presented while it played, and where it rested.
 * For each pause: the player's time and the frame on screen.
 *
 * Frames are counted at the rate the player was told (the version's own); a
 * player that wasn't told says so. Safari's own player reports media time on
 * the stream's clock: for streams that start at 0 (ours since the fMP4
 * change) that is the same; otherwise every line shows the same constant
 * difference, and the raw times are there too.
 */

import { canFollowFrames, cancelFrame, frameReports, requestFrame, type FrameCb } from '@/lib/video-frames'

export const PLAYBACK_DIAGNOSTICS = process.env.NEXT_PUBLIC_PLAYBACK_DIAGNOSTICS === '1'

const MAX = 600
const lines: string[] = []
const listeners = new Set<() => void>()
const t0 = typeof performance !== 'undefined' ? performance.now() : 0

function stamp() {
  return ((performance.now() - t0) / 1000).toFixed(3).padStart(8)
}

export function pdiag(line: string) {
  if (!PLAYBACK_DIAGNOSTICS) return
  lines.push(`${stamp()}  ${line}`)
  if (lines.length > MAX) lines.splice(0, lines.length - MAX)
  for (const fn of listeners) fn()
}

export function subscribePlaybackDiagnostics(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function playbackDiagnosticsCount() {
  return lines.length
}

export function clearPlaybackDiagnostics() {
  lines.length = 0
  for (const fn of listeners) fn()
}

export function playbackDiagnosticsText(): string {
  let engine = 'current'
  try {
    engine = window.localStorage.getItem('ff-playback-engine') ?? 'current'
  } catch {}
  return [
    `Playback diagnostics, preview ${process.env.NEXT_PUBLIC_PREVIEW_LABEL ?? '(unlabelled)'}`,
    `Engine setting: ${engine}`,
    `Browser: ${navigator.userAgent}`,
    `Page: ${window.location.pathname}`,
    `Copied: ${new Date().toISOString()}`,
    '',
    ...lines,
  ].join('\n')
}

/** The Universal Playhead: a place opened on, saved or left at. Said loudly
 *  when a film well under way is about to be remembered at its head. */
export function diagPlace(what: string, video: HTMLVideoElement, seconds: number, was: number | null) {
  if (!PLAYBACK_DIAGNOSTICS) return
  const lost = seconds < 0.5 && was !== null && was > 5
  pdiag(`${lost ? 'PLACE 0! ' : 'place   '} ${what} at ${f4(seconds)}${was === null ? '' : ` (was ${f4(was)})`}  time ${f4(video.currentTime)} ready ${video.readyState}${video.seeking ? ' seeking' : ''} ${video.paused ? 'paused' : 'playing'}  ${window.location.pathname.split('/').pop()}`)
}

// ── Per player ──────────────────────────────────────────────────────────────

interface Watch {
  fps: number | null
  last: number | null // media time of the last frame presented
  trace: { label: string; frames: number[] } | null
}
const watches = new WeakMap<HTMLVideoElement, Watch>()
let nextId = 1
const ids = new WeakMap<HTMLVideoElement, number>()
const idOf = (v: HTMLVideoElement) => {
  let id = ids.get(v)
  if (!id) ids.set(v, (id = nextId++))
  return id
}

/** The rate a player counts frames at (the version's own). */
export function setDiagnosticsFps(video: HTMLVideoElement | null | undefined, fps: number | null | undefined) {
  if (!PLAYBACK_DIAGNOSTICS || !video) return
  const w = watches.get(video)
  if (w && fps && fps > 0) w.fps = fps
}

const frame = (t: number, fps: number | null) => (fps ? Math.floor(t * fps + 1e-6) : null)
const presented = (mt: number, fps: number | null) => (fps ? Math.floor(mt * fps + 0.25) : null)
const f4 = (t: number) => t.toFixed(4)

/**
 * Follows one player: its seeks, presented frames and pauses. `about` says
 * the engine and the quality chosen. Returns the cleanup.
 */
export function watchPlayback(video: HTMLVideoElement, about: () => { engine: string; quality: string }): () => void {
  if (!PLAYBACK_DIAGNOSTICS) return () => {}
  const w: Watch = watches.get(video) ?? { fps: null, last: null, trace: null }
  watches.set(video, w)
  const id = idOf(video)
  const tag = () => {
    const a = about()
    return `[player ${id} ${a.engine} ${a.quality} ${video.videoWidth}x${video.videoHeight}${w.fps ? ` ${w.fps.toFixed(3)} fps` : ' (rate not told: frames at ?)'}]`
  }
  let asked: number | null = null
  let awaiting = false
  let handle: number | null = null
  let stopped = false
  // A quick look's frames as they were reported, for how its shot ended.
  const heard: { at: number; mt: number }[] = []
  let pausedAt = 0
  const loop: FrameCb = (_n, meta) => {
    if (stopped) return
    w.last = meta.mediaTime
    if (video.dataset.engine === 'native') {
      heard.push({ at: performance.now(), mt: meta.mediaTime })
      if (heard.length > 12) heard.shift()
    }
    if (w.trace) w.trace.frames.push(presented(meta.mediaTime, w.fps) ?? -1)
    if (awaiting && !video.seeking && asked !== null) {
      awaiting = false
      const want = frame(asked, w.fps)
      const got = presented(meta.mediaTime, w.fps)
      const bad = want !== null && got !== null && want !== got
      // Safari's own player reports a paused seek's frame late, one behind, or
      // not at all, while the right one is on screen (checked by pixels): a
      // difference there is its report, not a wrong picture.
      const late = bad && video.paused && video.dataset.engine === 'native'
      pdiag(`${late ? 'late rpt' : bad ? 'MISMATCH' : 'seek    '} asked frame ${want ?? '?'} (t ${f4(asked)})  presented frame ${got ?? '?'} (media ${f4(meta.mediaTime)})  time ${f4(video.currentTime)}  ${video.paused ? 'paused' : 'playing'} ${tag()}`)
    }
    handle = requestFrame(video, loop)
  }
  if (canFollowFrames(video)) handle = requestFrame(video, loop)
  else pdiag(`player ${id}: no requestVideoFrameCallback; presented frames can't be read`)

  const onSeeking = () => {
    asked = video.currentTime
    awaiting = false
  }
  // How long it takes to open: from the stream being set to each step, and to
  // the first seek landing (a remembered place), which is the picture shown.
  const opened = performance.now()
  let opening = true
  const step = (what: string) => pdiag(`open     ${what} at ${(performance.now() - opened).toFixed(0)} ms ${tag()}`)
  const onData = () => {
    if (!opening) return
    step(`first data (time ${f4(video.currentTime)} = frame ${frame(video.currentTime, w.fps) ?? '?'})`)
    // What the page itself fetched to open it (hls.js; Safari's own player loads outside the page and isn't listed).
    const media = (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).filter((e) => e.startTime >= opened - 5 && /\.m3u8|\.m4s|\.ts(\?|$)|init.*\.mp4/i.test(e.name))
    for (const e of media.slice(0, 12)) pdiag(`  net    ${e.name.split('?')[0].split('/').slice(-2).join('/')}  from ${(e.startTime - opened).toFixed(0)} ms, took ${e.duration.toFixed(0)} ms, ${(e.transferSize / 1024).toFixed(0)} KB (0: cached or not told)`)
  }
  const onSeeked = () => {
    awaiting = true
    if (opening) {
      opening = false
      step(`on its place (time ${f4(video.currentTime)} = frame ${frame(video.currentTime, w.fps) ?? '?'})`)
    }
  }
  const onPause = () => {
    pausedAt = performance.now()
    if (video.dataset.engine === 'native') {
      // Long enough for the seek after it to land on a feature.
      setTimeout(() => {
        if (stopped || !video.paused || !heard.length) return
        const h = heard.slice(-8)
        pdiag(`ended    frames reported, ms from the pause (its time): ${h.map((x) => `${Math.round(x.at - pausedAt)} (${x.mt.toFixed(3)})`).join('  ')}  rests at ${f4(video.currentTime)}`)
      }, 700)
    }
    const t = video.currentTime
    const r = frameReports(video)
    const through = w.fps ? ((t * w.fps) % 1).toFixed(2) : '?'
    pdiag(`pause    time ${f4(t)} = frame ${frame(t, w.fps) ?? '?'} (${through} through it)  last reported frame ${w.last === null ? 'none' : presented(w.last, w.fps) ?? '?'}  reports while playing ${r.reported - atPlay.reported}, asked afresh ${r.revived - atPlay.revived} ${tag()}`)
    // A moment later: a report after the pause, and the settling seek if there was one.
    setTimeout(() => {
      if (stopped || !video.paused) return
      const u = video.currentTime
      pdiag(`settled  time ${f4(u)} = frame ${frame(u, w.fps) ?? '?'}  last reported frame ${w.last === null ? 'none' : presented(w.last, w.fps) ?? '?'}  ${u === t ? 'no seek' : 'moved into the frame'}`)
    }, 300)
  }
  // A quick look on a real film (no numbers in its frames): when the picture
  // itself changed, at each refresh, so a frame held too long at the end
  // shows. Only where the picture may be read back.
  const changes: { at: number; time: number }[] = []
  let sampling = 0
  let shrunk: CanvasRenderingContext2D | null = null
  const sample = () => {
    cancelAnimationFrame(sampling)
    if (video.dataset.engine !== 'native' || !video.closest('[role="dialog"]')) return
    shrunk ??= Object.assign(document.createElement('canvas'), { width: 64, height: 36 }).getContext('2d', { willReadFrequently: true })
    let was = ''
    let stopAt = 0
    changes.length = 0
    const look = () => {
      if (stopped || !shrunk) return
      const now = performance.now()
      if (video.paused && !stopAt) stopAt = now + 500
      if (stopAt && now > stopAt) {
        const c = changes.slice(-7)
        const end = c[c.length - 1]
        if (end) pdiag(`end      each picture's time on screen, ms: ${c.slice(0, -1).map((x, i) => Math.round(c[i + 1].at - x.at)).join(' ')} then the last (${changes.length} pictures; ${video.videoWidth}x${video.videoHeight})`)
        return
      }
      try {
        shrunk.drawImage(video, 0, 0, 64, 36)
        const px = shrunk.getImageData(0, 0, 64, 36).data
        let h = 0
        for (let i = 0; i < px.length; i += 4) h = (h * 31 + px[i] * 7 + px[i + 1]) | 0
        if (String(h) !== was) {
          was = String(h)
          changes.push({ at: now, time: video.currentTime })
          if (changes.length > 400) changes.shift()
        }
      } catch {
        pdiag('end      this film\'s picture can\'t be read back here')
        return
      }
      sampling = requestAnimationFrame(look)
    }
    sampling = requestAnimationFrame(look)
  }
  let atPlay = { reported: 0, revived: 0 }
  const onPlay = () => {
    sample()
    atPlay = frameReports(video)
    w.last = null
    pdiag(`play     time ${f4(video.currentTime)} = frame ${frame(video.currentTime, w.fps) ?? '?'} ${tag()}`)
  }
  // Each picture size as it comes: when the full-quality picture is there.
  const onSize = () => pdiag(`picture  ${video.videoWidth}x${video.videoHeight} at ${(performance.now() - opened).toFixed(0)} ms after opening ${tag()}`)
  const onSrc = () => (opening ? step(`length known${video.currentSrc.startsWith('data:') ? ' (opened straight at its place)' : ''}, time ${f4(video.currentTime)},`) : pdiag(`load     ${tag()}`))
  video.addEventListener('seeking', onSeeking)
  video.addEventListener('seeked', onSeeked)
  video.addEventListener('pause', onPause)
  video.addEventListener('play', onPlay)
  video.addEventListener('loadedmetadata', onSrc)
  video.addEventListener('loadeddata', onData)
  video.addEventListener('resize', onSize)
  return () => {
    stopped = true
    cancelAnimationFrame(sampling)
    if (handle !== null) cancelFrame(video, handle)
    video.removeEventListener('seeking', onSeeking)
    video.removeEventListener('seeked', onSeeked)
    video.removeEventListener('pause', onPause)
    video.removeEventListener('play', onPlay)
    video.removeEventListener('loadedmetadata', onSrc)
    video.removeEventListener('loadeddata', onData)
    video.removeEventListener('resize', onSize)
  }
}

/** A double-clicked shot starts: its first and last frames (lib/play-section). */
export function diagSectionStart(video: HTMLVideoElement, a: number, b: number, fps: number, how: string) {
  if (!PLAYBACK_DIAGNOSTICS) return
  const w = watches.get(video)
  const first = Math.round(a * fps)
  const last = Math.round(b * fps) - 1
  if (w) {
    if (!w.fps) w.fps = fps
    w.trace = { label: `shot ${first}-${last}`, frames: [] }
  }
  pdiag(`SHOT     first frame ${first}  last frame ${last}  (${how})  time ${f4(video.currentTime)}`)
}

/** It ended (or was left): every frame presented meanwhile, and where it rests. */
export function diagSectionEnd(video: HTMLVideoElement, a: number, b: number, fps: number, why: string) {
  if (!PLAYBACK_DIAGNOSTICS) return
  const w = watches.get(video)
  const first = Math.round(a * fps)
  const last = Math.round(b * fps) - 1
  const frames = w?.trace?.frames ?? []
  if (w) w.trace = null
  const runs = frames.filter((f, i) => i === 0 || f !== frames[i - 1])
  const outside = runs.filter((f) => f < first || f > last)
  pdiag(
    `${outside.length || (runs.length && runs[0] !== first) ? 'SHOT BAD' : 'SHOT ok '} ${first}-${last} ${why}: presented ${runs.join(',') || '(none reported)'}` +
      `${outside.length ? `  OUTSIDE THE SHOT: ${outside.join(',')}` : ''}${runs.length && runs[0] !== first ? `  FIRST WAS ${runs[0]}` : ''}  time now ${f4(video.currentTime)}`,
  )
  // Where it settles once any last seek lands.
  const settle = () => {
    const t = video.currentTime
    const lastShown = w?.last == null ? null : Math.round(w.last * fps)
    pdiag(`${Math.floor(video.currentTime * fps + 1e-6) !== last ? 'REST BAD' : lastShown !== null && lastShown !== last ? 'late rpt' : 'rest    '} shot ${first}-${last} rests at time ${f4(t)} = frame ${Math.floor(t * fps + 1e-6)}, last reported frame ${lastShown ?? '?'}`)
  }
  setTimeout(settle, 600)
}
