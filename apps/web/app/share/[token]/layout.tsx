import type { Metadata } from 'next'

export async function generateMetadata({
  params,
}: {
  params: Promise<{ token: string }>
}): Promise<Metadata> {
  const { token } = await params
  const apiBase = process.env.API_URL || 'http://api:8000'
  try {
    const res = await fetch(`${apiBase}/share/${token}`, { cache: 'no-store' })
    if (!res.ok) return {}
    const data = await res.json()
    const title = data.title || data.asset?.name || 'Shared Review'
    const description = data.description || 'Review and comment on FreeFrame'
    const image = data.asset?.thumbnail_url || null
    return {
      title,
      description,
      openGraph: {
        title,
        description,
        ...(image ? { images: [{ url: image }] } : {}),
      },
      twitter: {
        card: image ? 'summary_large_image' : 'summary',
        title,
        description,
        ...(image ? { images: [image] } : {}),
      },
    }
  } catch {
    return {}
  }
}

export default function ShareLayout({ children }: { children: React.ReactNode }) {
  return children
}
