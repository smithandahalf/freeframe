import { useMemo, useState } from 'react'
import useSWR, { useSWRConfig } from 'swr'
import { GripVertical, RotateCcw, Trash2 } from 'lucide-react'
import type { SheetRow } from '@/components/editorial/continuity-sheet'
import { api } from '@/lib/api'
import { transcriptKey, type Transcript, type TranscriptSegment } from '@/lib/transcripts'
import type { MapState } from '@/lib/script-map'

type Block = { id: string; text: string }
type Placement = { start?: number | null; after?: boolean; hidden?: boolean }
type Source = {
  scenes: {key: string; script: string; n: number; heading: string; dialogue_start?:number; blocks: Block[]}[]
  placements: Record<string, Placement>
  missing: number
}
type Entry = Block & { scene: string; moved: boolean; companions: string[] }
const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toUpperCase()

export function useReaderScript(enabled:boolean, asset:string, version:string, mapped:boolean) {
  const path=transcriptKey(asset,version)+'/script-actions'
  return useSWR<Source>(enabled ? path+(mapped?'?mapped=true':'') : null, (key:string)=>api.get<Source>(key))
}

// This is a reading projection only. Never write automatic boundaries to Continuity.
export function readerScenes(rows:SheetRow[], source?:Source) {
  if(!source?.scenes?.length)return rows
  const scripts=new Map(source.scenes.map(s=>[s.key,s]))
  const groups=new Map<string,SheetRow[]>()
  const result:SheetRow[]=[]
  const linked=rows.some(row=>row.script_key&&scripts.has(row.script_key))
  if(!linked)return rows
  for(const row of rows){
    if(!row.script_key||!scripts.has(row.script_key)){
      if(row.script_key||Object.values(row.by??{}).includes('you'))result.push(row)
      continue
    }
    const group=groups.get(row.script_key)??[]
    group.push(row)
    groups.set(row.script_key,group)
  }
  // A silent scene can still use a picture boundary, but a stray insert
  // outside its neighbouring dialogue anchors should not introduce it.
  const bounds=new Map<string,{lo?:number;hi?:number}>()
  const last=new Map<string,number>()
  for(const scene of source.scenes){
    if(!groups.has(scene.key))continue
    bounds.set(scene.key,{lo:last.get(scene.script)})
    if(scene.dialogue_start!=null)last.set(scene.script,scene.dialogue_start)
  }
  last.clear()
  for(const scene of [...source.scenes].reverse()){
    const boundary=bounds.get(scene.key)
    if(!boundary)continue
    boundary.hi=last.get(scene.script)
    if(scene.dialogue_start!=null)last.set(scene.script,scene.dialogue_start)
  }
  const projected=new Set<string>()
  const placed=new Set(Object.keys(source.placements??{}).map(k=>k.slice(0,k.lastIndexOf('/'))))
  for(const [key,group] of groups){
    const script=scripts.get(key)!
    const start=script.dialogue_start
    const manual=group.filter(r=>Object.entries(r.by??{}).some(([field,by])=>
      by==='you'&&['start','location','dn','number','int_ext'].includes(field)))
    const saved=group.filter(r=>placed.has(r.id))
    if(manual.length||saved.length>1){
      result.push(...new Set([...manual,...saved]))
      continue
    }
    const {lo,hi}=bounds.get(key)??{}
    const possible=start==null&&!saved.length&&((lo??-1)<(hi??Infinity))
      ?group.filter(r=>r.start>(lo??-1)&&r.start<(hi??Infinity)):group
    if(!possible.length)continue
    const longest=possible.reduce((a,b)=>a.end-a.start>=b.end-b.start?a:b)
    const containing=start==null?undefined:group.find(r=>r.start<=start&&start<r.end)
    const row=saved[0]??containing??longest
    const heading=script.heading?.trim()
    // Keep a short lead-in when the matching dialogue is in the right shot.
    const time=start==null?row.start:containing&&start-containing.start<=5?containing.start:start
    if(time!==row.start||group.length>1)projected.add(row.id)
    result.push({...row,...(heading?{location:heading,int_ext:'',dn:''}:{}),start:time})
  }
  result.sort((a,b)=>a.start-b.start)
  const end=Math.max(...rows.map(r=>r.end))
  return result.map((row,i)=>{
    const next=result[i+1]?.start
    if(projected.has(row.id))
      return {...row,end:next??Math.max(end,row.start)}
    return next!=null&&row.end>next?{...row,end:next}:row
  })
}

