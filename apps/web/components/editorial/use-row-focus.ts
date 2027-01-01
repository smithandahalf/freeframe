'use client'

import * as React from 'react'
import { useSearchParams } from 'next/navigation'

// A link from the picture selects the occurrence, not all uses of a source.
// Never seek here: Review has already stopped on the frame the editor chose.
export function useRowFocus(version: string | undefined, list: React.RefObject<HTMLDivElement | null>,
  ids: string[], setPicked: (id: string) => void) {
  const query = useSearchParams()
  const wanted = version && query.get('focusVersion') === version ? query.get('focusRow') : null
  const index = wanted ? ids.indexOf(wanted) : -1
  React.useLayoutEffect(() => {
    if (index < 0 || !wanted) return
    const el = list.current
    if (!el) return
    setPicked(wanted)
    const frame = requestAnimationFrame(() => {
      const row = Array.from(el.querySelectorAll<HTMLElement>('[data-collab-row]')).find(node=>node.dataset.collabRow === wanted)
      if (row) el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - (el.clientHeight-row.offsetHeight)/2
    })
    return () => cancelAnimationFrame(frame)
  }, [wanted, index, list, setPicked])
  return index >= 0 ? wanted : null
}
