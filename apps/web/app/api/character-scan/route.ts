import { INTERNAL_API_URL } from '@/lib/server-api'

// Single preview container. The relay knows two independent capabilities but
// never the pairing key, report key or plaintext observations.
type Scan = {
  id: string
  state: 'waiting' | 'downloading' | 'analyzing' | 'complete' | 'failed'
  data: ArrayBuffer
  browserUntil: number
  expires: number
}
const scans = new Map<string, Scan>()
const hex = /^[0-9a-f]{64}$/
const empty = (status: number) => new Response(null, {status})
function expire(channel: string, scan: Scan, seconds: number) {
  scan.expires = Date.now() + seconds * 1000
  setTimeout(() => {
    if (scans.get(channel) === scan && scan.expires <= Date.now()) scans.delete(channel)
  }, seconds * 1000 + 100).unref?.()
}

async function packet(req: Request, limit: number) {
  const size = Number(req.headers.get('content-length'))
  if (!Number.isSafeInteger(size) || size < 29 || size > limit) return null
  const bytes = await req.arrayBuffer()
  return bytes.byteLength === size ? bytes : null
}

// The API signs media for the requesting host. Ask over the fixed internal
// route so a private Review hostname never selects a Studio-inaccessible
// storage endpoint. Only the normal version-specific download API authorizes
// this operation. Never forward the app's Host, cookies or forwarding headers.
async function studioMedia(req: Request) {
  const authorization = req.headers.get('authorization')
  if (!authorization?.startsWith('Bearer ')) return empty(401)
  const asset = req.headers.get('x-asset') || ''
  const version = req.headers.get('x-version') || ''
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
  if (!uuid.test(asset) || !uuid.test(version)) return empty(400)
  const path = '/assets/' + asset + '/stream?download=true&version_id=' + version
  const res = await fetch(INTERNAL_API_URL + path, {
    headers: {authorization}, cache:'no-store', redirect:'error', signal:AbortSignal.timeout(15000)
  }).catch(() => null)
  if (!res?.ok) return empty(res && [401,403,404].includes(res.status) ? res.status : 502)
  const media = await res.json().catch(() => null)
  if (media?.asset_type !== 'video') return empty(422)
  if (typeof media.url !== 'string' || !media.url.startsWith('https://')) return empty(502)
  return Response.json({url:media.url}, {headers:{'cache-control':'private, no-store'}})
}

export async function POST(req: Request) {
  if (process.env.NEXT_PUBLIC_BASE_PATH !== '/workspace-preview') return empty(404)
  const channel = req.headers.get('x-channel') || ''
  const id = req.headers.get('x-scan') || ''
  const action = req.headers.get('x-action')
  if (action === 'media') return studioMedia(req)
  if (!hex.test(channel)) return empty(400)
  const scan = scans.get(channel)
  if (scan && Math.min(scan.expires,scan.browserUntil) <= Date.now()) scans.delete(channel)
  if (action === 'start') {
    const authorization = req.headers.get('authorization')
    if (!hex.test(id) || !authorization?.startsWith('Bearer ')) return empty(401)
    const auth = await fetch(INTERNAL_API_URL + '/auth/me', {
      headers: {authorization}, cache:'no-store', redirect:'error', signal:AbortSignal.timeout(5000)
    }).catch(() => null)
    if (!auth?.ok) return empty(403)
    const data = await packet(req, 2 * 1024 * 1024)
    if (!data) return empty(413)
    if (scans.has(channel)) return empty(409)
    if (scans.size >= 4) return empty(503)
    const next: Scan = {id, data, state:'waiting', browserUntil:Date.now()+90000, expires:0}
    scans.set(channel, next)
    expire(channel, next, 30)
    return empty(201)
  }
  if (action === 'claim') {
    if (!scan || !scans.has(channel) || scan.state !== 'waiting') return empty(204)
    scan.state = 'downloading'
    expire(channel, scan, 90)
    const body = scan.data
    scan.data = new ArrayBuffer(0)
    return new Response(body, {headers:{'x-scan':scan.id, 'cache-control':'no-store'}})
  }
  if (!scan || !scans.has(channel) || scan.id !== id) return empty(410)
  if (action === 'clear') {
    scans.delete(channel)
    return empty(204)
  }
  if (action === 'poll') {
    scan.browserUntil = Date.now()+90000
    if (scan.state === 'complete') return new Response(scan.data, {headers:{'cache-control':'no-store'}})
    return new Response(scan.state, {status:202})
  }
  if (scan.state !== 'downloading' && scan.state !== 'analyzing') return empty(409)
  if (action === 'complete') {
    const result = await packet(req, 32 * 1024 * 1024 + 60)
    if (!result) return empty(413)
    if (scans.get(channel) !== scan || scan.state !== 'analyzing') return empty(409)
    scan.data = result
  } else if (action !== 'analyzing' && action !== 'failed' && action !== 'downloading') return empty(400)
  scan.state = action
  expire(channel, scan, 90)
  return empty(204)
}
