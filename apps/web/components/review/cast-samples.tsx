'use client'

import { faceKey, ambiguous } from '@/lib/face-review'
import { FaceLocator } from './find-face'
import { AppearancePreview, appearanceCount } from './appearance-preview'
import { FaceBatch } from './face-batch'
import { EditSample, IdentifyButton, SampleTools } from './face-assignment'
import * as React from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { AuditionSequence } from '@/lib/play-section'
import type { Dismiss } from '@/lib/recognition'
import { ClipText, FramePreview, SelectedFrame, SamplePlayer } from './sample-media'
import type { Appearance, FaceBox } from '@/lib/character-lab'
import { samples, type Candidate } from '@/lib/cast-evidence'
import { useReviewStore } from '@/stores/review-store'

const arrow='grid size-8 shrink-0 place-items-center rounded-md text-text-primary hover:bg-bg-hover focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-30'
const field='input,textarea,select,[contenteditable="true"],[role="dialog"],[role="listbox"],[role="menu"],[role="slider"]'
const button='rounded border border-border px-2 py-1 hover:bg-bg-hover disabled:opacity-50'

export type Audition=(start:number,end:number,sequence?:AuditionSequence)=>void

export function Portrait({photo}:{photo:Candidate['photo']}) {
  // Crops never leave the device for image optimization.
  // eslint-disable-next-line @next/next/no-img-element
  return photo?<img alt="" width={44} height={44} className="size-14 shrink-0 rounded-lg object-cover" src={'data:image/jpeg;base64,'+photo.jpeg}/>:null
}

