import { workspaceService } from '@/lib/workspace-mode'
import {api} from './api'
import {getAccessToken} from './auth'
import {indexReport,type Report,type FaceBox,type Labels} from './character-lab'
import {readPositions,recognitionHistory,restoreReport,type Cut} from './character-archive'
import {sampleKeyAt,splitSamples,type Decision} from './recognition'
import {positionRequest} from './face-positions'
import {recordClock} from './record-clock'
import {parseTimecode} from './utils'
import type {StudioConnection} from './studio-pairing'

type Source={kind:'picture'|'sound';source:string;first:number;last:number;offset:number}
type Mapping={name:string;number:number;fps:number;start_frame:number;sync:number;rows:Source[]}
type Span={kind:Source['kind'];source:string;startUs:number;endUs:number;sourceStartUs:number;sync:'verified'}
type Descriptor={asset:string;version:string;analysis:string;faces:[number,FaceBox|null][];voices:[number,number][];spans:Span[]}
export type Pair={kind:'face'|'voice';priorIndex:number;currentIndex:number}
export type Saved={report:Report;labels:Labels;history:Decision[]}
export type Transfer={id:string;key:string;start:number;end:number;from:number;name:string|null;box?:FaceBox}
const hex=(a:ArrayBuffer)=>Array.from(new Uint8Array(a),b=>b.toString(16).padStart(2,'0')).join('')
const encode=(s:string)=>new TextEncoder().encode(s)
const hash=async(value:unknown)=>hex(await crypto.subtle.digest('SHA-256',encode(JSON.stringify(value))))

export function mapping(cut:Cut){
  const {project,asset,version}=cut
  return api.post<Mapping>('/workspace-characters',{project,asset,version},{headers:{'x-character-sources':'1'}})
}
export async function loadSaved(id:string){
  const [,project,asset,version]=JSON.parse(id)
  const entry=await restoreReport(id,{project,asset,version})
  if(!entry)throw Error('Open the original saved analysis on this device first.')
  const history=await recognitionHistory(id,entry)
  const patch=(await readPositions(id,entry))?.patch
  const report=entry.report
  if(patch&&patch.analysis===(await positionRequest(report)).analysis){
    for(const {index,box} of patch.boxes)if(report.faces[index])report.faces[index].box??=box
  }
  return {report,history,labels:entry.labels,savedAt:entry.savedAt}
}

export async function descriptor(report:Report,map:Mapping):Promise<Descriptor>{
  const {asset,version,project}=report.job
  const faces:Descriptor['faces']=report.faces.map(f=>[f.at,f.box??null])
  const voices:Descriptor['voices']=report.voices.map(v=>[v.start,v.end])
  const analysis=await hash([project,asset,version,faces,voices])
  const spans:Span[]=[]
  if(map.rows.length){
    const tc=await api.get<{fps:number;start_tc:string|null}>('/assets/'+asset+'/versions/'+version+'/timecode')
    const parsed=tc.start_tc&&tc.fps?parseTimecode(tc.start_tc,tc.fps):null
    const clock=recordClock(map,{fps:tc.fps,startFrames:parsed?.frames??0,hasStart:!!parsed})
    if(tc.fps&&!clock.assumed&&clock.mapping==='same'){
      const us=(frame:number)=>Math.round((frame-map.start_frame+clock.originFrames+map.sync)*1e6/clock.rate)
      for(const kind of ['picture','sound'] as const){
        const rows=map.rows.filter(r=>r.kind===kind).sort((a,b)=>a.first-b.first)
        let until=-Infinity
        for(const [i,r] of rows.entries()){
          const overlap=r.first<until||rows[i+1]?.first<r.last
          until=Math.max(until,r.last)
          if(overlap||us(r.first)<0||r.offset<0||r.first>=r.last)continue
          spans.push({kind,source:r.source,startUs:us(r.first),endUs:us(r.last),
            sourceStartUs:Math.round(r.offset*map.fps*1e6/clock.rate),sync:'verified'})
        }
      }
    }
  }
  return {asset,version,analysis,faces,voices,spans}
}

