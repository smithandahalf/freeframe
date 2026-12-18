'use client'

/**
 * A transcript to read along with the picture (fork): for share pages and
 * tracker links, read only. The line playing is lit and kept in view; click
 * a line to go there; search the words or pick a speaker.
 */
import { revealIn, useHandsOn } from '@/lib/scroll-follow'
import * as React from 'react'
import { Search } from 'lucide-react'
import { speakerColor } from '@/lib/transcripts'
import { cn, formatTimecode } from '@/lib/utils'

export type ReaderLine = { start: number; end: number; text: string; speaker?: string }

export function TranscriptReader({
  lines,
  now,
  onSeek,
  className,
}: {
  lines: ReaderLine[]
  /** Seconds into the video now. */
  now: number
  onSeek: (t: number) => void
  className?: string
}) {
  const [query, setQuery] = React.useState('')
  const [speaker, setSpeaker] = React.useState('')
  const [follow, setFollow] = React.useState(true)
  const listRef = React.useRef<HTMLDivElement>(null)
  const speakers = React.useMemo(() => {
    const n = new Map<string, number>()
    for (const l of lines) if (l.speaker) n.set(l.speaker, (n.get(l.speaker) ?? 0) + 1)
    return [...n.entries()].sort((a, b) => b[1] - a[1]).map(([s]) => s)
  }, [lines])
  const q = query.trim().toLowerCase()
  const shown = lines
    .map((l, i) => ({ l, i }))
    .filter(({ l }) => (!speaker || l.speaker === speaker) && (!q || l.text.toLowerCase().includes(q) || (l.speaker ?? '').toLowerCase().includes(q)))
  let playing = -1
  for (let i = 0; i < lines.length && lines[i].start <= now + 1e-3; i++) if (now < lines[i].end + 0.25) playing = i

  // Keep the line playing in view, unless the reader has scrolled away (the
  // list alone, fork: not the page around it on a phone).
  const handsOn = useHandsOn(listRef)
  React.useEffect(() => {
    if (!follow || playing < 0) return
    if (handsOn()) return
    revealIn(listRef.current, listRef.current?.querySelector(`[data-line="${playing}"]`))
  }, [follow, playing, handsOn])

  return (
    <div className={cn('flex min-h-0 flex-col', className)}>
      <div className="flex flex-wrap items-center gap-2 pb-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-tertiary" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search the transcript"
            className="h-8 w-full rounded-md border border-border bg-bg-tertiary pl-7 pr-2 text-sm text-text-primary outline-none focus:border-accent"
          />
        </div>
        {speakers.length > 1 && (
          <select
            value={speaker}
            onChange={(e) => setSpeaker(e.target.value)}
            aria-label="Speaker"
            className="h-8 rounded-md border border-border bg-bg-tertiary px-2 text-sm text-text-primary"
          >
            <option value="">Everyone</option>
            {speakers.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        )}
        <button
          type="button"
          onClick={() => setFollow((f) => !f)}
          aria-pressed={follow}
          title="Keep the line playing in view"
          className={cn('h-8 rounded-md border border-border px-2 text-xs', follow ? 'text-accent' : 'text-text-secondary')}
        >
          Follow
        </button>
      </div>
      <div ref={listRef} className="min-h-0 flex-1 touch-pan-y overflow-y-auto overscroll-contain rounded-lg border border-border" onWheel={() => setFollow(false)} onTouchMove={() => setFollow(false)}>
        {lines.length === 0 && <p className="p-4 text-sm text-text-tertiary">No transcript for this video.</p>}
        {lines.length > 0 && shown.length === 0 && <p className="p-4 text-sm text-text-tertiary">Nothing matches.</p>}
        {shown.map(({ l, i }) => (
          <button
            key={i}
            type="button"
            data-line={i}
            onClick={() => onSeek(l.start)}
            className={cn(
              'flex w-full gap-3 border-b border-border/60 px-3 py-2 text-left text-sm last:border-b-0',
              i === playing ? 'bg-accent-muted' : 'hover:bg-bg-hover',
            )}
          >
            <span className="w-16 shrink-0 pt-0.5 font-mono text-[11px] text-text-tertiary">{formatTimecode(l.start)}</span>
            <span className="min-w-0 flex-1">
              {l.speaker && (
                <span className="mr-1.5 text-xs font-semibold" style={{ color: speakerColor(l.speaker) }}>{l.speaker}</span>
              )}
              <span className="text-text-primary">{l.text}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}
