/**
 * The home-screen icon (fork): the instance's logo on the app's dark
 * background, as one square picture. A logo with a see-through background
 * (a white mark, say) came out white on white on Android, which puts such
 * icons on a light tile. The logo sits inside the middle 60%, the part every
 * launcher's mask keeps.
 */
import { ImageResponse } from 'next/og'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { getServerBranding } from '@/lib/branding-server'
import { INTERNAL_API_URL, SERVER_FETCH_TIMEOUT_MS } from '@/lib/server-api'

export const dynamic = 'force-dynamic'

const SIZE = 512
const BACKGROUND = '#0A0A0B'

async function logoData(url: string | null | undefined): Promise<string | null> {
  if (!url) return null
  try {
    const abs = url.startsWith('/') && !url.startsWith('//') ? `${INTERNAL_API_URL}${url}` : url
    const res = await fetch(abs, { signal: AbortSignal.timeout(SERVER_FETCH_TIMEOUT_MS), cache: 'no-store' })
    if (!res.ok) return null
    const type = res.headers.get('content-type')?.split(';')[0] || 'image/png'
    if (!type.startsWith('image/')) return null
    const bytes = Buffer.from(await res.arrayBuffer())
    return `data:${type};base64,${bytes.toString('base64')}`
  } catch {
    return null
  }
}

async function builtIn(): Promise<string | null> {
  try {
    const bytes = await readFile(path.join(process.cwd(), 'public', 'logo-icon-dark.png'))
    return `data:image/png;base64,${bytes.toString('base64')}`
  } catch {
    return null
  }
}

export async function GET() {
  const branding = await getServerBranding()
  const logo =
    (await logoData(branding?.logo_dark_url)) ??
    (await logoData(branding?.favicon_url)) ??
    (await builtIn())
  const inner = Math.round(SIZE * 0.6)
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: BACKGROUND,
        }}
      >
        {logo ? (
          // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
          <img src={logo} width={inner} height={inner} style={{ objectFit: 'contain' }} />
        ) : null}
      </div>
    ),
    { width: SIZE, height: SIZE, headers: { 'Cache-Control': 'public, max-age=300' } },
  )
}
