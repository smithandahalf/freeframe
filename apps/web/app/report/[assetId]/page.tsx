'use client'

/**
 * Printable comment report (fork).
 *
 * Every comment on one version, in order, each with a picture of what it is
 * about: the video frame at its timecode, the document page it was left on, or
 * the image. Replies are indented under their comment. "Print / Save as PDF"
 * uses the browser's own print dialog, so the PDF is whatever paper size the
 * viewer prints to, and nothing extra has to run on the server.
 *
 * Opened from the review page's Export menu: /report/<assetId>?version=<id>
 */
import * as React from 'react'
import { useParams, useSearchParams } from 'next/navigation'
import { CheckCircle2, Loader2, PenLine, Printer } from 'lucide-react'
import { api } from '@/lib/api'
import { formatTimecode } from '@/lib/utils'
import type { AssetResponse, AssetVersion, Comment, Project } from '@/types'

type ReportComment = Comment & {
  replies?: ReportComment[]
  annotation?: { drawing_data: Record<string, unknown> } | null
}

function authorName(c: ReportComment): string {
  return c.author?.name ?? c.guest_author?.name ?? 'Unknown'
}

function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

/** Runs `tasks` with at most `limit` in flight; frame grabs are FFmpeg runs. */
async function pool<T>(tasks: (() => Promise<T>)[], limit: number): Promise<void> {
  let next = 0
  const worker = async () => {
    while (next < tasks.length) {
      const i = next++
      try { await tasks[i]() } catch { /* a missing picture is not fatal */ }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker))
}

