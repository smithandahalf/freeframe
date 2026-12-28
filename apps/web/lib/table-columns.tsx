'use client'

/**
 * Columns a person can resize by dragging the line between two headers, and
 * reorder by dragging a header (fork), remembered in this browser. For the
 * trackers and tools; the project list has its own (lib/list-columns).
 */
import * as React from 'react'
import { cn } from '@/lib/utils'

// Construct each cell once, then put it in the user's column order.
export function orderedCells<K extends string>(keys: readonly K[], cells: Record<K, React.ReactNode>) {
  return keys.map(key => cells[key])
}

const MIN = 48
const MAX = 900

function read(key: string): Record<string, number> {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as Record<string, number>) : {}
  } catch {
    return {}
  }
}

/** Widths in px for `columns`, starting from `defaults`, saved under `storageKey`. */
export function useTableColumns<K extends string>(storageKey: string, defaults: Record<K, number>) {
  const [saved, setSaved] = React.useState<Record<string, number>>(() =>
    typeof window === 'undefined' ? {} : read(storageKey),
  )
  const widths = React.useMemo(() => {
    const out = { ...defaults } as Record<K, number>
    for (const k of Object.keys(defaults) as K[]) {
      const v = saved[k]
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = v
    }
    return out
  }, [defaults, saved])
  const setWidth = React.useCallback(
    (col: K, px: number, persist: boolean) => {
      const w = Math.max(MIN, Math.min(MAX, Math.round(px)))
      setSaved((cur) => {
        const next = { ...cur, [col]: w }
        if (persist) {
          try {
            localStorage.setItem(storageKey, JSON.stringify(next))
          } catch {
            // private mode: still resizes, just not remembered
          }
        }
        return next
      })
    },
    [storageKey],
  )
  const reset = React.useCallback(
    (col: K) => {
      setSaved((cur) => {
        const next = { ...cur }
        delete next[col]
        try {
          localStorage.setItem(storageKey, JSON.stringify(next))
        } catch {
          // ignore
        }
        return next
      })
    },
    [storageKey],
  )
  const total = (Object.values(widths) as number[]).reduce((a, b) => a + b, 0)
  const { ordered, move } = useColumnOrder(`${storageKey}:order`)
  return { widths, setWidth, reset, total, ordered, move }
}

/**
 * The order columns were dragged into (fork), saved under `storageKey`.
 * `ordered(keys)` puts the keys a person moved where they put them and the
 * rest in their own order; `move(from, to)` drops `from` where `to` is.
 */
export function useColumnOrder(storageKey: string) {
  const [order, setOrder] = React.useState<string[]>(() => {
    if (typeof window === 'undefined') return []
    try {
      const raw = localStorage.getItem(storageKey)
      const v = raw ? JSON.parse(raw) : []
      return Array.isArray(v) ? v.map(String) : []
    } catch {
      return []
    }
  })
  const ordered = React.useCallback(
    <K extends string>(keys: readonly K[]): K[] => {
      if (!order.length) return [...keys]
      const known = order.filter((k) => keys.includes(k as K)) as K[]
      const out = [...known]
      // A column never moved goes after the one it follows by default.
      keys.forEach((k, i) => {
        if (out.includes(k)) return
        const before = keys.slice(0, i).reverse().find((x) => out.includes(x))
        out.splice(before ? out.indexOf(before) + 1 : 0, 0, k)
      })
      return out
    },
    [order],
  )
  const move = React.useCallback(
    (keys: readonly string[], from: string, to: string, side?: DropSide) => {
      if (from === to) return
      const cur = ordered(keys)
      const next = cur.filter((k) => k !== from)
      const at = next.indexOf(to)
      next.splice(side ? (side === 'after' ? at + 1 : at) : cur.indexOf(from) < cur.indexOf(to) ? at + 1 : at, 0, from)
      setOrder(next)
      try {
        localStorage.setItem(storageKey, JSON.stringify(next))
      } catch {
        // private mode: still reorders, just not remembered
      }
    },
    [ordered, storageKey],
  )
  return { ordered, move }
}

const COL_MIME = 'application/x-ff-column'

/** Which side of the header under the pointer the column goes (fork). */
export type DropSide = 'before' | 'after'

