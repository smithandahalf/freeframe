// A transfer exists only during an explicit workspace navigation. Never share
// a stream by asset alone, across windows, or with a guest/Quick Look player.
import type Hls from 'hls.js'

type Media = { hls: Hls | null; url: string }
const attached = new WeakMap<HTMLVideoElement, Media & {key: string}>()
const retained = new Map<HTMLVideoElement, Media>()
let pending: HTMLVideoElement | undefined
let pendingMuted = false

export function trackMedia(v: HTMLVideoElement, media: Media) {
  attached.set(v, {...media, key:v.dataset.workspaceKey ?? ''})
}
export function releaseMedia(v: HTMLVideoElement) {
  attached.delete(v)
  return retained.has(v)
}
export function takeMedia(v: HTMLVideoElement) {
  const media = retained.get(v)
  retained.delete(v)
  return media
}
export function finishTransfer(v: HTMLVideoElement) {
  if (pending === v) pending = undefined
  const media = takeMedia(v)
  if (media && !attached.has(v)) {
    v.pause()
    media.hls?.destroy()
    v.removeAttribute('src')
    v.load()
  }
  if (v.parentElement === document.body) v.remove()
}
export function offerMedia(v: HTMLVideoElement) {
  const media = attached.get(v)
  if (v.dataset.engine === 'native' || !media || !v.dataset.workspaceKey || media.key !== v.dataset.workspaceKey || v.error || v.readyState < 2) return false
  if (pending) finishTransfer(pending)
  pending = v
  pendingMuted = v.muted
  retained.set(v, media)
  return true
}
export function moveVideo(parent: HTMLElement, video: HTMLVideoElement) {
  const muted = video.muted
  const el = parent as HTMLElement & {moveBefore?: (node: Node, before: Node | null) => void}
  if (el.moveBefore && video.isConnected && el.isConnected) el.moveBefore(video, null)
  else el.appendChild(video)
  // WebKit can reset the property when a live element changes parents.
  if (muted && !video.muted) video.muted = true
}
export function parkMedia(v: HTMLVideoElement) {
  if (pending === v && retained.has(v)) moveVideo(document.body, v)
  else {
    finishTransfer(v)
    v.pause()
    v.remove()
  }
}
export function claimMedia(key: string) {
  const v = pending
  if (!v || !key || v.dataset.workspaceKey !== key || v.parentElement !== document.body) return
  pending = undefined
  if (pendingMuted && !v.muted) v.muted = true
  return v
}
export function transferredUrl(v: HTMLVideoElement | null) {
  return v ? retained.get(v)?.url : undefined
}
