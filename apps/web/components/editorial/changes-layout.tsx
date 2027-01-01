import * as React from 'react'

const storageKey = 'ff.workspace.picture-changes.split'
const balanced = 0.44
const clamp = (x: number) => Math.max(0, Math.min(1, x))

export function useChangesLayout(enabled: boolean) {
  const page = React.useRef<HTMLDivElement>(null)
  const panel = React.useRef<HTMLDivElement>(null)
  const list = React.useRef<HTMLDivElement>(null)
  const [ratio, setRatio] = React.useState(balanced)
  const range = React.useRef(0)
  const drag = React.useRef<{ y: number; ratio: number; moved: boolean } | null>(null)
  React.useLayoutEffect(() => {
    try {
      const stored = localStorage.getItem(storageKey)
      if (stored !== null && Number.isFinite(Number(stored))) setRatio(clamp(Number(stored)))
    } catch { /* optional preference */ }
  }, [])

  const choose = (value: number, save = true) => {
    setRatio(clamp(value))
    if (save) {
      try { localStorage.setItem(storageKey, String(clamp(value))) } catch { /* session only */ }
    }
  }

  // Only the pictures and the scrolling list share the spare height. Measure
  // the rest so wrapping controls or folding the map changes the split budget.
  React.useLayoutEffect(() => {
    const root = page.current, top = panel.current, table = list.current
    if (!enabled || !root || !top || !table) {
      root?.style.removeProperty('--pair-height')
      return
    }
    const size = () => {
      const stage = top.querySelector<HTMLElement>('[data-stage]')
      if (!stage || !window.matchMedia('(min-width: 768px)').matches) {
        root.style.removeProperty('--pair-height')
        return
      }
      const fixed = table.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop - stage.offsetHeight
      const room = root.clientHeight - fixed - 6
      const listRoom = Math.max(146, Math.min(260, Math.floor(room * .42)))
      const max = Math.min(Math.floor(stage.clientWidth * 9 / 16), room - listRoom)
      const min = Math.max(88, Math.min(144, Math.floor(room * 0.22)))
      range.current = Math.max(0, max - min)
      const height = Math.round(min + range.current * ratio)
      root.style.setProperty('--pair-height', height + 'px')
    }
    size()
    const observer = new ResizeObserver(size)
    for (const element of [root, top, table, ...Array.from(top.parentElement?.children ?? [])]) observer.observe(element)
    return () => observer.disconnect()
  }, [enabled, ratio])

  const value = ratio
  const divider = (
    <div role="separator" aria-label="Resize pictures and change list" aria-orientation="horizontal"
      aria-valuenow={Math.round(value * 100)} tabIndex={0}
      data-list-grip="" title="Drag to resize · Double-click for List Focus · Option-double-click for Balanced"
      className="group hidden h-4 cursor-row-resize touch-none items-center justify-center outline-none md:flex"
      onKeyDown={e => {
        if (e.currentTarget.ownerDocument.querySelector('nav[data-list-focus]')) return
        if (!['ArrowUp','ArrowDown','Home','End'].includes(e.key)) return
        e.stopPropagation()
        e.preventDefault()
        choose(e.key === 'Home' ? 0 : e.key === 'End' ? 1 : value + (e.key === 'ArrowUp' ? -0.05 : 0.05))
      }}
      onDoubleClick={() => choose(balanced)}
      onPointerDown={e => {
        if (e.button || !range.current) return
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { y: e.clientY, ratio: value, moved: false }
      }}
      onPointerMove={e => {
        const d = drag.current
        if (!d || !range.current || (!d.moved && Math.abs(e.clientY - d.y) < 3)) return
        d.moved = true
        choose(d.ratio + (e.clientY - d.y) / range.current, false)
      }}
      onPointerUp={e => {
        const d = drag.current
        if (d?.moved && range.current) choose(d.ratio + (e.clientY - d.y) / range.current)
        drag.current = null
      }}
      onLostPointerCapture={() => { drag.current = null }}>
      <span className="h-1 w-16 rounded-full bg-white/20 group-hover:bg-accent group-focus-visible:bg-accent" />
    </div>
  )
  return { page, panel, list, divider }
}
