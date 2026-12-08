import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const res = await fetch(
      'https://api.github.com/repos/Techiebutler/freeframe/compare/smithandahalf:main...Techiebutler:main',
      {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'freeframe-version-checker',
        },
        cache: 'no-store',
      }
    )

    if (!res.ok) {
      return NextResponse.json(
        { error: `GitHub API returned ${res.status}` },
        { status: res.status }
      )
    }

    const data = await res.json()
    return NextResponse.json({
      status: data.status,
      aheadBy: data.ahead_by ?? 0,
      behindBy: data.behind_by ?? 0,
      compareUrl: data.html_url,
      commits: (data.commits ?? []).slice(-5).reverse().map((c: any) => ({
        sha: String(c.sha ?? '').slice(0, 7),
        message: String(c.commit?.message ?? '').split('\n')[0],
      })),
    })
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message ?? 'Failed to check upstream' },
      { status: 500 }
    )
  }
}