// Keep just the last sample per list in this window. Never store names or frames.
const places=new Map<string,{id:string;at:number}>()
export function CastSamples({reviewKey,dismiss,stepGroup,guide,items,link,audition,names,busy,tc,target,dialogue}:{
  reviewKey?:string
  stepGroup?:(direction:number)=>void
  guide?:boolean;dismiss?:Dismiss
  dialogue?:{start:number;end:number}[];target?:string;items:Candidate[];link:(c:Candidate|Candidate[],name:string)=>void;audition:Audition;names:string;busy:boolean;tc:(n:number)=>string
}){
  const editSample=React.useContext(EditSample)
  const tools=React.useContext(SampleTools)
  const [place]=React.useState(()=>reviewKey?places.get(reviewKey):undefined)
  const [resume]=React.useState(()=>Math.max(0,items.findIndex(c=>c.id===place?.id)))
  const [first,begin]=React.useState(Math.max(0,resume-2))
  const [limit,more]=React.useState(resume+(target?8:3))
  function remember(id:string,at:number){
    if(!reviewKey)return
    if(places.size>=90)places.delete(places.keys().next().value!)
    places.set(reviewKey,{id,at})
  }
  const [editing,edit]=React.useState('')
  const [draft,type]=React.useState('')
  const [checked,check]=React.useState<string[]>([])
  const [batchName,setBatchName]=React.useState('')
  const destination=target||batchName.trim()
  const selected=items.filter(c=>!c.linked&&!c.voice&&checked.includes(c.id))
  const total=selected.reduce((count,c)=>count+c.rows.length,0)
  const cards=React.useRef(new Map<string,(quiet?:boolean)=>void>())
  const pending=React.useRef<{id:string;quiet:boolean}|null>(null)
  React.useLayoutEffect(()=>{
    if(pending.current)cards.current.get(pending.current.id)?.(pending.current.quiet)
    pending.current=null
  })
  function moveGroup(index:number,direction:number,quiet=false){
    if(stepGroup){stop();stepGroup(direction);return}
    const next=items[index+direction]
    if(!next)return
    if(index+direction>=limit||index+direction<first){
      pending.current={id:next.id,quiet}
      if(index+direction<first)begin(Math.max(0,index+direction-9))
      else more(limit+10)
    }else cards.current.get(next.id)?.(quiet)
  }
  const halt=React.useRef<(()=>void)|null>(null)
  function stop(){halt.current?.();halt.current=null}
  function register(cancel:()=>void){halt.current=cancel}
  return <>
    {!!selected.length&&<div className="sticky top-0 z-10 mb-2 flex flex-wrap items-center gap-2 rounded bg-bg-secondary p-2">
      {!target&&<input className="min-w-24 flex-1 rounded border border-border bg-bg-primary p-1" aria-label="Character for selected faces"
        placeholder="Choose or type a character" maxLength={80} list={names} value={batchName} onChange={e=>setBatchName(e.target.value)}/>}
      <button className={button+' bg-accent-muted text-text-primary'} disabled={busy||!destination} onClick={()=>{
        stop()
        link(selected,destination)
        setBatchName('')
        check([])
      }}>Assign {appearanceCount(total)}{destination?' to '+destination:''}</button>
      <button className={button} onClick={()=>{check([]);setBatchName('')}}>Clear</button>
      <AppearancePreview items={selected} tc={tc}/>
    </div>}
    {!items.length&&!!dialogue?.length&&<Moments rows={dialogue} voice title="Dialogue" tc={tc} stop={stop} register={register} audition={audition} dialogue/>}
    {first>0&&<button className={button} onClick={()=>begin(Math.max(0,first-10))}>Show earlier matches</button>}
    {items.slice(first,limit).map((c,i)=>{
      const index=first+i
      const proposed=c.name||c.suggestion
      const title=c.rows[0]?.sourceGroup!=null?(c.voice?'Separate clip':'Separate appearance'):(c.voice?'Voice ':'Face ')+(Number(c.id.slice(1))+1)
      const match=target||proposed
      const selectedCard=selected.includes(c)
      return <div key={c.id} className={'mb-2 rounded-lg border p-2 focus-within:border-teal-400/40 '+
        (selectedCard?'border-teal-400/60 bg-teal-400/10':'border-border bg-bg-primary focus-within:bg-teal-400/[0.065]')}>
        <div className="min-w-0 flex-1">
          <Moments initialAt={place?.id===c.id?place.at:undefined}
            remember={at=>remember(c.id,at)}
            skipGroup={!guide&&index+1<items.length?()=>moveGroup(index,1,true):undefined}
            quickConfirm={editSample&&tools?.confirmSuggestions?row=>{
            const suggestion=tools.suggestions?.get(row as Appearance)
            if(!suggestion||suggestion.disputed)return
            return {name:suggestion.name,save:()=>{
              stop()
              check(checked.filter(id=>id!==c.id))
              void tools.confirmSuggestions?.([suggestion])
            }}
          }:undefined} heading={row=>{
            const ranked=tools?.faces?.get(faceKey(c.id,row.start))?.guesses
            const showGuess=ranked?.length&&!c.linked&&!c.automatic
            const disputed=tools?.suggestions?.get(row as Appearance)?.disputed
            const heading=disputed?'Check individually · conflicting names':showGuess?(ambiguous(ranked)?'Possibly '+ranked.map(g=>g.name).join(' or '):'Best guess · '+ranked[0].name):
              ranked&&!c.linked&&!c.automatic?'Unknown':proposed||'Unknown'
            return <div className="flex items-start gap-2">
              {!c.linked&&!c.voice&&items.length>1&&<input type="checkbox" aria-label={'Select '+title}
                title={'Select '+appearanceCount(c.rows.length)} className="mt-1 size-4 shrink-0 cursor-pointer accent-teal-400"
                disabled={busy} checked={selectedCard} onChange={e=>check(e.target.checked?[...checked,c.id]:checked.filter(id=>id!==c.id))}/>}
              <div className="relative min-w-0 break-words pl-2 before:absolute before:inset-y-0.5 before:left-0 before:w-[3px] before:rounded-full group-focus-within/moment:before:bg-teal-300">
              <strong className="block text-base font-bold leading-tight text-text-primary">{heading}</strong>
              <span className="text-text-secondary">{title} · {showGuess?ranked[0].why:c.linked?'Confirmed by you':c.carried?'From project':c.automatic?'Automatically identified':ranked&&c.suggestion?'Check manually':c.suggestion?'Suggested':c.reason}</span>
              </div>
            </div>}}
            detail={!c.linked&&(c.automatic||c.suggestion&&(!tools?.faces||c.voice))?c.reason:undefined}
            activate={go=>{if(go)cards.current.set(c.id,go);else cards.current.delete(c.id)}}
            stepGroup={direction=>moveGroup(index,direction)}
            sampleAction={editSample?row=>{
              const selection={id:c.id,start:row.start,target,...(row.clip?{clip:row.clip}:{})}
              function prepare(){stop();check(checked.filter(id=>id!==c.id))}
              const face=tools?.faces?.get(faceKey(c.id,row.start))
              return <><IdentifyButton guesses={face?.guesses} busy={busy} voice={c.voice} names={tools?.names??[]} current={c.linked?c.name:undefined}
                label={c.linked||c.automatic?'Change character':tools?.suggestions?.has(row as Appearance)?'Identify':match&&(!face||target)?'Assign to '+match+'…':'Identify'}
                open={()=>{prepare();editSample(selection)}} assign={name=>{prepare();tools?.quick(selection,name)}}/>
                {face&&(face.eligible||face.anchor)&&<FaceBatch key={face.key+':'+face.guesses[0]?.name} seed={face} tc={tc} busy={busy}/>}</>
            }:undefined} autoShow={guide||index===resume} busy={busy} exclude={dismiss?row=>{stop();dismiss(c,'',row)}:undefined} photo={c.photo} register={register} rows={c.rows} voice={c.voice} title={title} tc={tc} stop={stop} audition={audition}/>
          <div className="mt-1 flex flex-wrap items-center gap-1">
            {editSample?null:editing===c.id?<>
              <input className="min-w-24 flex-1 rounded border border-border bg-bg-secondary p-1" aria-label="Character name" maxLength={80} list={names} value={draft} onChange={e=>type(e.target.value)}/>
              <button disabled={busy||!draft.trim()} className={button} onClick={()=>{stop();check(checked.filter(id=>id!==c.id));link(c,draft.trim());edit('')}}>Confirm</button>
              <button onClick={()=>edit('')}>Cancel</button>
            </>:<>
              {match&&<button className={button+(c.linked?'':' bg-accent-muted text-text-primary')} disabled={busy} onClick={()=>{
                stop()
                check(checked.filter(id=>id!==c.id))
                link(c,c.linked?'':match)
              }}>{c.linked?'Unlink':target?'Link '+(c.voice?'voice':'face')+' to '+target:'Confirm '+proposed}</button>}
              <button className={button} disabled={busy} onClick={()=>{edit(c.id);type(proposed||target||'')}}>{target||proposed?'Change':'Identify'}</button>
            </>}
              {dismiss&&!c.linked&&<details className="w-full">
                <summary className="cursor-pointer py-1">Ignore entire group ({c.rows.length})</summary>
                <div className="flex flex-wrap gap-1">
                  {(c.voice?['Not a voice','Unnamed speaker']:['Not a face','Unnamed extra']).map(reason=>
                    <button key={reason} className={button} disabled={busy} onClick={()=>{
                      stop()
                      check(checked.filter(id=>id!==c.id))
                      dismiss(c,reason)
                    }}>{reason}</button>)}
                </div>
              </details>}
          </div>
        </div>
      </div>
    })}
    {items.length>limit&&<button className={button} onClick={()=>more(limit+10)}>Show more matches</button>}
  </>
}

