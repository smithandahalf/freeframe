/**
 * A yes/no this browser remembers (fork): a section left open or closed stays
 * that way next time. Kept in localStorage; private browsing forgets it.
 */
import * as React from 'react'

const listeners = new Set<() => void>()

function read(key: string, fallback: boolean): boolean {
  try {
    const v = window.localStorage.getItem(key)
    return v === null ? fallback : v === '1'
  } catch {
    return fallback
  }
}

export function useRemembered(key: string, fallback: boolean): [boolean, (v: boolean) => void] {
  const value = React.useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    () => read(key, fallback),
    () => fallback,
  )
  const set = React.useCallback(
    (v: boolean) => {
      try {
        window.localStorage.setItem(key, v ? '1' : '0')
      } catch {
        // not kept
      }
      listeners.forEach((fn) => fn())
    },
    [key],
  )
  return [value, set]
}
