'use client'

import useSWR from 'swr'
import { api } from '@/lib/api'
import { transcriptKey, type Transcript } from '@/lib/transcripts'
import type { MapState } from '@/lib/script-map'
import { useVisibleFiles, useUploadStore } from '@/stores/upload-store'

/** Mounted only while the tool chooser is open. Use the same keys as Transcript. */
export function CutActivity({project,asset,version,close}:{project:string;asset:string;version?:string|null;close:()=>void}) {
  const files=useVisibleFiles().filter(f=>f.projectId===project && !['cancelled','complete'].includes(f.status))
  const key=version?transcriptKey(asset,version):null
  const transcript=useSWR<Transcript>(key,(k:string)=>api.get<Transcript>(k),{refreshInterval:r=>r?.status==='queued'?4000:0})
  const map=useSWR<MapState>(key?key+'/script-map':null,(k:string)=>api.get<MapState>(k),{refreshInterval:r=>r?.status==='running'?4000:0})
  return <div className="space-y-2 border-t border-border pt-3 text-xs text-text-secondary">
    {key&&<p role="status">Transcript · {transcript.error?'unavailable':transcript.data?.status??'checking'}　 Script Map · {map.error?'unavailable':map.data?.status??'checking'}
      {map.data?.status==='running'&&!!map.data.total&&' '+(map.data.completed??0)+' / '+map.data.total}</p>}
    {files.length>0&&<button type="button" className="text-accent" onClick={()=>{close();useUploadStore.getState().setPanelOpen(true)}}>
      Project uploads · {files.length} active or needing attention
    </button>}
    {files.slice(0,4).map(f=><p key={f.id} className="truncate">{f.assetName} · {f.status}
      {['processing','uploading'].includes(f.status)&&' '+Math.round(f.status==='processing'?f.processingProgress:f.progress)+'%'}</p>)}
  </div>
}
