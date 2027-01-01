'use client'

import * as React from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {cancelScan,type Progress} from '@/lib/character-scan'
import {writeLooks,type PositionPatch} from '@/lib/character-archive'
import type {StudioConnection} from '@/lib/studio-pairing'
import type {Appearance,Report} from '@/lib/character-lab'
import {ambiguous,type ReviewFace} from '@/lib/face-review'
import {requestPass,fetchPass} from '@/lib/face-positions'
import {sceneLooks,lookIndex,type Look,lookSamples,lookRequest,finishLooks,lookFor,type LookState,type Wardrobe} from '@/lib/wardrobe'
import {FramePreview} from './sample-media'

const button='rounded border border-border px-2 py-1 text-text-primary hover:bg-bg-hover disabled:opacity-50'

export function WardrobePass({locating,onStarting,id,archive,report,rows,positions,state,connection,refresh,faces,wardrobe,tc,names=[],assign,locked,undoBar}:{
  names?:string[];assign?:(entry:ReviewFace,name:string)=>Promise<boolean>;locked?:boolean;undoBar?:React.ReactNode
  locating?:boolean;onStarting?:(active:boolean)=>void
  id:string;archive:{key:CryptoKey;savedAt:number};report:Report;rows:Appearance[];positions?:PositionPatch
  state:LookState|null;connection?:StudioConnection;refresh:()=>Promise<unknown>
  faces?:Map<string,ReviewFace>;wardrobe:Wardrobe;tc:(t:number)=>string
}){
  const [progress,update]=React.useState<Progress>()
  const [error,fail]=React.useState('')
  const [note,notify]=React.useState('')
  const [busy,setBusy]=React.useState(false)
  const [retry,again]=React.useReducer(n=>n+1,0)
  const [editing,edit]=React.useState(false)
  const pending=state?.pending
  const reload=React.useEffectEvent(async()=>{await refresh()})
  const samples=React.useMemo(()=>lookSamples(report,rows,state?.looks,positions),[report,rows,state,positions])
  async function change(entry:ReviewFace,look:Look,name?:string){
    if(!state||pending||busy||editing||locked||faces?.get(entry.key)!==entry)return
    edit(true);fail('');notify('')
    try{
      if(name!==undefined){
        if(!assign||!await assign(entry,name))throw Error()
        notify(tc(entry.at)+(name?' assigned to '+name: ' unlinked')+' · One face changed.')
      }else{
        const looks=state.looks.map(item=>item===look?{...item,ignored:!item.ignored}:item)
        await writeLooks(id,archive,state,{revision:crypto.randomUUID(),looks})
        await refresh()
        notify(look.ignored?'Outfit restored.':'Outfit ignored. Face and voice unchanged.')
      }
    }catch{fail('Could not verify this edit. Reopen Wardrobe to check before retrying.')}
    finally{edit(false)}
  }
  React.useEffect(()=>{
    if(!pending||!state||pending.ticket.channel!==connection?.channel||!connection)return
    const controller=new AbortController()
    const {signal}=controller
    async function run(){
      fail('')
      const result=await fetchPass(connection!,pending!.ticket,signal,update,'Checking wardrobe')
      signal.throwIfAborted()
      const next=result?finishLooks(report,state!,result):{revision:crypto.randomUUID(),looks:state!.looks}
      await writeLooks(id,archive,state,next)
      void cancelScan(pending!.ticket).catch(()=>{})
      const added=next.looks.length-state!.looks.length
      notify(!result?'Pass expired or failed. Check the Studio helper.':added?'Added '+added+' wardrobe samples.':'No additional clear outfits found.')
      await reload()
    }
    void run().catch(e=>{if(!signal.aborted)fail(e?.message||'Could not save wardrobe results.')})
    return ()=>controller.abort()
  },[pending,state,connection,report,id,archive,retry])
  async function start(){
    if(locating||!connection||busy||pending||!samples.length)return
    onStarting?.(true);update(undefined)
    setBusy(true);fail('');notify('')
    try{
      const request=await lookRequest(report,samples)
      const ticket=await requestPass(request,connection,new AbortController().signal,'looks')
      try{
        await writeLooks(id,archive,state,{revision:crypto.randomUUID(),looks:state?.looks??[],
          pending:{ticket,analysis:request.analysis,indices:samples.map(s=>s[0])}})
      }catch(e){void cancelScan(ticket).catch(()=>{});throw e}
      await refresh()
    }catch(e){
      fail(e instanceof Error&&e.message==='Mac Studio is busy. Try again shortly.'?
        'Mac Studio is running another job. Try again when it finishes.':
        e instanceof Error&&e.message.startsWith('Could not open this version')?e.message:
          'Could not start wardrobe matching. Check the Studio connection and try again.')
    }finally{setBusy(false);onStarting?.(false)}
  }
  async function stop(){
    if(!pending||busy)return
    setBusy(true)
    try{
      await cancelScan(pending.ticket)
      await writeLooks(id,archive,state,{revision:crypto.randomUUID(),looks:state!.looks})
      await refresh()
      fail('')
    }catch{fail('Reopen this cut to check wardrobe status.')}
    finally{setBusy(false)}
  }
  return <div className="flex flex-wrap items-center gap-2">
    <Dialog.Root>
      <Dialog.Trigger className={button}>Wardrobe{state?.looks.length?' · '+state.looks.length:''}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[115] bg-black/60"/>
        <Dialog.Content className="fixed left-1/2 top-1/2 z-[116] flex max-h-[85vh] w-[min(52rem,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-xl border border-border bg-bg-secondary p-4 text-sm text-text-primary shadow-xl">
          <div className="flex items-center justify-between">
            <Dialog.Title className="font-semibold">Character wardrobe</Dialog.Title>
            <Dialog.Close className={button}>Close</Dialog.Close>
          </div>
          <Dialog.Description className="text-text-secondary">Change the character for one face, or ignore only the clothing clue. Checking for new outfits downloads the cut to Mac Studio.</Dialog.Description>
          {!pending&&<div className="flex flex-wrap items-center gap-2">
            {!!samples.length?<button disabled={locating||busy||editing||!connection} className={button+' bg-accent-muted'} onClick={()=>void start()}>
              {busy?'Starting…':state?.looks.length?'Check remaining outfits':'Check outfits on Mac Studio'}
            </button>:<span>{state?.looks.length?'All located appearances checked.':'Add face positions first.'}</span>}
            {locating&&<span role="status">Face positions are in progress. Start wardrobe matching when they finish.</span>}
            {!connection&&!!samples.length&&<span>Pair Mac Studio in the project character library.</span>}
          </div>}
          {pending&&<p role="status">{progress?.message||'Waiting for Studio'} · You can close this window.</p>}
          {error&&<p role="alert">{error}</p>}
          {note&&<p role="status">{note}</p>}
          <p className="text-xs text-text-secondary">Saved on this device · {wardrobe.current.size} active samples in this cut · {wardrobe.prior.length} confirmed examples from other cuts in this project</p>
          {state&&faces&&!!state.looks.length&&<Outfits report={report} looks={state.looks} faces={faces}
            wardrobe={wardrobe} tc={tc} names={names} change={change} disabled={busy||editing||locked||!!pending||!assign}/>}
          {undoBar}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
    {pending&&<>
      <span role="status">{connection?.channel!==pending.ticket.channel?'Reconnect Mac Studio':progress?.message||'Checking wardrobe'} {progress?.percent!=null?progress.percent+'%':''}</span>
      {error&&<button className={button} onClick={again}>Resume</button>}
      <button className={button} disabled={busy} onClick={()=>void stop()}>Cancel wardrobe pass</button>
    </>}
    {error&&!locating&&<span role="alert" className="text-amber-400">{error}</span>}
  </div>
}