export function indexActions(source: Source, scenes: SheetRow[], segments: TranscriptSegment[], map?: MapState) {
  const slots = new Map<string, Entry[]>()
  const times = new Map<number, number | undefined>()
  segments.forEach((line,i) => times.set(line.start, times.has(line.start) ? undefined : i))
  const byKey = new Map<string, Source['scenes'][number] | null>()
  for (const scene of source.scenes) byKey.set(scene.key, byKey.has(scene.key) ? null : scene)
  for (const row of scenes) {
    let script = row.script_key ? byKey.get(row.script_key) : null
    if (!row.script_key && row.id.startsWith('map-')) {
      const mapped = map?.scenes.find(s => 'map-' + s.id === row.id)
      if (mapped) script = source.scenes.find(s => s.script === map?.script_ids?.[mapped.script_index]
        && s.n === mapped.n && norm(s.heading) === norm(mapped.heading))
    }
    // One move per scene and destination. Keep previous line placements
    // separate, even when two scenes point to the same transcript line.
    const grouped = new Map<string, Entry>()
    for (const block of script?.blocks ?? []) {
      const position = source.placements[row.id + '/' + block.id]
      const line = position?.start == null ? undefined : times.get(position.start)
      const slot = position?.hidden ? 'hidden' : line == null ? 'scene-' + row.id : (position.after ? 'after-' : 'before-') + line
      const groupKey=position?.hidden?'removed-'+position.start+'-'+position.after:slot
      const previous = grouped.get(groupKey)
      if (previous) {
        previous.companions.push(block.id)
        previous.text += ' ' + block.text
        previous.moved ||= !!position
        continue
      }
      const entry = {...block, scene: row.id, moved: !!position, companions: []}
      grouped.set(groupKey, entry)
      const entries = slots.get(slot) ?? []
      entries.push(entry)
      slots.set(slot, entries)
    }
  }
  return slots
}

