'use client'

/**
 * VFX pulls (fork): pick the shots (all, one vendor, or ticked), see what
 * the AAF says is under each VFX ID, and save a CMX3600 pull EDL or an
 * Excel pull list.
 */
import * as React from 'react'
import useSWR from 'swr'
import * as Dialog from '@radix-ui/react-dialog'
import { AlertTriangle, Loader2, X } from 'lucide-react'
import { api } from '@/lib/api'
import { downloadAuthed } from '@/lib/tracker-export'
import { Button } from '@/components/ui/button'
import type { VfxShot } from '@/lib/vfx'
import { cn } from '@/lib/utils'

interface PullPreview {
  has_picture: boolean
  picture_in_aaf?: boolean
  shots: number
  events: number
  missing: string[]
  columns: string[]
  rows: (string | number)[][]
}

export function PullsDialog({
  open,
  onOpenChange,
  assetId,
  shots,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  assetId: string
  shots: VfxShot[]
}) {
  const visible = shots.filter((s) => !s.hidden)
  const vendors = Array.from(new Set(visible.map((s) => (s.vendor || '').trim()).filter(Boolean))).sort()
  const [scope, setScope] = React.useState<'all' | 'vendor' | 'some'>('all')
  const [vendor, setVendor] = React.useState('')
  const [picked, setPicked] = React.useState<Set<string>>(new Set())
  const [sort, setSort] = React.useState<'record' | 'source'>('record')
  const [join, setJoin] = React.useState(true)
  const [busy, setBusy] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)

  const params = new URLSearchParams({ sort, join: join ? 'true' : 'false' })
  if (scope === 'vendor' && vendor) params.set('vendor', vendor)
  if (scope === 'some') params.set('keys', Array.from(picked).join(','))
  const ready = scope !== 'some' || picked.size > 0
  const { data, isLoading } = useSWR<PullPreview>(
    open && ready ? `/assets/${assetId}/vfx/pulls?format=json&${params}` : null,
    (k: string) => api.get<PullPreview>(k),
    { revalidateOnFocus: false },
  )

  const save = async (format: 'edl' | 'xlsx') => {
    setBusy(format)
    setError(null)
    try {
      await downloadAuthed(`/assets/${assetId}/vfx/pulls?format=${format}&${params}`, `VFX pulls.${format}`)
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save that")
    } finally {
      setBusy(null)
    }
  }
  const speedChecks = data?.rows.filter((r) => r[11] === 'check' || (typeof r[11] === 'string' && r[11].endsWith('%'))).length ?? 0

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[88vh] w-[min(60rem,96vw)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-border bg-bg-secondary p-5 shadow-2xl">
          <div className="mb-3 flex items-start gap-3">
            <div className="flex-1">
              <Dialog.Title className="text-base font-semibold text-text-primary">VFX pulls</Dialog.Title>
              <Dialog.Description className="mt-1 text-xs text-text-tertiary">
                The source frames under each VFX ID, with handles, from the AAF. A shot over a cut gets one event per clip.
              </Dialog.Description>
            </div>
            <Dialog.Close className="rounded p-1 text-text-tertiary hover:bg-white/10" aria-label="Close">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>

          <div className="mb-3 flex flex-wrap items-center gap-3 text-sm text-text-secondary">
            <label className="flex items-center gap-1.5">
              <input type="radio" className="accent-[var(--accent)]" checked={scope === 'all'} onChange={() => setScope('all')} /> All shots ({visible.length})
            </label>
            {vendors.length > 0 && (
              <label className="flex items-center gap-1.5">
                <input type="radio" className="accent-[var(--accent)]" checked={scope === 'vendor'} onChange={() => setScope('vendor')} /> Vendor
                <select
                  value={vendor}
                  onChange={(e) => {
                    setVendor(e.target.value)
                    setScope('vendor')
                  }}
                  className="rounded-md border border-border bg-bg-tertiary px-1.5 py-1 text-xs text-text-primary"
                >
                  <option value="">Pick…</option>
                  {vendors.map((v) => (
                    <option key={v} value={v}>{v}</option>
                  ))}
                </select>
              </label>
            )}
            <label className="flex items-center gap-1.5">
              <input type="radio" className="accent-[var(--accent)]" checked={scope === 'some'} onChange={() => setScope('some')} /> Chosen shots ({picked.size})
            </label>
            <span className="flex-1" />
            <label className="flex items-center gap-1.5 text-xs" title="A shot made of several pieces of the same clip (frames taken out, reordered, timewarped for a temp) is pulled as one plate covering every frame used, with the pieces listed in the EDL comments">
              <input type="checkbox" className="accent-[var(--accent)]" checked={join} onChange={(e) => setJoin(e.target.checked)} />
              One pull per plate (join recut pieces)
            </label>
            <label className="flex items-center gap-1.5 text-xs">
              Order
              <select value={sort} onChange={(e) => setSort(e.target.value as 'record' | 'source')} className="rounded-md border border-border bg-bg-tertiary px-1.5 py-1 text-text-primary">
                <option value="record">Cut order</option>
                <option value="source">By source (for pulling)</option>
              </select>
            </label>
          </div>

          {scope === 'some' && (
            <div className="mb-3 max-h-36 overflow-auto rounded-lg border border-border p-2">
              <div className="flex flex-wrap gap-1.5">
                {visible.map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    onClick={() => setPicked((cur) => {
                      const n = new Set(cur)
                      if (n.has(s.key)) n.delete(s.key)
                      else n.add(s.key)
                      return n
                    })}
                    className={cn('rounded-md border px-2 py-0.5 font-mono text-xs', picked.has(s.key) ? 'border-accent bg-accent/15 text-text-primary' : 'border-border text-text-secondary hover:bg-white/5')}
                  >
                    {s.shot_id}
                  </button>
                ))}
              </div>
            </div>
          )}

          {data && !data.has_picture && data.picture_in_aaf && (
            <p className="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-200">
              No picture tracks are chosen for pulls. Pick them under Tracks (Picture for pulls).
            </p>
          )}
          {data && !data.has_picture && !data.picture_in_aaf && (
            <p className="mb-3 flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              This cut&apos;s AAF has only the VFX and sound tracks, so there&apos;s nothing to pull from. In Avid, export the AAF again with the
              video tracks (V1 and up) switched on, using Link to media (no media inside), and import it here.
            </p>
          )}
          {data && data.has_picture && data.missing.length > 0 && (
            <p className="mb-2 text-xs text-amber-300">
              No source timecode for {data.missing.join(', ')} (nothing under them, or their media had no timecode in the AAF).
            </p>
          )}
          {data && speedChecks > 0 && (
            <p className="mb-2 text-xs text-amber-300">{speedChecks} event{speedChecks === 1 ? '' : 's'} with a speed change: check the source range.</p>
          )}

          <div className="min-h-[8rem] flex-1 overflow-auto rounded-lg border border-border">
            {isLoading && <p className="flex items-center gap-2 p-3 text-sm text-text-tertiary"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Working out the pulls…</p>}
            {data && data.rows.length > 0 && (
              <table className="w-full min-w-[56rem] border-collapse text-xs">
                <thead className="sticky top-0 bg-bg-secondary">
                  <tr className="text-left text-[10px] uppercase tracking-wider text-text-tertiary">
                    {[0, 1, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((i) => (
                      <th key={i} className="px-2 py-1.5 font-medium">{data.columns[i]}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((r, n) => (
                    <tr key={n} className="border-t border-border/60 font-mono text-text-secondary">
                      {[0, 1, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((i) => (
                        <td key={i} className={cn('whitespace-nowrap px-2 py-1', i === 0 && 'text-text-primary', r[i] === 'check' && 'text-amber-300')}>{String(r[i] ?? '')}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {data && data.rows.length === 0 && data.has_picture && <p className="p-3 text-sm text-text-tertiary">No shots to pull.</p>}
          </div>

          {error && <p className="mt-2 text-sm text-status-error">{error}</p>}
          <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
            <span className="mr-auto text-xs text-text-tertiary">
              {data ? `${data.events} event${data.events === 1 ? '' : 's'} · ${data.shots} shot${data.shots === 1 ? '' : 's'}` : ''}
            </span>
            <Button variant="secondary" size="sm" disabled={!data?.has_picture || !data.events || !!busy} onClick={() => save('xlsx')}>
              {busy === 'xlsx' && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />} Pull list (.xlsx)
            </Button>
            <Button size="sm" disabled={!data?.has_picture || !data.events || !!busy} onClick={() => save('edl')}>
              {busy === 'edl' && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />} Pull EDL (.edl)
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
