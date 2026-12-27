'use client'

import * as React from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {cancelScan,type Progress} from '@/lib/character-scan'
import {writeLooks,type PositionPatch} from '@/lib/character-archive'
import type {StudioConnection} from '@/lib/studio-pairing'
import type {Appearance,Report} from '@/lib/character-lab'
import type {ReviewFace} from '@/lib/face-review'
import {requestPass,fetchPass} from '@/lib/face-positions'
import {sceneLooks,lookSamples,lookRequest,finishLooks,lookFor,type LookState,type Wardrobe} from '@/lib/wardrobe'
import {FramePreview} from './sample-media'

const button='rounded border border-border px-2 py-1 text-text-primary hover:bg-bg-hover disabled:opacity-50'

export function WardrobePass({locating,onStarting,id,archive,report,rows,positions,state,connection,refresh,faces,wardrobe,tc}:{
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
  const [name,choose]=React.useState('')
  const pending=state?.pending
  const reload=React.useEffectEvent(async()=>{await refresh()})
  const samples=React.useMemo(()=>lookSamples(report,rows,state?.looks,positions),[report,rows,state,positions])
  const library=React.useMemo(()=>{
    const byName=new Map<string,ReviewFace[]>()
    for(const entry of faces?.values()??[]){
      if(!entry.anchor||!lookFor(wardrobe.current,entry))continue
      const list=byName.get(entry.anchor)??[]
      list.push(entry)
      byName.set(entry.anchor,list)
    }
    return [...byName].sort(([a],[b])=>a.localeCompare(b)).map(([n,items])=>[n,sceneLooks(items,wardrobe)] as const)
  },[faces,wardrobe])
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
          <Dialog.Description className="text-text-secondary">Mac Studio downloads this cut to check clothing at saved face positions. Your face and voice edits stay in place. Matches are suggestions only.</Dialog.Description>
          {!pending&&<div className="flex flex-wrap items-center gap-2">
            {!!samples.length?<button disabled={locating||busy||!connection} className={button+' bg-accent-muted'} onClick={()=>void start()}>
              {busy?'Starting…':state?.looks.length?'Check remaining outfits':'Check outfits on Mac Studio'}
            </button>:<span>{state?.looks.length?'All located appearances checked.':'Add face positions first.'}</span>}
            {locating&&<span role="status">Face positions are in progress. Start wardrobe matching when they finish.</span>}
            {!connection&&!!samples.length&&<span>Pair Mac Studio in the project character library.</span>}
          </div>}
          {pending&&<p role="status">{progress?.message||'Waiting for Studio'} · You can close this window.</p>}
          {error&&!locating&&<p role="alert">{error}</p>}
          {note&&<p role="status">{note}</p>}
          <p className="text-xs text-text-secondary">Saved on this device · {wardrobe.current.size} samples in this cut · {wardrobe.prior.length} confirmed examples from other cuts in this project</p>
          {!!library.length?<select className="rounded bg-bg-primary p-2" aria-label="Wardrobe character" value={name} onChange={e=>choose(e.target.value)}>
            <option value="">All confirmed characters</option>
            {library.map(([n])=><option key={n}>{n}</option>)}
          </select>:!!state?.looks.length&&<p>Confirm faces to build the wardrobe for this cut.</p>}
          <div className="min-h-0 space-y-3 overflow-auto">
            {library.filter(([n])=>!name||name===n).map(([n,entries])=><section key={n}>
              <h3 className="font-semibold">{n}</h3>
              {entries.map(({scene,rows,different})=><details key={rows[0].key} className="my-1 rounded border border-border p-2" open={entries.length===1&&library.length===1}>
                <summary className="cursor-pointer">{scene?'Scene '+(scene.number||tc(scene.start)):'Outside mapped scenes'} · {rows.length} samples
                  {different&&<span className="ml-2 text-amber-300">Compare outfits or lighting</span>}
                </summary>
              <div className="grid gap-2 sm:grid-cols-2">
                {rows.map(e=><div key={e.key} className="rounded border border-border p-2 text-xs">
                  <p>{e.scene?.number?'Scene '+e.scene.number+' · ':''}{tc(e.at)} {e.clip&&' · '+e.clip}</p>
                  <FramePreview at={e.at} box={e.row.box??e.row.located?.box}/>
                </div>)}
              </div>
              </details>)}
            </section>)}
          </div>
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
