'use client'

import * as React from 'react'
import useSWR from 'swr'
import { api } from '@/lib/api'
import { atFrame, indexRows } from '@/lib/shot-info'
import { timecode, reelTimecode, recordFrameAt, type CueSheet } from '@/lib/cue-sheet'
import { shotSeconds, useSourceBase, type VfxList } from '@/lib/vfx'
import type { ReviewTools } from './tools-menu'

export function ShotInfo({assetId, versionId, tools, seconds, pause, seek}: {
  assetId: string
  versionId: string
  tools: ReviewTools
  seconds: number
  pause: () => void
  seek: (seconds: number) => void
}) {
  // Use the very same cut the workspace opens, including read-only history.
  const target = tools.target('vfx')
  const cut = 'href' in target ? new URLSearchParams(target.href.split('?')[1]).get('cut') : null
  const base = cut ? '/edit-history/' + cut : '/assets/' + assetId
  const vfx = useSWR<VfxList>('href' in target ? base + '/vfx' : null, (k: string) => api.get<VfxList>(k))
  const music = useSWR<CueSheet>('href' in target ? base + (cut ? '/cues' : '/cue-sheet') : null, (k: string) => api.get<CueSheet>(k))
  const picture = vfx.data?.import ?? music.data?.import
  const source = useSourceBase(assetId,versionId,picture)
  const shots = React.useMemo(()=>indexRows(vfx.data?.shots ?? []),[vfx.data])
  const cues = React.useMemo(()=>indexRows(music.data?.cues ?? []),[music.data])
  const tracks = React.useMemo(() => [
    { name: 'VFX', starts: [...new Set((vfx.data?.shots ?? []).map(r => r.record_in))].sort((a,b) => a-b) },
    { name: 'Music', starts: [...new Set((music.data?.cues ?? []).map(r => r.record_in))].sort((a,b) => a-b) },
  ], [vfx.data, music.data])
  const blocked = 'disabled' in target ? target.disabled :
    [vfx.data?.import,music.data?.import].some(imp=>imp?.version_id && imp.version_id !== versionId) ? 'Cut does not match this version' : null
  if (blocked || !picture) return <div className="pointer-events-none absolute left-3 top-3 z-10 rounded-md bg-black/75 px-3 py-2 text-xs text-white/80">
    {blocked ?? (vfx.error || music.error ? 'Shot info unavailable' : 'Loading shot info…')}
  </div>

  const fps = picture.fps || 24
  const frame = recordFrameAt(seconds,picture,source,picture.frame_offset ?? 0)
  const cuts = picture.cut_points ?? []
  const i = atFrame(cuts,frame)
  const clip = picture.cut_clips?.[i]
  const src = picture.cut_src?.[i]
  const srcFps = src?.[1] || fps
  const sourceTC = src && timecode(src[0] + Math.round((frame - cuts[i]) * srcFps / fps),srcFps)
  const items = [
    ...shots(frame).map(s => ({kind:'vfx' as const, id:s.key, label:s.shot_id, extra:s.description})),
    ...cues(frame).map(c => ({kind:'cue-sheet' as const, id:c.id, label:c.cue_number, extra:c.title || c.source_name})),
  ]
  return (
    <aside data-shot-info="" aria-label="Shot info"
      className="pointer-events-none absolute left-3 top-3 z-10 max-w-[calc(100%-1.5rem)] text-xs text-white">
      <div className="w-fit max-w-full rounded-md bg-black/75 px-3 py-2">
        <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono tabular-nums">
          <span><span className="text-white/60">LP </span>{timecode(frame,fps)}</span>
          {!!picture.reels?.length && <span><span className="text-white/60">Reel </span>{reelTimecode(frame,picture)}</span>}
        </div>
        {i >= 0 && <div className="mt-1 flex max-w-[min(25rem,70vw)] items-center gap-3">
          <span className="min-w-0 truncate">{clip || 'Cut ' + (i+1)}</span>
          {sourceTC && <span className="shrink-0 font-mono text-white/75">{sourceTC}</span>}
        </div>}
      </div>
      <div className="mt-1 flex flex-wrap gap-1">
        {tracks.map(({name, starts}) => {
          if (!starts.length) return null
          const index = atFrame(starts, frame)
          const previous = starts[index] === frame ? index - 1 : index
          const jump = (n: number) => {
            pause()
            seek(shotSeconds(starts[n] + (picture.frame_offset ?? 0), picture, source))
          }
          return <div key={name} className="pointer-events-auto inline-flex items-center rounded-md bg-black/75 text-white/80"
            onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
            <button type="button" disabled={previous < 0} onClick={() => jump(previous)}
              aria-label={'Previous ' + name + ' start'} title={'Previous ' + name + ' start'}
              className="h-7 w-7 rounded hover:bg-white/15 disabled:opacity-30">‹</button>
            <span className="text-[11px]">{name}</span>
            <button type="button" disabled={index + 1 >= starts.length} onClick={() => jump(index + 1)}
              aria-label={'Next ' + name + ' start'} title={'Next ' + name + ' start'}
              className="h-7 w-7 rounded hover:bg-white/15 disabled:opacity-30">›</button>
          </div>
        })}
      </div>
      {!!items.length && <div className="pointer-events-auto mt-1 flex max-h-[min(22vh,10rem)] w-fit max-w-full flex-col gap-1 overflow-y-auto overscroll-contain"
        onClick={e=>e.stopPropagation()} onDoubleClick={e=>e.stopPropagation()}>
        {items.map(item=><button type="button" data-active-entry="" key={item.kind + '/' + item.id}
          title={'Open ' + item.label + ' in ' + (item.kind === 'vfx' ? 'VFX' : 'Music') + ' · ' + item.extra}
          className="flex w-fit max-w-[min(25rem,70vw)] shrink-0 items-center gap-2 rounded-md bg-black/75 px-3 py-1.5 text-left hover:bg-bg-secondary focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
          onClick={() => { pause(); tools.open(item.kind,item.id) }}>
          <span className="shrink-0 text-white/60">{item.kind === 'vfx' ? 'VFX' : 'Music'}</span>
          <span className="truncate">{item.label}{item.extra && ' · ' + item.extra}</span>
          <span aria-hidden="true" className="text-white/60">↗</span>
        </button>)}
      </div>}
      {(vfx.error || music.error) && <div className="mt-1 w-fit rounded bg-black/75 px-2 py-1">{vfx.error ? 'VFX' : 'Music'} unavailable</div>}
    </aside>
  )
}
