'use client'

/**
 * The cue sheet or VFX list on a share page (fork), when the link includes
 * them: read-only, click a row to go there, CSV download. What the API
 * sends leaves out notes, licence status and hidden items.
 */
import * as React from 'react'
import { Download } from 'lucide-react'
import { useReviewStore } from '@/stores/review-store'
import { duration, frameToSeconds, timecode } from '@/lib/cue-sheet'
import { statusStyle } from '@/lib/vfx'
import { cn } from '@/lib/utils'

export interface ShareEditorial {
  import: { fps: number; start_frame: number; reels: { reel: number; frame: number }[]; sequence_name: string } | null
  cues: { cue_number: string; reel: number; title: string; composer: string; publisher: string; pro: string; usage: string; record_in: number; record_out: number }[] | null
  shots: { shot_id: string; reel: number; record_in: number; record_out: number; description: string; status: string }[] | null
  /** The video's transcript, when the link shares it (fork). */
  transcript?: { start: number; end: number; text: string; speaker?: string }[] | null
}

function csv(rows: string[][], name: string) {
  const text = rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n')
  const url = URL.createObjectURL(new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  setTimeout(() => {
    a.remove()
    URL.revokeObjectURL(url)
  }, 0)
}

export function ShareEditorialPanel({ kind, data, assetName }: { kind: 'cues' | 'vfx'; data: ShareEditorial; assetName: string }) {
  const tcBase = useReviewStore((s) => s.tcBase)
  const playheadTime = useReviewStore((s) => s.playheadTime)
  const seekTo = useReviewStore((s) => s.seekTo)
  const imp = data.import
  if (!imp) return null
  const fps = imp.fps || 24
  const at = (frame: number) => frameToSeconds(frame, imp, tcBase)
  const go = (frame: number) => seekTo(at(frame) + 0.5 / (tcBase?.fps || fps))
  const base = assetName.replace(/\.[^.]+$/, '')

  if (kind === 'cues') {
    const cues = data.cues ?? []
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-2 px-4 pb-2">
          <span className="flex-1 text-xs text-text-tertiary">{cues.length} cues</span>
          <button
            type="button"
            onClick={() =>
              csv(
                [
                  ['Cue', 'Reel', 'Title', 'Composer', 'Publisher', 'PRO', 'Usage', 'In', 'Out', 'Duration'],
                  ...cues.map((c) => [c.cue_number, String(c.reel), c.title, c.composer, c.publisher, c.pro, c.usage,
                    timecode(c.record_in, fps), timecode(c.record_out, fps), duration(c.record_out - c.record_in, fps)]),
                ],
                `${base} cue sheet.csv`,
              )
            }
            className="inline-flex items-center gap-1 text-xs text-accent hover:underline"
          >
            <Download className="h-3 w-3" /> CSV
          </button>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          {cues.map((c, i) => {
            const on = playheadTime >= at(c.record_in) && playheadTime < at(c.record_out)
            return (
              <li key={i}>
                <button
                  type="button"
                  onClick={() => go(c.record_in)}
                  className={cn('flex w-full items-start gap-3 rounded-lg px-2 py-2 text-left hover:bg-white/5', on && 'bg-accent/15')}
                >
                  <span className="w-10 shrink-0 font-mono text-[11px] text-text-tertiary">{c.cue_number}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] text-text-primary">{c.title || '—'}</span>
                    <span className="block truncate text-[11px] text-text-tertiary">
                      {[c.composer, c.usage].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <span className="shrink-0 font-mono text-[11px] text-text-tertiary">{duration(c.record_out - c.record_in, fps)}</span>
                </button>
              </li>
            )
          })}
        </ul>
      </div>
    )
  }

  const shots = data.shots ?? []
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 px-4 pb-2">
        <span className="flex-1 text-xs text-text-tertiary">{shots.length} shots</span>
        <button
          type="button"
          onClick={() =>
            csv(
              [
                ['Shot', 'Reel', 'In', 'Out', 'Frames', 'Status', 'Description'],
                ...shots.map((s) => [s.shot_id, String(s.reel), timecode(s.record_in, fps), timecode(s.record_out, fps),
                  String(s.record_out - s.record_in), statusStyle(s.status).label, s.description]),
              ],
              `${base} VFX.csv`,
            )
          }
          className="inline-flex items-center gap-1 text-xs text-accent hover:underline"
        >
          <Download className="h-3 w-3" /> CSV
        </button>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {shots.map((s, i) => {
          const on = playheadTime >= at(s.record_in) && playheadTime < at(s.record_out)
          const st = statusStyle(s.status)
          return (
            <li key={i}>
              <button
                type="button"
                onClick={() => go(s.record_in)}
                className={cn('flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-white/5', on && 'bg-accent/15')}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono text-[13px] text-text-primary">{s.shot_id}</span>
                  <span className="block truncate text-[11px] text-text-tertiary">
                    {s.description || `${timecode(s.record_in, fps)} · ${s.record_out - s.record_in}f`}
                  </span>
                </span>
                <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[11px]', st.className)}>{st.label}</span>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
