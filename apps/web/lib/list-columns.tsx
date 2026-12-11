'use client'

/**
 * Column widths for the project list view (fork), dragged at the header's
 * dividers and remembered in this browser. Read through useListColumns(),
 * which hands the widths over as CSS variables for the list to use.
 */
import * as React from 'react'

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
export const LIST_COLUMN_MAX = 900

type Widths = Partial<Record<ListColumn, number>>

const KEY = 'ff:list-columns'
const listeners = new Set<() => void>()
let cache: { raw: string | null; value: Widths } = { raw: null, value: {} }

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

export function clampWidth(px: number): number {
  return Math.round(Math.min(LIST_COLUMN_MAX, Math.max(LIST_COLUMN_MIN, px)))
}

export function setListColumnWidth(col: ListColumn, px: number | null): void {
  const next = { ...read() }
  if (px == null) delete next[col]
  else next[col] = clampWidth(px)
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
export function listColumnVars(w: Widths): React.CSSProperties {
  const px = (c: Exclude<ListColumn, 'name'>) => `${w[c] ?? LIST_COLUMN_DEFAULTS[c]}px`
  return {
    ['--ff-name-flex' as string]: w.name ? `0 1 ${w.name}px` : '1 1 0%',
    ['--ff-status' as string]: px('status'),
    ['--ff-date' as string]: px('date'),
    ['--ff-uploader' as string]: px('uploader'),
    ['--ff-comments' as string]: px('comments'),
    ['--ff-size' as string]: px('size'),
    ['--ff-version' as string]: px('version'),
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
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.stopPropagation()
    const cell = e.currentTarget.parentElement
    if (!cell) return
    const startX = e.clientX
    const startW = cell.getBoundingClientRect().width
    const grip = e.currentTarget
    grip.setPointerCapture(e.pointerId)
    document.body.style.cursor = 'col-resize'
    const move = (ev: PointerEvent) => setListColumnWidth(col, startW + ev.clientX - startX)
    const up = () => {
      grip.removeEventListener('pointermove', move)
      grip.removeEventListener('pointerup', up)
      grip.removeEventListener('pointercancel', up)
      document.body.style.cursor = ''
    }
    grip.addEventListener('pointermove', move)
    grip.addEventListener('pointerup', up)
    grip.addEventListener('pointercancel', up)
  }
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${label} column`}
      title="Drag to resize. Double-click to reset."
      onPointerDown={onPointerDown}
      onDoubleClick={() => setListColumnWidth(col, null)}
      className="group/grip absolute -right-1.5 top-0 z-10 flex h-full w-3 cursor-col-resize justify-center"
    >
      <span className="h-full w-px bg-transparent transition-colors group-hover/grip:bg-accent" />
    </div>
  )
}
