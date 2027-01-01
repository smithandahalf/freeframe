import { workspaceBackend } from '@/lib/workspace-mode'
import type { NextRequest } from 'next/server'

export async function GET(req: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  const headers = new Headers({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options':'nosniff',
    'Cross-Origin-Resource-Policy':'same-origin', 'Referrer-Policy':'no-referrer' })
  const empty = (status:number) => new Response(null, {status, headers})
  if (process.env.NEXT_PUBLIC_SECURE_PLAYBACK !== '1' || process.env.FF_WORKSPACE_SPEAKERS !== '1') return empty(404)
  const {path} = await context.params
  if (path.length < 3 || path.length > 4 || !path.every(p => /^[a-zA-Z0-9_-]+(?:\.[a-z0-9]+)?$/.test(p))) return empty(404)
  const token = req.cookies.get('__Secure-ff-play')?.value
  if (!token) return empty(401)
  const upstream = new Headers({'X-Playback-Ticket':token})
  const range = req.headers.get('range')
  if (range) upstream.set('Range', range)
  try {
    const res = await fetch(workspaceBackend() + '/playback/' + path.join('/'), {
      headers:upstream, method:req.method, cache:'no-store', redirect:'error', signal:req.signal,
    })
    if (!res.ok) return empty(res.status)
    for (const key of ['content-type','content-length','content-range','accept-ranges']) {
      const value = res.headers.get(key)
      if (value) headers.set(key, value)
    }
    return new Response(res.body, {status:res.status, headers})
  } catch { return empty(503) }
}
export const HEAD = GET
