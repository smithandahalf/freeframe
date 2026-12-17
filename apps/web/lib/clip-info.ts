'use client'

/**
 * Whether the players show the clip on screen and its source timecode
 * (fork): one switch for the Cut list and Picture changes, remembered in
 * this browser.
 */
import * as React from 'react'

const KEY = 'ff:clip-info'
const EVENT = 'ff:clip-info'

function read(): boolean {
  try {
    return localStorage.getItem(KEY) !== '0'
  } catch {
    return true
  }
}

function subscribe(cb: () => void) {
  window.addEventListener(EVENT, cb)
  window.addEventListener('storage', cb)
  return () => {
    window.removeEventListener(EVENT, cb)
    window.removeEventListener('storage', cb)
  }
}

export function useClipInfo(): [boolean, () => void] {
  const on = React.useSyncExternalStore(subscribe, read, () => true)
  const toggle = React.useCallback(() => {
    try {
      localStorage.setItem(KEY, read() ? '0' : '1')
    } catch {
      // private mode: the switch just won't be remembered
    }
    window.dispatchEvent(new Event(EVENT))
  }, [])
  return [on, toggle]
}
