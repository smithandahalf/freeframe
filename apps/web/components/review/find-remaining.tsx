'use client'

import * as React from 'react'
import {findFaces,markPosition,still,type Detection,type Finder} from '@/lib/find-face'
import {addFindResult,unmarked} from '@/lib/find-remaining'
import {positionRequest} from '@/lib/face-positions'
import type {ReviewFace} from '@/lib/face-review'
import {SamplePlayer,sampleTarget} from './sample-media'
import {SampleTools} from './face-assignment'
import {FaceWindow} from './find-face'

const button='rounded border border-border px-2 py-1 hover:bg-bg-hover disabled:opacity-50'
export function FindRemaining({finder,faces,tc,blocked,running,setRunning}:{
  finder:Finder;faces:Map<string,ReviewFace>;tc:(t:number)=>string
  blocked:boolean;running:boolean;setRunning:(value:boolean)=>void
}){
  const {report,state,connection}=finder
  const tools=React.useContext(SampleTools)
  const fps=React.useContext(SamplePlayer)?.fps||24
  const {todo,review}=React.useMemo(()=>unmarked(report,faces,state),[report,faces,state])
  const [total,count]=React.useState(0)
  const [notice,say]=React.useState('')
  const [selected,select]=React.useState<number>()
  const [saving,lock]=React.useState(false)
  const [error,fail]=React.useState('')
  const [skipped,skip]=React.useState<Set<number>>(new Set())
  const cached=React.useRef<{target:number;found:Detection[]}|null>(null)
  const next=todo.find(g=>!skipped.has(g.index))
  const current=review.find(g=>g.index===selected)
  const unavailable=blocked||finder.blocked||!connection
  const complete=React.useEffectEvent(async(index:number,found:Detection[],signal:AbortSignal)=>{
    if(!next||index!==next.index||!running||unavailable)return
    const analysis=state?.patch?.analysis??(await positionRequest(report)).analysis
    signal.throwIfAborted()
    await finder.save(addFindResult(finder,analysis,next,found))
  })
  const references=React.useEffectEvent(()=>finder.links.filter(l=>l.kind==='face'&&!l.paused&&tools?.names.includes(l.name)).map(l=>l.id))
  const finish=React.useEffectEvent((message:string)=>{
    setRunning(false)
    say(message)
    cached.current=null
  })
  const index=next?.index,at=next?.entry.at
  React.useEffect(()=>{
    if(!running)return
    const controller=new AbortController()
    const {signal}=controller
    async function processGap(){
      if(unavailable||!connection){finish('Paused. Reconnect or wait for the current job.');return}
      if(index===undefined||at===undefined){
        finish(skipped.size?skipped.size+' could not load. Retry the remaining frames.':'Search complete.')
        return
      }
      const target=sampleTarget(at,fps)
      let found=cached.current?.target===target?cached.current.found:undefined
      if(!found){
        const frame=await still(report,target,signal).catch(()=>null)
        signal.throwIfAborted()
        if(!frame){
          if(skipped.size>=2){finish('Paused after several frame errors. Check the connection and resume.');return}
          skip(prev=>new Set(prev).add(index))
          return
        }
        found=await findFaces(report,connection,frame,fps,references(),signal)
        signal.throwIfAborted()
        cached.current={target,found}
      }
      await complete(index,found,signal)
    }
    const timer=window.setTimeout(()=>void processGap().catch(e=>{
      if(!signal.aborted)finish(e?.message?.includes('busy')?'Mac Studio is busy. Resume when idle.':'Paused. Completed results are saved. Check the connection and resume.')
    }),50)
    return ()=>{window.clearTimeout(timer);controller.abort()}
  },[running,index,at,connection,report,fps,unavailable,skipped])
  const marked=state?.patch?.boxes.filter(b=>b.automatic).length??0
  if(!running&&!todo.length&&!review.length&&!marked)return null
  return <div className="flex flex-wrap items-center gap-2 rounded border border-border p-2">
    {!running&&<p className="w-full">Check individual frames on Mac Studio. Clear single faces get a box automatically. Review the rest yourself. Names stay unchanged.</p>}
    {running?<><progress className="min-w-20 flex-1" max={total} value={Math.max(0,total-todo.length)}/>
      <span role="status">{Math.max(0,total-todo.length)} of {total} checked</span>
      <button className={button} onClick={()=>{setRunning(false);say('Paused. Completed results are saved.')}}>Pause</button>
    </>:!!todo.length&&<button type="button" className={button+' bg-accent-muted text-text-primary'} disabled={unavailable}
      onClick={()=>{skip(new Set());count(todo.length);say('');setRunning(true)}}>
      {state?.patch?.searched?'Resume face search':'Find all unmarked faces'} ({todo.length})
    </button>}
    {!!marked&&<span>{marked} auto-marked</span>}
    {!!review.length&&<button className={button+' text-accent'} disabled={running||blocked}
      onClick={()=>{fail('');select(review[0].index)}}>Review unresolved ({review.length})</button>}
    {running?<span>Keep Characters open. Leaving pauses the search.</span>:<span role="status">{notice}</span>}
    {current&&<FaceWindow key={current.index} queue={'Review unresolved · '+(review.indexOf(current)+1)+' of '+review.length} entry={current.entry} finder={finder} at={current.entry.at} tc={tc}
      locked={saving||blocked} search canIdentify={false} error={error}
      close={()=>{if(!saving)select(undefined)}}
      navigation={review.length>1?<button className={button} disabled={saving} onClick={()=>{
        fail('');select(review[(review.indexOf(current)+1)%review.length].index)
      }}>Skip to next</button>:null}
      save={async box=>{
        lock(true);fail('')
        try{
          const next=await markPosition(report,current.entry.row,current.entry.at,state,box)
          await finder.save(next)
          select(review.length>1?review[(review.indexOf(current)+1)%review.length].index:undefined)
        }catch{fail('Could not save the mark. Reopen the cut to check the latest positions.')}
        finally{lock(false)}
      }}/>}
  </div>
}
