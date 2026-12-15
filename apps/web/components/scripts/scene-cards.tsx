'use client'

/** Scene board (fork): a card per scene with its synopsis, colour, length and
 *  who speaks in it, in rows for acts or sequences. Drag a card to move the
 *  whole scene; click its heading to go to it. Filter by character or colour
 *  to see a storyline's thread through the script. */
import * as React from 'react'
import { SquareSplitVertical, X } from 'lucide-react'
import { displayNumbers, shown, type ScriptElement } from '@/lib/screenplay'
import { moveScene, sceneBlocks, type SceneBlock } from '@/lib/screenplay-tools'
import { cn } from '@/lib/utils'

export const CARD_COLORS = ['#ef4444', '#f59e0b', '#eab308', '#22c55e', '#06b6d4', '#3b82f6', '#a855f7', '#ec4899']

type Card = { n: number; b: SceneBlock; h: ScriptElement; who: string[] }

function speakers(elements: ScriptElement[], b: SceneBlock): string[] {
  const out = new Set<string>()
  for (const e of elements.slice(b.start + 1, b.end)) {
    if (e.type !== 'character') continue
    const name = shown(e).replace(/\s*\((?:V\.?O\.?|O\.?S\.?|O\.?C\.?|CONT'D|CONT’D)\)\s*/gi, ' ').replace(/\s*\^$/, '').trim()
    if (name) out.add(name)
  }
  return [...out]
}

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
  const [who, setWho] = React.useState('')
  const [hue, setHue] = React.useState<string | null>(null)
  const setHeading = (i: number, change: Partial<ScriptElement>) => onChange(elements.map((e, k) => (k === i ? { ...e, ...change } : e)))

  const cards: Card[] = []
  blocks.forEach((b, n) => {
    if (b.heading) cards.push({ n, b, h: b.heading, who: speakers(elements, b) })
  })
  // Rows: a new one at each heading that starts an act or sequence.
  const lanes: { name: string; at: number | null; cards: Card[] }[] = []
  for (const c of cards) {
    if (!lanes.length || c.h.lane != null) lanes.push({ name: c.h.lane ?? '', at: c.h.lane != null ? c.b.start : null, cards: [] })
    lanes[lanes.length - 1].cards.push(c)
  }
  const everyone = [...new Set(cards.flatMap((c) => c.who))].sort()
  const usedColors = CARD_COLORS.filter((c) => cards.some((x) => x.h.color === c))
  const matches = (c: Card) => (!who || c.who.includes(who)) && (!hue || c.h.color === hue)
  const filtering = !!who || !!hue
  const shownCount = cards.filter(matches).length

  const drop = () => {
    if (dragging === null || over === null) return
    // Dropped at the front of a row: the moved scene opens that row.
    const target = blocks[over]?.heading
    const moved = blocks[dragging]?.heading
    let next = moveScene(elements, dragging, over)
    if (target && moved && target.lane != null && target.id !== moved.id) {
      const name = target.lane
      next = next.map((e) => (e.id === moved.id ? { ...e, lane: name } : e.id === target.id ? { ...e, lane: null } : e))
    }
    onChange(next)
  }

  const card = (c: Card, first: boolean) => {
    const { n, b, h } = c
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
          drop()
          setDragging(null)
          setOver(null)
        }}
        className={cn(
          'group relative flex min-h-[10rem] flex-col rounded-lg border border-white/10 bg-[#fbfaf7] p-3 text-[#111] shadow transition-opacity',
          dragging === n && 'opacity-40',
          over === n && dragging !== n && 'ring-2 ring-accent ring-offset-2 ring-offset-transparent',
          filtering && !matches(c) && 'opacity-25',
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
        {c.who.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {c.who.slice(0, 6).map((w) => (
              <button
                key={w}
                type="button"
                onClick={() => setWho((cur) => (cur === w ? '' : w))}
                className={cn('rounded px-1 text-[10px] font-medium uppercase', who === w ? 'bg-black text-white' : 'bg-black/[0.06] text-black/60 hover:bg-black/10')}
              >
                {w}
              </button>
            ))}
            {c.who.length > 6 && <span className="text-[10px] text-black/40">+{c.who.length - 6}</span>}
          </div>
        )}
        <div className="mt-2 flex items-center gap-1">
          {canEdit &&
            CARD_COLORS.map((col) => (
              <button
                key={col}
                type="button"
                aria-label="Card colour"
                onClick={() => setHeading(b.start, { color: h.color === col ? null : col })}
                className={cn('h-3.5 w-3.5 rounded-full', h.color === col && 'ring-2 ring-black/40 ring-offset-1')}
                style={{ background: col }}
              />
            ))}
          {canEdit && !first && (
            <button
              type="button"
              title="Start a new act or sequence with this scene"
              onClick={() => setHeading(b.start, { lane: '' })}
              className="ml-1 hidden rounded p-0.5 text-black/40 hover:bg-black/10 hover:text-black group-hover:block"
            >
              <SquareSplitVertical className="h-3.5 w-3.5" />
            </button>
          )}
          <span className="ml-auto text-[11px] text-black/45">{pages <= 1 ? `p${pageOf[b.start]}` : `pp${pageOf[b.start]}–${pageOf[b.end - 1]}`}</span>
        </div>
      </div>
    )
  }

  const grid = 'grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4'
  return (
    <div className="p-4">
      {cards.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2 text-xs text-text-secondary">
          <select value={who} onChange={(e) => setWho(e.target.value)} className="rounded-md border border-border bg-bg-tertiary px-2 py-1 text-xs text-text-primary">
            <option value="">Everyone</option>
            {everyone.map((w) => (
              <option key={w} value={w}>
                {w}
              </option>
            ))}
          </select>
          {usedColors.map((col) => (
            <button
              key={col}
              type="button"
              aria-label="Only this colour"
              aria-pressed={hue === col}
              onClick={() => setHue((cur) => (cur === col ? null : col))}
              className={cn('h-4 w-4 rounded-full', hue === col && 'ring-2 ring-white/70 ring-offset-1 ring-offset-transparent')}
              style={{ background: col }}
            />
          ))}
          {filtering && (
            <>
              <span className="text-text-tertiary">
                {shownCount} of {cards.length} scenes
              </span>
              <button type="button" onClick={() => { setWho(''); setHue(null) }} className="inline-flex items-center gap-0.5 rounded px-1 text-text-tertiary hover:text-text-primary">
                <X className="h-3 w-3" /> Clear
              </button>
            </>
          )}
          {canEdit && lanes.length === 1 && <span className="ml-auto text-text-tertiary">Hover a card and use its split button to start an act there.</span>}
        </div>
      )}
      {lanes.length > 1
        ? lanes.map((lane, k) => {
            const pagesIn = lane.cards.length ? pageOf[lane.cards[lane.cards.length - 1].b.end - 1] - pageOf[lane.cards[0].b.start] + 1 : 0
            return (
              <section key={lane.cards[0]?.h.id ?? k} className="mb-6">
                <div className="mb-2 flex items-center gap-2 border-b border-white/10 pb-1">
                  {canEdit && lane.at !== null ? (
                    <input
                      value={lane.name}
                      onChange={(e) => setHeading(lane.at!, { lane: e.target.value })}
                      placeholder={`Act ${k + 1}`}
                      className="min-w-0 bg-transparent text-sm font-semibold text-text-primary placeholder:text-text-tertiary focus:outline-none"
                    />
                  ) : (
                    <span className="text-sm font-semibold text-text-primary">{lane.name || `Act ${k + 1}`}</span>
                  )}
                  <span className="text-[11px] text-text-tertiary">
                    {lane.cards.length} scenes · ~{pagesIn} pp
                  </span>
                  {canEdit && lane.at !== null && (
                    <button type="button" title="Join this row to the one before" onClick={() => setHeading(lane.at!, { lane: null })} className="ml-auto rounded p-0.5 text-text-tertiary hover:bg-bg-hover hover:text-text-primary">
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <div className={grid}>{lane.cards.map((c, i) => card(c, i === 0))}</div>
              </section>
            )
          })
        : <div className={grid}>{cards.map((c, i) => card(c, i === 0))}</div>}
      {cards.length === 0 && <p className="text-sm text-text-tertiary">Add scene headings to see cards.</p>}
    </div>
  )
}
