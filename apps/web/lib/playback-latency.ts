import { isWebKitOnly } from './hls-bandwidth'
import { workspaceEnabled } from './workspace-mode'

// WebKit normally schedules media on large audio buffers. A running
// interactive context requests short buffers. Never connect the film to it:
// the media element retains its own audio, mute, meters and output device.
let context: AudioContext | undefined
let idle: number | undefined
const players = new Set<HTMLVideoElement>()

export function shortAudioBuffers() {
  return context?.state === 'running' && context.baseLatency > 0 && context.baseLatency < 0.015
}

// On the first gesture the output can still be switching from a long
// buffer even after reporting a short one. Let both decoders start on
// the new clock. A blocked audio context must never block video.
export function warmingAudioClock() {
  return shortAudioBuffers() && (context?.currentTime ?? 0) < 0.14
}

function close() {
  window.clearTimeout(idle)
  const current = context
  context = undefined
  if (current && current.state !== 'closed') void current.close().catch(() => {})
}

function rest() {
  window.clearTimeout(idle)
  if (context && !Array.from(players).some(v => !v.paused)) idle = window.setTimeout(close, 30000)
}

// At high frame rates the initial WebKit decoder skew can exceed two
// frames with short buffers. Both panes must share the usual media clock.
function highRatePair() {
  return Array.from(players).some(video => Number(video.closest('[data-twin-fps]')?.getAttribute('data-twin-fps')) > 30)
}

function prepare() {
  if (document.hidden) return
  if (highRatePair()) return close()
  try {
    if (!context || context.state === 'closed') context = new AudioContext({ latencyHint: 'interactive' })
    if (context.state === 'suspended') void context.resume().catch(() => {})
    rest()
  } catch {
    // A restricted or unavailable context leaves ordinary media playback intact.
  }
}

// Never change the device buffer size during a shot that has already
// started. Only an explicit transport gesture requests the faster clock.
function gesture(event: Event) {
  if (event instanceof KeyboardEvent) {
    if (event.repeat || event.altKey || event.metaKey || event.ctrlKey ||
        !['Space', 'KeyL', 'KeyJ'].includes(event.code) ||
        (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable]'))) return
  } else if (!(event.target instanceof Element && event.target.closest('video,[data-review-timeline],[data-stage],[data-bar-span],[data-testid="preview-scrub"]'))) return
  if (context || !Array.from(players).some(v => !v.paused)) prepare()
}

export function trackPlaybackLatency(video: HTMLVideoElement) {
  if ((!workspaceEnabled() && process.env.NEXT_PUBLIC_PLAYER_HARNESS !== '1') ||
      !isWebKitOnly() || /iPhone|iPad|iPod/.test(navigator.userAgent) || typeof AudioContext === 'undefined') return
  if (!players.size) {
    document.addEventListener('keydown', gesture, true)
    document.addEventListener('pointerdown', gesture, true)
    window.addEventListener('pagehide', close)
  }
  players.add(video)
  if (highRatePair()) close()
  rest()
  video.addEventListener('play', rest)
  video.addEventListener('pause', rest)
  return () => {
    players.delete(video)
    video.removeEventListener('play', rest)
    video.removeEventListener('pause', rest)
    if (players.size) return rest()
    document.removeEventListener('keydown', gesture, true)
    document.removeEventListener('pointerdown', gesture, true)
    window.removeEventListener('pagehide', close)
    // Keep the context across a workspace handoff.
    window.clearTimeout(idle)
    if (context) idle = window.setTimeout(close, 500)
  }
}
