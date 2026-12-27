'use client'

import * as React from 'react'
import type { FaceBox } from '@/lib/character-lab'
import type { TranscriptSegment } from '@/lib/transcripts'

export const SamplePlayer=React.createContext<{video:()=>HTMLVideoElement|null|undefined;fps:number}|null>(null)
export const SampleTranscript=React.createContext<TranscriptSegment[]>([])

export function ClipText({start,end}:{start:number;end:number}){
  const lines=React.useContext(SampleTranscript)
  const text=React.useMemo(()=>lines.filter(s=>s.start<end&&s.end>start).map(s=>s.text).join(' '),[lines,start,end])
  return <p className="max-h-20 overflow-auto break-words text-text-primary">{text||'No transcript for this clip'}</p>
}

// Snapshot only a paused seek for this selection. Older reports do not locate
// the face within the frame, so show the full picture in that case.
export function SelectedFrame({at,box}:{at:number;box?:FaceBox}){
  const player=React.useContext(SamplePlayer)
  const canvas=React.useRef<HTMLCanvasElement>(null)
  const [ready,setReady]=React.useState(false)
  React.useEffect(()=>{
    const v=player?.video(),el=canvas.current
    if(!v||!el||!player)return
    let done=false
    function capture(){
      if(done||!v||!el||!v.paused||v.seeking||v.readyState<2||!v.videoWidth||!v.videoHeight||
        Math.abs(v.currentTime-at-.01)>.48/(player?.fps||24))return
      const ctx=el.getContext('2d')
      if(!ctx)return
      const [x,y,w,h]=box??[0,0,1,1]
      const left=Math.max(0,x-.15*w),top=Math.max(0,y-.15*h)
      const width=(Math.min(1,x+1.15*w)-left)*v.videoWidth
      const height=(Math.min(1,y+1.15*h)-top)*v.videoHeight
      const scale=(box?180:360)/Math.max(width,height)
      el.width=Math.max(1,Math.round(width*scale))
      el.height=Math.max(1,Math.round(height*scale))
      try{ctx.drawImage(v,left*v.videoWidth,top*v.videoHeight,width,height,0,0,el.width,el.height)}
      catch{return}
      done=true
      setReady(true)
    }
    v.addEventListener('seeked',capture)
    v.addEventListener('loadeddata',capture)
    capture()
    return ()=>{v.removeEventListener('seeked',capture);v.removeEventListener('loadeddata',capture)}
  },[at,box,player])
  return <figure>
    <canvas ref={canvas} hidden={!ready} className="max-h-24 max-w-full rounded"/>
    <figcaption>{ready?box?'Selected face':'Selected frame · no face position':'Check the selected frame in the player'}</figcaption>
  </figure>
}
