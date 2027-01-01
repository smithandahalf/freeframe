'use client'

import { SessionList } from '@/components/editorial/session-list'

import { matchWords } from '@/lib/tool-search'
import * as React from 'react'
import Link from 'next/link'
import useSWR from 'swr'
import { Download, Star, Trash2, Plus, Music } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { useAuthStore } from '@/stores/auth-store'
import { putFile, titleFromFile } from '@/lib/music-match'
import { MusicBulkAdd } from './music-bulk-add'
import { MusicFilesCell, type MusicFiles } from './music-files'

type Project = {id:string; name:string; edit:boolean}
type Field = 'title'|'composer'|'publisher'|'pro'|'notes'|'license_status'|'fee'
type Entry = Record<Field,string> & {
  id:string; source_name:string; files?:MusicFiles; favorite:boolean; collections:string[]
  historical?:string[]; projects:string[]; suggestions:{project:string;source:string;name:string}[]
  uploaded:string; uses:number
}
type Catalog = {projects:Project[]; library:Entry[]; tracks:Entry[]}
const button='rounded-md border border-border bg-bg-secondary px-3 py-1.5 text-xs text-text-primary hover:bg-bg-hover disabled:opacity-50'
const field='rounded-md border border-border bg-bg-secondary px-2 py-1.5 text-sm text-text-primary'
const filters=['All Music','Favorites','Recently Added','Unassigned','Review matches']
const credits: [Field,string][]=[['title','Title'],['composer','Composer'],['publisher','Publisher'],['pro','PRO']]
const local: [Field,string][]=[['license_status','Clearance'],['fee','Usage fee'],['notes','Project notes']]
const endpoint='/workspace-music'

function FileChip({ entry, slot }: { entry: Entry; slot: 'temp' | 'master' }) {
  const f = entry.files?.[slot]
  if (!f) return <span className="block px-1.5 py-1 text-xs text-text-tertiary">—</span>
  const open = async (download: boolean) => {
    const q = new URLSearchParams({ slot, ...(download ? { download: 'true' } : {}) })
    const r = await api.get<{ url: string }>(`/me/music-library/${entry.id}/file?${q}`)
    window.open(r.url, '_blank', 'noopener')
  }
  return (
    <span className="flex items-center gap-1 px-1.5 py-1 text-xs">
      <button type="button" onClick={() => void open(false)} title={`Play ${f.name}`} className="min-w-0 truncate text-left text-accent hover:underline">
        {f.name || (slot === 'temp' ? 'Temp' : 'Master')}
      </button>
      <button type="button" onClick={() => void open(true)} title="Download" aria-label={`Download ${f.name}`} className="shrink-0 rounded p-0.5 text-text-tertiary hover:text-text-primary">
        <Download className="h-3 w-3" />
      </button>
    </span>
  )
}


