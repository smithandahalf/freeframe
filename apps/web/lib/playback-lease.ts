import { playbackRenewed } from './playback-renewed'
import { useEffect, useEffectEvent } from 'react'
import { api } from './api'
import { withBasePath } from './base-path'

export const protectedPlayback = process.env.NEXT_PUBLIC_SECURE_PLAYBACK === '1'

export async function lease(asset: string, version: string, native = false) {
  if (location.protocol !== 'https:') throw new Error('Open Workspace over HTTPS for playback.')
  const result = await api.post<{mp4:boolean}>('/workspace-playback', {asset, version})
  if (native && !result.mp4) throw Object.assign(new Error('No processed MP4'), {status:404})
  const url = location.origin + withBasePath('/api/workspace-playback/' + asset + '/' + version +
    (native ? '/shot.mp4' : '/master.m3u8'))
  if (!native) playbackRenewed(url)
  return {url}
}

export function protectedStream(path: string) {
  if (!protectedPlayback) return null
  return /^\/assets\/([a-f0-9-]+)\/stream\?version_id=([a-f0-9-]+)$/.exec(path)
}

// Cookie renewal keeps the same URL and decoder, including during long plays.
export function usePlaybackRenewal(path: string | null, onReady?: (url: string) => void) {
  const ready = useEffectEvent((url: string) => onReady?.(url))
  useEffect(() => {
    const match = path && protectedStream(path)
    if (!match) return
    let live = true
    const refresh = () => {
      void lease(match[1], match[2]).then(({url}) => {
        if (live) ready(url)
      }).catch(() => undefined)
    }
    const id = window.setInterval(refresh, 120000)
    window.addEventListener('online', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      live = false
      clearInterval(id)
      window.removeEventListener('online', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [path])
}

// No raw server messages, playlist URLs or credentials in the player.
export function playbackFailure(error: unknown) {
  const status = (error as { status?: number } | null)?.status
  if (status === 401) return 'Playback needs a fresh sign-in.'
  if (status === 403) return 'Playback access was denied for this cut.'
  if (status === 404) return 'This cut is unavailable for playback.'
  return 'Could not open this cut. Check the connection and retry.'
}
