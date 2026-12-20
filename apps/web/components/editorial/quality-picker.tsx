'use client'

/** The quick looks' quality menu (fork): Best, each rung, or Auto. */
import * as React from 'react'
import { cn } from '@/lib/utils'
import type { QualityPref, Variant } from '@/lib/quick-look-quality'

export function QualityPicker({
  pref,
  variants,
  onPick,
  className,
}: {
  pref: QualityPref
  variants: Variant[]
  onPick: (p: QualityPref) => void
  className?: string
}) {
  const heights = [...new Set(variants.map((v) => v.height).filter(Boolean))]
  return (
    <select
      value={pref}
      onChange={(e) => onPick(e.target.value as QualityPref)}
      title="Picture quality for quick looks (remembered on this browser)"
      aria-label="Quality"
      className={cn('rounded-md border border-white/10 bg-white/5 px-1.5 py-1 text-xs text-white/80 outline-none hover:bg-white/10', className)}
    >
      <option value="best">Best{heights[0] ? ` (${heights[0]}p)` : ''}</option>
      {heights.map((h) => (
        <option key={h} value={String(h)}>
          {h}p
        </option>
      ))}
      {pref !== 'best' && pref !== 'auto' && !heights.includes(Number(pref)) && <option value={pref}>{pref}p</option>}
      <option value="auto">Auto</option>
    </select>
  )
}
