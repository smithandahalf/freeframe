'use client'

import * as React from 'react'
import type { Candidate } from '@/lib/cast-evidence'
import { ignoreDecision, decisionLabel, auditStats, recognitionQueue, type Decision } from '@/lib/recognition'
import { CastSamples, Moments, type Audition } from './cast-samples'

const button='rounded border border-border px-2 py-1.5 hover:bg-bg-hover disabled:opacity-50'
const titles={omit:'Ignored',reject:'Rejected',mixed:'Multiple people',ignore:'Ignored',later:'Not sure',audit:'Blind check'}
type Props={
  items:Candidate[]; history:Decision[]; names:string[]
  audition:Audition; tc:(n:number)=>string; busy:boolean
  link:(item:Candidate,name:string)=>void
  change:(next:Decision[])=>void
}

export function ImproveRecognition({items,history,names,audition,tc,busy,link,change}:Props){
  const [filter,setFilter]=React.useState<'All'|'Voices'|'Faces'>('All')
  const list=React.useId()
  const queue=React.useMemo(()=>recognitionQueue(items,history),[items,history])
  const pending=queue.filter(c=>filter==='All'||c.voice===(filter==='Voices'))
  const [test,setTest]=React.useState<Candidate>()
  const [answer,type]=React.useState('')
  const checked=new Set(history.map(d=>d.id))
  const pool=pending.filter((c,i)=>i>0&&c.suggestion&&!checked.has(c.id))
  const [selected,select]=React.useState<string>()
  const position=Math.max(0,pending.findIndex(c=>c.id===selected))
  const item=pending[position]
  function stepGroup(direction:number){
    const next=pending[position+direction]
    if(next)select(next.id)
  }
  const linked=items.filter(c=>c.linked).length
  const groups=new Map(items.map(c=>[c.id,c]))
  function dismiss(c:Candidate,reason:string,row?:{start:number;end:number}){
    const decision=ignoreDecision(c.id,reason,row)
    change([decision,...history])
  }
  function decide(action:Decision['action']){
    change([{id:item.id,action,name:item.suggestion,at:Date.now()},...history])
  }
  return <section aria-label="Improve recognition" className="min-h-0 flex-1 space-y-3 overflow-y-auto">
    <div>
      <strong className="text-sm text-text-primary">Improve recognition</strong>
      <p className="mt-1">This opens saved suggestions. Nothing changes until you make a choice. Confirming a whole group with a project reference can help match later cuts.</p>
      <p className="my-1">This cut · {linked} of {items.length} groups linked</p>
      <progress aria-label="Groups linked" className="h-1.5 w-full accent-accent" value={linked} max={items.length||1}/>
    </div>
    <div className="space-y-1 rounded border border-border p-2">
      <strong>Blind checks</strong>
      <p>Faces · {auditStats(history,false)}<br/>Voices · {auditStats(history,true)}</p>
      {test?<div className="space-y-2">
        <p>Who is this? Your answer scores the hidden suggestion without linking the group.</p>
        <Moments autoShow busy={busy} exclude={row=>{dismiss(test,'',row);setTest(undefined)}} key={test.id} photo={test.photo} rows={test.rows} voice={test.voice} tc={tc} audition={audition} title="Blind check" stop={()=>{}}/>
        <input className="w-full rounded bg-bg-primary p-2" aria-label="Blind check name" list={list} value={answer}
          maxLength={80} onChange={e=>type(e.target.value)}/>
        <button className={button} disabled={busy||!answer.trim()} onClick={()=>{
          change([{action:'audit',name:test.suggestion,answer:answer.trim(),id:test.id,at:Date.now()},...history])
          setTest(undefined)
        }}>Score answer</button>
        <button className={button} onClick={()=>setTest(undefined)}>Cancel</button>
      </div>:<button className={button} disabled={busy||!pool.length} onClick={()=>{
        type('')
        setTest(pool[Math.floor(Math.random()*pool.length)])
      }}>Check a random suggestion</button>}
    </div>
    <datalist id={list}>{names.map(name=><option key={name} value={name}/>)}</datalist>
    {!test&&<>
    <div className="flex gap-1">
      {(['All','Voices','Faces'] as const).map(k=><button key={k} className={button+' aria-pressed:bg-accent-muted'} aria-pressed={filter===k}
        onClick={()=>{select(undefined);setFilter(k)}}>{k} ({queue.filter(c=>k==='All'||c.voice===(k==='Voices')).length})</button>)}
    </div>

    {item?<div key={item.id} className="space-y-2">
      <h3 className="text-sm font-medium text-text-primary">{item.suggestion?'Is this '+item.suggestion+'?':item.voice?'Whose voice is this?':'Who is this?'}</h3>
      <p>{item.rows.length>1?'Use ← → to preview one '+(item.voice?'clip':'appearance')+' at a time.':item.ref?'Confirm to sync this project link automatically.':'This sample can only be linked on this cut.'} The transcript stays unchanged.</p>
      <div className="flex flex-wrap items-center gap-2">
        <button className={button} disabled={busy||!position} onClick={()=>stepGroup(-1)}>↑ Previous group</button>
        <span className="font-semibold tabular-nums">{position+1} of {pending.length} groups</span>
        <button className={button} disabled={busy||position===pending.length-1} onClick={()=>stepGroup(1)}>↓ Next group</button>
      </div>
      <CastSamples guide stepGroup={stepGroup} dismiss={dismiss} items={[item]} names={list} tc={tc} audition={audition} busy={busy}
        link={(candidate,name)=>{if(!Array.isArray(candidate))link(candidate,name)}}/>
      <div className="flex flex-wrap gap-1">
        {item.suggestion&&<button className={button} disabled={busy} onClick={()=>decide('reject')}>Not {item.suggestion}</button>}
        <button className={button} disabled={busy} onClick={()=>decide('later')}>Not sure</button>
        <button className={button} disabled={busy} onClick={()=>decide('mixed')}>Multiple people</button>

      </div>
      <p>Undo a match below or open Review decisions to revisit skipped samples.</p>
    </div>:<p role="status">No more groups in this view. You can revisit decisions below.</p>}
    </>}
    <details className="rounded border border-border p-2">
      <summary className="cursor-pointer text-text-primary">Review decisions ({history.length})</summary>
      <p className="py-2">Saved with this analysis. Undo restores eligibility for suggestions. To edit confirmed links, open the character in Cast.</p>
      {history.map((d,i)=><div key={d.at+'-'+i} className="flex items-center justify-between gap-1 py-1">
        <span>{d.id[0]==='V'?'Voice':'Face'} {Number(d.id.slice(1))+1} · {titles[d.action]} {d.action==='ignore'||d.action==='omit'?decisionLabel(d,tc):d.action==='reject'?d.name:d.action==='audit'?' · Suggested '+d.name+' · Answer '+d.answer:''}
          {groups.get(d.id)?.linked?' · Now linked':''}</span>
        <button className={button} disabled={busy} onClick={()=>change(history.filter(row=>row!==d))}>Undo</button>
      </div>)}
    </details>
  </section>
}
