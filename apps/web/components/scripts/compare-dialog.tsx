'use client'

/** Compare drafts (fork): what changed between a saved draft and now, line
 *  by line. Unchanged stretches fold away, with a line either side. */
import * as React from 'react'
import useSWR from 'swr'
import * as Dialog from '@radix-ui/react-dialog'
import { Loader2, X } from 'lucide-react'
import { api } from '@/lib/api'
import { shown, type ScreenplayDoc, type ScreenplayVersion, type ScriptElement } from '@/lib/screenplay'
import { diffDrafts, type DiffRow } from '@/lib/screenplay-tools'
import { cn } from '@/lib/utils'

export function CompareDialog({
  open,
  onOpenChange,
  sid,
  versions,
  current,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  sid: string
  versions: ScreenplayVersion[]
  current: ScriptElement[]
}) {
  const [vid, setVid] = React.useState<string>('')
  const chosen = vid || versions[0]?.id || ''
  const { data, isLoading } = useSWR<{ doc: ScreenplayDoc }>(open && chosen ? `/screenplays/${sid}/versions/${chosen}` : null, (k: string) =>
    api.get<{ doc: ScreenplayDoc }>(k),
  )
  const rows = React.useMemo(() => (data ? diffDrafts(data.doc.elements ?? [], current) : []), [data, current])
  const counts = rows.reduce((a, r) => ({ ...a, [r.kind]: (a[r.kind] ?? 0) + 1 }), {} as Record<string, number>)
  // Fold unchanged runs, keeping one line of context each side.
  const view: (DiffRow | { kind: 'fold'; n: number })[] = []
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].kind !== 'same') {
      view.push(rows[i])
      continue
    }
    let j = i
    while (j < rows.length && rows[j].kind === 'same') j++
    const run = j - i
    if (run <= 3) rows.slice(i, j).forEach((r) => view.push(r))
    else {
      if (i > 0) view.push(rows[i])
      view.push({ kind: 'fold', n: run - (i > 0 ? 1 : 0) - (j < rows.length ? 1 : 0) })
      if (j < rows.length) view.push(rows[j - 1])
    }
    i = j - 1
  }
  const line = (e: ScriptElement | undefined) => (e ? shown(e) : '')
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[88vh] w-[min(56rem,96vw)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-border bg-bg-secondary p-5 shadow-2xl">
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <Dialog.Title className="text-base font-semibold text-text-primary">Compare drafts</Dialog.Title>
            <Dialog.Description className="sr-only">Changes between a saved draft and the current script</Dialog.Description>
            <select value={chosen} onChange={(e) => setVid(e.target.value)} className="rounded-md border border-border bg-bg-tertiary px-2 py-1 text-sm text-text-primary">
              {versions.map((v) => (
                <option key={v.id} value={v.id}>{v.label}{v.created_at ? ` (${new Date(v.created_at).toLocaleDateString()})` : ''}</option>
              ))}
            </select>
            <span className="text-sm text-text-tertiary">→ now</span>
            <span className="flex-1" />
            {data && (
              <span className="text-xs text-text-tertiary">
                <span className="text-emerald-400">+{counts.added ?? 0}</span> · <span className="text-red-400">−{counts.removed ?? 0}</span> · <span className="text-amber-300">~{counts.changed ?? 0}</span>
              </span>
            )}
            <Dialog.Close className="rounded p-1 text-text-tertiary hover:bg-white/10" aria-label="Close"><X className="h-4 w-4" /></Dialog.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border bg-bg-primary p-3 font-mono text-[13px] leading-snug" style={{ fontFamily: '"Courier Prime", "Courier New", Courier, monospace' }}>
            {!versions.length && <p className="text-sm text-text-tertiary">Save a draft first (Drafts › Save draft), then compare.</p>}
            {isLoading && <p className="flex items-center gap-2 text-sm text-text-tertiary"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Comparing…</p>}
            {data && rows.every((r) => r.kind === 'same') && <p className="text-sm text-text-tertiary">No changes.</p>}
            {data &&
              view.map((r, n) =>
                r.kind === 'fold' ? (
                  <p key={n} className="my-1 text-center text-[11px] text-text-tertiary">… {r.n} unchanged …</p>
                ) : (
                  <div
                    key={n}
                    className={cn(
                      'whitespace-pre-wrap rounded px-2 py-0.5',
                      r.kind === 'added' && 'bg-emerald-500/10 text-emerald-200',
                      r.kind === 'removed' && 'bg-red-500/10 text-red-300 line-through',
                      r.kind === 'same' && 'text-text-tertiary',
                    )}
                  >
                    {r.kind === 'changed' ? (
                      <>
                        <span className="block bg-red-500/10 text-red-300 line-through">{line(r.old)}</span>
                        <span className="block bg-emerald-500/10 text-emerald-200">{line(r.new)}</span>
                      </>
                    ) : (
                      line(r.new ?? r.old)
                    )}
                  </div>
                ),
              )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
