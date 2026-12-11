'use client'

/**
 * Side panels you can drag wider or narrower (fork), as Frame.io's project
 * folder list. The width is kept in this browser; a double-click on the edge
 * puts it back. While dragging, only the panel's own style changes; the
 * width is saved on release.
 */
import * as React from 'react'
import { cn } from '@/lib/utils'

const listeners = new Set<() => void>()

function read(key: string): number | null {
  try {
    const v = Number(window.localStorage.getItem(key))
    return Number.isFinite(v) && v > 0 ? v : null
  } catch {
    return null
  }
}

function write(key: string, px: number | null) {
  try {
    if (px == null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, String(Math.round(px)))
  } catch {
    /* lasts until reload */
  }
  listeners.forEach((l) => l())
}

export function usePanelWidth(key: string, fallback: number, min: number, max: number): number {
  const saved = React.useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => read(key),
    () => null,
  )
  return Math.min(max, Math.max(min, saved ?? fallback))
}

/** The drag handle, placed inside the panel (which must be `relative`). */
export function PanelResizer({
  storageKey,
  min,
  max,
  label = 'Resize panel',
}: {
  storageKey: string
  min: number
  max: number
  label?: string
}) {
  const [dragging, setDragging] = React.useState(false)
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const panel = e.currentTarget.parentElement
    if (!panel) return
    const startX = e.clientX
    const startW = panel.getBoundingClientRect().width
    const root = document.documentElement
    let width = startW
    setDragging(true)
    root.style.cursor = 'col-resize'
    root.style.userSelect = 'none'
    const move = (ev: PointerEvent) => {
      width = Math.min(max, Math.max(min, startW + ev.clientX - startX))
      panel.style.width = `${width}px`
    }
    const stop = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
      window.removeEventListener('blur', stop)
      root.style.cursor = ''
      root.style.userSelect = ''
      setDragging(false)
      write(storageKey, width)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    window.addEventListener('blur', stop)
  }
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      title="Drag to resize. Double-click to reset."
      onPointerDown={onPointerDown}
      onDoubleClick={() => write(storageKey, null)}
      className="group/resize absolute -right-1.5 top-0 bottom-0 z-20 flex w-3 cursor-col-resize justify-center"
    >
      <span
        className={cn(
          'my-24 w-1 rounded-full transition-colors',
          dragging ? 'bg-accent' : 'bg-transparent group-hover/resize:bg-accent',
        )}
      />
    </div>
  )
}
