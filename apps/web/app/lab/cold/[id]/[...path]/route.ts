/**
 * Preview only: the lab's test cuts at addresses never seen before (`id`), so
 * nothing of them is in the browser's cache, served as the live server serves
 * a film: segments of the size of a 10 Mbps one, kept for a year, their
 * addresses signed by whichever of four processes answered. `count` says what
 * was really sent.
 */
import { randomBytes } from 'crypto'
import { readFile } from 'fs/promises'
import { join } from 'path'
import { notFound } from 'next/navigation'

export const dynamic = 'force-dynamic'

const SIZE = 2_500_000
/** An MP4 box players skip, up to the size wanted. */
let noise: Buffer | null = null
function padded(b: Buffer): Buffer {
  const n = SIZE - b.length
  if (n < 16) return b
  noise ??= randomBytes(SIZE)
  const head = Buffer.alloc(8)
  head.writeUInt32BE(n)
  head.write('free', 4, 'latin1')
  return Buffer.concat([b, head, noise.subarray(0, n - 8)])
}
const sent = new Map<string, { asked: number; bytes: number; pieces: Map<string, number>; playlists: number; again: string[] }>()

export async function GET(request: Request, { params }: { params: Promise<{ id: string; path: string[] }> }) {
  if (process.env.NEXT_PUBLIC_PLAYBACK_DIAGNOSTICS !== '1') notFound()
  const { id, path } = await params
  if (!/^[\w-]{1,40}$/.test(id)) notFound()
  let s = sent.get(id)
  if (!s) {
    if (sent.size > 50) sent.delete(sent.keys().next().value!)
    sent.set(id, (s = { asked: 0, bytes: 0, pieces: new Map(), playlists: 0, again: [] }))
  }
  const name = path.join('/')
  if (name === 'count') return Response.json({ ...s, pieces: s.pieces.size }, { headers: { 'Cache-Control': 'no-store' } })
  if (!/^[hq](old|new)24\/(cut\.m3u8|init\.mp4|seg_\d+\.m4s)$/.test(name)) notFound()
  const file = await readFile(join(process.cwd(), 'public', 'lab', 'cuts', ...path)).catch(() => null)
  if (!file) notFound()
  if (name.endsWith('.m3u8')) {
    const by = s.playlists++ % 4
    const body = file.toString().replace(/(seg_\d+\.m4s|init\.mp4)/g, `$1?by=${by}`)
    return new Response(body, { headers: { 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-cache' } })
  }
  // `light-…`: as they are, for a hundred visits.
  const body = name.endsWith('.m4s') && !id.startsWith('light-') ? padded(file) : file
  s.asked++
  s.bytes += body.length
  const first = s.pieces.get(name)
  if (first === undefined) s.pieces.set(name, Date.now())
  else s.again.push(`${name.replace(/\w+24\/|seg_|\.\w+$/g, '')} ${new URL(request.url).search.slice(1)} +${Date.now() - first}`)
  return new Response(new Uint8Array(body), { headers: { 'Content-Type': name.endsWith('.mp4') ? 'video/mp4' : 'video/iso.segment', 'Cache-Control': 'max-age=31536000' } })
}
