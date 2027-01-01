'use client'
import * as React from 'react'
import {SelectedFrame} from './sample-media'
import * as Dialog from '@radix-ui/react-dialog'
import useSWR from 'swr'
import {pendingLabels} from '@/lib/character-archive'
import {comparisonPlan,ComparisonError,compareDecisions,descriptor,exactPairs,loadSaved,mapping,studioPairs,type Transfer} from '@/lib/cast-carry'
import type {StudioConnection} from '@/lib/studio-pairing'
import type {Decision} from '@/lib/recognition'
import type {Labels} from '@/lib/character-lab'

const button='rounded border border-border px-2 py-1.5 text-xs hover:bg-bg-hover disabled:opacity-50'
type Props={owner:string;project:string;destination:string;stamp:number;labels:Labels;history:Decision[]
  excluded?:string[];connection?:StudioConnection;busy:boolean;tc:(t:number)=>string
  preview:(r:Transfer)=>void;apply:(rows:Transfer[])=>Promise<boolean>}
type Result=ReturnType<typeof compareDecisions>&{method:string;revision:string;source:string}

export function CastCarry({owner,project,destination,stamp,labels,history,excluded,connection,busy,tc,preview,apply}:Props){
  const [open,toggle]=React.useState(false)
  const [source,choose]=React.useState('')
  const [result,show]=React.useState<Result>()
  const [message,note]=React.useState('')
  const [selected,select]=React.useState(new Set<string>())
  const [working,work]=React.useState(false)
  const [applying,setApplying]=React.useState(false)
  const [face,view]=React.useState<Transfer>()
  const [page,move]=React.useState(0)
  const task=React.useRef<AbortController|null>(null)
  React.useEffect(()=>()=>task.current?.abort(),[])
  const {data:cuts,error}=useSWR(open?['carry-cuts',destination]:null,async()=>{
    const ids=(await pendingLabels(owner,project)).filter(id=>id!==destination)
    return Promise.all(ids.map(async id=>{
      const [,p,asset,version]=JSON.parse(id)
      const info=await mapping({asset,version,project:p}).catch(()=>null)
      return {id,label:info?info.name+' · v'+info.number:'Unavailable · '+version.slice(0,8),info}
    }))
  },{revalidateOnFocus:false})
  const chosen=cuts?.find(c=>c.id===source)
  const revision=JSON.stringify([stamp,labels,history,excluded])
  const rows=result?.choices??[]
  async function compare(){
    if(!chosen?.info)return
    const job=task.current=new AbortController()
    work(true);view(undefined);show(undefined);move(0);note('Checking saved decisions and source edits…')
    try{
      const [before,after]=await Promise.all([loadSaved(source),loadSaved(destination)])
      if(JSON.stringify([after.savedAt,after.labels,after.history,excluded])!==revision)throw Error()
      const [prior,current]=await Promise.all([descriptor(before.report,await mapping(before.report.job)),descriptor(after.report,await mapping(after.report.job))])
      if(job.signal.aborted)return
      const {aaf,media}=comparisonPlan(prior,current)
      const methods:string[]=[]
      let pairs=exactPairs(prior,current).filter(p=>aaf.includes(p.kind))
      if(aaf.length){
        let method='Exact AAF matches'
        if(connection){
          note('Checking AAF matches on Mac Studio…')
          try{
            pairs=(await studioPairs(project,prior,current,connection,job.signal)).filter(p=>aaf.includes(p.kind))
            method='Verified AAF on Mac Studio'
          }catch{method='Exact AAF matches only'}
        }
        methods.push(method)
      }
      if(job.signal.aborted)return
      if(media.length){
        const tracks=media.map(k=>k==='face'?'picture':'sound').join(' and ')
        try{
          if(!connection)throw new ComparisonError('Pair Mac Studio in Characters to compare uploaded cuts without an AAF.')
          note('Opening uploaded cuts for '+tracks+' comparison…')
          const found=await studioPairs(project,prior,current,connection,job.signal,true,text=>{
            if(!job.signal.aborted)note(text)
          })
          pairs=pairs.concat(found.filter(p=>media.includes(p.kind)))
          methods.push('Mac Studio media comparison ('+tracks+')')
        }catch(error){
          const reason=error instanceof ComparisonError?error.message:'Connection interrupted. Check Mac Studio and try again.'
          methods.push('No '+tracks+' comparison. '+reason)
        }
      }
      if(job.signal.aborted)return
      const method=methods.join(' · ')||'No face or voice samples in common.'
      const comparison=compareDecisions(before,after,pairs,excluded)
      show({...comparison,method,revision,source:JSON.stringify([before.savedAt,before.labels,before.history])})
      select(new Set());note('')
    }catch{if(!job.signal.aborted)note('Could not compare saved cuts. Reopen the latest analysis on this device and try again.')}
    finally{if(task.current===job)work(false)}
  }
  async function commit(){
    if(!result||result.revision!==revision)return
    work(true);setApplying(true)
    try{
      const previous=await loadSaved(source)
      if(result.source!==JSON.stringify([previous.savedAt,previous.labels,previous.history]))throw Error()
      const picked=rows.filter(r=>selected.has(r.key))
      if(!picked.length||!await apply(picked))throw Error()
      note('Applied '+picked.length+' decisions to this cut. Close to undo the batch with Undo match.')
      show(undefined)
    }catch{note('The saved decisions may have changed. Compare again before applying.')}
    finally{work(false);setApplying(false)}
  }
  return <Dialog.Root open={open} onOpenChange={value=>{
    if(busy||applying)return
    if(!value){task.current?.abort();view(undefined);show(undefined);note('');work(false)}
    toggle(value)
  }}>
    <Dialog.Trigger className={button} disabled={busy}>Compare cuts</Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[108] bg-black/40"/>
      <Dialog.Content onInteractOutside={e=>{if(working)e.preventDefault()}} className="fixed left-1/2 top-1/2 z-[109] flex max-h-[85vh] w-[min(94vw,38rem)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 overflow-auto rounded-xl border border-border bg-bg-elevated p-4 text-sm text-text-primary shadow-xl">
        <Dialog.Title className="font-semibold">Changes since another cut</Dialog.Title>
        <Dialog.Description className="text-xs text-text-secondary">Choose an earlier or later analysis saved on this device. Only selected decisions will be copied into the open cut. Existing decisions stay in place.</Dialog.Description>
        <p className="text-xs text-text-secondary">Verified AAF timing comes first. Where picture or sound timing is missing, Mac Studio temporarily downloads both cuts to compare them using your saved analyses. Keep this window open until comparison finishes.</p>
        <select className="w-full rounded bg-bg-secondary p-2" aria-label="Copy decisions from" disabled={working||busy} value={source}
          onChange={e=>{choose(e.target.value);show(undefined);note('')}}>
          <option value="">{error?'Could not list saved cuts':!cuts?'Finding saved cuts…':cuts.length?'Copy decisions from…':'No other cuts with saved decisions'}</option>
          {cuts?.map(c=><option key={c.id} disabled={!c.info} value={c.id}>{c.label}</option>)}
        </select>
        <div className="flex gap-2">
          <button className={button} disabled={!chosen?.info||busy||working} onClick={()=>void compare()}>Compare</button>
          <Dialog.Close className={button} disabled={busy||applying}>{applying?'Applying…':working?'Cancel comparison':'Close'}</Dialog.Close>
        </div>
        {message&&<p role="status">{message}</p>}
        {result&&<>
          <p>{result.method}</p>
          <p className="text-xs">{rows.length} to review · {result.protectedCount} protected · {result.unresolved} without a safe match</p>
          {face&&<div className="flex max-w-72 gap-1"><SelectedFrame key={face.key} at={face.start} box={face.box}/></div>}
          {result.revision!==revision?<p>Decisions changed. Compare again.</p>:!!rows.length&&<>
            <div className="flex flex-wrap items-center gap-2">
              <button className={button} onClick={()=>select(new Set(rows.map(r=>r.key)))}>Select all</button>
              <button className={button} onClick={()=>select(new Set())}>None</button>
              <button className={button} disabled={!page} onClick={()=>move(page-1)}>Previous</button>
              <span>{page+1} of {Math.ceil(rows.length/30)}</span>
              <button className={button} disabled={(page+1)*30>=rows.length} onClick={()=>move(page+1)}>Next</button>
            </div>
            <div className="min-h-24 overflow-auto">{rows.slice(page*30,page*30+30).map(r=><div className="flex items-center gap-2 border-b border-border py-2" key={r.key}>
              <label className="flex flex-1 gap-2"><input type="checkbox" checked={selected.has(r.key)} onChange={()=>{
                const next=new Set(selected);if(next.has(r.key))next.delete(r.key);else next.add(r.key);select(next)
              }}/><span>{r.id.startsWith('F')?'Face':'Voice'} · <strong>{r.name===null?'Ignore':r.name||'Unlink'}</strong>
                <span className="block font-mono text-xs text-text-secondary">Source {r.from.toFixed(2)}s → {tc(r.start)}</span></span></label>
              <button className={button} onClick={()=>{view(r.id.startsWith('F')?r:undefined);if(r.id.startsWith('V')||face===r)preview(r)}}>{r.id.startsWith('F')?'Show in cut':'Play clip'}</button>
            </div>)}</div>
            <button disabled={busy||working||!selected.size} className={button+' bg-accent-muted'} onClick={()=>void commit()}>Apply {selected.size} to this cut</button>
          </>}
        </>}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
