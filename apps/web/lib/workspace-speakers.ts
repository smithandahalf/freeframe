import { workspaceService } from '@/lib/workspace-mode'
import { getAccessToken, refreshAccessToken } from './auth'
import type { Transcript } from './transcripts'

export type Assignment={index:number;speaker:string}
export async function approveSpeakers(asset:string,version:string,revision:string,count:number,assignments:Assignment[]){
  const body=JSON.stringify({asset,version,revision,count,assignments})
  const send=(token:string)=>fetch(workspaceService('/workspace-speakers'),{
    method:'POST',redirect:'error',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body
  })
  const token=getAccessToken()
  let response=token?await send(token):null
  if(!response||response.status===401){
    const renewed=await refreshAccessToken()
    if(!renewed)throw Error('Sign in again to approve speakers.')
    response=await send(renewed)
  }
  if(response.status===409)throw Error('The transcript changed or a speaker is protected. Nothing was saved. Review the current lines.')
  if(response.status===403)throw Error('Only project editors can approve speakers.')
  if(!response.ok)throw Error('Could not verify the save. Check the transcript and workspace speaker service.')
  const updated:Transcript=await response.json()
  if(updated.status!=='ready'||updated.segments.length!==count||!updated.updated_at||
    assignments.some(({index,speaker})=>updated.segments[index]?.speaker!==speaker||!updated.segments[index]?.speaker_manual))
    throw Error('Could not verify the saved speakers. Check the transcript.')
  return updated
}
