import { useMemo, useState } from 'react'
import useSWR, { useSWRConfig } from 'swr'
import { GripVertical, RotateCcw } from 'lucide-react'
import type { SheetRow } from '@/components/editorial/continuity-sheet'
import { api } from '@/lib/api'
import { transcriptKey, type Transcript, type TranscriptSegment } from '@/lib/transcripts'
import type { MapState } from '@/lib/script-map'

type Block = { id: string; text: string }
type Placement = { start: number | null; after: boolean }
type Source = {
  scenes: {key: string; script: string; n: number; heading: string; blocks: Block[]}[]
  placements: Record<string, Placement>
  missing: number
}
type Entry = Block & { scene: string; moved: boolean; companions: string[] }
const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toUpperCase()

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
      const slot = line == null ? 'scene-' + row.id : (position.after ? 'after-' : 'before-') + line
      const previous = grouped.get(slot)
      if (previous) {
        previous.companions.push(block.id)
        previous.text += ' ' + block.text
        previous.moved ||= !!position
        continue
      }
      const entry = {...block, scene: row.id, moved: !!position, companions: []}
      grouped.set(slot, entry)
      const entries = slots.get(slot) ?? []
      entries.push(entry)
      slots.set(slot, entries)
    }
  }
  return slots
}

export function useScriptActions(enabled: boolean, asset: string, version: string, revision: string,
  scenes: SheetRow[], segments: TranscriptSegment[], map?: MapState) {
  const transcript = transcriptKey(asset, version)
  const path = transcript + '/script-actions'
  const { mutate } = useSWRConfig()
  const { data, error, mutate: refresh } = useSWR<Source>(enabled ? (map ? path + '?mapped=true' : path) : null, (key: string) => api.get<Source>(key))
  const slots = useMemo(() => enabled && data?.scenes ? indexActions(data, scenes, segments, map) : null,
    [enabled, data, scenes, segments, map])
  const [drag, setDrag] = useState<{entry: Entry; revision: string} | null>(null)
  const [editing, setEditing] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  async function save(entry: Entry, line: number | null, after: boolean, expected = revision) {
    if (!data || saving) return
    setSelected(null)
    setSaving(true)
    setNotice('')
    try {
      if (expected !== revision) throw Error()
      const result = await api.patch<Pick<Source,'placements'> & {updated_at:string}>(path, {
        scene: entry.scene, block: entry.id, line, after, revision,
        ...(entry.companions.length ? {companions:entry.companions} : {}),
      })
      await refresh({...data, placements: result.placements}, false)
      await mutate(transcript, (old?: Transcript) => old?.updated_at === revision
        ? {...old, updated_at: result.updated_at} : old, false)
      setNotice(line == null ? 'Action returned to its heading.' : 'Action moved in this cut only.')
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
      </div>
      {choosing && <LinePicker segments={segments} scene={scenes.find(s=>s.id===entry.scene)}
        cancel={()=>setSelected(null)} place={(i,after)=>void save(entry,i,after)} />}
      </div>
    )})
  }
  const status = !enabled ? '' : error ? 'Script action unavailable.' : !data ? 'Reading script…'
    : saving ? 'Saving placement…' : notice || (data.missing ? 'Some linked scripts are unavailable.'
    : !slots?.size ? 'No linked action for these scenes.' : '')
  const arrange = slots?.size && revision ? (
    <button type="button" disabled={saving} aria-pressed={editing}
      className="rounded border border-border px-2 py-1 text-xs hover:bg-accent/10"
      onClick={()=>{
        setEditing(!editing)
        setSelected(null)
        setDrag(null)
        setNotice('')
      }}>{editing?'Done arranging':'Arrange action'}</button>
  ) : null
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
