import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { lease, protectedPlayback } from './playback-lease'

type Range = {
  asset: string
  version?: string
  start: number
  frames: number
  fps: number
  key: string
}
type Bridge = { postMessage: (message: Record<string, unknown>) => void }
type Status = { frame: number; playing: boolean; ready: boolean }
const idle = { frame: 0, playing: false, ready: false }

function bridge() {
  if (!protectedPlayback || typeof window === 'undefined' ||
    !navigator.userAgent.includes('ReviewNativeLab/2') || location.protocol !== 'https:') return
  return (window as Window & { webkit?: { messageHandlers?: { ffInline?: Bridge } } })
    .webkit?.messageHandlers?.ffInline
}

// No credential or arbitrary media URL crosses the script bridge.
export async function openNative(video: HTMLVideoElement, shot: Range, live: () => boolean) {
  const { asset, version, start, frames, fps } = shot
  const current = () => live() && video.isConnected && video.dataset.workspaceKey === asset + '/' + version &&
    video.paused && Number.isFinite(video.duration) && video.duration > 0
  if (!version || !asset || !Number.isSafeInteger(frames) || frames < 1 || !Number.isFinite(start) ||
    start < 0 || !Number.isFinite(fps) || fps <= 0 || frames / fps > 180 || !current()) return null
  await lease(asset, version, true)
  return current() ? { asset, version, start, frames, fps, duration: video.duration } : null
}

// The DOM element is borrowed from the shared monitor. Its owner restores
// the previous mute setting on return to Web or when the shot closes.
function silenceWeb(video: HTMLVideoElement) {
  video.muted = true
  video.pause()
}

export function useInlineShot(stage: HTMLElement | undefined, video: HTMLVideoElement | null,
  {asset, version, key, start, frames, fps}: Range, muted: boolean, loop: boolean) {
  const [channel] = useState(bridge)
  const available = !!(stage && video && version && channel)
  const [enabled, enable] = useState(false)
  const [notice, setNotice] = useState('')
  const [status, setStatus] = useState<Status>(idle)
  const active = available && enabled
  const send = useRef<(action: string, extras?: Record<string, unknown>) => void>(() => {})
  const prefs = useRef({muted, loop})
  useEffect(() => {
    prefs.current = {muted, loop}
    send.current('settings', prefs.current)
  }, [muted, loop])

  useLayoutEffect(() => {
    if (!active || !stage || !video || !channel) return
    const id = crypto.randomUUID()
    let live = true
    let posted = false
    const pause = () => silenceWeb(video)
    pause()
    video.addEventListener('play', pause)
    const fail = () => {
      if (!live) return
      setNotice('Native unavailable for this shot. Back on Web.')
      enable(false)
    }
    const timeout = window.setTimeout(fail, 15000)
    const post = (action: string, extras = {}) => channel.postMessage({ id, action, ...extras })
    send.current = post
    let last = ''
    const layout = () => {
      if (!posted || !live) return
      const r = stage.getBoundingClientRect()
      if (document.hidden || !r.width || !r.height || document.querySelector('dialog[open],[aria-modal="true"]')) {
        enable(false)
        return
      }
      const rect = [r.left / innerWidth, r.top / innerHeight, r.width / innerWidth, r.height / innerHeight]
      if (last !== rect.join()) {
        post('layout', {rect})
        last = rect.join()
      }
    }
    const state = (event: Event) => {
      const data = (event as CustomEvent).detail
      if (!live || data?.id !== id) return
      if (data.error) return fail()
      if (!Number.isInteger(data.frame) || data.frame < 0 || data.frame >= frames) return
      clearTimeout(timeout)
      setStatus(prev => prev.ready && prev.frame === data.frame && prev.playing === data.playing
        ? prev : {ready:true, frame:data.frame, playing:!!data.playing})
    }
    window.addEventListener('ff-native-state', state)
    const resize = new ResizeObserver(layout)
    resize.observe(stage)
    window.addEventListener('scroll', layout, true)
    window.addEventListener('resize', layout)
    document.addEventListener('visibilitychange', layout)
    const timer = window.setInterval(layout, 200)
    void openNative(video, {asset, version, key, start, frames, fps}, () => live).then(info => {
      if (!live) return
      if (!info) return fail()
      post('open', {...info, ...prefs.current})
      posted = true
      layout()
    }).catch(fail)
    return () => {
      live = false
      send.current = () => {}
      clearTimeout(timeout)
      clearInterval(timer)
      resize.disconnect()
      window.removeEventListener('ff-native-state', state)
      window.removeEventListener('resize', layout)
      window.removeEventListener('scroll', layout, true)
      document.removeEventListener('visibilitychange', layout)
      video.removeEventListener('play', pause)
      if (posted) post('close')
      setStatus(idle)
    }
  }, [active, channel, stage, video, asset, version, key, start, frames, fps])
  return { ...status, available, active, notice,
    select: (value: boolean) => { setNotice(''); enable(value) },
    toggle: () => send.current('toggle'), replay: () => send.current('replay'),
    seek: (frame: number) => send.current('seek', {frame: Math.max(0, Math.min(frames - 1, frame))}),
  }
}
