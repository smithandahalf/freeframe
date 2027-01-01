'use client'
import * as React from 'react'
import {decisionLabel} from '@/lib/recognition'
import {useSWRConfig} from 'swr'
import {projectCast} from '@/lib/character-archive'
import type {Audition} from './cast-samples'
import {sharedCast,choice,type Collision,type ProjectCut,finishLater,syncCharacters,syncCuts} from '@/lib/project-characters'
import {queueEnrollment,refKey} from '@/lib/studio-library'
import type {StudioConnection} from '@/lib/studio-pairing'

type Props={audition?:Audition;owner:string;project:string;version:string;paired?:StudioConnection;seek:(time:number)=>void;tc:(n:number)=>string;busy:boolean}
const control='rounded border border-border px-2 py-1 hover:bg-bg-hover disabled:opacity-50'

export function ProjectCharacters({audition,owner,project,version,paired,seek,tc,busy}:Props){
  const {mutate}=useSWRConfig()
  const [notice,show]=React.useState('Checking project library…')
  const [conflicts,setConflicts]=React.useState<Collision[]>([])
  const [cuts,list]=React.useState<ProjectCut[]>([])
  const [pending,setPending]=React.useState(0)
  const [retry,recheck]=React.useReducer(x=>x+1,0)
  const generation=React.useRef('')
  const poll=React.useRef<Awaited<ReturnType<typeof queueEnrollment>>|null>(null)
  React.useEffect(()=>{
    let live=true,running=false,again=false,dirty=false
    let timer:number
    function schedule(ms:number){
      window.clearTimeout(timer)
      if(live)timer=window.setTimeout(run,ms)
    }
    function changed(e:Event){
      const id=(e as CustomEvent<string>).detail
      if(id!=='cast:'+JSON.stringify([owner,project])&&!id.startsWith(JSON.stringify([owner,project]).slice(0,-1)+','))return
      dirty=true
      show('Saving character library…')
      if(running)again=true
      else schedule(300)
    }
    async function run(){
      if(!live)return
      if(running){again=true;return}
      running=true
      let delay=60000
      try{
        const {rows,response,collisions}=await syncCharacters(owner,project,version)
        if(!live)return
        setConflicts(collisions)
        list(response.cuts)
        await mutate(['local-project-cast',owner,project],rows,{revalidate:false})
        const saved=await syncCuts(owner,project,version)
        if(!live)return
        if(saved.current)list(saved.current)
        setPending(saved.pending)
        const refs=response.links.filter(l=>l.name&&!l.paused)
        const key=JSON.stringify([paired?.channel,owner,project,response.generation])
        if(!paired||!response.generation)show(refs.length?'Project saved · Studio pairing is optional for browsing':'Character library saved')
        else{
          try{
            if(generation.current!==key||!poll.current){
              poll.current=await queueEnrollment(paired,owner,project,response.generation,refs)
              generation.current=key
            }
            const missing=await poll.current()
            if(!live)return
            if(missing===null){show('Project saved · Waiting for Mac Studio');delay=8000}
            else show(missing?'Project saved · '+missing+' samples unavailable or paused on Mac Studio':'Character library saved')
          }catch{
            poll.current=null
            show('Project saved · Studio sync pending')
            delay=15000
          }
        }
        dirty=again||!!saved.pending||!poll.current&&!!paired&&!!response.generation
      }catch{
        if(live)show('Project sync pending · Keeping local changes')
        delay=15000
      }finally{
        running=false
        schedule(again?300:delay)
        again=false
      }
    }
    function online(){schedule(0)}
    window.addEventListener('ff-cast-changed',changed)
    window.addEventListener('online',online)
    window.addEventListener('focus',online)
    schedule(100)
    return ()=>{live=false;if(dirty||running)finishLater(owner,project,version);window.clearTimeout(timer);window.removeEventListener('ff-cast-changed',changed);window.removeEventListener('online',online);window.removeEventListener('focus',online)}
  },[owner,project,version,paired,mutate,retry])
  async function resolve(c:Collision,useLocal:boolean){
    try{
      const current=await projectCast(owner,project)
      const latest=current.find(r=>refKey(r)===refKey(c.local))
      if(!latest||choice(latest)!==choice(c.local)||latest.rev!==c.local.rev){
        recheck()
        return
      }
      await projectCast(owner,project,current.map(r=>refKey(r)!==refKey(c.local)?r:
        useLocal?{...c.remote,name:c.local.name,paused:c.local.paused}:c.remote))
      recheck()
    }catch{show('Could not save this choice. Try again.')}
  }
  return <div className="max-h-40 shrink-0 overflow-auto">
    <div role="status">{conflicts.length?'Review conflicting character links':pending?'Cut sync pending':notice}
      <button className="ml-2 text-accent" disabled={busy} onClick={recheck}>{pending||notice.includes('pending')?'Retry':'Refresh project'}</button></div>
    {!!pending&&<p role="alert">{pending} cut records still local. Existing project decisions were preserved.</p>}
    {conflicts.map(c=><div className="flex flex-wrap gap-1" key={refKey(c.local)}>
      <span>Different names for one {c.local.kind}</span>
      <button className={control} disabled={busy} onClick={()=>void resolve(c,false)}>Use project · {c.remote.name||'Unlinked'}</button>
      <button className={control} disabled={busy} onClick={()=>void resolve(c,true)}>Use local · {c.local.name||'Unlinked'}</button>
    </div>)}
    {!!cuts.length&&<details>
      <summary className="cursor-pointer text-accent">Saved identifications for this cut</summary>
      {cuts.map((c,i)=><div key={c.analysis}>
        {cuts.length>1&&<strong>Analysis {i+1}</strong>}
        <SharedCast cut={c} tc={tc} seek={seek} audition={audition}/>
        {!!c.decisions.length&&<details><summary className="cursor-pointer">{c.decisions.length} review decisions saved</summary>
          {c.decisions.map((d,n)=><p key={n}>{d.id[0]==='F'?'Face':'Voice'} {Number(d.id.slice(1))+1} · {d.action==='omit'||d.action==='ignore'?'Ignored · '+decisionLabel(d,tc):[d.action,d.name,d.answer].join(' ')}</p>)}
        </details>}
      </div>)}
    </details>}
  </div>
}
export function SharedCast({cut,tc,seek,audition}:Pick<Props,'tc'|'seek'|'audition'>&{cut:Pick<ProjectCut,'labels'|'moments'>}){
  const [query,search]=React.useState('')
  const [kind,filter]=React.useState('All')
  const cast=React.useMemo(()=>sharedCast(cut),[cut])
  const matches=cast.filter(c=>c.name.toLowerCase().includes(query.trim().toLowerCase()))
    .map(c=>({...c,rows:c.rows.filter(r=>kind==='All'||r.voice===(kind==='Voices'))})).filter(c=>c.rows.length)
  return <>
    <div className="flex gap-2 py-1">
      <input className={control+' min-w-0 flex-1 bg-bg-primary'} aria-label="Search shared cast" placeholder="Find a saved character" value={query} onChange={e=>search(e.target.value)}/>
      <select className={control+' bg-bg-primary'} aria-label="Shared sample type" value={kind} onChange={e=>filter(e.target.value)}>
        <option>All</option><option>Faces</option><option>Voices</option>
      </select>
    </div>
    {!matches.length&&<p>No matching saved samples.</p>}
    {matches.map(({name,rows})=><details key={name}>
      <summary className="cursor-pointer">{name} · {rows.length} {rows.length===1?'sample':'samples'}</summary>
      <SavedTimes key={kind} rows={rows} tc={tc} seek={seek} audition={audition}/>
    </details>)}
  </>
}
function SavedTimes({rows,tc,seek,audition}:Pick<Props,'tc'|'seek'|'audition'>&{rows:ReturnType<typeof sharedCast>[number]['rows']}){
  const [limit,more]=React.useState(10)
  return <>{rows.slice(0,limit).map(({start,end,voice,id},i)=><button key={i} className={control}
    onClick={()=>voice&&audition?audition(start,end):seek(start)}>
    {voice&&audition?'Play voice':voice?'Voice':'Face'} {Number(id.slice(1))+1} · {tc(start)}
  </button>)}
    {rows.length>limit&&<button onClick={()=>more(limit+20)}>Show more</button>}</>
}
