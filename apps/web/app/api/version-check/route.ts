import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const res = await fetch(
      // Asked of the fork itself: "what does Techiebutler:main have that our
      // main doesn't". ahead_by counts upstream's new commits, behind_by our
      // own. (Asking the upstream repo with both sides as owner:branch could
      // come back with nothing to compare and read as up to date.)
      'https://api.github.com/repos/smithandahalf/freeframe/compare/main...Techiebutler:freeframe:main',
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
    if (typeof data.ahead_by !== 'number') {
      return NextResponse.json({ error: 'GitHub gave no comparison' }, { status: 502 })
    }

    // Files both sides changed since they last met (fork): where a merge can
    // conflict. GitHub can't say whether it will without trying the merge, so
    // this is the honest "may need a hand", not a promise either way.
    let overlap: string[] = []
    let overlapKnown = false
    const base: string | undefined = data.merge_base_commit?.sha
    if (data.ahead_by > 0 && base) {
      try {
        const ours = await fetch(
          `https://api.github.com/repos/smithandahalf/freeframe/compare/${base}...main`,
          { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'freeframe-version-checker' }, cache: 'no-store' },
        )
        if (ours.ok) {
          const mine = await ours.json()
          const theirs = new Set<string>((data.files ?? []).map((f: any) => String(f.filename)))
          overlap = (mine.files ?? [])
            .map((f: any) => String(f.filename))
            .filter((f: string) => theirs.has(f))
            .sort()
          overlapKnown = true
        }
      } catch {
        // leave it unknown
      }
    }

    return NextResponse.json({
      overlap,
      overlapKnown,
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
