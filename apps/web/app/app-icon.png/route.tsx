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

// The logo's bytes from the API's raw route, inside the network: the public
// link it otherwise redirects to is on the storage address the web server
// can't reach from inside the NAS.
async function logoData(slot: 'logo-dark' | 'favicon' | 'apple-icon', present: unknown): Promise<string | null> {
  if (!present) return null
  try {
    const res = await fetch(`${INTERNAL_API_URL}/instance/branding/logo/${slot}/raw`, {
      signal: AbortSignal.timeout(SERVER_FETCH_TIMEOUT_MS),
      cache: 'no-store',
    })
    if (!res.ok) return null
    const type = res.headers.get('content-type')?.split(';')[0] || 'image/png'
    if (!type.startsWith('image/') || type === 'image/svg+xml' || type === 'image/x-icon' || type === 'image/vnd.microsoft.icon') return null
    const bytes = Buffer.from(await res.arrayBuffer())
    return `data:${type};base64,${bytes.toString('base64')}`
  } catch {
    return null
  }
}

async function builtIn(): Promise<string | null> {
  try {
    // logo-icon.png is the white mark (logo-icon-dark.png is the black one,
    // for light backgrounds).
    const bytes = await readFile(path.join(process.cwd(), 'public', 'logo-icon.png'))
    return `data:image/png;base64,${bytes.toString('base64')}`
  } catch {
    return null
  }
}

export async function GET() {
  const branding = await getServerBranding()
  const logo =
    (await logoData('logo-dark', branding?.logo_dark_url)) ??
    (await logoData('apple-icon', branding?.apple_icon_url)) ??
    (await logoData('favicon', branding?.favicon_url)) ??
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
          // eslint-disable-next-line @next/next/no-img-element
          <img src={logo} alt="" width={inner} height={inner} style={{ objectFit: 'contain' }} />
        ) : null}
      </div>
    ),
    { width: SIZE, height: SIZE, headers: { 'Cache-Control': 'public, max-age=300' } },
  )
}
