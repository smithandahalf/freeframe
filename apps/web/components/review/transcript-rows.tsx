'use client'

import * as React from 'react'
import { flushSync } from 'react-dom'

// Window groups rather than fixed-height rows. Lines wrap, editors grow,
// and the tool can change width. Keep the last real height of each group
// when its controls are removed so the scrollbar doesn't collapse.
const GROUP = 16
const OVERSCAN = 640

interface Props<T extends { i: number }> {
  rows: readonly T[]
  pinned: readonly (number | null)[]
  hasSpeakers: boolean
  children: (row: T) => React.ReactNode
}

export function TranscriptRows<T extends { i: number }>({ rows, pinned, hasSpeakers, children }: Props<T>) {
  const root = React.useRef<HTMLDivElement>(null)
  const [visible, setVisible] = React.useState(() => new Set([0, 1]))
  const [focused, setFocused] = React.useState<number | null>(null)
  const [printing, setPrinting] = React.useState(false)
  const count = Math.ceil(rows.length / GROUP)
  const windowed = count > 4 && typeof IntersectionObserver !== 'undefined'
  const groups = React.useMemo(() => {
    const result = []
    for (let i = 0; i < rows.length; i += GROUP) result.push(rows.slice(i, i + GROUP))
    return result
  }, [rows])

  React.useLayoutEffect(() => {
    const container = root.current
    if (!windowed || !container) return
    // An article inside Screenplay grows with its contents. Observe the
    // scrolling panel instead, even before the parent ref has been set.
    const viewport = container.closest('[data-reading-scroll]') ?? container.parentElement
    const observer = new IntersectionObserver((entries) => {
      setVisible((prev) => {
        let next = prev
        for (const entry of entries) {
          const index = Number((entry.target as HTMLElement).dataset.group)
          if (entry.isIntersecting === next.has(index)) continue
          if (next === prev) next = new Set(prev)
          if (entry.isIntersecting) next.add(index)
          else next.delete(index)
        }
        return next
      })
    }, { root: viewport, rootMargin: `${OVERSCAN}px 0px` })
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver((entries) => {
      for (const entry of entries) {
        const el = entry.target as HTMLElement
        if (el.childElementCount && entry.contentRect.height > 0) {
          el.style.setProperty('--measured', `${entry.contentRect.height}px`)
        }
      }
    })
    for (const el of Array.from(container.children)) {
      observer.observe(el)
      sizes?.observe(el)
    }
    // Hidden WebKit windows may miss an intersection while the view moves.
    const resume = () => {
      if (document.hidden) return
      for (const el of Array.from(container.children)) {
        observer.unobserve(el)
        observer.observe(el)
      }
    }
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('pageshow', resume)
    return () => {
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('pageshow', resume)
      observer.disconnect()
      sizes?.disconnect()
    }
  }, [count, windowed])

  React.useEffect(() => {
    if (!windowed) return
    const before = () => flushSync(() => setPrinting(true))
    const after = () => setPrinting(false)
    window.addEventListener('beforeprint', before)
    window.addEventListener('afterprint', after)
    return () => {
      window.removeEventListener('beforeprint', before)
      window.removeEventListener('afterprint', after)
    }
  }, [windowed])

  // The active, selected and edited lines must be queryable before the
  // parent's reveal effect, even after a long seek or a filtered jump.
  return (
    <div ref={root}>
      {groups.map((group, index) => {
        const show = printing || !windowed || visible.has(index) || focused === index ||
          group.some((row) => pinned.includes(row.i))
        const estimate = group.length * (hasSpeakers ? 60 : 40)
        return (
          <div
            key={index}
            data-group={index}
            style={show ? undefined : { height: `var(--measured, ${estimate}px)` }}
            onFocusCapture={() => setFocused(index)}
            onBlurCapture={() => setFocused(null)}
          >
            {show && group.map(children)}
          </div>
        )
      })}
    </div>
  )
}