/** A header's drag-to-reorder handlers (fork): drag it onto another header.
 *  The near half of the header says the side, shown as `data-col-over`
 *  ("before" or "after"), so the line drawn is where the column lands. */
export function reorderProps(id: string, onMove: (from: string, to: string, side: DropSide) => void) {
  return {
    draggable: true,
    // Pressing a resize grip inside the header resizes; it doesn't move the column.
    onPointerDownCapture: (e: React.PointerEvent<HTMLElement>) => {
      const grip = (e.target as HTMLElement).closest('[role="separator"], [data-col-grip]')
      e.currentTarget.dataset.noDrag = grip ? '1' : ''
    },
    onDragStart: (e: React.DragEvent<HTMLElement>) => {
      if (e.currentTarget.dataset.noDrag === '1') {
        e.preventDefault()
        return
      }
      e.dataTransfer.setData(COL_MIME, id)
      e.dataTransfer.effectAllowed = 'move'
    },
    onDragOver: (e: React.DragEvent) => {
      if (e.dataTransfer.types.includes(COL_MIME)) {
        e.preventDefault()
        const r = e.currentTarget.getBoundingClientRect()
        e.currentTarget.setAttribute('data-col-over', e.clientX > r.left + r.width / 2 ? 'after' : 'before')
      }
    },
    onDragLeave: (e: React.DragEvent) => e.currentTarget.removeAttribute('data-col-over'),
    onDrop: (e: React.DragEvent) => {
      const side: DropSide = e.currentTarget.getAttribute('data-col-over') === 'after' ? 'after' : 'before'
      e.currentTarget.removeAttribute('data-col-over')
      const from = e.dataTransfer.getData(COL_MIME)
      if (from) {
        e.preventDefault()
        onMove(from, id, side)
      }
    },
  }
}

/** A header cell with a drag handle on its right edge; double-click resets it. */
export function ResizableTh({
  width,
  onResize,
  onReset,
  className,
  children,
  reorder,
}: {
  width: number
  onResize: (px: number, done: boolean) => void
  onReset?: () => void
  className?: string
  children?: React.ReactNode
  /** Drag the header onto another to move the column there (fork). */
  reorder?: { id: string; onMove: (from: string, to: string, side: DropSide) => void }
}) {
  const [dragging, setDragging] = React.useState(false)
  const stopRef = React.useRef<(() => void) | null>(null)
  React.useEffect(() => () => stopRef.current?.(), [])

  const onPointerDown = (e: React.PointerEvent<HTMLSpanElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    stopRef.current?.()
    const startX = e.clientX
    const startW = width
    const root = document.documentElement
    root.style.cursor = 'col-resize'
    root.style.userSelect = 'none'
    setDragging(true)
    let last = startW
    const move = (ev: PointerEvent) => {
      last = startW + ev.clientX - startX
      onResize(last, false)
    }
    const stop = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', stop)
      window.removeEventListener('blur', stop)
      root.style.cursor = ''
      root.style.userSelect = ''
      stopRef.current = null
      setDragging(false)
    }
    const up = () => {
      stop()
      onResize(last, true)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', stop)
    window.addEventListener('blur', stop)
    stopRef.current = stop
  }

  return (
    <th
      {...(reorder ? reorderProps(reorder.id, reorder.onMove) : {})}
      title={reorder ? 'Drag to move this column' : undefined}
      className={cn(
        'group/th relative px-3 py-2 font-medium',
        reorder && 'cursor-grab active:cursor-grabbing data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)]',
        dragging && 'bg-white/[0.04]',
        className,
      )}
    >
      <span className="block truncate">{children}</span>
      <span
        role="separator"
        aria-orientation="vertical"
        title="Drag to resize · double-click to reset"
        onPointerDown={onPointerDown}
        onDoubleClick={onReset}
        className="absolute inset-y-0 -right-1.5 z-10 flex w-3 cursor-col-resize touch-none justify-center print:hidden"
      >
        <span
          className={cn(
            'my-2 w-px bg-white/10 transition-colors group-hover/th:bg-white/25',
            dragging && '!bg-accent',
          )}
        />
      </span>
    </th>
  )
}
