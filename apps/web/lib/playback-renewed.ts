// A lease refresh changes an HttpOnly cookie, never the playlist URL.
// Subscribe only for the lifetime of the decoder that owns that URL.
const listeners = new Map<string, Set<() => void>>()

export function onPlaybackRenewed(url: string, retry: () => void) {
  const set = listeners.get(url) ?? new Set<() => void>()
  listeners.set(url, set)
  set.add(retry)
  return () => {
    set.delete(retry)
    if (!set.size) listeners.delete(url)
  }
}

export function playbackRenewed(url: string) {
  listeners.get(url)?.forEach(retry => retry())
}
