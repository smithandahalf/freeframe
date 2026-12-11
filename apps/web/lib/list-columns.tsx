'use client'

/**
 * Column widths for the project list view (fork), dragged at the header's
 * dividers and remembered in this browser. Read through useListColumns(),
 * which hands the widths over as CSS variables for the list to use.
 */
import * as React from 'react'
import { cn } from '@/lib/utils'

export type ListColumn = 'name' | 'status' | 'date' | 'uploader' | 'comments' | 'size' | 'version'

export const LIST_COLUMN_DEFAULTS: Record<Exclude<ListColumn, 'name'>, number> = {
  status: 128,
  date: 176,
  uploader: 160,
  comments: 96,
  size: 96,
  version: 48,
}
export const LIST_COLUMN_MIN = 40
/** Narrowest each column may be dragged: enough for its header and a
 *  typical value, so nothing runs into the next column. */
export const LIST_COLUMN_FLOOR: Record<ListColumn, number> = {
  name: 200,
  status: 104,
  date: 168,
  uploader: 100,
  comments: 84,
  size: 72,
  version: 60,
}
export const LIST_COLUMN_MAX = 900

type Widths = Partial<Record<ListColumn, number>>

const KEY = 'ff:list-columns'
const listeners = new Set<() => void>()
let cache: { raw: string | null; value: Widths } = { raw: null, value: {} }

function readWidths(): Widths {
  return read()
}

function read(): Widths {
  let raw: string | null = null
  try {
    raw = window.localStorage.getItem(KEY)
  } catch {
    raw = null
  }
  if (raw === cache.raw) return cache.value
  let value: Widths = {}
  try {
    const parsed = raw ? JSON.parse(raw) : {}
    if (parsed && typeof parsed === 'object') value = parsed as Widths
  } catch {
    value = {}
  }
  cache = { raw, value }
  return value
}

const EMPTY: Widths = {}

function subscribe(cb: () => void) {
  listeners.add(cb)
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) cb()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(cb)
    window.removeEventListener('storage', onStorage)
  }
}

/** Widest a field may be dragged; Name may go wider. */
export const LIST_FIELD_MAX = 480

export function clampWidth(px: number, col?: ListColumn): number {
  const min = col ? LIST_COLUMN_FLOOR[col] : LIST_COLUMN_MIN
  const max = col && col !== 'name' ? LIST_FIELD_MAX : LIST_COLUMN_MAX
  return Math.round(Math.min(max, Math.max(min, px)))
}

export function setListColumnWidth(col: ListColumn, px: number | null): void {
  const next = { ...read() }
  if (px == null) delete next[col]
  else next[col] = clampWidth(px, col)
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    /* private mode: the width lasts until the page reloads */
    cache = { raw: JSON.stringify(next), value: next }
  }
  listeners.forEach((l) => l())
}

/** The CSS variables the list's cells size themselves by. Name grows to fill
 *  the row unless it has been given a width, and then still shrinks to fit. */
/** Checkbox, picture and their gaps, before Name; plus the lead's own
 *  left padding (it covers the row's). */
const LEAD_EXTRA = 16 + 12 + 34 + 12 + 8

export function listColumnVars(w: Widths, shown?: readonly ListColumn[]): React.CSSProperties {
  // Widths saved before the floors existed are lifted to them.
  const width = (c: Exclude<ListColumn, 'name'>) =>
    w[c] != null ? clampWidth(w[c]!, c) : LIST_COLUMN_DEFAULTS[c]
  const name = w.name ? clampWidth(w.name, 'name') : null
  const fields = (shown ?? (Object.keys(LIST_COLUMN_DEFAULTS) as ListColumn[])).filter(
    (c): c is Exclude<ListColumn, 'name'> => c !== 'name',
  )
  const columns = fields.reduce((sum, c) => sum + width(c) + 12, 0)
  // The two menu columns, their gaps and the row's padding.
  const chrome = 32 + 32 + 24 + 16
  const lead = (name ?? LIST_COLUMN_FLOOR.name) + LEAD_EXTRA
  return {
    // Checkbox, picture and Name: fills the rest of the row unless Name has a
    // width; never narrower than Name's floor (or that width).
    ['--ff-lead-flex' as string]: name ? `0 0 ${lead}px` : '1 1 0%',
    ['--ff-lead-min' as string]: `${lead}px`,
    ['--ff-row-min' as string]: `${lead + columns + chrome}px`,
    ['--ff-status' as string]: `${width('status')}px`,
    ['--ff-date' as string]: `${width('date')}px`,
    ['--ff-uploader' as string]: `${width('uploader')}px`,
    ['--ff-comments' as string]: `${width('comments')}px`,
    ['--ff-size' as string]: `${width('size')}px`,
    ['--ff-version' as string]: `${width('version')}px`,
  }
}

export function useListColumns(): Widths {
  return React.useSyncExternalStore(subscribe, read, () => EMPTY)
}

/**
 * The drag handle on a header cell's right edge. Dragging right widens the
 * column; a double-click puts it back to its usual width.
 */
export function ColumnGrip({ col, label }: { col: ListColumn; label: string }) {
  const [dragging, setDragging] = React.useState(false)
  const stopRef = React.useRef<(() => void) | null>(null)
  // Leaving the page mid-drag must not leave the resize cursor behind.
  React.useEffect(() => () => stopRef.current?.(), [])

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    stopRef.current?.()
    const cell = e.currentTarget.parentElement
    // The list's own element carries the width variables: while dragging they
    // are set there directly, so only the columns move, not the whole list
    // re-rendering under the pointer. The width is saved on release.
    const list = e.currentTarget.closest<HTMLElement>('[data-list-columns]')
    if (!cell) return
    const shown = (list?.dataset.listFields ?? '').split(',').filter(Boolean) as ListColumn[]
    const startX = e.clientX
    const startW = cell.getBoundingClientRect().width
    const root = document.documentElement
    setDragging(true)
    root.style.cursor = 'col-resize'
    root.style.userSelect = 'none'
    let width = startW
    const move = (ev: PointerEvent) => {
      width = clampWidth(startW + ev.clientX - startX, col)
      if (!list) return
      const vars = listColumnVars({ ...readWidths(), [col]: width }, shown)
      for (const [k, v] of Object.entries(vars)) list.style.setProperty(k, String(v))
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
      if (Math.abs(width - startW) >= 1) setListColumnWidth(col, width)
    }
    // On the window, not the handle: the pointer leaves the handle as soon as
    // it moves, and every way a drag can end must put the cursor back.
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', stop)
    window.addEventListener('blur', stop)
    stopRef.current = stop
  }
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${label} column`}
      title="Drag to resize. Double-click to reset."
      onPointerDown={onPointerDown}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={() => setListColumnWidth(col, null)}
      className="group/grip absolute -right-2 top-0 bottom-0 z-10 flex w-4 cursor-col-resize justify-center"
    >
      {/* Always there, faintly, so you can see where to grab; the accent
          colour on hover and while dragging, as in Frame.io. */}
      <span
        className={cn(
          'my-2 w-0.5 rounded-full transition-colors',
          dragging ? 'bg-accent' : 'bg-white/10 group-hover/grip:bg-accent',
        )}
      />
    </div>
  )
}
