'use client'

import * as React from 'react'
import { cancelScan, type Progress } from '@/lib/character-scan'
import { fetchPositions, requestPositions } from '@/lib/face-positions'
import { writePositions, type Positions } from '@/lib/character-archive'
import type { StudioConnection } from '@/lib/studio-pairing'
import type { Report } from '@/lib/character-lab'

const button='rounded border border-border px-2 py-1 hover:bg-bg-hover disabled:opacity-50'

export function FacePositionPass({id,archive,report,state,connection,refresh,available,added}:{
  id:string;archive:{key:CryptoKey;savedAt:number};report:Report;state:Positions|null
  connection?:StudioConnection;refresh:()=>Promise<unknown>;available:number;added:number
}){
  const [progress,update]=React.useState<Progress>()
  const [error,fail]=React.useState('')
  const [confirming,confirm]=React.useState<Positions|null>(null)
  const [busy,setBusy]=React.useState(false)
  const [retry,again]=React.useReducer(n=>n+1,0)
  const active=React.useRef<AbortController|null>(null)
  const pending=state&&!state.patch?state.ticket:null
  const reload=React.useEffectEvent(async()=>{await refresh()})
  React.useEffect(()=>{
    if(!state||state.patch||!connection||connection.channel!==state.ticket.channel)return
    const controller=new AbortController()
    active.current=controller
    const {signal}=controller
    const run=async()=>{
      fail('')
      update({message:'Checking Mac Studio',started:state.ticket.started})
      const patch=await fetchPositions(report,connection,state.ticket,signal,update)
      signal.throwIfAborted()
      await writePositions(id,archive,state,patch?{ticket:state.ticket,patch}:null)
      void cancelScan(state.ticket).catch(()=>{})
      if(!patch)fail('The pass expired or failed. Check the Studio helper and try again. Your scan is unchanged.')
      await reload()
    }
    void run().catch(e=>{
      if(!signal.aborted)fail(e instanceof Error?e.message:'Could not save positions. Resume to try again.')
    }).finally(()=>{if(!signal.aborted)update(undefined)})
    return ()=>{controller.abort();active.current=null}
  },[id,archive,report,state,connection,retry])

  async function start(){
    if(!connection||busy||state)return
    setBusy(true)
    fail('')
    try{
      const ticket=await requestPositions(report,connection,new AbortController().signal)
      try{await writePositions(id,archive,null,{ticket})}
      catch(e){void cancelScan(ticket).catch(()=>{});throw e}
      await refresh()
    }catch(e){fail(e instanceof Error?e.message:'Could not start the pass.')}
    finally{setBusy(false)}
  }
  async function remove(){
    if(!state||busy)return
    setBusy(true)
    active.current?.abort()
    update(undefined)
    try{
      if(pending)await cancelScan(pending)
      await writePositions(id,archive,state,null)
      fail('')
      await refresh()
    }catch{fail('Could not clear the position pass. Reopen this cut to check its status.')}
    finally{setBusy(false)}
  }
  if(!available&&!state&&!error)return null
  return <div className="flex flex-wrap items-center gap-2 rounded border border-border px-2 py-1">
    {state?.patch?<>
      <span role="status">{added?added+' appearances located':'No confident matches'}{available?' · '+available+' still unlocated':''}</span>
      {confirming===state?<div role="alert" className="flex w-full flex-wrap items-center gap-2">
        <p className="w-full text-text-primary">Remove all added face positions for this cut? You’ll need another position pass to get them back. Your names and original scan will stay.</p>
        <button className={button} disabled={busy} onClick={()=>confirm(null)}>Cancel</button>
        <button className={button+' text-red-400'} disabled={busy} onClick={()=>{confirm(null);void remove()}}>Yes, remove positions</button>
      </div>:<button className={button} disabled={busy} onClick={()=>confirm(state)}>Remove added positions</button>}
    </>:pending?<>
      {!connection||connection.channel!==pending.channel?<span>Reconnect the paired Studio for face positions.</span>:
        error?<button className={button} onClick={again}>Resume</button>:
        <span role="status">{progress?.message||'Checking face positions'}{progress?.percent!=null?' · '+progress.percent+'%':''}</span>}
      <button className={button} disabled={busy} onClick={()=>void remove()}>Cancel position pass</button>
    </>:<>
      <button className={button+' bg-accent-muted text-text-primary'} disabled={!connection||busy} onClick={()=>void start()}>
        {busy?'Starting…':'Add face positions'}
      </button>
      <span className="min-w-36 flex-1">{connection?'Mac Studio downloads this cut and checks picture only. Your saved work stays intact.':'Pair Mac Studio under Project character library to locate faces.'}</span>
    </>}
    {error&&<span className="w-full text-amber-400" role="alert">{error}</span>}
  </div>
}
