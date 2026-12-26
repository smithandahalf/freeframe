'use client'

/**
 * The same keys in every tool (fork), as in Avid:
 *
 *   Space / K    play / pause (K also stops J or L)
 *   J · L        back · forward; again for 2, 4, 8×
 *   ← → , .      a frame back / on;  Shift: 10 frames
 *   Home / End   the start / end
 *   ↑ / ↓        previous / next item;  Shift: a run of them
 *   Enter · Esc  open the item · close or clear
 *   I/E · O/R    mark In · Out;  Q · W go to In · Out;  G clear;  6 play In to Out
 *   \            loop
 *   = − 0        zoom in · out · whole cut
 *   T            clip info on / off
 *
 * Nothing fires while typing in a field, or with ⌘, Ctrl or ⌥ held. A tool
 * passes what it has; keys for what it doesn't have do nothing (and don't
 * take the key from the browser).
 */
import * as React from 'react'
import { shuttle, stopShuttle } from '@/lib/shuttle'

export interface ToolKeys {
  enabled?: boolean
  /** The videos J/L move (all of them together). */
  videos?: () => (HTMLVideoElement | null | undefined)[]
  toggle?: () => void
  /** J and L, for a tool with a transport of its own (Picture changes);
   *  else the videos are shuttled. */
  back?: () => void
  forward?: () => void
  /** K: stop (else the videos are paused). */
  pause?: () => void
  step?: (frames: number) => void
  home?: () => void
  end?: () => void
  prev?: (run: boolean) => void
  next?: (run: boolean) => void
  open?: () => void
  escape?: () => void
  edge?: (last: boolean) => void
  markIn?: () => void
  markOut?: () => void
  goIn?: () => void
  goOut?: () => void
  clearMarks?: () => void
  playInOut?: () => void
  loop?: () => void
  zoomIn?: () => void
  zoomOut?: () => void
  zoomWhole?: () => void
  info?: () => void
}

export function typingIn(t: EventTarget | null) {
  const el = t as HTMLElement | null
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
}

export function useToolKeys(keys: ToolKeys) {
  const latest = React.useRef(keys)
  React.useEffect(() => {
    latest.current = keys
  })
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = latest.current
      if (e.defaultPrevented || (e.target instanceof Element && e.target.closest('dialog,[role="dialog"],[role="menu"],[role="listbox"],[role="slider"]'))) return
      if (k.enabled === false || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return
      const zoom = e.target instanceof HTMLInputElement && e.target.hasAttribute('data-timeline-zoom')
      if (typingIn(e.target) && !(zoom && [' ', 'i', 'o', '=', '+', '-', '_', '0'].includes(e.key.toLowerCase()))) return
      const vids = () => (k.videos?.() ?? []).filter((v): v is HTMLVideoElement => !!v)
      const run = (fn: (() => void) | undefined) => {
        if (!fn) return false
        e.preventDefault()
        fn()
        return true
      }
      const key = e.key
      const low = key.length === 1 ? key.toLowerCase() : key
      if (k.edge && (low === 'i' || low === 'o')) {
        e.preventDefault()
        stopShuttle()
        k.edge(low === 'o')
        return
      }
      if (zoom && ![' ', '=', '+', '-', '_', '0'].includes(low)) return
      switch (low) {
        case ' ':
          if (!k.toggle) return
          if (e.repeat) { e.preventDefault(); return }
          // A button just clicked keeps focus: Space mustn't press it again.
          if ((e.target as HTMLElement | null)?.tagName === 'BUTTON') (e.target as HTMLElement).blur()
          stopShuttle()
          run(k.toggle)
          return
        case 'k':
          if (!k.pause && !k.videos) return
          e.preventDefault()
          stopShuttle()
          if (k.pause) k.pause()
          else for (const v of vids()) v.pause()
          return
        case 'j':
        case 'l':
          if (run(low === 'l' ? k.forward : k.back) || !k.videos) return
          e.preventDefault()
          shuttle(vids(), low === 'l' ? 1 : -1)
          return
        case 'ArrowLeft':
        case ',':
          stopShuttle()
          run(k.step && (() => k.step!(e.shiftKey ? -10 : -1)))
          return
        case 'ArrowRight':
        case '.':
          stopShuttle()
          run(k.step && (() => k.step!(e.shiftKey ? 10 : 1)))
          return
        case 'Home':
          run(k.home)
          return
        case 'End':
          run(k.end)
          return
        case 'ArrowUp':
          run(k.prev && (() => k.prev!(e.shiftKey)))
          return
        case 'ArrowDown':
          run(k.next && (() => k.next!(e.shiftKey)))
          return
        case 'Enter':
          run(k.open)
          return
        case 'Escape':
          run(k.escape)
          return
        case 'i':
        case 'e':
          run(k.markIn)
          return
        case 'o':
        case 'r':
          run(k.markOut)
          return
        case 'q':
          run(k.goIn)
          return
        case 'w':
          run(k.goOut)
          return
        case 'g':
          run(k.clearMarks)
          return
        case '6':
          run(k.playInOut)
          return
        case '\\':
          run(k.loop)
          return
        case '=':
        case '+':
          run(k.zoomIn)
          return
        case '-':
        case '_':
          run(k.zoomOut)
          return
        case '0':
          run(k.zoomWhole)
          return
        case 't':
          run(k.info)
          return
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}
