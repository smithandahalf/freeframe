'use client'

import { workspaceEnabled } from '@/lib/workspace-mode'
import * as React from 'react'
import { currentSubject } from '@/lib/upload-owner'
import { followingPlayhead } from '@/lib/playhead'
import { onSessionEnded } from '@/lib/auth'

// Keep lightweight view choices only. Never store edit buffers, bulk selections,
// active playback commands or a reference to a mounted player.
const saved = new Map<string, unknown>()
let listening=false
export function useToolValue<T>(id:string|null, initial:T){
  const user=workspaceEnabled()&&typeof window!=='undefined'?currentSubject():null
  const key=id&&user?JSON.stringify([user,location.pathname,id]):null
  const restore=()=>({
    key,
    value:key&&saved.has(key)&&!(id?.startsWith('picked:')&&followingPlayhead()) ? saved.get(key) as T : initial
  })
  const [local,set]=React.useState(restore)
  if(local.key!==key)set(restore())
  const update=React.useCallback<React.Dispatch<React.SetStateAction<T>>>(action=>{
    set(prev=>({key,value:typeof action==='function'?(action as (v:T)=>T)(prev.value):action}))
  },[key])
  React.useLayoutEffect(()=>{
    if(!key||local.key!==key)return
    if(!listening){
      listening=true
      onSessionEnded(()=>saved.clear())
    }
    saved.delete(key)
    saved.set(key,local.value)
    if(saved.size>64)saved.delete(saved.keys().next().value!)
  },[local,key])
  return [local.value,update] as const
}
