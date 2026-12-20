'use client'

/**
 * Previews that zoom open from the thing they preview (fork): the centre of
 * an element (or a point), as offsets from the middle of the window, for
 * the `animate-zoom-open` keyframes (tailwind.config: --ff-zx / --ff-zy).
 */
import type { CSSProperties } from 'react'
import { isWebKitOnly } from '@/lib/hls-bandwidth'

export type ZoomOrigin = { x: number; y: number } | null

export function originOf(el: Element | null | undefined): ZoomOrigin {
  if (!el) return null
  const r = el.getBoundingClientRect()
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
}

export function zoomStyle(o: ZoomOrigin): CSSProperties {
  if (!o || typeof window === 'undefined') return {}
  return {
    ['--ff-zx' as string]: `${Math.round(o.x - window.innerWidth / 2)}px`,
    ['--ff-zy' as string]: `${Math.round(o.y - window.innerHeight / 2)}px`,
  } as CSSProperties
}

/** Keep WebKit's video surface out of a scaled or translated ancestor.
 * Centre by layout so pausing or seeking never needs a zoom transform. */
export function videoPreviewStyle(o: ZoomOrigin): CSSProperties {
  return isWebKitOnly()
    ? { inset: 0, margin: 'auto', height: 'fit-content', transform: 'none', animation: 'none' }
    : zoomStyle(o)
}
