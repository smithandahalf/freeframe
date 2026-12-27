'use client'

import * as React from 'react'
import useSWR from 'swr'
import { api } from '@/lib/api'
import { SampleTools } from './face-assignment'
import { canFollowFrames, cancelFrame, requestFrame } from '@/lib/video-frames'
import type { FaceBox } from '@/lib/character-lab'
import type { TranscriptSegment } from '@/lib/transcripts'

export const SamplePlayer=React.createContext<{video:()=>HTMLVideoElement|null|undefined;fps:number;show:(t:number)=>void}|null>(null)
export const SampleTranscript=React.createContext<TranscriptSegment[]>([])

export function ClipText({start,end}:{start:number;end:number}){
  const lines=React.useContext(SampleTranscript)
  const text=React.useMemo(()=>lines.filter(s=>s.start<end&&s.end>start).map(s=>s.text).join(' '),[lines,start,end])
  return <p className="max-h-20 overflow-auto break-words text-text-primary">{text||'No transcript for this clip'}</p>
}

// Frame-grab thumbnails are rounded to tenths. Never draw an exact face
// box or offer a cast portrait from these approximate background stills.
export function FramePreview({at}:{at:number}){
  const tools=React.useContext(SampleTools)
  if(!tools)return null
  const path='/assets/'+tools.asset+'/versions/'+tools.version+'/frame?t='+at.toFixed(1)
  return <PreviewStill key={path} path={path}/>
}

function PreviewStill({path}:{path:string}){
  const ref=React.useRef<HTMLDivElement>(null)
  const [visible,show]=React.useState(typeof IntersectionObserver==='undefined')
  const [attempt,retry]=React.useReducer(n=>n+1,0)
  const [ready,loaded]=React.useState('')
  const [failed,fail]=React.useState(false)
  React.useEffect(()=>{
    if(!ref.current||visible)return
    const observer=new IntersectionObserver(entries=>{
      if(entries.some(e=>e.isIntersecting)){show(true);observer.disconnect()}
    },{rootMargin:'150px'})
    observer.observe(ref.current)
    return ()=>observer.disconnect()
  },[visible])
  const {data,error}=useSWR(visible?[path,'cast-preview',attempt]:null,()=>api.get<{url:string}>(path),
    {revalidateOnFocus:false,shouldRetryOnError:false,keepPreviousData:false})
  const url=data?.url
  const displayed=!!url&&ready===url
  const unavailable=failed||!!error||!!data&&!url
  React.useEffect(()=>{
    if(!visible||displayed||unavailable)return
    const timer=window.setTimeout(()=>fail(true),9000)
    return ()=>window.clearTimeout(timer)
  },[visible,displayed,unavailable,attempt])
  return <div ref={ref} className="min-w-0 flex-1 basis-48 self-center">
    {url&&!unavailable&&(
      // eslint-disable-next-line @next/next/no-img-element -- signed, version-specific still
      <img key={attempt} src={url} alt="Cut preview" hidden={!displayed}
        className="h-auto w-full rounded" onLoad={()=>loaded(url)}
        onError={()=>{if(attempt===0)retry();else fail(true)}}/>
    )}
    {unavailable?<div className="flex flex-wrap items-center gap-2">
      Preview unavailable
      <button type="button" className="rounded border border-border px-2 py-1 hover:bg-bg-hover"
        onClick={()=>{fail(false);loaded('');retry()}}>Retry preview</button>
    </div>:displayed?'Preview · Show in cut for the exact frame':'Loading preview…'}
  </div>
}

