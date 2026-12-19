'use client'

/**
 * Rows you can drag taller (fork), as in a spreadsheet: drag a row's bottom
 * edge, double-click it for its usual height. Remembered per list in this
 * browser. A taller row's text fields wrap and fill it.
 */
import * as React from 'react'

/** The row's height set by hand, for the fields in it; null: its usual. */
export const RowHeight = React.createContext<number | null>(null)

export function useRowHeights(storageKey: string) {
  const [heights, setHeights] = React.useState<Record<string, number>>(() => {
    if (typeof window === 'undefined') return {}
    try {
      return JSON.parse(localStorage.getItem(storageKey) || '{}')
    } catch {
      return {}
    }
  })
  const save = (next: Record<string, number>) => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
    } catch {
      // private mode: sized for now, not remembered
    }
  }
  const set = (row: string, px: number | null, done: boolean) => {
    const next = { ...heights }
    if (px === null) delete next[row]
    else next[row] = Math.round(px)
    setHeights(next)
    if (done) save(next)
  }
  return { get: (row: string): number | null => heights[row] ?? null, set }
}

/** The edge along the bottom of a row (in its first cell, which is
 *  `relative`), as wide as the table. */
export function RowGrip({ width, onChange }: { width: number; onChange: (px: number | null, done: boolean) => void }) {
  return (
    <span
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize this row"
      title="Drag to make this row taller · double-click for its usual height"
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => {
        e.preventDefault()
        e.stopPropagation()
        const el = e.currentTarget
        const row = el.closest('tr')
        const h0 = row?.getBoundingClientRect().height ?? 40
        const y0 = e.clientY
        const clamp = (y: number) => Math.max(28, Math.min(800, h0 + y - y0))
        el.setPointerCapture(e.pointerId)
        const move = (ev: PointerEvent) => onChange(clamp(ev.clientY), false)
        const up = (ev: PointerEvent) => {
          onChange(clamp(ev.clientY), true)
          el.removeEventListener('pointermove', move)
          el.removeEventListener('pointerup', up)
        }
        el.addEventListener('pointermove', move)
        el.addEventListener('pointerup', up)
      }}
      onDoubleClick={(e) => {
        e.stopPropagation()
        onChange(null, true)
      }}
      style={{ width }}
      className="absolute -bottom-[3px] left-0 z-[5] h-[6px] cursor-row-resize touch-none after:absolute after:inset-x-0 after:top-1/2 after:h-px after:bg-transparent hover:after:bg-accent print:hidden"
    />
  )
}