export function useScriptActions(enabled: boolean, asset: string, version: string, revision: string,
  scenes: SheetRow[], segments: TranscriptSegment[], source:ReturnType<typeof useReaderScript>, map?: MapState) {
  const transcript = transcriptKey(asset, version)
  const path = transcript + '/script-actions'
  const { mutate } = useSWRConfig()
  const { data, error, mutate: refresh } = source
  const slots = useMemo(() => enabled && data?.scenes ? indexActions(data, scenes, segments, map) : null,
    [enabled, data, scenes, segments, map])
  const [drag, setDrag] = useState<{entry: Entry; revision: string} | null>(null)
  const [editing, setEditing] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  async function save(entry: Entry, line: number | null, after: boolean, expected = revision, hidden?:boolean) {
    if (!data || saving) return
    setSelected(null)
    setSaving(true)
    setNotice('')
    try {
      if (expected !== revision) throw Error()
      const result = await api.patch<Pick<Source,'placements'> & {updated_at:string}>(path, {
        scene: entry.scene, block: entry.id, line, after, revision, ...(hidden==null?{}:{hidden}),
        ...(entry.companions.length ? {companions:entry.companions} : {}),
      })
      await refresh({...data, placements: result.placements}, false)
      await mutate(transcript, (old?: Transcript) => old?.updated_at === revision
        ? {...old, updated_at: result.updated_at} : old, false)
      setNotice(hidden===true?'Removed from this screenplay only.':hidden===false?'Action restored.':line == null ? 'Action returned to its heading.' : 'Action moved in this cut only.')
    } catch {
      setNotice('Could not save action. Refresh the transcript and check edit access.')
    } finally { setSaving(false) }
  }
  function render(slot: string, active = false) {
    return slots?.get(slot)?.map(entry => {
      const id = entry.scene + '/' + entry.id
      if (!editing) return <p key={id} className={active?'mt-2 font-bold':'mt-2'}>{entry.text}</p>
      const choosing = selected === id
      return (
        <div key={id}>
      <div className="group/action my-2 flex items-start gap-1">
        <button type="button" draggable={!saving && !!revision} disabled={saving || !revision}
          aria-expanded={choosing}
          onClick={()=>setSelected(choosing ? null : id)}
          title="Drag to dialogue or click to choose a line"
          onDragStart={e => {
            e.dataTransfer.setData('application/x-freeframe-action', entry.id)
            e.dataTransfer.effectAllowed = 'move'
            setSelected(null)
            setDrag({entry, revision})
          }} onDragEnd={() => setDrag(null)}
          className={'flex flex-1 cursor-grab items-start gap-1 rounded text-left hover:bg-accent/10 active:cursor-grabbing ' + (active ? 'font-bold' : '')}>
          <GripVertical size={14} className="mt-1 shrink-0 opacity-50" aria-hidden />{entry.text}
        </button>
        {entry.moved && <button type="button" title="Return action to scene heading" disabled={saving}
          aria-label="Return action to scene heading" onClick={() => void save(entry, null, false)}><RotateCcw size={14}/></button>}
        <button type="button" disabled={saving} aria-label="Remove action from this screenplay"
          title="Remove from this screenplay only" onClick={()=>void save(entry,null,false,revision,true)}>
          <Trash2 size={15}/>
        </button>
      </div>
      {choosing && <LinePicker segments={segments} scene={scenes.find(s=>s.id===entry.scene)}
        cancel={()=>setSelected(null)} place={(i,after)=>void save(entry,i,after)} />}
      </div>
    )})
  }
  const status = !enabled ? '' : error ? 'Script action unavailable.' : !data ? 'Reading script…'
    : saving ? 'Saving placement…' : notice || (data.missing ? 'Some linked scripts are unavailable.'
    : !slots?.size ? 'No linked action for these scenes.' : '')
  const hidden=slots?.get('hidden')??[]
  const arrange = slots?.size && revision ? (<>
    {!!hidden.length&&<details className="max-h-40 overflow-auto text-xs">
      <summary className="cursor-pointer">Removed action ({hidden.length})</summary>
      {hidden.map(entry=><div key={entry.scene+'/'+entry.id} className="flex gap-2 p-2">
        <span>{entry.text}</span>
        <button type="button" className="text-accent" disabled={saving}
          onClick={()=>void save(entry,null,false,revision,false)}>Restore</button>
      </div>)}
    </details>}
    <button type="button" disabled={saving} aria-pressed={editing}
      className="rounded border border-border px-2 py-1 text-xs hover:bg-accent/10"
      onClick={()=>{
        setEditing(!editing)
        setSelected(null)
        setDrag(null)
        setNotice('')
      }}>{editing?'Done arranging':'Arrange action'}</button>
  </>) : null
  return {render, status, arrange, drag, drop(i: number, after: boolean) {
    if (drag) void save(drag.entry, i, after, drag.revision)
    setDrag(null)
  }}
}


function LinePicker({segments, scene, place, cancel}: {
  segments: TranscriptSegment[]
  scene?: SheetRow
  place: (i:number, after:boolean)=>void
  cancel: ()=>void
}) {
  const [query,setQuery] = useState('')
  const q = query.toLowerCase().trim()
  const matches = []
  for (const [i,line] of segments.entries()) {
    if (q ? !(line.speaker+' '+line.text).toLowerCase().includes(q)
      : scene && (line.start < scene.start || line.start >= scene.end)) continue
    matches.push({i,line})
    if (matches.length===40) break
  }
  return <div className="mb-3 rounded-md bg-bg-secondary p-2 font-sans text-xs text-text-primary">
    <div className="flex gap-2">
      <input type="search" aria-label="Find dialogue for action" placeholder="Search dialogue across this cut"
        className="min-w-0 flex-1 rounded border border-border bg-bg-primary p-1.5"
        value={query} onChange={e=>setQuery(e.target.value)} />
      <button type="button" onClick={cancel}>Cancel</button>
    </div>
    <div className="mt-1 max-h-44 overflow-y-auto">
      {!matches.length && <p>{q ? 'No matching dialogue.' : 'No dialogue here. Search another scene.'}</p>}
      {matches.map(({i,line})=><div key={i} className="flex items-center gap-2 border-b border-border py-2">
        <span className="min-w-0 flex-1">{line.speaker && <strong>{line.speaker} · </strong>}{line.text}</span>
        <button type="button" className="text-accent" onClick={()=>place(i,false)}>Before</button>
        <button type="button" className="text-accent" onClick={()=>place(i,true)}>After</button>
      </div>)}
      {matches.length===40 && <p>Showing the first 40 lines. Search to narrow the list.</p>}
    </div>
  </div>
}
