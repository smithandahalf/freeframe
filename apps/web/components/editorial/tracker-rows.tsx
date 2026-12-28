'use client'

import * as React from 'react'
import { flushSync } from 'react-dom'

// Leave a lightweight, addressable row at every timeline position. Links,
// follow-playhead and keyboard navigation can still scroll to any row.
const margin = 420
const initial = { first: 0, end: 24, focus: '', heights: new Map<string, number>() }

export function TrackerRows<T extends { id: string }>({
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
  const [printing, setPrinting] = React.useState(false)
  const large = rows.length > 60

  React.useEffect(() => {
    const root = list.current
    if (!large || !root || printing || typeof ResizeObserver === 'undefined') return
    const table = root.querySelector('table')
    if (!table) return
    const update = () => {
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
      const focus = active ? rows[Array.prototype.indexOf.call(nodes, active)]?.id ?? '' : ''
      if (first === range.first && end === range.end && focus === range.focus) return
      const heights = new Map(range.heights)
      for (let i = range.first; i < Math.min(nodes.length, range.end); i++) {
        if (i >= first && i < end) continue
        const h = nodes[i].getBoundingClientRect().height
        if (h > 0) heights.set(rows[i].id, h)
      }
      setRange({ first, end, focus, heights })
    }
    const resize = new ResizeObserver(update)
    resize.observe(root)
    resize.observe(table)
    root.addEventListener('scroll', update, { passive: true })
    return () => {
      resize.disconnect()
      root.removeEventListener('scroll', update)
    }
  }, [large, list, printing, range, rows, selector])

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
        (i >= range.first && i < range.end) || range.focus === row.id || pinned(row, i)) {
      return children(row, i)
    }
    return anchor(row, i, range.heights.get(row.id) ?? estimate)
  })
}
