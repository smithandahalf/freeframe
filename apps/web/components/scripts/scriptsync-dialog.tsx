'use client'

/**
 * Pick scenes (fork): the whole script, or the ones you tick (Shift-click
 * ticks a run). Used to export for Avid ScriptSync and to print sides.
 */
import * as React from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { displayNumbers, downloadText, scriptSyncName, toScriptSync, type ScreenplayDoc } from '@/lib/screenplay'
import { cn } from '@/lib/utils'

export function ScenesDialog({
  open,
  onOpenChange,
  doc,
  current,
  title,
  description,
  action,
  allowAll = true,
  onAction,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  doc: ScreenplayDoc | null
  /** The heading index of the scene the cursor is in, if any. */
  current?: number | null
  title: string
  description: string
  action: string
  allowAll?: boolean
  /** `pick` undefined: the whole script. Indexes of scene headings. */
  onAction: (pick: Set<number> | undefined, names: string[]) => void
}) {
  const scenes = React.useMemo(() => {
    if (!doc) return []
    const nums = displayNumbers(doc)
    return doc.elements.flatMap((e, i) => (e.type === 'scene' ? [{ i, num: nums.get(i) ?? '', heading: e.text, omitted: !!e.omitted }] : []))
  }, [doc])
  const [mode, setMode] = React.useState<'all' | 'some'>(allowAll ? 'all' : 'some')
  const [picked, setPicked] = React.useState<Set<number>>(new Set())
  const [anchor, setAnchor] = React.useState<number | null>(null)

  const toggle = (i: number, shift: boolean) => {
    setMode('some')
    setPicked((cur) => {
      const next = new Set(cur)
      const on = !cur.has(i)
      if (shift && anchor !== null) {
        const a = scenes.findIndex((s) => s.i === anchor)
        const b = scenes.findIndex((s) => s.i === i)
        for (const s of scenes.slice(Math.min(a, b), Math.max(a, b) + 1)) {
          if (on) next.add(s.i)
          else next.delete(s.i)
        }
      } else if (on) next.add(i)
      else next.delete(i)
      return next
    })
    setAnchor(i)
  }

  const run = () => {
    const some = mode === 'some'
    onAction(some ? picked : undefined, scenes.filter((s) => picked.has(s.i)).map((s) => s.num))
    onOpenChange(false)
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[85vh] w-[min(34rem,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-border bg-bg-secondary p-5 shadow-2xl">
          <div className="mb-3 flex items-start gap-3">
            <div className="flex-1">
              <Dialog.Title className="text-base font-semibold text-text-primary">{title}</Dialog.Title>
              <Dialog.Description className="mt-1 text-xs text-text-tertiary">{description}</Dialog.Description>
            </div>
            <Dialog.Close className="rounded p-1 text-text-tertiary hover:bg-white/10" aria-label="Close">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>
          <div className="mb-2 flex flex-wrap gap-2 text-sm">
            {allowAll && (
              <label className="flex items-center gap-1.5 text-text-secondary">
                <input type="radio" className="accent-[var(--accent)]" checked={mode === 'all'} onChange={() => setMode('all')} />
                Whole script
              </label>
            )}
            <label className="flex items-center gap-1.5 text-text-secondary">
              <input type="radio" className="accent-[var(--accent)]" checked={mode === 'some'} onChange={() => setMode('some')} />
              Chosen scenes ({picked.size})
            </label>
            <span className="flex-1" />
            {current !== null && current !== undefined && (
              <button type="button" className="text-xs text-accent hover:underline" onClick={() => { setMode('some'); setPicked(new Set([current])); setAnchor(current) }}>
                This scene
              </button>
            )}
            <button type="button" className="text-xs text-accent hover:underline" onClick={() => { setMode('some'); setPicked(new Set(scenes.map((s) => s.i))) }}>
              All
            </button>
            <button type="button" className="text-xs text-accent hover:underline" onClick={() => setPicked(new Set())}>
              None
            </button>
          </div>
          <div className={cn('min-h-0 flex-1 overflow-auto rounded-lg border border-border', mode === 'all' && 'opacity-60')}>
            {scenes.length === 0 && <p className="p-3 text-sm text-text-tertiary">No scene headings yet.</p>}
            {scenes.map((s) => (
              <label key={s.i} className="flex cursor-pointer items-center gap-2 border-b border-border/60 px-3 py-1.5 text-sm last:border-0 hover:bg-white/5">
                <input
                  type="checkbox"
                  className="accent-[var(--accent)]"
                  checked={picked.has(s.i)}
                  onChange={() => undefined}
                  onClick={(e) => toggle(s.i, e.shiftKey)}
                />
                <span className="w-10 shrink-0 font-mono text-xs text-text-tertiary">{s.num}</span>
                <span className={cn('truncate font-mono text-[13px] uppercase text-text-primary', s.omitted && 'text-text-tertiary line-through')}>{s.heading}</span>
              </label>
            ))}
          </div>
          <p className="mt-2 text-[11px] text-text-tertiary">Shift-click to tick a run of scenes.</p>
          <div className="mt-3 flex justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button size="sm" onClick={run} disabled={!doc || (mode === 'some' && picked.size === 0)}>{action}</Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export function ScriptSyncDialog({
  open,
  onOpenChange,
  doc,
  title,
  current,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  doc: ScreenplayDoc | null
  title: string
  current?: number | null
}) {
  return (
    <ScenesDialog
      open={open}
      onOpenChange={onOpenChange}
      doc={doc}
      current={current}
      title="Export for Avid ScriptSync"
      description="Plain text with layout (ASCII, Courier indents). In Media Composer: File › New › New Script, pick the .txt."
      action="Save .txt"
      onAction={(pick, nums) => {
        if (!doc) return
        const suffix = pick ? (nums.length === 1 ? ` Sc ${nums[0]}` : ` Sc ${nums[0]}-${nums[nums.length - 1]}`) : ''
        downloadText(toScriptSync(doc, pick), scriptSyncName(title, suffix), 'text/plain')
      }}
    />
  )
}
