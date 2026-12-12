'use client'

/**
 * Columns a person can resize by dragging the line between two headers
 * (fork), remembered in this browser. For the cue sheet and the VFX list;
 * the project list has its own (lib/list-columns).
 */
import * as React from 'react'
import { cn } from '@/lib/utils'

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
  return { widths, setWidth, reset, total }
}

/** A header cell with a drag handle on its right edge; double-click resets it. */
export function ResizableTh({
  width,
  onResize,
  onReset,
  className,
  children,
}: {
  width: number
  onResize: (px: number, done: boolean) => void
  onReset?: () => void
  className?: string
  children?: React.ReactNode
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
    <th className={cn('group/th relative px-3 py-2 font-medium', dragging && 'bg-white/[0.04]', className)}>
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
