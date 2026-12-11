'use client'

/**
 * Touch screens (fork). Phones and tablets have no drag and drop here: a long
 * press opens the item's menu, which has Move to…. Items are not `draggable`
 * on them, since Android Chrome turns a long press on a draggable element into
 * its own drag instead of the menu.
 */
import * as React from 'react'

/** True on a touch-first device (a phone or tablet without a mouse). */
export function useCoarsePointer(): boolean {
  return React.useSyncExternalStore(
    (cb) => {
      const mq = window.matchMedia('(pointer: coarse)')
      mq.addEventListener('change', cb)
      return () => mq.removeEventListener('change', cb)
    },
    () => window.matchMedia('(pointer: coarse)').matches,
    () => false,
  )
}
