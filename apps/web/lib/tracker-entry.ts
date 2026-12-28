import type { RefObject } from 'react'

// The child layout effect runs before the enclosing list ref is attached.
// Register by ref so the parent can prepare a distant window immediately
// after restoring scroll, before WebKit gets a chance to paint placeholders.
type List = RefObject<HTMLElement | null>
const windows = new WeakMap<List, () => void>()

export function registerTracker(ref: List, prepare: () => void) {
  windows.set(ref, prepare)
  return () => { windows.delete(ref) }
}

export function prepareTracker(ref: List) {
  windows.get(ref)?.()
}
