'use client'

import * as React from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import type {FaceBox} from '@/lib/character-lab'
import {ambiguous,type ReviewFace} from '@/lib/face-review'
import {choicesFor,detectionIndex,findFaces,manualBox,markPosition,still,type Choice,type Finder} from '@/lib/find-face'
import {EditSample,SampleTools} from './face-assignment'
import {SamplePlayer,sampleTarget} from './sample-media'

const button='rounded border border-border px-2 py-1 text-text-primary hover:bg-bg-hover disabled:opacity-50'
function rect([x,y,w,h]:FaceBox){
  return {left:x*100+'%',top:y*100+'%',width:w*100+'%',height:h*100+'%'}
}

export function FaceLocator({entry,finder,at,tc,busy}:{entry:ReviewFace;finder:Finder;at:number;tc:(at:number)=>string;busy?:boolean}){
  const [mode,open]=React.useState<'find'|'manual'>()
  const [error,fail]=React.useState('')
  const [saving,setSaving]=React.useState(false)
  const edit=React.useContext(EditSample)
  const {report,state}=finder
  const {row}=entry
  if((row.box||row.located)&&!state?.patch?.boxes.some(b=>b.manual||b.automatic))return null
  const index=detectionIndex(report,row,at)
  if(index<0)return null
  const saved=state?.patch?.boxes.find(b=>b.index===index)
  const cached=!!state?.patch?.searched?.[index]
  const locked=busy||saving||!!state&&(!state.patch||!!state.recovery)
  async function save(box:FaceBox|null,identify=false){
    if(locked)return
    setSaving(true);fail('')
    try{
      await finder.save(await markPosition(report,row,at,state,box))
      open(undefined)
      if(identify)edit?.({id:row.id,start:row.start,only:true})
    }catch{fail('Could not save this change. Reopen the cut to check the latest face positions.')}
    finally{setSaving(false)}
  }
  if(saved&&!saved.manual&&!saved.automatic||report.faces[index].box)return null
  return <>
    {saved?<button type="button" className={button} disabled={locked} onClick={()=>void save(null)}>Undo face mark</button>:<>
      <button type="button" className={button+' bg-accent-muted'} disabled={locked||!cached&&(finder.blocked||!finder.connection)}
        onClick={()=>open('find')}>{cached?'Review face':'Find face'}</button>
      <button type="button" className={button} disabled={locked} onClick={()=>open('manual')}>Mark manually</button>
      {cached?null:!finder.connection?<span>Pair Mac Studio to find faces.</span>:finder.blocked||locked?<span>Wait for the current pass to finish.</span>:null}
    </>}
    {error&&!mode&&<span role="alert">{error}</span>}
    {mode&&<FaceWindow {...{entry,finder,at,tc,save,error}} locked={!!locked} canIdentify={!!edit&&!entry.anchor}
      search={mode==='find'} close={()=>{if(!saving){open(undefined);fail('')}}}/>}
  </>
}

