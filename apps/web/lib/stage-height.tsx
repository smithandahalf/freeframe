'use client'

/**
 * How tall a tool's picture is (fork): dragged by the handle under it to see
 * more of the list, Option-double-click for its usual size. Remembered per tool in
 * this browser.
 */
import * as React from 'react'
import { cn } from '@/lib/utils'

const EVENT = 'ff:stage-height'
const key = (tool: string) => `ff:stage-height:${tool}`

function read(tool: string): number | null {
  try {
    const v = Number(localStorage.getItem(key(tool)))
    return Number.isFinite(v) && v > 0 ? v : null
  } catch {
    return null
  }
}

function subscribe(cb: () => void) {
  window.addEventListener(EVENT, cb)
  window.addEventListener('storage', cb)
  return () => {
    window.removeEventListener(EVENT, cb)
    window.removeEventListener('storage', cb)
  }
}

/** [the picture's height in px, or null for its usual size; set it] */
export function useStageHeight(tool: string): [number | null, (px: number | null, done: boolean) => void] {
  const stored = React.useSyncExternalStore(subscribe, () => read(tool), () => null)
  const [live, setLive] = React.useState<number | null | undefined>(undefined)
  const set = React.useCallback(
    (px: number | null, done: boolean) => {
      if (!done) {
        setLive(px)
        return
      }
      setLive(undefined)
      try {
        if (px === null) localStorage.removeItem(key(tool))
        else localStorage.setItem(key(tool), String(Math.round(px)))
      } catch {
        // private mode: sized for now, not remembered
      }
      window.dispatchEvent(new Event(EVENT))
    },
    [tool],
  )
  return [live === undefined ? stored : live, set]
}

/**
 * The handle under a picture: drag up for a smaller picture and more of the
 * list, down for a bigger one; double-click for its usual size. `target`
 * gives the picture's box, to start from its height on screen.
 */
export function StageGrip({
  target,
  onChange,
  className,
}: {
  target: () => Element | null | undefined
  onChange: (px: number | null, done: boolean) => void
  className?: string
}) {
  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize the picture"
      data-list-grip="" title="Drag to resize · Double-click for List Focus · Option-double-click to reset"
      onPointerDown={(e) => {
        e.preventDefault()
        const el = e.currentTarget
        const h0 = target()?.getBoundingClientRect().height ?? 300
        const y0 = e.clientY
        const clamp = (y: number) => Math.max(100, Math.min(window.innerHeight * 0.85, h0 + y - y0))
        el.setPointerCapture(e.pointerId)
        let moved = false
        const move = (ev: PointerEvent) => {
          if (!moved && Math.abs(ev.clientY - y0) < 3) return
          moved = true
          onChange(clamp(ev.clientY), false)
        }
        const up = (ev: PointerEvent) => {
          if (moved) onChange(ev.type === 'pointercancel' ? h0 : clamp(ev.clientY), true)
          el.removeEventListener('pointermove', move)
          el.removeEventListener('pointerup', up)
          el.removeEventListener('pointercancel', up)
        }
        el.addEventListener('pointermove', move)
        el.addEventListener('pointerup', up)
        el.addEventListener('pointercancel', up)
      }}
      onDoubleClick={() => onChange(null, true)}
      className={cn('group flex h-3 cursor-row-resize touch-none select-none items-center justify-center print:hidden', className)}
    >
      <span className="h-1 w-12 rounded-full bg-white/15 transition-colors group-hover:bg-accent group-active:bg-accent" />
    </div>
  )
}
