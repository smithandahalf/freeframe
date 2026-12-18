'use client'

/**
 * Sideways two-finger scrolling over a zoomable bar (fork) moves along the
 * cut, never "back" a page: Mac browsers take a sideways swipe the page
 * doesn't scroll as Back. While the bar is on screen the page doesn't
 * overscroll sideways; the bar's own wheel handler stops sideways scrolls.
 */
import * as React from 'react'

let users = 0

export function useNoBackSwipe() {
  React.useEffect(() => {
    const root = document.documentElement
    const body = document.body
    users += 1
    if (users === 1) {
      root.style.overscrollBehaviorX = 'none'
      body.style.overscrollBehaviorX = 'none'
    }
    return () => {
      users -= 1
      if (users === 0) {
        root.style.overscrollBehaviorX = ''
        body.style.overscrollBehaviorX = ''
      }
    }
  }, [])
}

/** A sideways scroll (or Shift-scroll): don't let it become Back. */
export function isSideways(e: WheelEvent) {
  return e.shiftKey ? Math.abs(e.deltaY) > 0 : Math.abs(e.deltaX) > Math.abs(e.deltaY)
}