export function FaceWindow({queue,navigation,entry,finder,at,tc,save,error,locked,search,canIdentify,close}:{
  queue?:string;navigation?:React.ReactNode;entry:ReviewFace;finder:Finder;at:number;tc:(at:number)=>string;locked:boolean;search:boolean;canIdentify:boolean
  save:(box:FaceBox,identify:boolean)=>Promise<void>;error:string;close:()=>void
}){
  const tools=React.useContext(SampleTools)!
  const fps=React.useContext(SamplePlayer)?.fps||24
  const [image,setImage]=React.useState('')
  const [message,status]=React.useState('Loading selected frame…')
  const [choices,setChoices]=React.useState<Choice[]>([])
  const [box,select]=React.useState<FaceBox>()
  const drag=React.useRef<number[]|null>(null)
  const imageRef=React.useRef<HTMLImageElement>(null)
  const {connection,report}=finder
  const guess=!entry.anchor&&!ambiguous(entry.guesses)?entry.guesses[0]?.name:undefined
  const {photo}=entry
  const target=entry.anchor?'Find '+entry.anchor:photo?'Find the face in this reference':guess?'Possible match · '+guess:'No name or reference available'
  const noTarget=!entry.anchor&&!photo&&!guess
  const cached=finder.state?.patch?.searched?.[detectionIndex(report,entry.row,at)]
  const rank=React.useEffectEvent((detections:Parameters<typeof choicesFor>[0])=>
    choicesFor(detections,finder.links,tools.faces!,entry,finder.wardrobe,tools.names))
  const refs=React.useEffectEvent(()=>finder.links.filter(l=>l.kind==='face'&&!l.paused&&tools.names.includes(l.name)).map(l=>l.id))
  React.useEffect(()=>{
    const controller=new AbortController()
    const {signal}=controller
    async function run(){
      const selected=await still(report,sampleTarget(at,fps),signal)
      signal.throwIfAborted()
      setImage('data:image/jpeg;base64,'+selected.jpeg)
      if(search&&cached){
        setChoices(rank(cached))
        status(cached.length?'':'No faces found. You can mark one manually.')
        return
      }
      if(!search||!connection){status('');return}
      status('Checking this frame and nearby frames on Mac Studio…')
      const found=await findFaces(report,connection,selected,fps,refs(),signal)
      signal.throwIfAborted()
      setChoices(rank(found))
      status(found.length?'':'No faces found. You can mark one manually.')
    }
    void run().catch(e=>{
      if(!signal.aborted)status(e instanceof Error&&e.message.startsWith('Mac Studio is busy')?e.message:'Could not complete the request. Check the preview connection or mark the loaded frame manually.')
    })
    return ()=>controller.abort()
  },[report,at,fps,connection,search,cached])
  function point(e:React.PointerEvent<HTMLDivElement>){
    const r=e.currentTarget.getBoundingClientRect()
    const clamp=(n:number)=>Math.min(1,Math.max(0,n))
    return [clamp((e.clientX-r.left)/r.width),clamp((e.clientY-r.top)/r.height)]
  }
  function draw(e:React.PointerEvent<HTMLDivElement>,end=false){
    if(!drag.current||!imageRef.current)return
    const b=point(e),a=drag.current,img=imageRef.current
    const match=end&&Math.hypot(a[0]-b[0],a[1]-b[1])<.015&&choices.find(({box:[x,y,w,h]})=>b[0]>=x&&b[0]<=x+w&&b[1]>=y&&b[1]<=y+h)
    select(match?match.box:manualBox(a,b,img.naturalWidth/img.naturalHeight))
    if(end)drag.current=null
  }
  return <Dialog.Root open onOpenChange={value=>{if(!value)close()}}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[120] bg-black/60"/>
      <Dialog.Content className="fixed left-1/2 top-1/2 z-[121] max-h-[92vh] w-[min(46rem,94vw)] -translate-x-1/2 -translate-y-1/2 space-y-3 overflow-auto rounded-xl border border-border bg-bg-secondary p-4 text-sm text-text-primary shadow-xl">
        <Dialog.Title className="font-semibold">{queue??(search?'Find face':'Mark face')} · {tc(at)}</Dialog.Title>
        <div className="flex items-center gap-3">
          {photo&&<>
            {/* eslint-disable-next-line @next/next/no-img-element -- local scan reference */}
            <img className="size-16 shrink-0 rounded object-cover" alt="Group reference" src={'data:image/jpeg;base64,'+photo.jpeg}/>
          </>}
          <div>
            <p className="text-base font-semibold">{target}</p>
            {photo&&<p className="text-xs text-text-secondary">Group reference · {tc(photo.at)}{guess?' · Possible match · '+guess:''}</p>}
            <Dialog.Description className="text-text-secondary">
              {noTarget&&queue?'We can’t tell which face belongs to this scan result. '+(navigation?'Skip it if you’re unsure.':'Cancel to leave it unresolved.'):
                'Click the matching face or draw a box around it.'} Saving only sets the position in this appearance. Names stay unchanged.
            </Dialog.Description>
          </div>
        </div>
        {image&&<div className="relative cursor-crosshair touch-none select-none"
          onPointerDown={e=>{
            if(e.button!==0||!imageRef.current?.naturalWidth)return
            e.currentTarget.setPointerCapture(e.pointerId);drag.current=point(e)
          }} onPointerMove={e=>draw(e)} onPointerUp={e=>draw(e,true)} onPointerCancel={()=>{drag.current=null}}>
          {/* eslint-disable-next-line @next/next/no-img-element -- authenticated in-memory still */}
          <img ref={imageRef} draggable={false} className="block h-auto w-full rounded" src={image} alt="Frame to mark"/>
          {choices.map((c,i)=><span key={i} style={rect(c.box)} className={'pointer-events-none absolute border-2 '+(c.likely?'border-amber-300':'border-white/80')}>
            <span className="absolute bottom-full bg-black/80 px-1 text-xs text-white">{i+1}</span>
          </span>)}
          {box&&<span style={rect(box)} className="pointer-events-none absolute border-[3px] border-teal-300"/>}
        </div>}
        {choices.length>1&&<p className="text-text-secondary">The numbers label faces in this frame. Tracking across frames doesn’t identify the person.</p>}
        {message&&<p role="status">{message}</p>}
        {choices.map((c,i)=><button type="button" className={button+' mr-2 aria-pressed:bg-accent-muted'} key={i}
          aria-pressed={box===c.box} onClick={()=>select(c.box)}>{c.likely?'Likely · ':''}Face {i+1}{c.reason?' · '+c.reason:''}</button>)}
        {!navigation&&<p className="text-xs text-text-secondary">Unsure? Choose Cancel to leave this appearance unchanged.</p>}
        {error&&<p role="alert">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          {navigation}
          <Dialog.Close className={button}>Cancel</Dialog.Close>
          <button type="button" className={button} disabled={!box||locked} onClick={()=>box&&void save(box,false)}>Mark face only</button>
          {canIdentify&&<button type="button" className={button+' bg-accent-muted'} disabled={!box||locked} onClick={()=>box&&void save(box,true)}>Mark face & assign character…</button>}
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
