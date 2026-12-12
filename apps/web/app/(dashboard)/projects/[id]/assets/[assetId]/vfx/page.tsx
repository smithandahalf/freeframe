'use client'

/**
 * A cut's VFX list, editable (fork). The shots and where they are come from
 * the AAF's label track; description, status, vendor, due date and notes are
 * kept per shot ID for the whole project, so a shot recut in two places, or
 * carried into the next cut, keeps them.
 */
import * as React from 'react'
import Link from 'next/link'
import useSWR from 'swr'
import { ArrowLeft, Download, Play, Printer } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { effectiveProjectRole } from '@/lib/project-role'
import { useAuthStore } from '@/stores/auth-store'
import { Button } from '@/components/ui/button'
import { ImportAafButton, TrackPicker } from '@/components/editorial/edit-import-controls'
import { VfxThumb } from '@/components/editorial/vfx-thumb'
import { frameToSeconds, timecode } from '@/lib/cue-sheet'
import { VFX_STATUSES, downloadVfxCsv, editVfxShot, statusStyle, useVfx, type VfxEdit, type VfxShot } from '@/lib/vfx'
import { cn } from '@/lib/utils'
import { ResizableTh, useTableColumns } from '@/lib/table-columns'

const VFX_COLUMNS = {
  still: 150, shot: 170, description: 280, status: 150, vendor: 170, due: 150, in: 120, frames: 80, notes: 260,
} as const
type VfxColumn = keyof typeof VFX_COLUMNS
const VFX_LABELS: Record<VfxColumn, string> = {
  still: '', shot: 'Shot', description: 'Description', status: 'Status', vendor: 'Vendor', due: 'Due',
  in: 'In', frames: 'Frames', notes: 'Notes',
}

type Member = { user_id: string; role: string }
type AssetInfo = { id: string; name: string; latest_version?: { id: string } | null }

