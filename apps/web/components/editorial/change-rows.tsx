'use client'

/**
 * The picture change list's rows (fork), shared by the Picture changes page
 * and a tracker link's Picture changes tab.
 */
import * as React from 'react'
import { Layers } from 'lucide-react'
import { timecode } from '@/lib/cue-sheet'
import { DIFF_KIND, eventName, srcText, trimText, type CutDiff, type DiffChange } from '@/lib/cut-diff'
import { cn } from '@/lib/utils'

/** Every column, in the page's default order. */
export const CHANGE_COLS = ['change', 'new', 'clip', 'was', 'trim', 'shift', 'vfx', 'music']

export function Chip({ on, onClick, className, children }: { on: boolean; onClick: () => void; className?: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn('rounded-full px-2.5 py-0.5 text-xs', className ?? 'bg-bg-tertiary text-text-secondary hover:bg-bg-hover', on && 'ring-1 ring-white/60')}
    >
      {children}
    </button>
  )
}

/** A replaced change in plain words (fork): what the same place in the cut
 *  shows now instead. */
export function replacedSays(c: DiffChange): string {
  const o = c.old
  const n = c.new
  if (!o || !n) return ''
  const same = eventName(o).toLowerCase() === eventName(n).toLowerCase()
  const len = n.rec_out - n.rec_in
  const frames = `${len} frame${len === 1 ? '' : 's'}`
  if (same && o.src_in !== null && n.src_in !== null) {
    const by = n.src_in - o.src_in
    const fps = n.src_fps || 24
    const amount = Math.abs(by) >= fps ? `${(Math.abs(by) / fps).toFixed(1)} s` : `${Math.abs(by)} frame${Math.abs(by) === 1 ? '' : 's'}`
    return `Same clip, a different part of it: ${amount} ${by > 0 ? 'later' : 'earlier'} in the source (${frames} here).`
  }
  if (same) return `Same clip name, but its source doesn't line up with before (${frames} here).`
  return `A different shot in the same place (${frames} here).`
}

export function ChangeRow({ n, c, d, on, onShow, cols }: { n: number; c: DiffChange; d: CutDiff; on: boolean; onShow: () => void; cols: string[] }) {
  const k = DIFF_KIND[c.kind]
  const tc = (f: number, fps: number) => timecode(f, fps)
  // In the desk layout each cell has a single line. Keep its full value
  // available without making a click or hover change the row height.
  const newDetail = c.new ? [eventName(c.new), srcText(c.new), c.new.tape, c.new.track,
    c.overlay && c.new.effects.join(', ')].filter(Boolean).join(' · ') : undefined
  const oldDetail = c.old ? [eventName(c.old), tc(c.old.rec_in, d.from.fps) + '–' + tc(c.old.rec_out, d.from.fps),
    srcText(c.old), c.old.track, c.kind === 'replaced' && c.new && replacedSays(c)].filter(Boolean).join(' · ') : undefined
  return (
    <tr
      data-change-row={n}
      onClick={onShow}
      title="Show this change in both cuts"
      className={cn('cursor-pointer scroll-mt-[calc(var(--ff-players-h,0px)+2.5rem)] border-t border-border align-top hover:bg-white/[0.03]', on && 'bg-accent-muted')}
    >
      <td className="px-3 py-2 text-text-tertiary">{n}</td>
      {cols.map((col) => ({
        change: (
          <td key="change" title={[k.label, c.overlay && 'overlay', c.over && `over ${c.over}`].filter(Boolean).join(' · ')} className="px-3 py-2">
          <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-medium', k.className)}>{k.label}</span>
          {c.overlay && <div className="mt-1 text-[11px] text-text-tertiary">overlay</div>}
          {c.over && <div className="mt-1 text-[11px] text-text-tertiary">over {c.over}</div>}
        </td>
        ),
        new: (
          <td key="new" title={c.new ? tc(c.new.rec_in, d.to.fps) + '–' + tc(c.new.rec_out, d.to.fps) : 'at ' + tc(c.at, d.to.fps)} className="px-3 py-2 font-mono text-xs text-text-secondary">
          {c.new ? (
            <>
              {tc(c.new.rec_in, d.to.fps)}
              <div className="text-text-tertiary">{tc(c.new.rec_out, d.to.fps)}</div>
            </>
          ) : (
            <span className="text-text-tertiary">at {tc(c.at, d.to.fps)}</span>
          )}
        </td>
        ),
        clip: (
          <td key="clip" title={newDetail} className="px-3 py-2">
          {c.new ? (
            <>
              <div className="max-w-[18rem] truncate text-text-primary" title={newDetail}>
                {eventName(c.new)}
              </div>
              <div className="font-mono text-[11px] text-text-tertiary">
                {srcText(c.new)}
                {c.new.tape ? ` · ${c.new.tape}` : ''}
                {c.new.track ? ` · ${c.new.track}` : ''}
              </div>
              {c.overlay && (
                <div className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-sky-300" title={c.new.effects.join(', ')}>
                  <Layers className="h-3 w-3" /> Over the picture ({c.new.effects[0] ?? 'see-through'})
                </div>
              )}
            </>
          ) : (
            <span className="text-text-tertiary">—</span>
          )}
        </td>
        ),
        was: (
          <td key="was" title={oldDetail} className="px-3 py-2">
          {c.old ? (
            <>
              <div className={cn('max-w-[16rem] truncate', c.kind === 'removed' || c.kind === 'replaced' ? 'text-text-secondary line-through decoration-red-400/60' : 'text-text-secondary')} title={oldDetail}>
                {eventName(c.old)}
              </div>
              <div className="font-mono text-[11px] text-text-tertiary">
                {tc(c.old.rec_in, d.from.fps)}–{tc(c.old.rec_out, d.from.fps)}
              </div>
              {/* What it used to show (fork): its source timecode and track, as the Clip column has. */}
              <div className="font-mono text-[11px] text-text-tertiary">
                {srcText(c.old)}
                {c.old.track ? ` · ${c.old.track}` : ''}
              </div>
              {c.kind === 'replaced' && c.new && <div className="mt-0.5 text-[11px] text-amber-200">{replacedSays(c)}</div>}
            </>
          ) : (
            <span className="text-text-tertiary">—</span>
          )}
        </td>
        ),
        trim: (
          <td key="trim" title={trimText(c)} className="whitespace-nowrap px-3 py-2 font-mono text-xs text-text-secondary">{trimText(c)}</td>
        ),
        shift: (
          <td key="shift" className="whitespace-nowrap px-3 py-2 font-mono text-xs text-text-tertiary">{c.shift ? `${c.shift > 0 ? '+' : ''}${c.shift}` : ''}</td>
        ),
        vfx: (
          <td key="vfx" title={c.vfx.join(' ')} className="px-3 py-2 font-mono text-xs text-accent">{c.vfx.join(' ')}</td>
        ),
        music: (
          <td key="music" title={c.music.join(' ')} className="px-3 py-2 font-mono text-xs text-text-secondary">{c.music.join(' ')}</td>
        ),
      } as Record<string, React.ReactNode>)[col])}
    </tr>
  )
}