// Snapshot only a paused seek for this selection. Older reports do not locate
// the face within the frame, so show the full picture in that case.
export function SelectedFrame({at,box,choose}:{at:number;box?:FaceBox;choose?:(jpeg:string)=>void}){
  const tools=React.useContext(SampleTools)
  const [slow,setSlow]=React.useState(false)
  const [failed,fail]=React.useState(false)
  const player=React.useContext(SamplePlayer)
  const canvas=React.useRef<HTMLCanvasElement>(null)
  const crop=React.useRef<HTMLCanvasElement>(null)
  const [state,setState]=React.useState<'loading'|'ready'|'away'|'missing'>('loading')
  React.useEffect(()=>{
    if(state!=='loading')return
    const timer=window.setTimeout(()=>setSlow(true),1800)
    return ()=>window.clearTimeout(timer)
  },[state])
  React.useLayoutEffect(()=>{
    const el=canvas.current,face=crop.current
    if(!player||!el)return
    const {video,show,fps}=player
    let frame:number|undefined,raf=0,timeout=0
    let attempts=0
    let v=video()
    const target=at+.45/(fps||24)
    const aligned=()=>v&&v.paused&&!v.seeking&&v.readyState>=2&&Math.abs(v.currentTime-target)<.5/(fps||24)
    function clear(){
      cancelAnimationFrame(raf)
      window.clearTimeout(timeout)
      if(v&&frame!==undefined)cancelFrame(v,frame)
      frame=undefined
    }
    function away(){
      clear()
      setState(previous=>previous==='ready'?'ready':'away')
    }
    function capture(){
      if(!v||!el||!aligned()||!v.videoWidth||!v.videoHeight)return
      const ctx=el.getContext('2d')
      if(!ctx)return
      const w=v.videoWidth,h=v.videoHeight
      el.width=480
      el.height=Math.round(480*h/w)
      try{
        ctx.drawImage(v,0,0,el.width,el.height)
        if(box&&face){
          const [x,y,bw,bh]=box
          const left=Math.max(0,x-.15*bw),top=Math.max(0,y-.15*bh)
          const width=(Math.min(1,x+1.15*bw)-left)*w
          const height=(Math.min(1,y+1.15*bh)-top)*h
          const scale=200/Math.max(width,height)
          face.width=Math.max(1,Math.round(width*scale))
          face.height=Math.max(1,Math.round(height*scale))
          face.getContext('2d')?.drawImage(v,left*w,top*h,width,height,0,0,face.width,face.height)
          ctx.lineWidth=4
          ctx.strokeStyle='#43ffe0'
          ctx.strokeRect(x*el.width,y*el.height,bw*el.width,bh*el.height)
        }
        setState('ready')
      }catch{setState('missing')}
    }
    // A seeked event may precede presentation, especially in Review. Redraw
    // from the actual player on presentation, with a paused-frame fallback.
    function settled(){
      if(!aligned())return
      cancelAnimationFrame(raf)
      raf=requestAnimationFrame(()=>{raf=requestAnimationFrame(capture)})
    }
    function watch(){
      if(!v)return
      if(frame!==undefined)cancelFrame(v,frame)
      if(canFollowFrames(v))frame=requestFrame(v,()=>{frame=undefined;settled()})
    }
    function moving(){
      if(!v||Math.abs(v.currentTime-target)>=.5/(fps||24))return away()
      watch()
    }
    function start(){
      v=video()
      if(!v||v.readyState<1){if(++attempts>100){setState('missing');return}timeout=window.setTimeout(start,80);return}
      v.addEventListener('seeking',moving)
      v.addEventListener('seeked',settled)
      v.addEventListener('loadeddata',settled)
      v.addEventListener('play',away)
      watch()
      show(Math.min(target,Number.isFinite(v.duration)?Math.max(0,v.duration-.001):target))
      settled()
    }
    start()
    return ()=>{
      clear()
      v?.removeEventListener('seeking',moving)
      v?.removeEventListener('seeked',settled)
      v?.removeEventListener('loadeddata',settled)
      v?.removeEventListener('play',away)
    }
  },[at,box,player])
  const preview=state==='away'||state==='missing'||state==='loading'&&(slow||!player)
  return <div className="min-w-0 flex-1 basis-48">
    {preview&&<FramePreview at={at}/>}
    <div data-face-ready={state==='ready'&&box?'yes':undefined} hidden={state!=='ready'}>
      <div className="flex items-center gap-2">
        <canvas ref={canvas} aria-label={box?'Frame with selected face outlined':'Selected frame'} className="min-w-0 max-w-full flex-1 rounded"/>
        {box&&<canvas ref={crop} aria-label="Selected face" className="max-h-28 max-w-[35%] rounded"/>}
      </div>
    </div>
    {state==='ready'&&box&&choose&&<button type="button" className="my-1 rounded border border-border px-2 py-1 text-accent" onClick={()=>{
      try{
        const data=crop.current?.toDataURL('image/jpeg',.88)
        if(!data?.startsWith('data:image/jpeg;base64,'))throw Error()
        choose(data.split(',')[1])
      }catch{fail(true)}
    }}>Use as cast photo</button>}
    {failed&&<p role="alert">Could not save a still from this video. Choose a saved portrait instead.</p>}
    <div>{state==='ready'?box?'Identify the outlined face':'Selected frame':
      preview?tools?null:'Check the frame in the player':'Loading frame…'}</div>
  </div>
}