type Item={entry:ReviewFace;look:Look;guess?:string;different:boolean}
type Change=(entry:ReviewFace,look:Look,name?:string)=>Promise<void>

function Outfits({report,looks,faces,wardrobe,tc,names,change,disabled}:{
  report:Report;looks:Look[];faces:Map<string,ReviewFace>;wardrobe:Wardrobe
  tc:(t:number)=>string;names:string[];change:Change;disabled:boolean
}){
  const [filter,show]=React.useState('All')
  const [name,choose]=React.useState('')
  const [page,go]=React.useState(0)
  const list=React.useRef<HTMLDivElement>(null)
  const items=React.useMemo(()=>{
    const index=lookIndex(report,looks,true)
    const confirmed=new Map<string,ReviewFace[]>()
    const rows:Item[]=[]
    for(const entry of faces.values()){
      const look=lookFor(index,entry)
      if(!look)continue
      if(entry.anchor&&!look.ignored){
        const group=confirmed.get(entry.anchor)??[]
        group.push(entry)
        confirmed.set(entry.anchor,group)
      }
      const guess=!entry.anchor&&entry.eligible&&!ambiguous(entry.guesses)?entry.guesses[0]?.name:undefined
      rows.push({entry,look,guess,different:false})
    }
    const compare=new Set<ReviewFace>()
    for(const group of confirmed.values()){
      for(const scene of sceneLooks(group,wardrobe))if(scene.different)scene.rows.forEach(row=>compare.add(row))
    }
    for(const item of rows)item.different=compare.has(item.entry)
    return rows.sort((a,b)=>a.entry.at-b.entry.at)
  },[report,looks,faces,wardrobe])
  const filtered=items.filter(({entry,guess,look})=>
    (!name||name===(entry.anchor||guess))&&(filter==='Ignored'?look.ignored:!look.ignored&&
      (filter==='All'||(filter==='Confirmed'?entry.anchor:filter==='Suggested'?guess:!entry.anchor&&!guess))))
  const size=8
  const current=Math.min(page,Math.max(0,Math.ceil(filtered.length/size)-1))
  React.useEffect(()=>{if(list.current)list.current.scrollTop=0},[current,name,filter])
  return <>
    <div className="flex flex-wrap items-center gap-2">
      <select className="rounded bg-bg-primary p-2" aria-label="Outfit status" value={filter} onChange={e=>{show(e.target.value);go(0)}}>
        {['All','Suggested','Confirmed','Unknown','Ignored'].map(f=><option key={f}>{f}</option>)}
      </select>
      <select className="min-w-0 flex-1 rounded bg-bg-primary p-2" aria-label="Wardrobe character" value={name} onChange={e=>{choose(e.target.value);go(0)}}>
        <option value="">All characters</option>
        {names.map(n=><option key={n}>{n}</option>)}
      </select>
      <button className={button} disabled={!current} onClick={()=>go(current-1)}>Previous</button>
      {filtered.length?current*size+1+'–'+Math.min(filtered.length,(current+1)*size)+' of '+filtered.length:'0 results'}
      <button className={button} disabled={(current+1)*size>=filtered.length} onClick={()=>go(current+1)}>Next</button>
    </div>
    <div ref={list} className="grid min-h-0 gap-2 overflow-auto sm:grid-cols-2">
      {!filtered.length&&<p>No outfit samples in this view.</p>}
      {filtered.slice(current*size,(current+1)*size).map(item=>
        <Outfit key={JSON.stringify([item.entry.key,item.entry.at,item.entry.row.box??item.entry.row.located?.box,item.entry.anchor,item.guess,item.look.ignored])}
          item={item} names={names} disabled={disabled} tc={tc} change={change}/>)}
    </div>
  </>
}

