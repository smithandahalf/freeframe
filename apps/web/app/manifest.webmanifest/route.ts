/**
 * The web app manifest (fork): what Android (and desktop Chrome) use when
 * FreeFrame is installed or added to the home screen. Without one, Android
 * took the favicon on a light tile and a white opening screen.
 *
 * The icon is the instance's dark-background logo when one is set in
 * Settings, Branding (the version made for dark backgrounds), else the
 * favicon, else FreeFrame's own dark mark; the opening screen and the bar
 * colours are the app's dark background.
 */
import { NextResponse } from 'next/server'
import { getServerBranding } from '@/lib/branding-server'
import { logoUrlFromApi } from '@/lib/branding-logo'
import { withBasePath } from '@/lib/base-path'

export const dynamic = 'force-dynamic'

const DARK_BACKGROUND = '#0A0A0B' // as the page's themeColor (app/layout.tsx)

export async function GET() {
  const branding = await getServerBranding()
  const name = branding?.org_name?.trim() || 'FreeFrame'
  const icon =
    logoUrlFromApi(branding?.logo_dark_url) ||
    logoUrlFromApi(branding?.favicon_url) ||
    withBasePath('/logo-icon-dark.png')

  const manifest = {
    name,
    short_name: name.length > 12 ? name.slice(0, 12) : name,
    start_url: withBasePath('/projects'),
    scope: withBasePath('/'),
    display: 'standalone',
    background_color: DARK_BACKGROUND,
    theme_color: DARK_BACKGROUND,
    icons: [
      { src: icon, sizes: 'any', purpose: 'any' },
      { src: icon, sizes: 'any', purpose: 'maskable' },
    ],
  }
  return new NextResponse(JSON.stringify(manifest), {
    headers: {
      'Content-Type': 'application/manifest+json',
      'Cache-Control': 'public, max-age=300',
    },
  })
}
