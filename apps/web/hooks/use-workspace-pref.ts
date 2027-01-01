'use client'

import * as React from 'react'

// Store only layout choices, never media identifiers, rows or playhead times.
export function useWorkspacePref<T extends number | boolean>(name: string, fallback: T, max = 1) {
  const key = 'ff:workspace:layout:1:' + name
  const [entry, setEntry] = React.useState({ key: '', value: fallback, dirty: false })
  const current = React.useRef(fallback)
  React.useLayoutEffect(() => {
    let value = fallback
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
      if ((typeof fallback === 'boolean' && typeof saved === 'boolean') ||
        (typeof fallback === 'number' && typeof saved === 'number' && Number.isFinite(saved) && saved >= 0 && saved <= max)) {
        value = saved as T
      }
    } catch { /* storage unavailable */ }
    current.current = value
    setEntry({key, value, dirty:false})
  }, [key, fallback, max])
  const save = React.useCallback((next: React.SetStateAction<T>) => {
    const value = typeof next === 'function' ? next(current.current) : next
    current.current = value
    setEntry({key, value, dirty:true})
  }, [key])
  React.useEffect(() => {
    if (entry.key !== key || !entry.dirty) return
    try { localStorage.setItem(key, JSON.stringify(entry.value)) } catch { /* session only */ }
  }, [key, entry])
  return [entry.key === key ? entry.value : fallback, save] as const
}
