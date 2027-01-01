'use client'

import * as React from 'react'
import type { CastLink } from '@/lib/character-archive'
import type { StudioConnection } from '@/lib/studio-pairing'
import { refKey,studioLibrary,type LibraryStatus,type Mutation } from '@/lib/studio-library'

const button='rounded border border-border px-2 py-1 hover:bg-bg-hover disabled:opacity-50'
export function StudioLibrary({connection,project,records,busy,setBusy,report}:{
  connection:StudioConnection;project:string;records:CastLink[];busy:boolean
  setBusy:(working:boolean)=>void;report:(status:LibraryStatus)=>Promise<void>
}){
  const [status,setStatus]=React.useState<LibraryStatus>()
  const [notice,setNotice]=React.useState('')
  const [name,choose]=React.useState('')
  const [working,work]=React.useState(false)
  const names=[...new Set(records.map(r=>r.name).filter(Boolean))].sort()
  const selected=records.filter(r=>r.name&&(!name||r.name===name))
  const remote=new Map(status?.references.map(r=>[refKey(r),r.state]))
  const active=selected.filter(r=>remote.get(refKey(r))==='confirmed')
  const suspended=selected.filter(r=>remote.get(refKey(r))==='suspended')
  const pending=selected.filter(r=>!remote.has(refKey(r)))
  const removed=records.filter(r=>!r.name&&remote.has(refKey(r)))
  async function run(action?:Mutation){
    if(busy)return
    const rows=action==='forget'?removed:action==='resume'?suspended:action==='suspend'?active:pending
    if(action==='forget'&&!window.confirm('Permanently remove '+rows.length+' unlinked project references from this Mac? This cannot be undone.'))return
    work(true);setBusy(true);setNotice('')
    try{
      let result:LibraryStatus
      if(!action||!status)result=await studioLibrary(connection,project)
      else result=await studioLibrary(connection,project,{action,revision:status.revision,references:rows})
      setStatus(result)
      await report(result)
      setNotice(action?'Mac library updated.':'Mac library checked.')
    }catch(error){
      setStatus(undefined)
      setNotice((error instanceof Error?error.message:'Connection interrupted.')+' Check status before retrying.')
    }finally{setBusy(false);work(false)}
  }
  return <div className="my-2 space-y-2 rounded bg-bg-primary p-2">
    <strong className="text-text-primary">Permanent Mac Studio library</strong>
    <p>Names stay in FreeFrame. Pausing a sample stops future matching without deleting it.</p>
    <button className={button} disabled={busy} onClick={()=>void run()}>Check Mac Studio</button>
    {status&&<>
      <select aria-label="Character to sync" className="block w-full bg-bg-secondary p-1" value={name} disabled={busy} onChange={e=>choose(e.target.value)}>
        <option value="">All linked characters</option>
        {names.map(n=><option key={n}>{n}</option>)}
      </select>
      <p>{active.length} saved · {pending.length} awaiting sync or unavailable · {suspended.length} paused</p>
      <div className="flex flex-wrap gap-1">
        {!!active.length&&<button disabled={busy} className={button} onClick={()=>void run('suspend')}>Pause {active.length}</button>}
        {!!suspended.length&&<button disabled={busy} className={button} onClick={()=>void run('resume')}>Resume {suspended.length}</button>}
      </div>
      {!!removed.length&&<button disabled={busy} className={button} onClick={()=>void run('forget')}>Remove {removed.length} unlinked references across project</button>}
    </>}
    <p role="status">{working?'Contacting Mac Studio…':notice}</p>
  </div>
}