// Match exact source coordinates independently of timeline position. Duplicate
// uses or more than one detection at those coordinates are ambiguous.
export function exactPairs(a:Descriptor,b:Descriptor):Pair[]{
  function coordinates(d:Descriptor){
    const out=new Map<string,number>()
    for(const kind of ['picture','sound'] as const){
      const spans=d.spans.filter(s=>s.kind===kind).sort((x,y)=>x.startUs-y.startUs)
      const repeated=new Set<Span>()
      const sorted=[...spans].sort((x,y)=>x.source.localeCompare(y.source)||x.sourceStartUs-y.sourceStartUs)
      let previous:Span|undefined
      for(const s of sorted){
        if(previous&&previous.source===s.source&&previous.sourceStartUs+previous.endUs-previous.startUs>s.sourceStartUs){
          repeated.add(s);repeated.add(previous)
          if(previous.sourceStartUs+previous.endUs-previous.startUs>=s.sourceStartUs+s.endUs-s.startUs)continue
        }
        previous=s
      }
      function add(i:number,start:number,end:number){
        const t=Math.round(start*1e6)
        let lo=0,hi=spans.length
        while(lo<hi){const mid=(lo+hi)>>>1;if(spans[mid].startUs<=t)lo=mid+1;else hi=mid}
        const s=spans[lo-1]
        if(!s||repeated.has(s)||t>=s.endUs||Math.round(end*1e6)>s.endUs)return
        const key=[kind,s.source,s.sourceStartUs+t-s.startUs,Math.round((end-start)*1e6)].join(':')
        out.set(key,out.has(key)?-1:i)
      }
      if(kind==='picture')d.faces.forEach(([at],i)=>add(i,at,at))
      else {
        const order=d.voices.map((_,i)=>i).sort((x,y)=>d.voices[x][0]-d.voices[y][0])
        let last=0
        for(const [j,i] of order.entries()){
          const [start,end]=d.voices[i]
          if(start>=last&&(j===order.length-1||d.voices[order[j+1]][0]>=end))add(i,start,end)
          last=Math.max(last,end)
        }
      }
    }
    return out
  }
  const before=coordinates(a),matches:Pair[]=[]
  for(const [key,currentIndex] of coordinates(b)){
    const priorIndex=before.get(key)
    if(priorIndex===undefined||priorIndex<0||currentIndex<0)continue
    const kind=key.startsWith('sound:')?'voice':'face'
    if(kind==='face'){
      const x=a.faces[priorIndex][1],y=b.faces[currentIndex][1]
      if(x&&y&&x.some((v,i)=>v!==y[i]))continue
    }
    matches.push({kind,priorIndex,currentIndex})
  }
  return matches
}

// A verified edit list takes priority for each track. Never fill ambiguous
// AAF results with media guesses or infer speech from a picture match.
export function comparisonPlan(a:Descriptor,b:Descriptor){
  const available=(kind:Source['kind'])=>[a,b].every(d=>d.spans.some(s=>s.kind===kind))
  const needed:Pair['kind'][]=[]
  if(a.faces.length&&b.faces.length)needed.push('face')
  if(a.voices.length&&b.voices.length)needed.push('voice')
  const aaf=needed.filter(k=>available(k==='face'?'picture':'sound'))
  return {aaf,media:needed.filter(k=>!aaf.includes(k))}
}

export class ComparisonError extends Error{}
async function withMedia(d:Descriptor,signal:AbortSignal){
  const response=await fetch(workspaceService('/character-scan'),{method:'POST',signal,cache:'no-store',headers:{
    Authorization:'Bearer '+getAccessToken(),'x-action':'media','x-asset':d.asset,'x-version':d.version
  }})
  const url=response.ok?(await response.json()).url:null
  if(typeof url!=='string'||!url.startsWith('https://'))throw new ComparisonError('Could not download both cuts. Check your access to the original uploads.')
  return {...d,spans:[],url}
}

export async function studioPairs(project:string,prior:Descriptor,current:Descriptor,connection:StudioConnection,
  signal:AbortSignal,media=false,update:(message:string)=>void=()=>{}){
  const [a,b]=media?await Promise.all([withMedia(prior,signal),withMedia(current,signal)]):[prior,current]
  const {channel,key}=connection
  const id=hex(crypto.getRandomValues(new Uint8Array(32)).buffer)
  const iv=crypto.getRandomValues(new Uint8Array(12))
  const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encode('request:'+id)},key,
    encode(JSON.stringify({carryover:{schema:1,project,prior:a,current:b}})))
  const post=(action:string,body?:Blob)=>fetch(workspaceService('/character-scan'),{
    method:'POST',body,signal:action==='clear'?AbortSignal.timeout(4000):signal,cache:'no-store',
    headers:{'x-channel':channel,'x-action':action,'x-scan':id,...(body?{Authorization:'Bearer '+getAccessToken()}:{})}
  })
  signal.throwIfAborted()
  const res=await post(media?'media-carryover-start':'carryover-start',new Blob([iv,data]))
  if(!res.ok)throw new ComparisonError(res.status===409?'Mac Studio is busy. Try again when idle.':'Could not start comparison. Check your connection to Review.')
  try{
    const started=Date.now()
    const until=started+(media?4*3600000:60000)
    while(Date.now()<until){
      await new Promise(r=>setTimeout(r,media?1800:700))
      signal.throwIfAborted()
      const reply=await post('poll')
      if(reply.status===200){
        const bytes=new Uint8Array(await reply.arrayBuffer())
        const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData:encode('result:'+id)},key,bytes.slice(12))
        const result=JSON.parse(new TextDecoder().decode(plain))
        if(result.schema!==1||result.priorAnalysis!==prior.analysis||result.currentAnalysis!==current.analysis||!Array.isArray(result.matches))
          throw new ComparisonError('Comparison did not match these saved analyses. Compare again.')
        return result.matches as Pair[]
      }
      if(reply.status!==202)break
      const status=await reply.text()
      if(status==='failed')throw new ComparisonError('Mac Studio could not compare these cuts. Check the uploads and available Studio disk space.')
      if(status==='waiting'&&Date.now()-started>(media?45000:12000))
        throw new ComparisonError('Check that the updated Character Lab helper is connected and idle.')
      if(media){
        const stage=reply.headers.get('x-stage'),percent=reply.headers.get('x-percent')
        const label=status==='waiting'?'Waiting for Mac Studio':status==='downloading'?'Downloading cuts to Mac Studio':
          stage==='picture'?'Comparing picture':stage==='voice'?'Comparing sound':stage==='finishing'?'Preparing matches':'Comparing media'
        update(label+(percent?' · '+percent+'%':'…'))
      }
    }
    throw new ComparisonError('Comparison interrupted. Try again with the Mac Studio connected.')
  }finally{await post('clear').catch(()=>{})}
}

