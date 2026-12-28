'use client'

import * as React from 'react'
import { castFrame } from '@/lib/cast-frame'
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

export function sampleTarget(at:number,fps:number){
  return at+.45/(fps||24)
}

function paintFrame(v:CanvasImageSource,w:number,h:number,el:HTMLCanvasElement,face:HTMLCanvasElement|null,box?:FaceBox){
  const ctx=el.getContext('2d')
  if(!ctx)throw Error()

  el.width=480
  el.height=Math.round(480*h/w)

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
}

// The general thumbnail endpoint rounds to tenths and can cross an edit.
export function FramePreview({at,box,onReady}:{at:number;box?:FaceBox;onReady?:()=>void}){
  const tools=React.useContext(SampleTools)
  const player=React.useContext(SamplePlayer)
  if(!tools)return null
  const {asset,version}=tools
  const target=sampleTarget(at,player?.fps||24)
  return <PreviewStill key={[asset,version,target,box].join(':')} asset={asset} version={version} target={target} box={box} onReady={onReady}/>
}

function PreviewStill({asset,version,target,box,onReady}:{asset:string;version:string;target:number;box?:FaceBox;onReady?:()=>void}){
  const canvas=React.useRef<HTMLCanvasElement>(null)
  const crop=React.useRef<HTMLCanvasElement>(null)
  const ref=React.useRef<HTMLDivElement>(null)
  const [visible,show]=React.useState(typeof IntersectionObserver==='undefined')
  const [nearby,warm]=React.useState(false)
  const [attempt,retry]=React.useReducer(n=>n+1,0)
  const [ready,loaded]=React.useState('')
  const [failed,fail]=React.useState(false)
  const [reason,explain]=React.useState('')
  React.useEffect(()=>{
    if(!ref.current||ready||typeof IntersectionObserver==='undefined')return
    const observer=new IntersectionObserver(entries=>{
      if(entries.length)show(entries[entries.length-1].isIntersecting)
    })
    const next=new IntersectionObserver(entries=>{
      if(entries.length)warm(entries[entries.length-1].isIntersecting)
    },{rootMargin:'0px 0px 200px 0px'})
    observer.observe(ref.current)
    next.observe(ref.current)
    return ()=>{observer.disconnect();next.disconnect()}
  },[ready])
  const [url,setUrl]=React.useState('')
  const displayed=!!url&&ready===url
  const unavailable=failed
  React.useEffect(()=>{
    if((!visible&&!nearby)||url||failed)return
    const controller=new AbortController()
    const {signal}=controller
    const load=()=>void castFrame(asset,version,target,signal,attempt>0,!visible).then(image=>{
      if(!signal.aborted)setUrl(image)
    },error=>{
      if(signal.aborted)return
      const status=error?.status
      explain(status===503?'Frame service busy (503)':status===502?'Frame extraction failed (502)':
        status?'Preview request failed ('+status+')':'Could not load frame')
      fail(true)
    })
    if(visible)load()
    const timer=visible?undefined:window.setTimeout(()=>{if(!document.hidden)load()},250)
    return ()=>{window.clearTimeout(timer);controller.abort()}
  },[asset,version,target,visible,nearby,url,failed,attempt])
  function reload(){
    setUrl('')
    loaded('')
    explain('')
    fail(false)
    retry()
  }
  React.useEffect(()=>{
    if(!url||displayed||failed)return
    const timer=window.setTimeout(()=>fail(true),12000)
    return ()=>window.clearTimeout(timer)
  },[url,displayed,failed,attempt])
  return <div ref={ref} className="min-w-0 flex-1 basis-48 self-center">
    {url&&!unavailable&&(
      // eslint-disable-next-line @next/next/no-img-element -- version-specific in-memory still
      <img key={attempt} src={url} alt="Cut preview" hidden={!displayed||!!box}
        className="h-auto w-full rounded" onLoad={e=>{
          const img=e.currentTarget
          try{
            if(box&&canvas.current)paintFrame(img,img.naturalWidth,img.naturalHeight,canvas.current,crop.current,box)
            loaded(url)
            onReady?.()
          }catch{fail(true)}
        }}
        onError={()=>{if(attempt===0)reload();else fail(true)}}/>
    )}
    {box&&<div hidden={!displayed||unavailable}>
      <div className="flex items-center gap-2">
        <canvas ref={canvas} aria-label="Frame with selected face outlined" className="min-w-0 max-w-full flex-1 rounded"/>
        <canvas ref={crop} aria-label="Selected face" className="max-h-28 max-w-[35%] rounded"/>
      </div>
    </div>}
    {unavailable?<div className="flex flex-wrap items-center gap-2">
      {reason||'Preview unavailable'}
      <button type="button" className="rounded border border-border px-2 py-1 hover:bg-bg-hover"
        onClick={reload}>Retry preview</button>
    </div>:displayed?box?'Identify the outlined face':'Selected frame · No face position':'Loading preview…'}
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
    const target=sampleTarget(at,fps)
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
      try{
        paintFrame(v,v.videoWidth,v.videoHeight,el,face,box)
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
    {preview&&<FramePreview at={at} box={box}/>}
    <div hidden={state!=='ready'}>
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
