import { workspaceBackend } from '@/lib/workspace-mode'
import { withBasePath } from '@/lib/base-path'

export async function POST(req: Request) {
  const denied = (status: number) => new Response(null, { status, headers: {'Cache-Control':'no-store'} })
  if (process.env.NEXT_PUBLIC_SECURE_PLAYBACK !== '1' || process.env.FF_WORKSPACE_SPEAKERS !== '1') return denied(404)
  const auth = req.headers.get('authorization')
  if (!auth?.startsWith('Bearer ')) return denied(401)
  if (Number(req.headers.get('content-length') ?? Infinity) > 512) return denied(413)
  const data = await req.json().catch(() => null)
  const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
  if (!data || ![data.asset, data.version].every(id => typeof id === 'string' && uuid.test(id))) return denied(400)
  const key = data.asset + '/' + data.version
  const path = withBasePath('/api/workspace-playback/' + key + '/')
  try {
    const res = await fetch(workspaceBackend() + '/playback/' + key + '/lease', {
      method: 'POST', headers: { authorization: auth }, cache: 'no-store', redirect: 'error',
      signal: AbortSignal.timeout(12000),
    })
    if (!res.ok) return denied(res.status)
    const ticket = res.headers.get('x-playback-ticket')
    if (!ticket || !/^[A-Za-z0-9._-]+$/.test(ticket)) return denied(502)
    const { mp4 } = await res.json()
    return Response.json({ mp4: mp4 === true }, { headers: {
      'Cache-Control': 'private, no-store',
      'Set-Cookie': '__Secure-ff-play=' + ticket + '; Path=' + path + '; Max-Age=300; Secure; HttpOnly; SameSite=Strict',
    } })
  } catch { return denied(503) }
}
