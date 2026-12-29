import { api } from './api'

type Range = {
  asset: string
  version?: string
  start: number
  frames: number
  fps: number
  key: string
}

// Native Lab calls this on demand from its menu. Keep the signed URL out of
// DOM attributes, persistent state and logs. Never fall back to the original.
export function bindNativeShot(root: HTMLElement, video: HTMLVideoElement, shot: Range) {
  const { asset, version, start, frames, fps, key } = shot
  if (!version || !asset || !Number.isSafeInteger(frames) || frames < 1 ||
      !Number.isFinite(start) || start < 0 || !Number.isFinite(fps) || fps <= 0) return
  const current = () => root.isConnected && root.dataset.inlineShot === key && video.isConnected &&
    video.dataset.workspaceKey === asset + '/' + version && video.paused && !video.seeking &&
    video.readyState >= 2 && Number.isFinite(video.duration)
  const id = Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-")
  const read = async (resolve: boolean) => {
    if (!current()) return null
    const info = { id, start, frames, fps, duration: video.duration }
    if (!resolve) return info
    const path = '/assets/' + encodeURIComponent(asset) +
      '/stream?download=true&rendition=transcode&version_id=' + encodeURIComponent(version)
    const data = await api.get<{ url: string }>(path)
    return current() && target.ffNativeShot === read ? { ...info, url: data.url } : null
  }
  const target = root as HTMLElement & { ffNativeShot?: typeof read }
  target.ffNativeShot = read
  return () => { if (target.ffNativeShot === read) delete target.ffNativeShot }
}
