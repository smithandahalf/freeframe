'use client'

/** Index cards (fork): a card per scene with its synopsis and colour. Drag a
 *  card to move the whole scene; click its heading to go to it. */
import * as React from 'react'
import { displayNumbers, type ScriptElement } from '@/lib/screenplay'
import { moveScene, sceneBlocks } from '@/lib/screenplay-tools'
import { cn } from '@/lib/utils'

export const CARD_COLORS = ['#ef4444', '#f59e0b', '#eab308', '#22c55e', '#06b6d4', '#3b82f6', '#a855f7', '#ec4899']

export function SceneCards({
  elements,
  locked,
  pageOf,
  canEdit,
  onChange,
  onOpen,
}: {
  elements: ScriptElement[]
  locked: boolean
  pageOf: number[]
  canEdit: boolean
  onChange: (next: ScriptElement[]) => void
  onOpen: (id: string) => void
}) {
  const blocks = sceneBlocks(elements)
  const nums = displayNumbers({ elements, locked })
  const [dragging, setDragging] = React.useState<number | null>(null)
  const [over, setOver] = React.useState<number | null>(null)
  const setHeading = (i: number, change: Partial<ScriptElement>) =>
    onChange(elements.map((e, k) => (k === i ? { ...e, ...change } : e)))

  return (
    <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {blocks.map((b, n) => {
        const h = b.heading
        if (!h) return null
        const pages = pageOf[b.end - 1] - pageOf[b.start] + 1
        const firstAction = elements.slice(b.start + 1, b.end).find((e) => e.type === 'action')?.text ?? ''
        return (
          <div
            key={h.id}
            draggable={canEdit}
            onDragStart={(e) => {
              setDragging(n)
              e.dataTransfer.effectAllowed = 'move'
            }}
            onDragEnd={() => {
              setDragging(null)
              setOver(null)
            }}
            onDragOver={(e) => {
              if (dragging === null) return
              e.preventDefault()
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
              setOver(e.clientX < r.left + r.width / 2 ? n : n + 1)
            }}
            onDrop={(e) => {
              e.preventDefault()
              if (dragging !== null && over !== null) onChange(moveScene(elements, dragging, over))
              setDragging(null)
              setOver(null)
            }}
            className={cn(
              'relative flex min-h-[10rem] flex-col rounded-lg border border-white/10 bg-[#fbfaf7] p-3 text-[#111] shadow',
              dragging === n && 'opacity-40',
              over === n && dragging !== n && 'ring-2 ring-accent ring-offset-2 ring-offset-transparent',
              canEdit && 'cursor-grab',
            )}
            style={{ borderTop: `6px solid ${h.color ?? '#d4d4d8'}` }}
          >
            <button type="button" onClick={() => onOpen(h.id)} className="text-left font-mono text-[12px] font-bold uppercase hover:underline" style={{ fontFamily: '"Courier Prime", "Courier New", monospace' }}>
              <span className="mr-2 text-black/50">{nums.get(b.start)}</span>
              <span className={cn(h.omitted && 'line-through')}>{h.omitted ? `OMITTED: ${h.text}` : h.text || 'Untitled scene'}</span>
            </button>
            <textarea
              value={h.synopsis ?? ''}
              readOnly={!canEdit}
              placeholder={firstAction.slice(0, 140) || 'What happens in this scene'}
              onChange={(e) => setHeading(b.start, { synopsis: e.target.value })}
              rows={4}
              className="mt-2 w-full flex-1 resize-none bg-transparent text-[13px] leading-snug outline-none placeholder:italic placeholder:text-black/35"
            />
            <div className="mt-2 flex items-center gap-1">
              {canEdit &&
                CARD_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label="Card colour"
                    onClick={() => setHeading(b.start, { color: h.color === c ? null : c })}
                    className={cn('h-3.5 w-3.5 rounded-full', h.color === c && 'ring-2 ring-black/40 ring-offset-1')}
                    style={{ background: c }}
                  />
                ))}
              <span className="ml-auto text-[11px] text-black/45">{pages <= 1 ? `p${pageOf[b.start]}` : `pp${pageOf[b.start]}–${pageOf[b.end - 1]}`}</span>
            </div>
          </div>
        )
      })}
      {blocks.every((b) => !b.heading) && <p className="text-sm text-text-tertiary">Add scene headings to see cards.</p>}
    </div>
  )
}
