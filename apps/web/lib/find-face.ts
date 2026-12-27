import {api} from './api'
import type {Appearance,FaceBox,Report} from './character-lab'
import type {CastLink,Positions} from './character-archive'
import {cancelScan} from './character-scan'
import {fetchPass,positionRequest,startSealedPass,validBox} from './face-positions'
import type {StudioConnection} from './studio-pairing'
import {lookFor,lookSupport,type Look,type Wardrobe} from './wardrobe'
import type {ReviewFace} from './face-review'

export type Finder={
  report:Report;state:Positions|null;connection?:StudioConnection
  links:CastLink[];wardrobe:Wardrobe;blocked:boolean
  save:(next:Positions|null)=>Promise<void>
}
type Frame={at:number;jpeg:string}
type Request={schema:number;asset:string;version:string;project:string;analysis:string;frames:Frame[];references:string[]}
export type Detection={box:FaceBox;reference?:string;score?:number;stable?:boolean;look?:Omit<Look,'index'>}
export type Choice={box:FaceBox;name?:string;reason:string;likely:boolean}

export function detectionIndex(report:Report,row:Appearance,at:number){
  if(row.speaking||at<row.start||at>row.end)return -1
  const group=row.sourceGroup??Number(row.id.slice(1))
  const index=report.faces.findIndex(f=>f.group===group&&f.at===at)
  if(index<0||report.faces.some((f,i)=>i!==index&&f.group===group&&f.at===at))return -1
  return index
}

// Use the original scan index even after a group split. A fresh revision
// protects other windows from saving an older patch over a newer choice.
export async function markPosition(report:Report,row:Appearance,at:number,state:Positions|null,box:FaceBox|null):Promise<Positions|null>{
  const index=detectionIndex(report,row,at)
  if(index<0||report.faces[index].box||state&&(!state.patch||state.recovery))throw Error('Wait for face positions to finish and reopen this appearance.')
  const analysis=(await positionRequest(report)).analysis
  if(state?.patch&&analysis!==state.patch.analysis)throw Error('The saved analysis changed. Reopen this cut.')
  const prior=state?.patch?.boxes??[]
  const existing=prior.find(r=>r.index===index)
  if(box?(!validBox(box)||existing):!existing?.manual&&!existing?.automatic)throw Error('This face position has changed. Reopen this cut.')
  const boxes=box?[...prior,{index,box,manual:true}]:prior.filter(r=>r.index!==index)
  if(!boxes.length&&!state?.patch?.searched)return null
  return {ticket:{id:crypto.randomUUID(),started:Date.now(),channel:'manual'},patch:{...state?.patch,analysis,boxes}}
}

export async function still(report:Report,at:number):Promise<Frame>{
  const {asset,version}=report.job
  const {url}=await api.post<{url:string}>('/workspace-characters',{asset,version,target:at},{headers:{'x-character-frame':'1'}})
  const prefix='data:image/jpeg;base64,'
  if(!url?.startsWith(prefix))throw Error('Could not load this frame.')
  return {at,jpeg:url.slice(prefix.length)}
}

function histogram(value:number[]|undefined,size:number){
  return Array.isArray(value)&&value.length===size&&value.every(n=>Number.isFinite(n)&&n>=0&&n<=1)&&
    Math.abs(value.reduce((a,b)=>a+b,0)-1)<=.01
}
export function checkedCandidates(find:Request,value:unknown){
  const result=value as Request&{candidates:Detection[]}
  if(!result||result.schema!==1||result.asset!==find.asset||result.version!==find.version||
    result.project!==find.project||result.analysis!==find.analysis||!Array.isArray(result.candidates)||
    result.candidates.length>24||result.candidates.some(d=>!d||!validBox(d.box)||
      d.stable!==undefined&&typeof d.stable!=='boolean'||
      (d.reference===undefined?d.score!==undefined:!find.references.includes(d.reference)||
        typeof d.score!=='number'||!Number.isFinite(d.score)||d.score<0||d.score>1)||
      d.look!==undefined&&(!histogram(d.look?.outfit,56)||d.look.hair!==undefined&&!histogram(d.look.hair,16)||
        d.look.body!==undefined&&!histogram(d.look.body,16))))
    throw Error('Could not verify these results. Mark the face manually.')
  return result.candidates
}

export async function findFaces(report:Report,connection:StudioConnection,selected:Frame,fps:number,
  references:string[],signal:AbortSignal){
  const {asset,version,project}=report.job
  const times=[selected.at-2/fps,selected.at+2/fps].filter(t=>t>=0&&t<report.seconds)
  const frames=[selected]
  for(const t of times){
    signal.throwIfAborted()
    const neighbor=await still(report,t).catch(()=>null)
    if(neighbor&&neighbor.jpeg.length<=655360)frames.push(neighbor)
  }
  if(selected.jpeg.length>655360)throw Error('Frame too large. Mark the face manually.')
  const analysis=Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('')
  const find={schema:1,asset,version,project,analysis,frames,references:references.slice(0,128)}
  const payload=new TextEncoder().encode(JSON.stringify({find}))
  const ticket=await startSealedPass(connection,signal,'find',payload)
  try{
    const result=await fetchPass(connection,ticket,signal,()=>{},'Finding faces')
    return checkedCandidates(find,result)
  }finally{void cancelScan(ticket).catch(()=>{})}
}

export function choicesFor(detections:Detection[],links:CastLink[],faces:Map<string,ReviewFace>,entry:ReviewFace,
  wardrobe:Wardrobe,names:string[]){
  const expected=entry.anchor||(!entry.guesses[1]?entry.guesses[0]?.name:undefined)
  const choices:Choice[]=detections.map(d=>{
    const ref=d.reference&&links.find(l=>l.kind==='face'&&!l.paused&&l.id===d.reference)
    const name=ref&&names.includes(ref.name)&&(d.score??0)>=.94?ref.name:undefined
    const outfits=new Set<string>()
    if(d.look){
      const target={...d.look,index:-1}
      for(const r of faces.values()){
        if(!r.anchor||!names.includes(r.anchor)||!(r.scene&&r.scene===entry.scene||r.clip&&r.clip===entry.clip))continue
        const example=lookFor(wardrobe.current,r)
        const match=example&&lookSupport(target,example)
        if(match&&match.outfit>=.9&&match.cues.length)outfits.add(r.anchor)
      }
      if(name&&wardrobe.prior.some(e=>e.name===name&&lookSupport(target,e.look)))outfits.add(name)
    }
    const outfit=outfits.size===1?[...outfits][0]:undefined
    const reason=[name?'Similar to '+name:'',outfit?'Similar wardrobe to '+outfit:'',d.stable?'Stable across frames':''].filter(Boolean).join(' · ')
    return {box:d.box,name,reason,likely:!!d.stable&&!!name&&name===expected&&(!outfit||outfit===name)}
  })
  if(choices.filter(c=>c.likely).length!==1)for(const c of choices)c.likely=false
  return choices
}

// A tap places a square in image pixels. A drag defines both corners.
export function manualBox(a:number[],b:number[],aspect:number):FaceBox{
  const w=Math.abs(a[0]-b[0]),h=Math.abs(a[1]-b[1])
  if(w>=.015&&h>=.015)return [Math.min(a[0],b[0]),Math.min(a[1],b[1]),w,h]
  const width=Math.min(.18,.18/aspect),height=width*aspect
  return [Math.min(1-width,Math.max(0,b[0]-width/2)),Math.min(1-height,Math.max(0,b[1]-height/2)),width,height]
}
