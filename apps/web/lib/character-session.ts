'use client'
import * as React from 'react'
import { useAuthStore } from '@/stores/auth-store'
import type { Report, Job, Labels, indexReport } from './character-lab'

// The decrypted view is transient. Durable reports live in the per-account cut archive.
export type MatchEdit={
  decision?:import('./recognition').Decision
  imported?:import('./recognition').Decision[]
  description:string
  labels:{id:string;before?:string;after:string}[]
  refs:{id:string;kind:'face'|'voice';before:string;after:string}[]
}
export type Lab = {undo?:MatchEdit[];report?:Report; exclusions?:string;archive?:{key:CryptoKey;savedAt:number};job:Job; index:ReturnType<typeof indexReport>; labels:Labels; audio:boolean; script?:Map<string,string>}
let current:Lab|null=null
const listeners=new Set<()=>void>()
function subscribe(fn:()=>void){listeners.add(fn);return ()=>{listeners.delete(fn)}}
let unsubscribe: (() => void) | undefined
export function replaceLab(next:Lab|null){
  // Watch account changes for the lifetime of a decrypted report only.
  if (next && !unsubscribe) {
    unsubscribe = useAuthStore.subscribe((state, old) => {
      if (state.user?.id !== old.user?.id) replaceLab(null)
    })
  } else if (!next) {
    unsubscribe?.()
    unsubscribe = undefined
  }
  current=next
  for(const fn of listeners)fn()
}
export function setLabScript(index:Lab['index'],script?:Map<string,string>){
  if(current?.index===index)replaceLab({...current,script})
}
if(typeof window!=='undefined'){
  window.addEventListener('pagehide',()=>replaceLab(null))
}
export function activeLab(){return current}
export function useLab(project:string,asset:string,version:string|null) {
  const lab=React.useSyncExternalStore(subscribe,()=>current,()=>null)
  return lab?.job.project===project && lab.job.asset===asset && lab.job.version===version ? lab : null
}
