import { api } from './api'

// A cold thumbnail can start an FFmpeg process on the NAS. Keep the other
// connections available for manifests and video, even during a fast scroll.
const pending = new Map<string, Set<(url: string) => void>>()
const active = new Set<string>()
function pump() {
  for (const [key, listeners] of pending) {
    if (active.size >= 2) break
    if (active.has(key)) continue
    if (!listeners.size) {
      pending.delete(key)
      continue
    }
    active.add(key)
    void api.get<{ url: string }>(key, { signal: AbortSignal.timeout(65000) })
      .then(({ url }) => { for (const listener of listeners) listener(url) })
      .catch(() => { for (const listener of listeners) listener('') })
      .finally(() => {
        active.delete(key)
        pending.delete(key)
        pump()
      })
  }
}

export function requestThumbnail(key: string, listener: (url: string) => void) {
  const listeners = pending.get(key) ?? new Set()
  pending.set(key, listeners)
  listeners.add(listener)
  pump()
  return () => {
    listeners.delete(listener)
    if (!listeners.size && !active.has(key)) pending.delete(key)
  }
}

export function thumbnailLoad(){
  return active.size+' active · '+(pending.size-active.size)+' waiting'
}