function Report() {
  const { assetId } = useParams<{ assetId: string }>()
  const search = useSearchParams()
  const [asset, setAsset] = React.useState<AssetResponse | null>(null)
  const [project, setProject] = React.useState<Project | null>(null)
  const [version, setVersion] = React.useState<AssetVersion | null>(null)
  const [comments, setComments] = React.useState<ReportComment[] | null>(null)
  const [pictures, setPictures] = React.useState<Record<string, string>>({})
  const [includeResolved, setIncludeResolved] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const a = await api.get<AssetResponse>(`/assets/${assetId}`)
        const versions = await api.get<AssetVersion[]>(`/assets/${assetId}/versions`)
        const wanted = search.get('version')
        const v = versions.find((x) => x.id === wanted)
          ?? versions.filter((x) => x.processing_status === 'ready').sort((x, y) => y.version_number - x.version_number)[0]
          ?? null
        if (!v) throw new Error('This asset has no ready version')
        const [p, cs] = await Promise.all([
          api.get<Project>(`/projects/${a.project_id}`).catch(() => null),
          api.get<ReportComment[]>(`/assets/${assetId}/comments?version_id=${v.id}`),
        ])
        if (cancelled) return
        setAsset(a)
        setVersion(v)
        setProject(p)
        setComments(
          [...cs].sort((x, y) => {
            const tx = x.timecode_start ?? Number.POSITIVE_INFINITY
            const ty = y.timecode_start ?? Number.POSITIVE_INFINITY
            return tx - ty || x.created_at.localeCompare(y.created_at)
          }),
        )
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Could not load this report')
      }
    })()
    return () => { cancelled = true }
  }, [assetId, search])

  // Pictures: one per top-level comment, fetched a few at a time.
  React.useEffect(() => {
    if (!asset || !version || !comments) return
    let cancelled = false
    const put = (id: string, url: string) => { if (!cancelled) setPictures((p) => ({ ...p, [id]: url })) }
    ;(async () => {
      if (asset.asset_type === 'video') {
        await pool(
          comments.filter((c) => c.timecode_start != null).map((c) => async () => {
            const r = await api.get<{ url: string }>(`/assets/${asset.id}/versions/${version.id}/frame?t=${c.timecode_start}`)
            put(c.id, r.url)
          }),
          3,
        )
      } else if (asset.asset_type === 'document' || asset.asset_type === 'image') {
        const s = await api.get<{ url: string; pages?: string[] | null }>(`/assets/${asset.id}/stream?version_id=${version.id}`)
        for (const c of comments) {
          if (asset.asset_type === 'image') put(c.id, s.url)
          else if (c.timecode_start != null && s.pages?.length) {
            const page = Math.min(s.pages.length, Math.max(1, Math.round(c.timecode_start)))
            put(c.id, s.pages[page - 1])
          }
        }
      }
    })()
    return () => { cancelled = true }
  }, [asset, version, comments])

  if (error) return <p className="p-10 text-sm text-red-500">{error}</p>
  if (!asset || !version || !comments) {
    return <div className="flex h-screen items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-neutral-400" /></div>
  }

  const shown = comments.filter((c) => includeResolved || !c.resolved)
  const resolvedCount = comments.filter((c) => c.resolved).length
  const stamp = (t: number | null) =>
    t == null ? null : asset.asset_type === 'document' ? `Page ${Math.max(1, Math.round(t))}` : formatTimecode(t)

  return (
    <div className="min-h-screen bg-white text-neutral-900 print:bg-white">
      <style>{`@page { margin: 14mm; } @media print { .no-print { display: none !important; } .avoid-break { break-inside: avoid; } }`}</style>

      <div className="no-print sticky top-0 z-10 flex items-center gap-3 border-b border-neutral-200 bg-white/95 px-8 py-3 backdrop-blur">
        <label className="flex items-center gap-2 text-sm text-neutral-700">
          <input type="checkbox" checked={includeResolved} onChange={(e) => setIncludeResolved(e.target.checked)} />
          Include resolved ({resolvedCount})
        </label>
        <span className="flex-1" />
        <button
          type="button"
          onClick={() => window.print()}
          className="inline-flex items-center gap-2 rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-700"
        >
          <Printer className="h-4 w-4" /> Print / Save as PDF
        </button>
      </div>

      <div className="mx-auto max-w-4xl px-8 py-8">
        <header className="mb-6 border-b border-neutral-200 pb-4">
          {project && <p className="text-xs uppercase tracking-wider text-neutral-500">{project.name}</p>}
          <h1 className="mt-1 text-2xl font-semibold">{asset.name}</h1>
          <p className="mt-1 text-sm text-neutral-600">
            Version {version.version_number} · {shown.length} {shown.length === 1 ? 'comment' : 'comments'}
            {!includeResolved && resolvedCount > 0 ? ` (${resolvedCount} resolved not shown)` : ''}
            {' · '}Exported {when(new Date().toISOString())}
          </p>
        </header>

        {shown.length === 0 && <p className="text-sm text-neutral-500">No comments on this version.</p>}

        <ol className="space-y-5">
          {shown.map((c, n) => (
            <li key={c.id} className="avoid-break flex gap-4 border-b border-neutral-100 pb-5">
              <div className="w-48 shrink-0">
                {pictures[c.id] ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={pictures[c.id]} alt="" className="w-full rounded border border-neutral-200 bg-neutral-100 object-contain" />
                ) : c.timecode_start != null && asset.asset_type !== 'audio' ? (
                  <div className="flex aspect-video w-full items-center justify-center rounded border border-neutral-200 bg-neutral-50 no-print">
                    <Loader2 className="h-4 w-4 animate-spin text-neutral-300" />
                  </div>
                ) : null}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-neutral-500">
                  <span className="font-semibold text-neutral-400">#{n + 1}</span>
                  {stamp(c.timecode_start) && (
                    <span className="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-amber-800">
                      {stamp(c.timecode_start)}{c.timecode_end != null && asset.asset_type !== 'document' ? ` – ${stamp(c.timecode_end)}` : ''}
                    </span>
                  )}
                  <span className="font-medium text-neutral-800">{authorName(c)}</span>
                  <span>{when(c.created_at)}</span>
                  {c.resolved && <span className="inline-flex items-center gap-1 text-green-700"><CheckCircle2 className="h-3.5 w-3.5" /> Resolved</span>}
                  {c.annotation && <span className="inline-flex items-center gap-1"><PenLine className="h-3.5 w-3.5" /> Drawing</span>}
                </div>
                <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed">{c.body}</p>
                {(c.replies ?? []).length > 0 && (
                  <ul className="mt-2 space-y-2 border-l-2 border-neutral-200 pl-3">
                    {(c.replies ?? []).map((r) => (
                      <li key={r.id} className="text-sm">
                        <span className="text-xs font-medium text-neutral-700">{authorName(r)}</span>
                        <span className="ml-2 text-xs text-neutral-500">{when(r.created_at)}</span>
                        <p className="whitespace-pre-wrap leading-relaxed">{r.body}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </li>
          ))}
        </ol>
      </div>
    </div>
  )
}

export default function ReportPage() {
  return (
    <React.Suspense fallback={null}>
      <Report />
    </React.Suspense>
  )
}
