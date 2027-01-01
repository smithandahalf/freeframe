'use client'

import { useParams, useRouter, useSearchParams } from 'next/navigation'
import { useEditHistory } from '@/lib/edit-history'
import { reviewHref, TOOLS, toolTarget } from '@/lib/review-tools'
import type { CommentWithReplies } from '@/hooks/use-comments'
import { flushPlayhead, playheadKey } from '@/lib/playhead'
import { SlidersHorizontal, Link2 } from 'lucide-react'
import * as Popover from '@radix-ui/react-popover'
import { useWorkspacePref } from '@/hooks/use-workspace-pref'
import { opticalName } from '@/lib/opticals'
import type { AdrList } from '@/lib/adr'
import * as React from 'react'
import useSWR from 'swr'
import { api } from '@/lib/api'
import { atFrame, indexRows } from '@/lib/shot-info'
import { timecode, reelTimecode, recordFrameAt, type CueSheet } from '@/lib/cue-sheet'
import { shotSeconds, useSourceBase, type VfxList } from '@/lib/vfx'
import type { ReviewTools } from './tools-menu'

const fields = ['Longplay', 'Reel', 'Clip', 'Source TC', 'VFX', 'Music', 'Opticals', 'ADR', 'Scene / take', 'Next edit'] as const
type Scene = { start: number | null; end: number | null; heading: string; number: string; take?: string }
export function ShotInfo({assetId, versionId, tools, seconds, pause, seek, compact = false, notes, onNote}: {
  notes?: CommentWithReplies[]
  onNote?: (id:string)=>void
  compact?: boolean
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
  const [mask, setMask] = useWorkspacePref<number>('overlay:fields', 63, 1023)
  const [corner, setCorner] = useWorkspacePref<number>('overlay:corner', 0, 3)
  const [alpha, setAlpha] = useWorkspacePref<number>('overlay:opacity', 76, 100)
  const enabled = (bit: number) => compact ? bit < 8 : !!(mask & (1 << bit))
  const adr = useSWR<AdrList>(enabled(7) && 'href' in target ? '/assets/' + assetId + '/adr' + (cut ? '?cut=' + cut : '') : null,
    (k: string) => api.get<AdrList>(k), {revalidateOnFocus:false})
  const continuity = tools.target('continuity')
  const history = 'href' in continuity ? new URLSearchParams(continuity.href.split('?')[1]).get('history') : null
  const scenes = useSWR<{version_id:string; rows:Scene[]}>(enabled(8) && 'href' in continuity ?
    history ? '/continuity-history/' + history : '/assets/' + assetId + '/continuity' : null,
    (k:string) => api.get<{version_id:string; rows:Scene[]}>(k), {revalidateOnFocus:false})
  const picture = vfx.data?.import ?? music.data?.import
  const optics = React.useMemo(() => indexRows((picture?.opticals?.rows ?? []).map((o,i)=>({record_in:o.in, record_out:o.out, id:String(i), hidden:o.kind==='vfx', label:(o.fx ?? []).map(f=>f.label).join(', ') || opticalName(o) || 'Transition', track:o.track}))), [picture?.opticals])
  const sceneAt = React.useMemo(() => indexRows((scenes.data?.rows ?? []).map(row => ({
    record_in: row.start ?? -1, record_out: row.end ?? -1, row,
  })).filter(r => r.record_in >= 0)), [scenes.data])
  const linesAt = React.useMemo(() => indexRows((adr.data?.lines ?? []).filter(l=>!l.check && l.status !== 'omit')
    .map(line=>({record_in:line.t_in, record_out:line.t_out, line}))), [adr.data])
  const source = useSourceBase(assetId,versionId,picture)
  const shots = React.useMemo(()=>indexRows(vfx.data?.shots ?? []),[vfx.data])
  const cues = React.useMemo(()=>indexRows(music.data?.cues ?? []),[music.data])
  const commentsAt = React.useMemo(() => indexRows((notes ?? []).flatMap(note=>{
    if (!picture || note.version_id !== versionId || note.timecode_start == null) return []
    const rec = (t:number) => recordFrameAt(t,picture,source,picture.frame_offset ?? 0)
    const start = rec(note.timecode_start)
    const end = note.timecode_end == null ? start : Math.max(start,rec(note.timecode_end))
    const edits = picture.cut_points ?? []
    const first = atFrame(edits,start), last = atFrame(edits,end)
    return [{record_in:edits[first] ?? start, record_out:last >= 0 ? edits[last+1] ?? Infinity : end+1, note}]
  })), [notes,picture,versionId,source])
  const tracks = React.useMemo(() => [
    { name: 'VFX', starts: [...new Set((vfx.data?.shots ?? []).map(r => r.record_in))].sort((a,b) => a-b) },
    { name: 'Music', starts: [...new Set((music.data?.cues ?? []).map(r => r.record_in))].sort((a,b) => a-b) },
  ], [vfx.data, music.data])
  const blocked = 'disabled' in target ? target.disabled :
    [vfx.data?.import,music.data?.import].some(imp=>imp?.version_id && imp.version_id !== versionId) ? 'Cut does not match this version' : null
  if (blocked || !picture) return <div className={(compact ? '' : 'absolute left-3 top-3 z-10 ') + "pointer-events-none rounded-md bg-black/75 px-3 py-2 text-xs text-white/80"}>
    {blocked ?? (vfx.error || music.error || (!vfx.isLoading && !music.isLoading) ? 'Shot info unavailable' : 'Loading shot info…')}
  </div>

  const fps = picture.fps || 24
  const frame = recordFrameAt(seconds,picture,source,picture.frame_offset ?? 0)
  const cuts = picture.cut_points ?? []
  const i = atFrame(cuts,frame)
  const clip = picture.cut_clips?.[i]
  const src = picture.cut_src?.[i]
  const srcFps = src?.[1] || fps
  const sourceTC = src && timecode(src[0] + Math.round((frame - cuts[i]) * srcFps / fps),srcFps)
  const scene = scenes.data?.version_id === versionId ? sceneAt(seconds)[0]?.row : undefined
  const items = [
    ...shots(frame).map(s => ({kind:'vfx' as const, id:s.key, label:s.shot_id, extra:s.description})),
    ...cues(frame).map(c => ({kind:'cue-sheet' as const, id:c.id, label:c.cue_number, extra:c.title || c.source_name})),
    ...optics(frame).map(o=>({kind:'opticals' as const, id:o.id, label:o.label, extra:o.track})),
    ...linesAt(seconds).map(({line:l})=>({kind:'adr' as const, id:l.id, label:l.number, extra:[l.character,l.line].filter(Boolean).join(' · ')})),
  ].filter(item=>enabled(({vfx:4,'cue-sheet':5,opticals:6,adr:7})[item.kind]))
  const names = {vfx:'VFX', 'cue-sheet':'Music', opticals:'Opticals', adr:'ADR'}
  return (
    <aside data-shot-info="" aria-label="Shot info"
      style={{'--ff-info-bg': 'rgb(0 0 0 / ' + (compact ? 30 : alpha) + '%)'} as React.CSSProperties}
      className={compact ? 'ff-burnin text-xs text-white' : 'ff-burnin pointer-events-none absolute z-10 flex max-w-[calc(100%-1.5rem)] flex-col text-xs text-white ' +
        (corner % 2 ? 'right-3 items-end ' : 'left-3 items-start ') + (corner >= 2 ? 'bottom-24' : 'top-3')}>
      <div className="flex w-fit max-w-full items-start gap-2 rounded-md bg-black/75 px-2 py-1.5">
        <div className="min-w-0">
        <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono tabular-nums">
          {enabled(0) && <span><span className="text-white/60">LP </span>{timecode(frame,fps)}</span>}
          {enabled(1) && !!picture.reels?.length && <span><span className="text-white/60">Reel </span>{reelTimecode(frame,picture)}</span>}
        </div>
        {i >= 0 && (enabled(2) || enabled(3)) && <div className="mt-1 flex max-w-[min(25rem,70vw)] items-center gap-3">
          {enabled(2) && <span className="min-w-0 truncate">{clip || 'Cut ' + (i+1)}</span>}
          {enabled(3) && sourceTC && <span className="shrink-0 font-mono text-white/75">{sourceTC}</span>}
        </div>}
        {enabled(8) && <div className="mt-1 truncate">{scene ? [scene.number && 'Sc. ' + scene.number, scene.heading, scene.take && 'Take ' + scene.take].filter(Boolean).join(' · ') : scenes.isLoading ? 'Loading scene…' : 'No scene data here'}</div>}
        {enabled(9) && cuts[i+1] !== undefined && <div className="mt-1 font-mono">Next edit · {timecode(cuts[i+1],fps)} · {cuts[i+1]-frame}f</div>}
        </div>
        {!compact && <Popover.Root>
          <Popover.Trigger asChild><button type="button" aria-label="Customize shot info" title="Customize shot info"
            className="pointer-events-auto rounded p-1 text-white/75 hover:bg-white/15"
            onClick={e=>e.stopPropagation()} onDoubleClick={e=>e.stopPropagation()}><SlidersHorizontal size={14}/></button></Popover.Trigger>
          <Popover.Portal><Popover.Content align="start" collisionPadding={12} aria-label="Shot info options"
            onClick={e=>e.stopPropagation()} onDoubleClick={e=>e.stopPropagation()} onKeyDown={e=>e.stopPropagation()}
            className="z-[90] max-h-[80dvh] w-64 overflow-auto rounded-lg border border-border bg-bg-secondary p-3 text-xs text-text-primary shadow-xl">
            <div className="mb-2 font-medium">Shot info</div>
            <div className="grid grid-cols-2 gap-2">{fields.map((name,i)=><label key={name} className="flex items-center gap-1.5">
              <input type="checkbox" checked={enabled(i)} onChange={()=>setMask(m=>m ^ (1 << i))}/>{name}
            </label>)}</div>
            <label className="mt-3 flex items-center justify-between">Position<select value={corner} onChange={e=>setCorner(Number(e.target.value))} className="rounded bg-bg-tertiary p-1">
              {['Top left','Top right','Bottom left','Bottom right'].map((n,i)=><option key={n} value={i}>{n}</option>)}
            </select></label>
            <label className="mt-2 flex items-center justify-between">Background<input type="range" min="10" max="100" value={alpha} onChange={e=>setAlpha(e.target.valueAsNumber)} /></label>
          </Popover.Content></Popover.Portal>
        </Popover.Root>}
      </div>
      {!compact && <div className="mt-1 flex flex-wrap gap-1">
        {tracks.map(({name, starts}) => {
          if (!starts.length || !enabled(name === 'VFX' ? 4 : 5)) return null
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
      </div>}
      {compact && !items.length && !adr.isLoading && !vfx.isLoading && !music.isLoading && <div className="p-2 text-text-tertiary">No active tracker entries</div>}
      {!!items.length && <div className="pointer-events-auto mt-1 flex max-h-[min(22vh,10rem)] w-fit max-w-full flex-col gap-1 overflow-y-auto overscroll-contain"
        onClick={e=>e.stopPropagation()} onDoubleClick={e=>e.stopPropagation()}>
        {items.map(item=><button type="button" data-active-entry="" key={item.kind + '/' + item.id}
          title={'Open ' + item.label + ' in ' + names[item.kind] + ' · ' + item.extra}
          className="flex w-fit max-w-[min(25rem,70vw)] shrink-0 items-center gap-2 rounded-md bg-black/75 px-3 py-1.5 text-left hover:bg-bg-secondary focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
          onClick={() => { pause(); tools.open(item.kind,item.id) }}>
          <span className="shrink-0 text-white/60">{names[item.kind]}</span>
          <span className="truncate">{item.label}{item.extra && ' · ' + item.extra}</span>
          <span aria-hidden="true" className="text-white/60">↗</span>
        </button>)}
      </div>}
      {compact && commentsAt(frame).map(({note})=><button type="button"
        className="mt-1 block w-full truncate rounded p-1.5 text-left text-text-secondary hover:bg-bg-hover"
        title={note.body} key={note.id} onClick={()=>onNote?.(note.id)}>Comment · {note.body}</button>)}
      {(vfx.error || music.error || (enabled(7) && adr.error)) && <div className="mt-1 w-fit rounded bg-black/75 px-2 py-1">{vfx.error ? 'VFX' : music.error ? 'Music' : 'ADR'} unavailable</div>}
    </aside>
  )
}

// Only the open popover subscribes to the related workspaces. The parent
// supplies the live media clock, including while the same decoder is reused.
export function Related({assetId,versionId,seconds,pause}: {
  assetId:string; versionId:string; seconds:number; pause:()=>void
}) {
  const [open,setOpen] = React.useState(false)
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger asChild><button type="button" aria-label="Related at playhead" title="Related at playhead"
      className="ff-related inline-flex h-7 shrink-0 items-center gap-1 rounded px-1.5 text-xs text-text-secondary hover:bg-bg-hover">
      <Link2 size={14}/><span>Related</span>
    </button></Popover.Trigger>
    <Popover.Portal><Popover.Content collisionPadding={12} sideOffset={5} align="end" aria-label="Related at playhead"
      className="z-[90] max-h-[70dvh] w-80 max-w-[90vw] overflow-auto rounded-lg border border-border bg-bg-secondary p-3 text-xs shadow-xl">
      {open && <RelatedEntries assetId={assetId} versionId={versionId} seconds={seconds} pause={pause} close={()=>setOpen(false)}/>}
    </Popover.Content></Popover.Portal>
  </Popover.Root>
}

function RelatedEntries({assetId,versionId,seconds,pause,close}: {
  assetId:string; versionId:string; seconds:number; pause:()=>void; close:()=>void
}) {
  const {id:projectId} = useParams<{id:string}>()
  const query = useSearchParams()
  const router = useRouter()
  const cuts = useEditHistory(projectId)
  const selected = query.get('cut')
  const match = cuts?.find(c=>c.asset_id === assetId && c.version_id === versionId && c.id === selected)
  const {data:notes} = useSWR<CommentWithReplies[]>('/assets/'+assetId+'/comments?version_id='+versionId,
    (k:string)=>api.get<CommentWithReplies[]>(k), {revalidateOnFocus:false})
  const go = (url:string) => {
    pause()
    flushPlayhead(playheadKey(assetId,versionId))
    close()
    if (query.get('review') === '1') router.replace(url)
    else router.push(url)
  }
  const tools:ReviewTools = {
    target(id) {
      const tool = TOOLS.find(t=>t.id === id)
      if (!tool || !['vfx','cue-sheet','opticals','adr'].includes(id)) return {disabled:'Unavailable'}
      if (match) return {href:'/projects/'+projectId+'/assets/'+assetId+'/'+tool.path+(tool.path.includes('?')?'&':'?')+'cut='+encodeURIComponent(match.id)}
      return toolTarget(tool,{assetId,versionId,projectId,assetType:'video',versionNumber:cuts?.find(c=>c.version_id===versionId)?.version_number ?? 0, latestVersionId:null,cuts})
    },
    open(id,row) {
      const target = tools.target(id)
      if (!('href' in target)) return
      const [path,q] = target.href.split('?')
      const params = new URLSearchParams(q)
      if (query.get('review') === '1') params.set('review','1')
      else params.delete('review')
      if (row && (id==='vfx' || id==='cue-sheet' || id==='adr' || id==='opticals')) {
        params.set('focusRow', row)
        params.set('focusVersion', versionId)
      }
      go(path+'?'+params.toString())
    },
  }
  return <>
    <div className="mb-2 font-medium text-text-primary">At the playhead</div>
    <ShotInfo compact assetId={assetId} versionId={versionId} seconds={seconds} pause={pause} tools={tools} seek={()=>{}}
      notes={notes} onNote={id=>go(reviewHref(projectId,assetId,versionId,null)+'&commentId='+encodeURIComponent(id))}/>
  </>
}
