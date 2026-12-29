import { playbackRenewed } from './playback-renewed'
import { useEffect } from 'react'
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
export function usePlaybackRenewal(path: string | null) {
  useEffect(() => {
    const match = path && protectedStream(path)
    if (!match) return
    const refresh = () => { void lease(match[1], match[2]).catch(() => undefined) }
    const id = window.setInterval(refresh, 120000)
    window.addEventListener('online', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      clearInterval(id)
      window.removeEventListener('online', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [path])
}
