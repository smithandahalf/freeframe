'use client'

/** Reports (fork): who speaks how much, where scenes are set, and the scene
 *  list with lengths in eighths. Each one downloads as CSV. */
import * as React from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Download, X } from 'lucide-react'
import { downloadText, type ScreenplayDoc } from '@/lib/screenplay'
import { reports, toCsv } from '@/lib/screenplay-tools'
import { cn } from '@/lib/utils'

const eighths = (n: number) => {
  const w = Math.floor(n / 8)
  const r = n % 8
  return `${w || ''}${w && r ? ' ' : ''}${r ? `${r}/8` : ''}` || '0'
}

export function ReportsDialog({ open, onOpenChange, doc, title }: { open: boolean; onOpenChange: (o: boolean) => void; doc: ScreenplayDoc | null; title: string }) {
  const [tab, setTab] = React.useState<'characters' | 'locations' | 'scenes'>('characters')
  const r = React.useMemo(() => (doc ? reports(doc) : null), [doc])
  const table: { head: string[]; rows: (string | number)[][] } = !r
    ? { head: [], rows: [] }
    : tab === 'characters'
      ? { head: ['Character', 'Speeches', 'Words', 'Scenes', 'First in'], rows: r.characters.map((c) => [c.name, c.speeches, c.words, c.scenes, c.first]) }
      : tab === 'locations'
        ? { head: ['Location', 'Scenes', 'INT/EXT', 'Times'], rows: r.locations.map((l) => [l.location, l.scenes, l.ie, l.times]) }
        : {
            head: ['#', 'Heading', 'INT/EXT', 'Location', 'Time', 'Pages', 'Characters'],
            rows: r.scenes.map((s) => [s.number, s.omitted ? `${s.heading} (OMITTED)` : s.heading, s.ie, s.location, s.time, eighths(s.eighths), s.characters.join(', ')]),
          }
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[85vh] w-[min(52rem,96vw)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-border bg-bg-secondary p-5 shadow-2xl">
          <div className="mb-3 flex items-center gap-3">
            <Dialog.Title className="flex-1 text-base font-semibold text-text-primary">Reports</Dialog.Title>
            <Dialog.Description className="sr-only">Characters, locations and scenes</Dialog.Description>
            <button
              type="button"
              onClick={() => downloadText(toCsv([table.head, ...table.rows]), `${title} ${tab}.csv`, 'text/csv')}
              className="inline-flex items-center gap-1 text-xs text-accent hover:underline"
            >
              <Download className="h-3.5 w-3.5" /> CSV
            </button>
            <Dialog.Close className="rounded p-1 text-text-tertiary hover:bg-white/10" aria-label="Close"><X className="h-4 w-4" /></Dialog.Close>
          </div>
          <div className="mb-3 flex gap-1">
            {(['characters', 'locations', 'scenes'] as const).map((t) => (
              <button key={t} type="button" onClick={() => setTab(t)} className={cn('rounded-md px-3 py-1 text-sm capitalize', tab === t ? 'bg-white/10 text-text-primary' : 'text-text-tertiary hover:bg-white/5')}>
                {t}
              </button>
            ))}
          </div>
          <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border">
            <table className="w-full border-collapse text-sm">
              <thead className="sticky top-0 bg-bg-secondary">
                <tr className="text-left text-[11px] uppercase tracking-wider text-text-tertiary">
                  {table.head.map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}
                </tr>
              </thead>
              <tbody>
                {table.rows.map((row, n) => (
                  <tr key={n} className="border-t border-border/60">
                    {row.map((v, k) => <td key={k} className={cn('px-3 py-1.5 text-text-secondary', k === 0 && 'font-medium text-text-primary')}>{v}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
            {table.rows.length === 0 && <p className="p-3 text-sm text-text-tertiary">Nothing yet.</p>}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
