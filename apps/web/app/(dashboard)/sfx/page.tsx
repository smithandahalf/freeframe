'use client'

/** Sound effects (fork): the full page. The same panel floats from any page
 *  (components/dock). ?q= starts it on a search (Search everywhere). */
import { useSearchParams } from 'next/navigation'
import { SfxPanel } from '@/components/sfx/sfx-panel'

export default function SfxPage() {
  const q = useSearchParams().get('q') ?? ''
  return <SfxPanel key={q} initialQuery={q} />
}
