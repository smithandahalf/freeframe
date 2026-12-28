'use client'

import * as React from 'react'
import { registerTracker } from '@/lib/tracker-entry'
import { flushSync } from 'react-dom'

// Leave a lightweight, addressable row at every timeline position. Links,
// follow-playhead and keyboard navigation can still scroll to any row.
const margin = 420
const initial = { first: 0, end: 24, focus: '', heights: new Map<string, number>() }

// A VFX shot can occur more than once. Its key identifies the occurrence.
type TrackerRow = { id: string } | { key: string; shot_id: string }
function identity(row: TrackerRow) {
  return 'shot_id' in row ? row.key : row.id
}

export function TrackerRows<T extends TrackerRow>({
  rows, list, selector, estimate, anchor, pinned, children,
}: {
  rows: readonly T[]
  list: React.RefObject<HTMLDivElement | null>
  selector: string
  estimate: number
  anchor: (row: T, index: number, height: number) => React.ReactElement
  pinned: (row: T, index: number) => boolean
  children: (row: T, index: number) => React.ReactNode
}) {
  const [range, setRange] = React.useState(initial)
  const position = React.useRef<{ index: number; id: string; top: number; scroll: number; bottom: boolean } | null>(null)
  const [printing, setPrinting] = React.useState(false)
  const large = rows.length > 60

  // Newly mounted editors may be taller than their placeholders. Preserve
  // the viewport when that happens above the user's destination.
  React.useLayoutEffect(() => {
    const saved = position.current
    position.current = null
    const root = list.current
    if (!saved || !root || printing || Math.abs(root.scrollTop - saved.scroll) > 1) return
    const row = rows[saved.index]
    if (!row || identity(row) !== saved.id) return
    if (saved.bottom) {
      root.scrollTo({ top: root.scrollHeight })
      return
    }
    const node = root.querySelectorAll(selector)[saved.index]
    const dy = node ? node.getBoundingClientRect().top - saved.top : 0
    if (Math.abs(dy) > 0.5) root.scrollBy({ top: dy })
  }, [range, list, rows, printing, selector])

  const update = React.useCallback(() => {
    const root = list.current
    const table = root?.querySelector('table')
    if (!root || !table) return
    if (!root.clientHeight) return
    const nodes = table.querySelectorAll<HTMLTableRowElement>(selector)
    if (nodes.length !== rows.length) return
    const box = root.getBoundingClientRect()
    // Search actual geometry so wrapped lines, resized cues and expanded
    // scenes count toward the scroll position.
    const at = (y: number) => {
      let lo = 0, hi = nodes.length
      while (lo < hi) {
        const mid = (lo + hi) >>> 1
        if (nodes[mid].getBoundingClientRect().bottom < y) lo = mid + 1
        else hi = mid
      }
      return lo
    }
    const first = Math.floor(at(box.top - margin) / 6) * 6
    const end = Math.min(nodes.length, Math.ceil((at(box.bottom + margin) + 1) / 6) * 6)
    const active = document.activeElement?.closest(selector)
    const focused = active && rows[Array.prototype.indexOf.call(nodes, active)]
    const focus = focused ? identity(focused) : ''
    if (first === range.first && end === range.end && focus === range.focus) return
    const heights = new Map(range.heights)
    for (let i = range.first; i < Math.min(nodes.length, range.end); i++) {
      if (i >= first && i < end) continue
      const h = nodes[i].getBoundingClientRect().height
      if (h > 0) heights.set(identity(rows[i]), h)
    }
    const index = at(box.top + root.clientHeight / 2)
    position.current = nodes[index] ? {
      index, id: identity(rows[index]), top: nodes[index].getBoundingClientRect().top,
      scroll: root.scrollTop, bottom: root.scrollHeight - root.clientHeight - root.scrollTop <= 1,
    } : null
    setRange({ first, end, focus, heights })
  }, [list, range, rows, selector])

  React.useLayoutEffect(() => {
    if (!large || printing || typeof ResizeObserver === 'undefined') return
    return registerTracker(list, update)
  }, [large, printing, list, update])

  React.useEffect(() => {
    const root = list.current
    if (!large || !root || printing || typeof ResizeObserver === 'undefined') return
    const table = root.querySelector('table')
    if (!table) return
    const resize = new ResizeObserver(update)
    resize.observe(root)
    resize.observe(table)
    // WebKit may defer scroll and resize events while Review is hidden.
    // Check the actual scroll position again when the window returns.
    const resume = () => { if (!document.hidden) update() }
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('pageshow', resume)
    window.addEventListener('focus', resume)
    root.addEventListener('scroll', update, { passive: true })
    return () => {
      resize.disconnect()
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('pageshow', resume)
      window.removeEventListener('focus', resume)
      root.removeEventListener('scroll', update)
    }
  }, [large, list, printing, update])

  React.useEffect(() => {
    if (!large) return
    const before = () => flushSync(() => setPrinting(true))
    const after = () => setPrinting(false)
    window.addEventListener('beforeprint', before)
    window.addEventListener('afterprint', after)
    return () => {
      window.removeEventListener('beforeprint', before)
      window.removeEventListener('afterprint', after)
    }
  }, [large])

  return rows.map((row, i) => {
    if (!large || printing || typeof ResizeObserver === 'undefined' ||
        (i >= range.first && i < range.end) || range.focus === identity(row) || pinned(row, i)) {
      return children(row, i)
    }
    return anchor(row, i, range.heights.get(identity(row)) ?? estimate)
  })
}
