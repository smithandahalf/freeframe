'use client'

import * as React from 'react'
import { cancelScan, type Progress } from '@/lib/character-scan'
import { fetchPositions, finishPositions, recoveryInputs, requestPositions } from '@/lib/face-positions'
import { writePositions, type Positions } from '@/lib/character-archive'
import type { StudioConnection } from '@/lib/studio-pairing'
import type { Appearance, Report } from '@/lib/character-lab'

const button='rounded border border-border px-2 py-1 hover:bg-bg-hover disabled:opacity-50'

export function FacePositionPass({matching,onStarting,id,archive,report,rows,state,connection,refresh,available,added}:{
  matching?:boolean;onStarting?:(active:boolean)=>void
  id:string;archive:{key:CryptoKey;savedAt:number};report:Report;state:Positions|null
  rows?:Appearance[];connection?:StudioConnection;refresh:()=>Promise<unknown>;available:number;added:number
}){
  const [progress,update]=React.useState<Progress>()
  const [error,fail]=React.useState('')
  const [confirming,confirm]=React.useState<Positions|null>(null)
  const [busy,setBusy]=React.useState(false)
  const [retry,again]=React.useReducer(n=>n+1,0)
  const active=React.useRef<AbortController|null>(null)
  const last=state?.patch?.lastPass
  const pending=state?.recovery?.ticket??(state&&!state.patch?state.ticket:null)
  const [outcome,notify]=React.useState('')
  const reload=React.useEffectEvent(async()=>{await refresh()})
  React.useEffect(()=>{
    if(!state||!pending||!connection||connection.channel!==pending.channel)return
    const controller=new AbortController()
    active.current=controller
    const {signal}=controller
    const run=async()=>{
      fail('')
      update({message:'Checking Mac Studio',started:pending.started})
      const patch=await fetchPositions(report,connection,pending,signal,update)
      signal.throwIfAborted()
      const next=finishPositions(state,patch)
      await writePositions(id,archive,state,next)
      void cancelScan(pending).catch(()=>{})
      if(patch){
        const added=(next?.patch?.boxes.length??0)-(state.patch?.boxes.length??0)
        notify(added?'Added '+added+' face positions.':'No more positions could be verified.')
      }
      if(!patch)fail('The pass expired or failed. Check the Studio helper and try again. Your scan is unchanged.')
      await reload()
    }
    void run().catch(e=>{
      if(!signal.aborted)fail(e instanceof Error?e.message:'Could not save positions. Resume to try again.')
    }).finally(()=>{if(!signal.aborted)update(undefined)})
    return ()=>{controller.abort();active.current=null}
  },[id,archive,report,state,connection,retry,pending])

  async function start(){
    if(matching||!connection||busy||pending||!rows)return
    onStarting?.(true)
    confirm(null);notify('')
    setBusy(true)
    fail('')
    try{
      const inputs=recoveryInputs(report,rows,state?.patch)
      if(!inputs.missing.length){notify('No missing detections in the visible appearances.');return}
      const ticket=await requestPositions(report,connection,new AbortController().signal,inputs)
      const recovery={ticket,missing:inputs.missing}
      try{await writePositions(id,archive,state,{...state,ticket:state?.ticket??ticket,recovery})}
      catch(e){void cancelScan(ticket).catch(()=>{});throw e}
      await refresh()
    }catch(e){fail(e instanceof Error?e.message:'Could not start the pass.')}
    finally{setBusy(false);onStarting?.(false)}
  }
  async function remove(){
    if(!state||busy||matching&&!pending)return
    setBusy(true)
    active.current?.abort()
    update(undefined)
    try{
      if(pending)await cancelScan(pending)
      await writePositions(id,archive,state,pending?finishPositions(state,null):null)
      notify('')
      fail('')
      await refresh()
    }catch{fail('Could not clear the position pass. Reopen this cut to check its status.')}
    finally{setBusy(false)}
  }
  if(!available&&!state&&!error)return null
  return <div className="flex flex-wrap items-center gap-2 rounded border border-border px-2 py-1">
    {state?.patch&&!pending?<>
      <span role="status">Added face boxes for {added} appearances · {available} without a box</span>
      <p className="w-full">{last?(last.retry?'Last recovery':'Last position pass')+' · '+new Date(last.at).toLocaleString()+' · '+last.added+' boxes added from '+last.requested+' detections':'Positions saved. No pass history recorded.'}</p>
      {!!available&&confirming!==state&&<>
        <button type="button" className={button+' bg-accent-muted text-text-primary'} disabled={matching||!connection||busy||!rows} onClick={()=>void start()}>
          {busy?'Starting…':'Recover missing positions'}
        </button>
        <span>{connection?'Optional. Mac Studio downloads a temporary copy to recheck gaps. Some faces may remain unclear. Existing boxes and names stay saved.':'Pair Mac Studio to recover missing positions.'}</span>
      </>}
      {confirming===state?<div role="alert" className="flex w-full flex-wrap items-center gap-2">
        <p className="w-full text-text-primary">Remove all added face positions for this cut? You’ll need another position pass to get them back. Your names and original scan will stay.</p>
        <button className={button} disabled={busy} onClick={()=>confirm(null)}>Cancel</button>
        <button className={button+' text-red-400'} disabled={busy||matching} onClick={()=>{confirm(null);void remove()}}>Yes, remove positions</button>
      </div>:<button className={button} disabled={busy||matching} onClick={()=>confirm(state)}>Remove added positions</button>}
    </>:pending?<>
      {!connection||connection.channel!==pending.channel?<span>Reconnect the paired Studio for face positions.</span>:
        error?<button className={button} onClick={again}>Resume</button>:
        <span role="status">{progress?.message||'Checking face positions'}{progress?.percent!=null?' · '+progress.percent+'%':''}</span>}
      <button className={button} disabled={busy} onClick={()=>void remove()}>Cancel position pass</button>
    </>:<>
      <button className={button+' bg-accent-muted text-text-primary'} disabled={matching||!connection||busy||!rows} onClick={()=>void start()}>
        {busy?'Starting…':'Add face positions'}
      </button>
      <span className="min-w-36 flex-1">{connection?'Mac Studio downloads this cut and checks picture only. Your saved work stays intact.':'Pair Mac Studio under Project character library to locate faces.'}</span>
    </>}
    {matching&&!pending&&!!available&&<span role="status">Wait for the face search or wardrobe matching to finish before starting a position pass.</span>}
    {outcome&&<span role="status" className="w-full">{outcome}</span>}
    {error&&<span className="w-full text-amber-400" role="alert">{error}</span>}
  </div>
}