function Outfit({item,names,disabled,change,tc}:{item:Item;names:string[];disabled:boolean;change:Change;tc:(t:number)=>string}){
  const {entry,look,guess,different}=item
  const [name,choose]=React.useState(entry.anchor||guess||'')
  const [ready,show]=React.useState(false)
  const box=entry.row.box??entry.row.located?.box
  return <section className="space-y-2 rounded border border-border p-2 text-xs">
    <strong className="text-sm">{entry.anchor?'Confirmed · '+entry.anchor:guess?'Suggested · '+guess:'Unknown'}</strong>
    <p>{entry.scene?.number?'Scene '+entry.scene.number+' · ':''}{tc(entry.at)} {entry.clip&&' · '+entry.clip}</p>
    {different&&<p className="text-amber-300">Compare outfits or lighting in this scene</p>}
    <FramePreview at={entry.at} box={box} onReady={()=>show(true)}/>
    <div className="flex flex-wrap items-center gap-1">
      {!look.ignored&&<>
        <select className="min-w-0 flex-1 rounded bg-bg-primary p-2" aria-label={'Character at '+tc(entry.at)} value={name} onChange={e=>choose(e.target.value)}>
          <option value="">{entry.anchor?'Unlink face':'Choose character'}</option>
          {names.map(n=><option key={n}>{n}</option>)}
        </select>
        <button className={button+' bg-accent-muted'} disabled={disabled||!ready||!box||name===(entry.anchor||'')||!!name&&!names.includes(name)}
          onClick={()=>void change(entry,look,name)}>{!name&&entry.anchor?'Unlink this face':guess===name?'Confirm face':'Save face'}</button>
      </>}
      <button className={button} disabled={disabled} onClick={()=>void change(entry,look)}>{look.ignored?'Restore outfit':'Ignore outfit'}</button>
    </div>
  </section>
}