// Rebuild the original occurrence boundaries before applying any exclusions.
// A match to part of a merged appearance cannot rename or hide its neighbours.
function occurrences(cut:Saved){
  const {report,labels,history}=cut
  const split=splitSamples(report,labels)
  const rows=indexReport({...split,job:{...split.job,spans:[]}}).appearances
  const byGroup=new Map<string,typeof rows>()
  const indices=new Map(rows.map(r=>[r,[] as number[]]))
  const voices=new Map(split.voices.map((v,i)=>[v,i]))
  for(const row of rows){
    if(row.clip)indices.get(row)!.push(voices.get(row.clip)!)
    else{
      const list=byGroup.get(row.id)??[]
      list.push(row);byGroup.set(row.id,list)
    }
  }
  split.faces.forEach((f,i)=>{
    const list=byGroup.get('F'+f.group)!
    let lo=0,hi=list.length
    while(lo<hi){const m=(lo+hi)>>>1;if(list[m].end<f.at)lo=m+1;else hi=m}
    indices.get(list[lo])!.push(i)
  })
  const groups=new Map<string,Decision[]>()
  for(const d of history){
    const list=groups.get(d.id)??[]
    list.push(d);groups.set(d.id,list)
  }
  return rows.map(row=>{
    const decisions=(groups.get(row.id)??[]).filter(d=>!d.sample||d.sample[0]===row.start&&d.sample[1]===row.end)
    const ignored=decisions.some(d=>d.action==='omit'||d.action==='ignore')
    const name=ignored?null:Object.hasOwn(labels,row.id)?labels[row.id]:undefined
    return {row,indices:indices.get(row)!,name,protected:name!==undefined||decisions.some(d=>d.action!=='audit')}
  })
}

export function compareDecisions(a:Saved,b:Saved,pairs:Pair[],excluded:string[]=[]){
  if(a.report.job.project!==b.report.job.project||a.report.job.version===b.report.job.version)throw Error('Choose another cut in this project.')
  const before=occurrences(a),after=occurrences(b)
  const lookup=new Map<string,typeof before[number]>()
  const key=(voice:boolean,i:number)=>(voice?'voice':'face')+i
  for(const item of before)for(const i of item.indices)lookup.set(key(item.row.speaking,i),item)
  const target=new Map<string,string>(),source=new Set<string>(),bad=new Set<string>()
  for(const p of pairs){
    if(!['face','voice'].includes(p.kind)||!Number.isSafeInteger(p.priorIndex)||!Number.isSafeInteger(p.currentIndex))continue
    const from=p.kind+p.priorIndex,to=p.kind+p.currentIndex
    if(source.has(from))bad.add(from)
    if(target.has(to))bad.add(to)
    source.add(from);target.set(to,from)
  }
  const choices:Transfer[]=[]
  const resolved=new Set<typeof before[number]>()
  let protectedCount=0
  const blocked=new Set(excluded.map(n=>n.trim().toLowerCase()))
  for(const {row,indices,protected:keep} of after){
    const refs=indices.map(i=>target.get(key(row.speaking,i)))
    const from=lookup.get(refs[0]??'')
    if(!from||from.name===undefined||refs.some(r=>!r||bad.has(r)||lookup.get(r)!==from))continue
    if(keep||from.name&&blocked.has(from.name.trim().toLowerCase())){protectedCount++;resolved.add(from);continue}
    const first=row.speaking?indices[0]:indices.find(i=>b.report.faces[i].at===row.start)
    const id=first===undefined?undefined:sampleKeyAt(b.report,row.speaking,first)
    if(!id)continue
    choices.push({id:row.id,key:id,start:row.start,end:row.end,from:from.row.start,name:from.name,box:row.box})
    resolved.add(from)
  }
  return {choices,protectedCount,unresolved:before.filter(r=>r.name!==undefined&&!resolved.has(r)).length}
}
