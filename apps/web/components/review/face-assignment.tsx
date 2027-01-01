'use client'

import * as React from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { AppearancePreview, appearanceCount } from './appearance-preview'
import { ChevronDown, Expand } from 'lucide-react'
import * as Dialog from '@radix-ui/react-dialog'
import {ambiguous,faceKey,type Guess,type ReviewFace} from '@/lib/face-review'
import type { Candidate } from '@/lib/cast-evidence'

export type SampleSelection={only?:boolean;clip?:import('@/lib/character-lab').Appearance['clip'];id:string;start:number;target?:string}
export const SpeakerTools=React.createContext<React.ReactNode>(null)
export const EditSample=React.createContext<((selection:SampleSelection)=>void)|null>(null)
const keyOf=(name:string)=>name.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ')

export const SampleTools=React.createContext<{
  suggestions?:import('@/lib/cast-suggestions').Suggestions
  confirmSuggestions?:(chosen:import('@/lib/cast-suggestions').Suggestion[])=>Promise<boolean>
  finder?:import('@/lib/find-face').Finder
  faces?:Map<string,ReviewFace>
  confirmFaces?:(rows:ReviewFace[],name:string)=>Promise<boolean>
  portraits?:Map<string,string>
  asset:string;version:string;names:string[];quick:(selection:SampleSelection,name:string)=>void
}|null>(null)

function GuessLabel({guess}:{guess:Guess}){
  const jpeg=React.useContext(SampleTools)?.portraits?.get(guess.name)
  return <span className="flex items-center gap-2">
    {/* eslint-disable-next-line @next/next/no-img-element -- locally saved cast photo */}
    {jpeg&&<img src={'data:image/jpeg;base64,'+jpeg} alt="" className="size-10 rounded object-cover"/>}
    <span><strong>{guess.name}</strong><span className="block text-xs text-text-secondary">{guess.why}</span></span>
  </span>
}

export function IdentifyButton({guesses=[],label,busy,names,current,voice,open,assign}:{
  guesses?:Guess[];label:string;busy:boolean;names:string[];current?:string;voice:boolean;open:()=>void;assign:(name:string)=>void
}){
  const unit=voice?'clip':'appearance'
  const options=names.filter(n=>!current||keyOf(n)!==keyOf(current))
  return <div className="inline-flex items-stretch rounded border border-border bg-accent-muted text-text-primary">
    <button type="button" className="rounded-l px-2 py-1 hover:bg-bg-hover disabled:opacity-50" disabled={busy}
      onClick={open} title="Open character details">{label}</button>
    {!!options.length&&<Menu.Root>
      <Menu.Trigger type="button" disabled={busy} aria-label={'Quick assign this '+unit} title={'Quick assign this '+unit}
        className="rounded-r border-l border-white/15 px-1.5 hover:bg-bg-hover data-[state=open]:bg-bg-hover">
        <ChevronDown size={15}/>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content align="end" sideOffset={5} collisionPadding={10}
          className="z-[125] max-h-[min(22rem,var(--radix-dropdown-menu-content-available-height))] w-56 max-w-[90vw] overflow-y-auto rounded-xl border border-border bg-bg-elevated p-1.5 text-sm text-text-primary shadow-xl">
          <Menu.Label className="px-2 py-1 text-xs text-text-secondary">Only this {unit}</Menu.Label>
          {guesses.map(g=><Menu.Item key={g.name} disabled={busy} textValue={g.name} onSelect={()=>assign(g.name)}
            className="cursor-pointer rounded-md px-2 py-2 outline-none data-[highlighted]:bg-bg-hover"><GuessLabel guess={g}/></Menu.Item>)}
          {!!guesses.length&&<Menu.Separator className="my-1 h-px bg-border"/>}
          {options.filter(n=>!guesses.some(g=>g.name===n)).map(n=><Menu.Item key={n} disabled={busy} textValue={n} onSelect={()=>assign(n)}
            className="cursor-pointer break-words rounded-md px-2 py-1.5 outline-none data-[highlighted]:bg-bg-hover">{n}</Menu.Item>)}
          <Menu.Separator className="my-1 h-px bg-border"/>
          <Menu.Item disabled={busy} onSelect={open} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 outline-none data-[highlighted]:bg-bg-hover">
            <Expand size={14}/>More options…
          </Menu.Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>}
  </div>
}

// Keep the spelling in Speakers. Saved non-speaking characters can still be
// picked after the speakers. Exclusions apply to every source of names.
export function assignmentNames(speakers:string[]|undefined,lines:{speaker?:string|null}[],saved:string[],excluded:string[]=[]){
  const counts=new Map<string,number>()
  const blocked=new Set(excluded.map(keyOf))
  const names=new Map<string,string>()
  for(const line of lines){
    if(!line.speaker)continue
    const key=keyOf(line.speaker)
    counts.set(key,(counts.get(key)??0)+1)
  }
  const active=speakers??lines.map(line=>line.speaker||'')
  for(const n of [...active,...saved]){
    const key=keyOf(n)
    if(key&&!blocked.has(key)&&!names.has(key))names.set(key,n.trim())
  }
  return [...names].sort(([a],[b])=>(counts.get(b)??0)-(counts.get(a)??0)||a.localeCompare(b)).map(([,name])=>name)
}

