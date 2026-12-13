'use client'

/** Who else is on this page (fork): a dot per person, in their colour. */
import type { CollabPerson } from '@/lib/collab'
import { cn } from '@/lib/utils'

const initials = (name: string) =>
  name
    .replace(/\(.*?\)/g, '')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('') || '?'

export function PresenceBar({ people, className }: { people: CollabPerson[]; className?: string }) {
  return (
    <>
      <style>{`
        [data-collab-by] { outline: 2px solid var(--collab-color) !important; outline-offset: -1px; border-radius: 4px; }
        [data-collab-name] { position: relative; }
        [data-collab-name]::after {
          content: attr(data-collab-name); position: absolute; top: -8px; right: 4px; z-index: 5;
          font-size: 10px; line-height: 14px; padding: 0 4px; border-radius: 3px; color: #000; pointer-events: none;
          background: var(--collab-color);
        }
      `}</style>
      {people.length > 0 && (
        <div className={cn('flex items-center -space-x-1.5 print:hidden', className)} aria-label="Also on this page">
          {people.slice(0, 8).map((p) => (
            <span
              key={p.client}
              title={`${p.name}${p.focus ? ' · editing' : ' · viewing'}`}
              className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-bg-primary text-[11px] font-semibold text-black"
              style={{ background: p.color }}
            >
              {initials(p.name)}
            </span>
          ))}
          {people.length > 8 && <span className="ml-2 text-xs text-text-tertiary">+{people.length - 8}</span>}
        </div>
      )}
    </>
  )
}
