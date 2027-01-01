'use client'

import * as React from 'react'
import { useReviewStore } from '@/stores/review-store'
import type { TranscriptSegment } from '@/lib/transcripts'
import { formatTime } from '@/lib/utils'

// Installed workers currently return only line times. Estimate within that
// interval, giving longer words and punctuation more time. Keep whitespace.
function timedWords(text: string) {
  let weight = 0
  const parts = text.split(/(\s+)/u).map(value => {
    const word = /\S/u.test(value)
    if (word) weight += 2 + Math.sqrt(Array.from(value).length) + (/[.,!?…][”"']?$/u.test(value) ? 1 : 0)
    return { value, word, until: weight }
  })
  return { parts, weight }
}

// Only the active line subscribes to word changes. Seeking and reverse
// playback use the same media clock, with no independent animation running.
export function LiveWords({ line }: { line: TranscriptSegment }) {
  const { parts, weight } = React.useMemo(() => timedWords(line.text), [line.text])
  const current = useReviewStore(state => {
    const time = state.playheadTime
    if (time < line.start || time >= line.end || line.end <= line.start) return -1
    const position = (time - line.start) / (line.end - line.start) * weight
    return parts.findIndex(part => part.word && part.until > position)
  })
  return <>{parts.map(({ value }, i) => i === current
    ? <mark key={i} className="rounded-sm bg-amber-300 text-slate-950 ring-2 ring-amber-300">{value}</mark>
    : value)}</>
}

function clock(tenths: number) {
  return formatTime(tenths / 10) + '.' + (tenths % 10)
}

type Range = { start: number; end: number }
export function ReadingTimer({ line, scene }: {
  line?: TranscriptSegment
  scene?: Range & { number: string }
}) {
  const span = line ?? scene
  const length = span ? Math.max(0, Math.round((span.end - span.start) * 10)) : 0
  const elapsed = useReviewStore(state => span
    ? Math.max(0, Math.min(length, Math.floor((state.playheadTime - span.start) * 10 + 1e-6)))
    : 0)
  const title = line ? 'Line · ' + (line.speaker || 'Unknown') : scene ? ('Scene ' + scene.number).trim() : 'Between lines'
  return <div className="flex h-7 shrink-0 items-center gap-3 rounded bg-bg-tertiary px-2 text-[11px]">
    <span className="max-w-[45%] truncate font-semibold text-text-primary">{title}</span>
    <span className="h-1 min-w-3 flex-1 overflow-hidden rounded bg-current/15" aria-hidden="true">
      <span className="block h-full rounded bg-accent" style={{ width: (length ? 100 * elapsed / length : 0) + '%' }} />
    </span>
    <span role="timer" aria-label={line ? 'Line time' : 'Scene time'} className="shrink-0 font-mono tabular-nums">
      {span ? clock(elapsed) + ' / ' + clock(length) : '—'}
    </span>
  </div>
}