export default function VfxPage({ params }: { params: Promise<{ id: string; assetId: string }> }) {
  const { id: projectId, assetId } = React.use(params)
  const { user, isSuperAdmin } = useAuthStore()
  const { data: asset } = useSWR<AssetInfo>(`/assets/${assetId}`, (k: string) => api.get<AssetInfo>(k))
  const { data: members } = useSWR<Member[]>(`/projects/${projectId}/members`, (k: string) => api.get<Member[]>(k))
  const role = effectiveProjectRole(members?.find((m) => m.user_id === user?.id)?.role, isSuperAdmin) ?? 'viewer'
  const canEdit = role === 'owner' || role === 'editor'
  const { list, mutate, isLoading } = useVfx(assetId)
  const [reel, setReel] = React.useState<number | 'all'>('all')
  const cols = useTableColumns('ff:vfx-columns', VFX_COLUMNS as Record<VfxColumn, number>)
  const [status, setStatus] = React.useState<string | 'all'>('all')
  const [error, setError] = React.useState<string | null>(null)
  const imp = list?.import ?? null
  const fps = imp?.fps || 24
  const viewerHref = `/projects/${projectId}/assets/${assetId}`

  const save = async (shot: VfxShot, change: VfxEdit) => {
    setError(null)
    // Every row with this shot ID shows the change at once.
    void mutate(
      (cur) => cur && { ...cur, shots: cur.shots.map((s) => (s.shot_id === shot.shot_id ? { ...s, ...change } : s)) },
      { revalidate: false },
    )
    try {
      await editVfxShot(projectId, shot.shot_id, change)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't save that change")
      void mutate()
    }
  }

  const shots = (list?.shots ?? []).filter(
    (s) => (reel === 'all' || s.reel === reel) && (status === 'all' || s.status === status),
  )
  const reels = Array.from(new Set((list?.shots ?? []).map((s) => s.reel))).sort((a, b) => a - b)
  const vendors = Array.from(new Set((list?.shots ?? []).map((s) => s.vendor.trim()).filter(Boolean))).sort()
  const counts = VFX_STATUSES.map((st) => ({ ...st, n: (list?.shots ?? []).filter((s) => s.status === st.value).length }))

  return (
    <div className="ff-cue-sheet absolute inset-0 overflow-auto bg-bg-primary">
      <div className="mx-auto max-w-[1600px] px-6 py-5">
        <div className="mb-4 flex flex-wrap items-center gap-3 print:hidden">
          <Link href={viewerHref} className="inline-flex items-center gap-1.5 text-sm text-text-secondary hover:text-text-primary">
            <ArrowLeft className="h-4 w-4" /> Back to video
          </Link>
          <div className="flex-1" />
          {canEdit && <ImportAafButton assetId={assetId} hasImport={!!imp} onDone={() => void mutate()} />}
          {canEdit && imp && <TrackPicker assetId={assetId} imp={imp} onDone={() => void mutate()} />}
          {imp && (
            <>
              <Button variant="secondary" size="sm" onClick={() => downloadVfxCsv(asset?.name ?? 'vfx', { import: imp, shots })}>
                <Download className="mr-1.5 h-3.5 w-3.5" /> CSV
              </Button>
              <Button variant="secondary" size="sm" onClick={() => window.print()}>
                <Printer className="mr-1.5 h-3.5 w-3.5" /> Print / PDF
              </Button>
            </>
          )}
        </div>

        <h1 className="text-lg font-semibold text-text-primary">VFX shots</h1>
        <p className="mt-0.5 text-sm text-text-tertiary">
          {asset?.name ?? ''}
          {imp && ` · ${list!.shots.length} shot${list!.shots.length === 1 ? '' : 's'}`}
        </p>
        {error && <p className="mt-3 text-sm text-status-error print:hidden">{error}</p>}

        {!imp && !isLoading && (
          <div className="mt-10 rounded-xl border border-dashed border-border p-10 text-center text-sm text-text-tertiary">
            No VFX list yet. Import the AAF for this cut: each SubCap on your VFX label track becomes a shot, named by its
            text.
          </div>
        )}

        {imp && (
          <div className="mt-4 flex flex-wrap items-center gap-1.5 print:hidden">
            {reels.length > 1 &&
              (['all', ...reels] as const).map((r) => (
                <button
                  key={`r${r}`}
                  type="button"
                  onClick={() => setReel(r)}
                  className={cn(
                    'rounded-full px-3 py-1 text-xs transition-colors',
                    reel === r ? 'bg-accent text-text-inverse' : 'bg-bg-tertiary text-text-secondary hover:bg-bg-hover',
                  )}
                >
                  {r === 'all' ? 'All reels' : `Reel ${r}`}
                </button>
              ))}
            <span className="mx-2 h-4 w-px bg-border" />
            <button
              type="button"
              onClick={() => setStatus('all')}
              className={cn('rounded-full px-3 py-1 text-xs', status === 'all' ? 'bg-accent text-text-inverse' : 'bg-bg-tertiary text-text-secondary hover:bg-bg-hover')}
            >
              All
            </button>
            {counts
              .filter((c) => c.n > 0)
              .map((c) => (
                <button
                  key={c.value || 'none'}
                  type="button"
                  onClick={() => setStatus(c.value)}
                  className={cn('rounded-full px-3 py-1 text-xs', c.className, status === c.value && 'ring-1 ring-white/60')}
                >
                  {c.label} {c.n}
                </button>
              ))}
          </div>
        )}

        <datalist id="ff-vfx-vendor">
          {vendors.map((v) => (
            <option key={v} value={v} />
          ))}
        </datalist>

        {imp && (
          <div className="mt-4 overflow-x-auto rounded-xl border border-border">
            <table className="table-fixed border-collapse text-sm" style={{ width: cols.total + 48 }}>
              <colgroup>
                {(Object.keys(VFX_COLUMNS) as VfxColumn[]).map((k) => (
                  <col key={k} style={{ width: cols.widths[k] }} />
                ))}
                <col style={{ width: 48 }} />
              </colgroup>
              <thead>
                <tr className="bg-bg-secondary text-left text-[11px] uppercase tracking-wider text-text-tertiary">
                  {(Object.keys(VFX_COLUMNS) as VfxColumn[]).map((k) => (
                    <ResizableTh
                      key={k}
                      width={cols.widths[k]}
                      onResize={(px, done) => cols.setWidth(k, px, done)}
                      onReset={() => cols.reset(k)}
                    >
                      {VFX_LABELS[k]}
                    </ResizableTh>
                  ))}
                  <th className="print:hidden" />
                </tr>
              </thead>
              <tbody>
                {shots.map((s) => {
                  const at = frameToSeconds(s.record_in, imp)
                  const st = statusStyle(s.status)
                  return (
                    <tr key={s.key} className="border-t border-border align-top hover:bg-white/[0.02]">
                      <td className="px-3 py-2">
                        <VfxThumb
                          assetId={assetId}
                          versionId={asset?.latest_version?.id}
                          seconds={Math.min(frameToSeconds(s.record_out, imp), at + 0.5)}
                          className="aspect-video w-full"
                        />
                      </td>
                      <td className="px-3 py-2">
                        <div className="font-mono text-[13px] text-text-primary">{s.shot_id}</div>
                        <div className="text-[11px] text-text-tertiary">Reel {s.reel}</div>
                      </td>
                      <td className="px-1 py-1">
                        <Field value={s.description} disabled={!canEdit} onSave={(v) => save(s, { description: v })} />
                      </td>
                      <td className="px-1 py-1.5">
                        {canEdit ? (
                          <select
                            value={s.status}
                            onChange={(e) => save(s, { status: e.target.value })}
                            className={cn('rounded-full border-0 px-2.5 py-1 text-xs outline-none', st.className)}
                          >
                            {VFX_STATUSES.map((o) => (
                              <option key={o.value || 'none'} value={o.value} className="bg-bg-secondary text-text-primary no-underline">
                                {o.label}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span className={cn('rounded-full px-2.5 py-1 text-xs', st.className)}>{st.label}</span>
                        )}
                      </td>
                      <td className="px-1 py-1">
                        <Field value={s.vendor} list="ff-vfx-vendor" disabled={!canEdit} onSave={(v) => save(s, { vendor: v })} />
                      </td>
                      <td className="px-1 py-1">
                        {canEdit ? (
                          <input
                            type="date"
                            value={s.due_date}
                            onChange={(e) => save(s, { due_date: e.target.value })}
                            className="w-full rounded-md border border-transparent bg-transparent px-2 py-1 text-sm text-text-primary outline-none [color-scheme:dark] hover:border-border focus:border-accent"
                          />
                        ) : (
                          <div className="px-2 py-1 text-sm">{s.due_date || '—'}</div>
                        )}
                      </td>
                      <td className="px-3 py-2 font-mono text-xs text-text-secondary">{timecode(s.record_in, fps)}</td>
                      <td className="px-3 py-2 font-mono text-xs text-text-secondary">{s.record_out - s.record_in}</td>
                      <td className="px-1 py-1">
                        <Field value={s.notes} disabled={!canEdit} onSave={(v) => save(s, { notes: v })} />
                      </td>
                      <td className="px-2 py-2 print:hidden">
                        <Link
                          href={`${viewerHref}?t=${at.toFixed(3)}`}
                          title="Play this shot"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-tertiary hover:bg-bg-hover hover:text-text-primary"
                        >
                          <Play className="h-3.5 w-3.5" />
                        </Link>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        {imp && (
          <p className="mt-3 text-xs text-text-tertiary print:hidden">
            Details belong to the shot ID: every place it&apos;s cut in shows them, and so will the next cut&apos;s import.
          </p>
        )}
      </div>
    </div>
  )
}

/** Inline text that saves on blur or Enter. */
function Field({
  value,
  list,
  disabled,
  onSave,
}: {
  value: string
  list?: string
  disabled?: boolean
  onSave: (v: string) => void
}) {
  const [draft, setDraft] = React.useState(value)
  const [seen, setSeen] = React.useState(value)
  if (value !== seen) {
    setSeen(value)
    setDraft(value)
  }
  if (disabled) return <div className="px-2 py-1 text-sm text-text-primary">{value || <span className="text-text-tertiary">—</span>}</div>
  return (
    <input
      value={draft}
      list={list}
      autoComplete="off"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft.trim() !== value) onSave(draft.trim())
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        if (e.key === 'Escape') {
          setDraft(value)
          ;(e.target as HTMLInputElement).blur()
        }
      }}
      className="w-full rounded-md border border-transparent bg-transparent px-2 py-1 text-sm text-text-primary outline-none hover:border-border focus:border-accent focus:bg-bg-secondary"
    />
  )
}
