'use client'

/** Who else is on this page (fork): a badge per person in their colour,
 *  ringed when they're here now and greyed when away (like Google Docs).
 *  Hover or focus one for their name. The owner carries a star. */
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
          {people.slice(0, 8).map((p) => {
            const here = !p.away && p.active !== false
            const status = p.away ? 'Not here' : !here ? 'Away' : p.focus ? (p.can_edit ? 'Editing' : 'Here') : p.can_edit ? 'Here · can edit' : 'Viewing'
            return (
              <span key={p.who ?? p.client} className="group relative" tabIndex={0} aria-label={`${p.name}: ${status}`}>
                <span
                  className={cn(
                    'flex h-7 w-7 items-center justify-center rounded-full text-[11px] font-semibold transition-[opacity,filter] duration-300',
                    here ? 'text-black ring-2 ring-bg-primary' : 'text-black/70 opacity-45 grayscale ring-2 ring-bg-primary',
                  )}
                  style={{ background: p.color, ...(here ? { boxShadow: `0 0 0 3.5px ${p.color}` } : null) }}
                >
                  {initials(p.name)}
                </span>
                {p.owner && (
                  <span className="absolute -bottom-0.5 -right-0.5 rounded-full bg-bg-primary px-[3px] text-[8px] font-bold leading-[11px] text-amber-300" aria-hidden>
                    ★
                  </span>
                )}
                <span
                  role="tooltip"
                  className="pointer-events-none absolute right-0 top-full z-30 mt-2 hidden whitespace-nowrap rounded-md border border-border bg-bg-elevated px-2.5 py-1.5 text-left text-xs shadow-xl group-hover:block group-focus:block"
                >
                  <span className="block font-medium text-text-primary">{p.name}</span>
                  <span className="mt-0.5 flex items-center gap-1.5 text-text-tertiary">
                    <span className={cn('h-1.5 w-1.5 rounded-full', here ? 'bg-emerald-400' : 'bg-text-tertiary')} />
                    {status}
                    {p.owner ? ' · Project owner' : ''}
                    {p.tabs && p.tabs > 1 ? ` · ${p.tabs} tabs` : ''}
                  </span>
                </span>
              </span>
            )
          })}
          {people.length > 8 && <span className="ml-2 text-xs text-text-tertiary">+{people.length - 8}</span>}
        </div>
      )}
    </>
  )
}