type Moment={located?:Appearance['located'];clip?:Appearance['clip'];start:number;end:number;box?:FaceBox}

export function Moments({initialAt,remember,skipGroup,quickConfirm,choosePhoto,heading,detail,activate,stepGroup,sampleAction,autoShow,busy,exclude,controls,rows,voice,title,tc,stop,audition,photo,register,dialogue}:{
  choosePhoto?:(id:string,at:number,jpeg:string)=>void
  quickConfirm?:(row:Moment)=>{name:string;save:()=>void}|undefined
  heading?:React.ReactNode|((row:Moment)=>React.ReactNode);detail?:string
  initialAt?:number;remember?:(at:number)=>void;skipGroup?:()=>void
  activate?:React.Ref<(quiet?:boolean)=>void>;stepGroup?:(direction:number)=>void
  sampleAction?:(row:Moment)=>React.ReactNode
  autoShow?:boolean;busy?:boolean;exclude?:(row:Moment)=>void
  controls?:React.RefObject<((index:number)=>void)|null>
  rows:Moment[];voice:boolean;title:string;tc:(n:number)=>string;stop:()=>void;audition:Audition
  photo?:Candidate['photo'];register?:(cancel:()=>void)=>void;dialogue?:boolean
}){
  const editSample=React.useContext(EditSample)
  const seek=useReviewStore(s=>s.seekTo)
  const player=React.useContext(SamplePlayer)
  const tools=React.useContext(SampleTools)
  // The count, frame and active selection all start at appearance one.
  // Only the first card seeks the shared player. Other cards load independent stills.
  const [shown,markShown]=React.useState('')
  const [cursor,setCursor]=React.useState(()=>Math.max(0,rows.findIndex(r=>r.start===initialAt)))
  const [request,refresh]=React.useState(autoShow&&!voice?1:0)
  const [playing,setPlaying]=React.useState<{step:number;total:number;end:number}|null>(null)
  const controller=React.useRef<AbortController|null>(null)
  React.useEffect(()=>()=>controller.current?.abort(),[])
  const current=Math.max(0,Math.min(cursor,rows.length-1))
  const [strip,setStrip]=React.useState(false)
  const row=rows[current]
  const unit=voice?'clip':'appearance'
  function cancel(){
    if(!controller.current?.signal.aborted){
      controller.current?.abort()
      setPlaying(null)
    }
  }
  function listen(index?:number){
    stop()
    cancel()
    const {signal}=controller.current=new AbortController()
    register?.(cancel)
    const queue=index===undefined?samples(rows):[rows[index]]
    function next(step:number,ok:boolean){
      if(signal.aborted)return
      const clip=queue[step]
      if(!ok||!clip){setPlaying(null);return}
      const end=index===undefined?Math.min(clip.end,clip.start+5):clip.end
      remember?.(clip.start)
      setCursor(rows.indexOf(clip))
      setPlaying({step:step+1,total:queue.length,end})
      audition(clip.start,end,{signal,last:step===queue.length-1,done:complete=>next(step+1,complete)})
    }
    next(0,true)
  }
  function displayAt(r:Moment){
    if(r.box)return r.start
    if(r.located)return r.located.at
    return photo&&r.start<=photo.at&&photo.at<=r.end?photo.at:r.start
  }
  function show(index:number){
    remember?.(rows[index].start)
    if(voice)return listen(index)
    stop()
    setCursor(index)
    refresh(n=>n+1)
    if(!player)seek(displayAt(rows[index]),true)
  }
  const root=React.useRef<HTMLDivElement>(null)
  function focusCard(){
    root.current?.focus({preventScroll:true})
    root.current?.scrollIntoView?.({block:'nearest',inline:'nearest'})
  }
  function moveSample(direction:number){
    const next=current+direction
    if(next>=0&&next<rows.length)show(next)
    root.current?.focus({preventScroll:true})
  }
  React.useImperativeHandle(activate,()=>(quiet=false)=>{focusCard();if(!quiet||!voice)show(current)})
  React.useImperativeHandle(controls??null,()=>index=>{focusCard();show(index)})
  React.useEffect(()=>{
    if(autoShow&&!document.activeElement?.closest(field))root.current?.focus({preventScroll:true})
  },[autoShow])
  React.useLayoutEffect(()=>{if(initialAt!=null)root.current?.scrollIntoView?.({block:'nearest'})},[initialAt])
  if(!row)return null
  const faceId='groupId' in row?row.groupId:'id' in row?row.id:null
  const entry=!voice&&typeof faceId==='string'?tools?.faces?.get(faceKey(faceId,row.start)):undefined
  const at=displayAt(row)
  const reference=photo?.at===at
  const suggestion=quickConfirm?.(row)
  const box=row.box??row.located?.box
  const frameKey=JSON.stringify([tools?.asset,tools?.version,faceId,at,box,request])
  const ready=()=>markShown(frameKey)
  const marked=!voice&&!box?rows.findIndex(r=>r.box||r.located):-1
  const portraitIndex=photo?rows.findIndex(r=>displayAt(r)===photo.at):-1
  return <div ref={root} onFocusCapture={()=>remember?.(row.start)} tabIndex={0} role="group" aria-label={title+' '+unit+'s'}
    className={'group/moment -m-1 space-y-2 rounded-lg p-1 outline-none '+(heading?'':'focus-within:bg-teal-400/[0.065] focus-visible:bg-teal-400/10')}
    onMouseDownCapture={e=>{if(e.currentTarget.contains(e.target as Node)&&!(e.target as Element).closest(field))root.current?.focus({preventScroll:true})}}
    onKeyDown={e=>{
      if(!e.currentTarget.contains(e.target as Node)||e.defaultPrevented||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||(e.target as Element).closest(field))return
      const horizontal=e.key==='ArrowLeft'||e.key==='ArrowRight'
      if(!horizontal&&!(stepGroup&&(e.key==='ArrowUp'||e.key==='ArrowDown')))return
      e.preventDefault()
      e.stopPropagation()
      if(busy)return
      if(horizontal)moveSample(e.key==='ArrowLeft'?-1:1)
      else stepGroup?.(e.key==='ArrowUp'?-1:1)
    }}>
    <div className="flex flex-wrap items-start justify-between gap-1.5">
      {heading&&<div className="min-w-24 flex-1">{typeof heading==='function'?heading(row):heading}
      {suggestion&&<button type="button" className={button+' mt-1 max-w-full whitespace-normal break-words bg-accent-muted font-semibold text-text-primary'}
        title={voice?'Confirm just this voice clip':'Confirm just this face appearance'}
        disabled={busy||(!voice&&shown!==frameKey)} onClick={suggestion.save}>Confirm {suggestion.name}</button>}
      </div>}
      <div className="ml-auto inline-flex shrink-0 items-center rounded-lg border border-border bg-bg-secondary">
        {rows.length>1&&<button type="button" className={arrow} aria-label={'Previous '+unit} title={'Previous '+unit+' (←)'} disabled={!current||busy} onClick={()=>moveSample(-1)}><ChevronLeft size={19}/></button>}
        <span aria-live="polite" className="px-1.5 py-1 text-sm font-semibold tabular-nums text-text-primary">{current+1} of {rows.length}</span>
        {rows.length>1&&<button type="button" className={arrow} aria-label={'Next '+unit} title={'Next '+unit+' (→)'} disabled={current===rows.length-1||busy} onClick={()=>moveSample(1)}><ChevronRight size={19}/></button>}
      </div>
    </div>
    {detail&&<p className="break-words text-text-secondary">{detail}</p>}
    {!voice&&<div className="flex flex-wrap gap-2">
      {photo&&portraitIndex>=0&&<button className="max-w-32 text-left" disabled={reference} onClick={()=>show(portraitIndex)}>
        {reference&&<Portrait photo={photo}/>}
        {reference?'Face in this appearance':'Group reference'} · {tc(photo.at)}
        {!reference&&<span className="block text-accent">Show reference</span>}
      </button>}
      {!request&&<FramePreview at={at} box={box} onReady={quickConfirm?ready:undefined}/>}
      {!!request&&<SelectedFrame onReady={quickConfirm?ready:undefined} key={title+':'+request+':'+at} at={at} box={box}
        choose={choosePhoto&&typeof faceId==='string'?jpeg=>choosePhoto(faceId,at,jpeg):undefined}/>}
    </div>}
    {!voice&&rows.length>1&&tools&&<div>
      <button type="button" aria-expanded={strip} className="text-accent" onClick={()=>setStrip(!strip)}>
        {strip?'Hide filmstrip':'Compare appearances'} · {rows.length}
      </button>
      {strip&&<div className="mt-1 grid grid-cols-3 gap-1">
        {rows.slice(Math.floor(current/6)*6,Math.floor(current/6)*6+6).map((item,n)=>{
          const i=Math.floor(current/6)*6+n
          return <div key={i} className={'min-w-0 rounded border p-1 text-xs '+(current===i?'border-teal-400':'border-border')}>
            <button type="button" className="w-full py-1 text-accent" onClick={()=>show(i)} aria-pressed={current===i}>{i+1} · {tc(displayAt(item))}</button>
            <FramePreview at={displayAt(item)} box={item.box??item.located?.box}/>
          </div>
        })}
      </div>}
    </div>}
    {!voice&&!box&&<div className="rounded-md bg-amber-400/10 px-2 py-1.5 text-amber-200">
      {reference?'Use the saved face crop for this appearance.':'No face marked here. If you’re unsure, leave it unassigned and move on.'}
      {marked>=0&&<button type="button" disabled={busy} className="ml-2 underline" onClick={()=>show(marked)}>
        Go to marked appearance {marked+1}
      </button>}
    </div>}
    {entry&&tools?.finder&&<div className="flex flex-wrap items-center gap-2 empty:hidden">
      <FaceLocator key={entry.key+':'+at} entry={entry} at={at} finder={tools.finder} tc={tc} busy={busy}/>
    </div>}
    {voice&&<div aria-live="polite" className={'rounded p-1 '+(playing?'bg-accent-muted':'')}>
      {playing&&<div className="tabular-nums">{playing.total>1?'Playing sample '+playing.step+' of '+playing.total:'Playing'}</div>}
      <div className="font-mono">{tc(row.start)} – {tc(playing?.end??row.end)}</div>
      <ClipText start={row.start} end={playing?.end??row.end}/>
    </div>}
    <div className="flex flex-wrap items-center gap-1">
    {playing?<button className={button} onClick={cancel}>Stop</button>:<button className={button} onClick={()=>show(current)}>{voice?'Play clip':'Show in cut'}</button>}
    {rows.length>1?<select className="min-w-0 max-w-full rounded bg-bg-secondary py-1 font-mono" aria-label={'Jump to '+unit}
      value={current} onChange={e=>{show(Number(e.target.value));root.current?.focus({preventScroll:true})}}>
      {rows.map((r,i)=><option key={i} value={i}>{i+1} · {tc(displayAt(r))}</option>)}
    </select>:!voice&&<span>{tc(at)}</span>}
    {(sampleAction?sampleAction(row):!voice&&editSample&&typeof faceId==='string'&&<button className={button} disabled={busy}
      onClick={()=>{stop();editSample({id:faceId,start:row.start})}}>Edit this appearance</button>)}
    {heading&&(skipGroup||current+1<rows.length)&&<button className={button} disabled={busy} onClick={()=>{
      stop()
      if(current+1===rows.length)return skipGroup?.()
      focusCard()
      if(!voice)show(current+1)
      else {setCursor(current+1);remember?.(rows[current+1].start)}
    }}>Skip for now</button>}
    {exclude&&<button className={button} disabled={busy} onClick={()=>{cancel();exclude(row)}}>{voice?'Ignore this clip':'Exclude this appearance'}</button>}
    {!playing&&voice&&(dialogue||rows.length>1)&&<button className={button} onClick={()=>listen()}>{dialogue?'▶ Play sample dialogue':'▶ Play '+samples(rows).length+' samples'}</button>}
    </div>
  </div>
}
