'use client'
import * as React from 'react'
import { Activity } from 'lucide-react'
import { finishSwitch, frames, observeResources, requests, resetPerformance, switches, type Sample } from '@/lib/workspace-performance'
import { frameLoad } from '@/lib/cast-frame'
import { thumbnailLoad } from '@/lib/shot-thumbnails'

function report(){
  const videos=Array.from(document.querySelectorAll('video'))
  const heap=(performance as Performance & {memory?:{usedJSHeapSize:number}}).memory
  const load=frameLoad()
  const jobs=Array.from(document.querySelectorAll<HTMLElement>('[data-workspace-job]'),el=>el.dataset.workspaceJob)
  const section=(title:string,rows:Sample[])=>[title,...(rows.length?rows.slice(0,6).map(r=>r.name+'   '+r.ms+' ms'+(r.failed?'  failed':'')):['None recorded'])]
  return [
    videos.filter(v=>!v.paused&&!v.ended).length+' playing · '+videos.length+' video elements',
    'JavaScript heap  '+(heap?Math.round(heap.usedJSHeapSize/1048576)+' MB':'Unavailable in this browser'),
    'Page elements  '+document.getElementsByTagName('*').length,
    'Tracker thumbnails  '+thumbnailLoad(),
    'Face previews  '+load.active+' active · '+load.waiting+' waiting · '+load.cached+' cached',
    'Jobs shown in this view  '+(jobs.join(', ')||'None'),
    '',...section('Recent tool switches to first view',switches),
    '',...section('Slow (500 ms+) or failed requests',requests),
    '',...section('Recent thumbnail requests',frames)
  ].join('\n')
}
function Readout(){
  const [summary,set]=React.useState(report)
  const [copied,ack]=React.useState('')
  React.useEffect(()=>{
    const timer=setInterval(()=>{if(!document.hidden)set(report())},1500)
    return ()=>clearInterval(timer)
  },[])
  return <>
    <pre className="my-4 whitespace-pre-wrap text-xs leading-5 text-text-secondary">{summary}</pre>
    <div className="flex items-center gap-4 text-sm">
      <button type="button" className="text-accent" onClick={async()=>{
        try{await navigator.clipboard.writeText(summary);ack('Copied')}catch{ack('Select the text to copy')}
      }}>Copy report</button>
      <button type="button" onClick={()=>{resetPerformance();set(report());ack('')}}>Clear timings</button>
      <span role="status">{copied}</span>
    </div>
  </>
}
export function WorkspacePerformance({tool}:{tool:string}){
  const ref=React.useRef<HTMLDialogElement>(null)
  const [open,set]=React.useState(false)
  const show=()=>{ref.current?.showModal();set(true)}
  React.useEffect(()=>{
    const stop=observeResources()
    let frame=requestAnimationFrame(()=>{frame=requestAnimationFrame(()=>finishSwitch(tool))})
    const key=(e:KeyboardEvent)=>{
      if(e.altKey&&e.shiftKey&&e.code==='KeyP'&&!e.repeat){
        e.preventDefault()
        if(ref.current?.open)ref.current.close()
        else show()
      }
    }
    window.addEventListener('keydown',key)
    return ()=>{stop?.();cancelAnimationFrame(frame);window.removeEventListener('keydown',key)}
  },[tool])
  return <>
    <button type="button" title="Workspace performance (Option Shift P)" aria-label="Workspace performance" className="rounded p-2 hover:bg-bg-hover" onClick={show}><Activity size={15}/></button>
    <dialog ref={ref} onClose={()=>set(false)} aria-label="Workspace performance" onKeyDown={e=>{e.stopPropagation();if(e.altKey&&e.shiftKey&&e.code==='KeyP')ref.current?.close()}}
      className="fixed m-auto max-h-[85vh] w-[26rem] max-w-[92vw] overflow-auto rounded-xl border border-border bg-bg-secondary p-5 text-text-primary shadow-xl backdrop:bg-black/60">
      <div className="flex justify-between"><strong>Workspace performance</strong><button type="button" onClick={()=>ref.current?.close()}>Close</button></div>
      <p className="mt-2 text-xs text-text-secondary">Local to this window. Switch times include the first view while rows may still be loading. No names or links are recorded.</p>
      {open&&<Readout/>}
    </dialog>
  </>
}
