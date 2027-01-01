'use client'
import { workspaceEnabled } from '@/lib/workspace-mode'
import * as React from 'react'
import {groupEvidence,makePlan,previousExamples,refreshMatches,type Learned} from '@/lib/cast-learning'
import type {CastLink} from '@/lib/character-archive'
import type {Lab} from '@/lib/character-session'
import type {Decision} from '@/lib/recognition'
import type {StudioConnection} from '@/lib/studio-pairing'

type State={revision:string;note:string;matches?:Learned;blocked?:Set<string>;failed?:boolean}
type Props={owner?:string;project:string;archiveId:string;lab:Lab|null;connection?:StudioConnection;
  stored?:CastLink[];history?:Decision[];excluded?:string[];enabled:boolean}

export function useCastLearning({owner,project,archiveId,lab,connection,stored,history,excluded,enabled}:Props){
  const [attempt,retry]=React.useReducer(n=>n+1,0)
  const manual = React.useRef(false)
  const [state,set]=React.useState<State>()
  const report=lab?.report,labels=lab?.labels,stamp=lab?.archive?.savedAt
  const ready=enabled&&owner&&lab?.archive&&history&&stored&&report&&labels&&
    workspaceEnabled()
  // Project sync rehydrates equivalent link arrays. Don't send a new request
  // for a sync receipt or every time the playhead moves.
  const inputs=React.useMemo(()=>JSON.stringify([stored?.map(({kind,id,name,paused})=>({kind,id,name,paused})),excluded??[]]),[stored,excluded])
  const revision=React.useMemo(()=>ready?JSON.stringify([archiveId,stamp,connection?.channel,labels,history,inputs,attempt]):'',
    [ready,archiveId,stamp,connection,labels,history,inputs,attempt])
  const cache=React.useRef<{id:string;rows:Awaited<ReturnType<typeof previousExamples>>}|null>(null)
  // New copies of the same decisions should not restart a Studio job.
  const decisions=React.useEffectEvent(()=>({labels,history}))
  React.useEffect(()=>{
    const {labels,history}=decisions()
    if(!revision||!owner||!report||!labels||!history)return
    const controller=new AbortController()
    const {signal}=controller
    let blocked:Set<string>|undefined
    let retryTimer:number|undefined
    async function refresh(secondTry=false){
      const [links,removed]:[CastLink[],string[]]=JSON.parse(inputs)
      const id=JSON.stringify([owner,project,archiveId])
      const previous=cache.current?.id===id?cache.current.rows:await previousExamples(owner!,project,archiveId,signal)
      if(signal.aborted)return
      cache.current={id,rows:previous}
      const current=groupEvidence(report!,labels!,history!)
      const plan=await makePlan(project,previous,current,links,removed)
      if(signal.aborted)return
      blocked=plan.blocked
      const {targets,unanimous,confirmed}=plan.request
      if(!current.length||!targets.length||!plan.examples.size||!connection){
        const note=!current.length?'This analysis has no reusable samples. Your labels are saved.':
          !plan.examples.size?'No complete, consistently named groups to learn from yet.':
          !targets.length?'No undecided groups with saved references.':'Pair Mac Studio to update matches without scanning.'
        set({revision,blocked,note})
        return
      }
      set({revision,blocked,note:'Checking saved faces and voices…'})
      // A new link can be saved a few seconds before Studio finishes syncing.
      const run=()=>refreshMatches(connection,plan,AbortSignal.any([signal,AbortSignal.timeout(35000)]))
      const result=await run().catch(error=>{
        if(secondTry||signal.aborted)throw error
        retryTimer=window.setTimeout(()=>start(true),8000)
      })
      if(!result)return
      const {matches,missing,unavailable}=result
      if(missing&&!secondTry&&!signal.aborted)retryTimer=window.setTimeout(()=>start(true),8000)
      if(signal.aborted)return
      const used=confirmed.length+unanimous.length-missing
      set({revision,blocked,matches,note:used+' saved examples checked · '+matches.size+' matches'+
        (missing+unavailable?' · '+(missing+unavailable)+' unavailable on Studio':'')})
    }
    // Coalesce consecutive corrections. A late result from a previous cut or
    // a decision undone in the meantime must never update the current view.
    const start=(secondTry:boolean)=>void refresh(secondTry).catch(()=>{
      if(!signal.aborted)set({revision,blocked,failed:true,note:'Could not update matches. Your saved decisions are unchanged.'})
    })
    const delay = manual.current ? 0 : 450
    manual.current = false
    const timer=window.setTimeout(()=>start(false),delay)
    return ()=>{window.clearTimeout(timer);window.clearTimeout(retryTimer);controller.abort()}
  },[owner,archiveId,project,revision,connection,report,inputs])
  return {result:state?.revision===revision?state:undefined,retry:()=>{cache.current=null;manual.current=true;retry()}}
}