export function MusicBrowser({project,asset,shared=false}:{project?:string;asset?:string;shared?:boolean}){
  const owner=useAuthStore(s=>s.user?.id)
  const {data,error,mutate}=useSWR(owner?[endpoint,owner,project]:null,()=>api.post<Catalog>(endpoint,{project}))
  const [filter,show]=React.useState('All Music')
  const [query,search]=React.useState('')
  const [selected,select]=React.useState<string[]>([])
  const [target,setTarget]=React.useState(project??'')
  const [message,note]=React.useState('')
  const [busy,working]=React.useState(false)
  const [bulk,drop]=React.useState(false)
  const [failure,fail]=React.useState('')
  const projects=data?.projects??[]
  const current=projects.find(p=>p.id===project)
  const edit=!shared||!!current?.edit
  const library=data?.library??[]
  const entries=shared?data?.tracks??[]:library
  const collections=[...new Set(library.flatMap(r=>r.collections))].sort()
  const cols=shared?[...credits,...local]:credits
  const collection=filter.startsWith('tag:')?filter.slice(4):''
  function includes(r:Entry,f:string){
    if(shared)return true
    if(f==='Favorites')return r.favorite
    if(f==='Recently Added')return !!r.uploaded
    if(f==='Unassigned')return !r.projects.length
    if(f==='Review matches')return r.suggestions.some(s=>!project||s.project===project)
    if(f.startsWith('tag:'))return r.collections.includes(f.slice(4))
    if(f.startsWith('project:'))return r.projects.includes(f.slice(8))
    return true
  }
  const matches=matchWords(query)
  const rows=entries.filter(r=>includes(r,filter)&&matches([r.title,r.source_name,r.composer,r.publisher,r.pro,r.files?.temp?.name,r.files?.master?.name,...r.collections])).sort((a,b)=>filter==='Recently Added'?
      b.uploaded.localeCompare(a.uploaded):a.title.localeCompare(b.title))
  const available=rows.filter(r=>!shared||!r.uses)
  const picked=available.filter(r=>selected.includes(r.id)).map(r=>r.id)
  const dest=projects.find(p=>p.id===target&&p.edit)
  function switchView(value:string){
    show(value);select([]);search('');note('');fail('')
    if(!project&&value.startsWith('project:'))setTarget(value.slice(8))
  }
  async function run(action:string,ids:string[],extra:Record<string,string>={},label='Saved'){
    if(busy&&action!=='edit')return
    working(true);note('');fail('')
    try{
      await api.post(endpoint,{action,ids,project,...extra})
      if(action!=='edit'&&action!=='favorite')select([])
      note(label)
      await mutate()
    }catch(e){
      fail(e instanceof ApiError&&e.status===409?'A recording conflicts or a cut uses this track. No changes saved. Review it in Project Music.':'Could not save. Check project access and reload to try again.')
      await mutate()
    }finally{working(false)}
  }
  function assign(ids:string[],pid:string,source?:string){
    const name=projects.find(p=>p.id===pid)?.name
    if(!name||!window.confirm(`Share ${ids.length} track(s), including files and credits, with ${name}? Existing project files and clearance stay intact.`))return
    void run('assign',ids,{project:pid,...(source?{target:source}:{})},`Added to ${name}`)
  }
  function collect(value:string){
    const name=value==='new' ? window.prompt('Collection name')?.trim() : value.slice(4)
    if(name)void run('collect',picked,{value:name},'Added to '+name)
  }
  async function save(r:Entry,k:Field,input:HTMLInputElement){
    const value=input.value.trim()
    if(value===r[k])return
    if(shared){await run('edit',[r.id],{field:k,value});return}
    try{await api.patch('/me/music-library/'+r.id,{[k]:value});await mutate()}
    catch{input.value=r[k];fail('Could not save that change.')}
  }
  const upload=async(id:string|null,f:File,slot:'temp'|'master',progress:(n:number)=>void)=>{
    const type=f.type||'application/octet-stream'
    const source_name=entries.find(r=>r.id===id)?.source_name??f.name
    const root=`/assets/${asset}/cue-sheet/music-file`
    if(!shared&&!id)id=(await api.post<Entry>('/me/music-library',{source_name,title:titleFromFile(f.name)})).id
    const start=await api.post<{upload_url:string;key:string}>(shared?root+'/upload':'/me/music-library/files/upload',
      {file_name:f.name,content_type:type,file_size:f.size,...(shared?{source_name,slot}:{})})
    await putFile(start.upload_url,f,progress)
    await api.put(shared?root:`/me/music-library/${id}/file`,{slot,key:start.key,name:f.name,size:f.size,type,...(shared?{source_name}:{})})
  }
  function nav(value:string,name:string){
    const count=library.filter(r=>includes(r,value)).length
    return <button key={value} aria-pressed={filter===value} onClick={()=>switchView(value)}
      className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left hover:bg-bg-hover aria-pressed:bg-accent-muted aria-pressed:text-text-primary">
      <span className="truncate">{name}</span><span className="text-xs tabular-nums">{count}</span>
    </button>
  }
  if(error||!data)return <p className="p-5 text-sm">{error?'Could not load music. Check that the workspace music service is running.':'Loading music…'}</p>
  return <div className={(project?'min-h-0 flex-1':'absolute inset-0')+' overflow-auto bg-bg-primary p-4 text-sm text-text-secondary'}>
    {!project&&<Link href="/workspace" className="text-xs hover:text-text-primary">← My workspace</Link>}
    <header className="my-3 flex flex-wrap items-center gap-2">
      <h1 className="mr-auto text-lg font-semibold text-text-primary">{shared?current?.name+' · Project Music':'My Music Library'}</h1>
      <input className={field} type="search" aria-label="Find music" placeholder="Find music" value={query} onChange={e=>{search(e.target.value);select([])}}/>
      {query&&<button className={button} onClick={()=>{search('');select([])}}>{rows.length} found · Clear search</button>}
      {edit&&(!project||shared)&&<button className={button} onClick={()=>drop(true)}><Music className="mr-1 inline size-4"/>Add music files</button>}
      {!project&&<button className={button} onClick={async()=>{
        const title=window.prompt('Title of the music')?.trim()
        if(!title)return
        try{await api.post('/me/music-library',{title});switchView('All Music');await mutate()}catch{fail('Could not add this title. Check for duplicates.')}
      }}><Plus className="mr-1 inline size-4"/>Add music</button>}
    </header>
    <MusicBulkAdd open={bulk} onOpenChange={drop} allowNew upload={upload} onDone={()=>void mutate()} where={shared?'this project':'your library'}
      targets={entries.map(r=>({id:r.id,label:r.title||r.source_name,names:[r.source_name,r.title],has:{temp:r.files?.temp?.name,master:r.files?.master?.name}}))}/>
    <div className="flex flex-col gap-4 md:flex-row">
      {!shared&&<aside className="max-h-[55vh] w-full shrink-0 overflow-auto md:max-h-[75vh] md:w-48">
        {filters.map(f=>nav(f,f))}
        <h2 className="mb-1 mt-4 px-2 text-xs font-semibold uppercase tracking-wide">Projects</h2>
        {projects.map(p=>nav('project:'+p.id,p.name))}
        <h2 className="mb-1 mt-4 px-2 text-xs font-semibold uppercase tracking-wide">Collections</h2>
        {collections.map(n=>nav('tag:'+n,n))}
        {!collections.length&&<p className="px-2 text-xs">Select tracks to create a collection.</p>}
      </aside>}
      <section className="min-w-0 flex-1 space-y-2">
        <p className="text-xs">{shared?'Shared across all cuts. Tracks used by a cut stay in the project.':
          filter==='Review matches'?'Check each source name before sharing. Similar titles can be different recordings.':
          filter==='Recently Added'?'Newest available uploads first.':
          'Private library. Project labels come from shared files and confirmed assignments. Check Review matches for possible AAF matches.'}</p>
        <div className="flex min-h-9 flex-wrap items-center gap-2">
          <SessionList project={project} label={picked.length?'Spot selection':'Session list'}
            items={available.filter(r=>picked.includes(r.id)).map(r=>({title:r.title||r.source_name,source:'Music',detail:[r.composer,r.source_name].filter(Boolean).join(' · ')}))}/>
          <strong>{picked.length?picked.length+' selected':rows.length+' tracks'}</strong>
          {!shared&&<>
            {!project&&<select className={field} aria-label="Assign to project" value={target} onChange={e=>setTarget(e.target.value)}>
              <option value="">Choose project</option>{projects.filter(p=>p.edit).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
            </select>}
            {(!project||current?.edit)&&<button className={button} disabled={!picked.length||!dest||busy} onClick={()=>dest&&assign(picked,dest.id)}>Add to {dest?.name||'project'}</button>}
            <select className={field} disabled={!picked.length||busy} aria-label="Add to collection" value="" onChange={e=>collect(e.target.value)}>
              <option value="" disabled>Add to collection</option><option value="new">+ New collection</option>
              {collections.map(n=><option key={n} value={'tag:'+n}>{n}</option>)}
            </select>
            {collection&&<button disabled={!picked.length||busy} className={button} onClick={()=>void run('uncollect',picked,{value:collection})}>Remove from collection</button>}
          </>}
          {shared&&edit&&<button className={button} disabled={!picked.length||busy} onClick={()=>{
            if(window.confirm('Remove these unused tracks from Project Music? Your library and files are kept.'))void run('remove',picked,{},'Removed from project')
          }}>Remove from project</button>}
        </div>
        {failure&&<p role="alert" className="text-status-error">{failure}</p>}
        {message&&<p role="status" className="text-accent">{message}</p>}
        {!rows.length?<p className="rounded-lg border border-border p-6">{shared?'No music yet. Upload files or choose Browse Library.':'No tracks in this view.'}</p>:
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-left text-xs">
            <thead className="bg-bg-secondary"><tr>
              <th className="p-2">{edit&&<input type="checkbox" aria-label="Select all available tracks" checked={!!picked.length&&picked.length===available.length}
                onChange={e=>select(e.target.checked?available.map(r=>r.id):[])}/>}</th>
              {!shared&&<th>★</th>}
              {cols.map(([k,label])=><th key={k} className="px-2 py-2">{label}</th>)}
              <th className="px-2">{shared?'Temp / Master':'Files'}</th>
              {!project&&<th/>}
            </tr></thead>
            <tbody>{rows.map(r=><tr key={r.id} className="border-t border-border align-top hover:bg-white/[0.03]">
              <td className="p-2">{edit&&<input type="checkbox" disabled={shared&&!!r.uses} checked={picked.includes(r.id)} aria-label={'Select '+r.title}
                onChange={e=>select(e.target.checked?[...picked,r.id]:picked.filter(id=>id!==r.id))}/>}</td>
              {!shared&&<td className="pt-2"><button aria-pressed={r.favorite} disabled={busy} aria-label={'Favorite '+r.title}
                onClick={()=>void run('favorite',[r.id],{value:r.favorite?'no':'yes'})}><Star className="size-4 aria-pressed:text-accent" fill={r.favorite?'currentColor':'none'}/></button></td>}
              {cols.map(([k,label])=><td key={k} className="p-1">
                <input key={r[k]} defaultValue={r[k]} readOnly={!edit} aria-label={label+' of '+r.title}
                  className={(k==='title'?'min-w-48 text-text-primary':k==='pro'?'min-w-16':'min-w-28')+' w-full rounded bg-transparent p-1 hover:bg-bg-secondary focus:bg-bg-secondary'}
                  size={8} onBlur={e=>void save(r,k,e.currentTarget)} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur()}}/>
                {k==='title'&&<div className="space-y-1 px-1 pb-1 text-[11px]">
                  {r.title!==r.source_name&&<p className="break-all">{r.source_name}</p>}
                  {shared?<p>{r.uses?r.uses+' cue placements':'Unused'}</p>:<>
                    <p>{projects.filter(p=>r.projects.includes(p.id)).map(p=>p.name+(r.historical?.includes(p.id)?' (upload history)':'')).join(' · ')||'Unassigned'}</p>
                    {r.collections.length>0&&<p>{r.collections.join(' · ')}</p>}
                    {r.suggestions.filter(s=>!project||s.project===project).map(s=>{
                      const p=projects.find(p=>p.id===s.project)
                      return <button key={s.source} className="block text-left text-accent hover:underline" disabled={busy||!p?.edit}
                        onClick={()=>assign([r.id],s.project,s.source)}>Match to {p?.name} · {s.name}</button>
                    })}
                  </>}
                </div>}
              </td>)}
              <td className="min-w-36 p-1">{shared&&asset?<MusicFilesCell assetId={asset} source={r.source_name} files={r.files} canEdit={edit} onChanged={()=>void mutate()}/>:
                <>{(['temp','master'] as const).map(slot=>r.files?.[slot]&&<div key={slot}>{slot}<FileChip entry={r} slot={slot}/></div>)}</>}</td>
              {!project&&<td><button className="p-2 hover:text-status-error" aria-label={'Delete '+r.title} onClick={async()=>{
                if(!window.confirm('Delete this entry from your personal library? Project copies are kept.'))return
                try{await api.delete('/me/music-library/'+r.id);await mutate()}catch{fail('Could not delete the entry.')}
              }}><Trash2 className="size-4"/></button></td>}
            </tr>)}</tbody>
          </table>
        </div>}
      </section>
    </div>
  </div>
}