const button='rounded border border-border px-3 py-2 hover:bg-bg-hover disabled:opacity-50'

export function SampleAssignment({item,start,target,only,tc,names,close,save,busy}:{
  item:Candidate;start:number;target?:string;only?:boolean;tc:(n:number)=>string;names:string[]
  close:()=>void;save:(name:string,all:boolean)=>void;busy:boolean
}){
  const tools=React.useContext(SpeakerTools)
  const [all,setAll]=React.useState(false)
  const [draft,setDraft]=React.useState('')
  const [picked,pick]=React.useState('')
  const selected=names.includes(picked)?picked:''
  const options=names
  const unit=item.voice?'clip':'appearance'
  const count=item.rows.length
  const group=!only&&(all||count===1)
  const context=React.useContext(SampleTools)
  const ranked=all?undefined:context?.faces?.get(faceKey(item.id,start))?.guesses
  const guess=ranked||item.linked?'':options.find(n=>keyOf(n)===keyOf(item.suggestion))||''
  const suggested=item.linked||item.automatic?'':target?options.find(n=>keyOf(n)===keyOf(target))||'':''
  const name=draft.trim()||selected||suggested
  const heading=item.linked?item.name:item.automatic?'Automatic · '+item.name:
    ranked?.length?(ambiguous(ranked)?'Possibly '+ranked.map(g=>g.name).join(' or '):'Best guess · '+ranked[0].name):
      suggested||'Unknown'
  return <Dialog.Root open onOpenChange={open=>{if(!open)close()}}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[110] bg-black/40"/>
      <Dialog.Content className="fixed left-1/2 top-1/2 z-[111] w-[min(25rem,94vw)] -translate-x-1/2 -translate-y-1/2 max-h-[90vh] space-y-3 overflow-auto rounded-xl border border-border bg-bg-secondary p-4 text-sm text-text-primary shadow-xl">
        <Dialog.Title className="font-semibold">{item.linked?'Change character':item.voice?'Identify voice':'Identify face'} · {tc(start)}</Dialog.Title>
        <Dialog.Description className="text-xs text-text-secondary">
          <strong className="mb-1 block text-base font-bold text-text-primary">{heading}</strong>
          {!group?'Other '+unit+'s keep their names.':item.ref&&!item.carried?'This also updates the project match.':'This affects only this cut.'}
        </Dialog.Description>
        {!only&&count>1&&<div className="flex gap-1 rounded-lg bg-bg-primary p-1 text-xs">
          {[false,true].map(value=><button key={String(value)} aria-pressed={all===value}
            className="flex-1 rounded py-2 aria-pressed:bg-accent-muted" onClick={()=>setAll(value)}>
            {value?'All '+count+' '+unit+'s':'This '+unit}
          </button>)}
        </div>}
        {all&&!item.voice&&<AppearancePreview items={[item]} tc={tc}/>}
        {tools}
        <form className="space-y-3" onSubmit={e=>{e.preventDefault();if(name&&!busy)save(name,group)}}>
          {ranked?.map(g=><button key={g.name} type="button" className={button+' block w-full text-left aria-pressed:bg-accent-muted'}
            aria-pressed={name===g.name} onClick={()=>{pick(g.name);setDraft('')}}><GuessLabel guess={g}/></button>)}
          {guess&&<button type="button" className={button+' block w-full text-left aria-pressed:bg-accent-muted'}
            aria-pressed={name===guess} onClick={()=>{pick(guess);setDraft('')}}>
            <span className="block font-semibold">Suggested · {guess}</span>
            <span className="block text-xs text-text-secondary">{item.reason}</span>
          </button>}
          <input className="w-full rounded border border-border bg-bg-primary p-2" maxLength={80}
            aria-label="Character name" placeholder={suggested||'Choose or type a character'} value={draft||selected} onChange={e=>{pick('');setDraft(e.target.value)}}/>
          <div className="flex max-h-[22vh] flex-wrap gap-1 overflow-y-auto">
            {options.filter(n=>!ranked?.some(g=>g.name===n)&&n!==guess&&(!item.linked||keyOf(n)!==keyOf(item.name))).filter(n=>n.toLowerCase().includes(draft.trim().toLowerCase())).map(n=>
              <button key={n} type="button" className={button+' text-xs aria-pressed:bg-accent-muted'} aria-pressed={name===n} onClick={()=>{pick(n);setDraft('')}}>{n}</button>)}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button className={button+' bg-accent-muted'} disabled={busy||!name||item.linked&&name===item.name}>
              {all?'Assign '+(item.voice?count+' clips':appearanceCount(count)):'Assign this '+unit}{name?' to '+name:''}
            </button>
            {(item.linked||item.automatic)&&<button type="button" className={button} disabled={busy} onClick={()=>save('',group)}>
              {all?'Unlink all '+count:'Unlink this '+unit}
            </button>}
            <button type="button" className="ml-auto" onClick={close}>Cancel</button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
