import { workspaceService } from '@/lib/workspace-mode'
import { getAccessToken } from './auth'
import type { PositionPatch, Positions, Ticket } from './character-archive'
import type { Appearance, FaceBox, Report } from './character-lab'
import { stageProgress, type Progress } from './character-scan'
import type { StudioConnection } from './studio-pairing'

const encode=(s:string)=>new TextEncoder().encode(s)
const hex=(bytes:Uint8Array)=>Array.from(bytes,n=>n.toString(16).padStart(2,'0')).join('')

export async function positionRequest(report:Report){
  const {asset,version,project}=report.job
  const source={schema:1,asset,version,project,seconds:report.seconds,
    faces:report.faces.map(f=>[f.group,f.at,f.mouth??null])}
  const hash=await crypto.subtle.digest('SHA-256',encode(JSON.stringify(source)))
  return {...source,analysis:hex(new Uint8Array(hash))}
}

export function validBox(b:unknown):b is FaceBox{
  return Array.isArray(b)&&b.length===4&&b.every(n=>Number.isFinite(n)&&n>=0)&&
    b[2]>0&&b[3]>0&&b[0]+b[2]<=1.00001&&b[1]+b[3]<=1.00001
}

export function checkedPatch(report:Report,analysis:string,value:unknown):PositionPatch{
  const result=value as PositionPatch & {schema:number;asset:string;version:string}
  const invalid=()=>Error('Face positions did not match the saved analysis. Nothing was changed.')
  if(result?.schema!==1||result.asset!==report.job.asset||result.version!==report.job.version||
    result.analysis!==analysis||!Array.isArray(result.boxes)||result.boxes.length>report.faces.length)throw invalid()
  const seen=new Set<number>()
  const boxes:PositionPatch['boxes']=[]
  for(const row of result.boxes){
    const i=row?.index
    if(!Number.isSafeInteger(i)||!report.faces[i]||seen.has(i)||!validBox(row.box))throw invalid()
    seen.add(i)
    if(!report.faces[i].box)boxes.push({index:i,box:row.box})
  }
  return {analysis,boxes}
}

// An appearance may start with an unlocated detection. Keep the first
// reliable later position paired with its own time, never with row.start.
export function positioned(rows:Appearance[],report:Report,patch:PositionPatch){
  const hits=new Map<string,number>()
  report.faces.forEach((f,i)=>{
    const key=f.group+':'+f.at
    hits.set(key,hits.has(key)?-1:i)
  })
  const byGroup=new Map<number,{at:number;box:FaceBox}[]>()
  for(const {index,box} of patch.boxes){
    const f=report.faces[index]
    if(!f||hits.get(f.group+':'+f.at)!==index)continue
    const list=byGroup.get(f.group)??[]
    list.push({at:f.at,box})
    byGroup.set(f.group,list)
  }
  for(const list of byGroup.values())list.sort((a,b)=>a.at-b.at)
  return rows.map(row=>{
    if(row.speaking||row.box)return row
    const list=byGroup.get(row.sourceGroup??Number(row.id.slice(1)))
    if(!list)return row
    let lo=0,hi=list.length
    while(lo<hi){const mid=(lo+hi)>>>1;if(list[mid].at<row.start)lo=mid+1;else hi=mid}
    const found=list[lo]
    if(!found||found.at>row.end)return row
    if(found.at===row.start)return {...row,box:found.box}
    return row.located?row:{...row,located:found}
  })
}

// Keep the original scan indices, even when the editor has split a group,
// renamed it or hidden individual appearances. Only visible gaps are targets.
export function recoveryInputs(report:Report,rows:Appearance[],patch?:PositionPatch){
  const ranges=new Map<number,Appearance[]>()
  for(const row of rows){
    if(row.speaking||row.box||row.located)continue
    const group=row.sourceGroup??Number(row.id.slice(1))
    const list=ranges.get(group)??[]
    list.push(row)
    ranges.set(group,list)
  }
  for(const list of ranges.values())list.sort((a,b)=>a.start-b.start)
  const saved=new Map(patch?.boxes.map(r=>[r.index,r.box]))
  const anchors:[number,FaceBox][]=[],missing:number[]=[]
  report.faces.forEach((f,i)=>{
    const box=f.box??saved.get(i)
    if(box){anchors.push([i,box]);return}
    const list=ranges.get(f.group)
    if(!list)return
    let lo=0,hi=list.length
    while(lo<hi){const mid=(lo+hi)>>>1;if(list[mid].start<=f.at)lo=mid+1;else hi=mid}
    if(lo&&f.at<=list[lo-1].end)missing.push(i)
  })
  return {missing,anchors}
}

// A pending recovery keeps the last completed patch readable, including
// after a reload. Cancellation and expiry restore exactly that patch.
export function finishPositions(state:Positions,result:PositionPatch|null):Positions|null{
  const {ticket,patch,recovery}=state
  if(!result)return patch?{ticket,patch}:null
  if(!recovery)return {ticket,patch:result}
  if(patch&&patch.analysis!==result.analysis)throw Error('These positions belong to a different scan.')
  const requested=new Set(recovery.missing)
  const saved=new Set(patch?.boxes.map(r=>r.index))
  const additions=result.boxes.filter(r=>requested.has(r.index)&&!saved.has(r.index))
  return {ticket:recovery.ticket,patch:{...patch,analysis:result.analysis,
    lastPass:{at:Date.now(),requested:recovery.missing.length,added:additions.length,retry:!!patch},boxes:[...patch?.boxes??[],...additions]}}
}

export async function requestPositions(report:Report,connection:StudioConnection,signal:AbortSignal,
  recovery?:ReturnType<typeof recoveryInputs>){
  const positions={...await positionRequest(report),...recovery}
  return requestPass(positions,connection,signal,'positions',!!recovery)
}

export async function requestPass(input:{asset:string;version:string},connection:StudioConnection,signal:AbortSignal,
  action:'positions'|'looks',incremental=false){
  const auth={Authorization:'Bearer '+getAccessToken()}
  const media=await fetch(workspaceService('/character-scan'),{method:'POST',signal,cache:'no-store',headers:{
    ...auth,'x-action':'media','x-asset':input.asset,'x-version':input.version}})
  if(!media.ok)throw Error('Could not open this version of the cut.')
  const {url}=await media.json()
  if(typeof url!=='string'||!url.startsWith('https://'))throw Error('Mac Studio needs a secure download link.')
  let payload=encode(JSON.stringify({url,[action]:input}))
  const limit=24*1024*1024-28
  // Neighbor hints are optional. Never truncate the original detection array.
  if(payload.length>limit&&incremental)payload=encode(JSON.stringify({url,positions:{...input,anchors:[]}}))
  if(payload.length>limit)throw Error('This saved request exceeds the Studio size limit. Your scan is unchanged.')
  return startSealedPass(connection,signal,action,payload,incremental)
}

export async function startSealedPass(connection:StudioConnection,signal:AbortSignal,
  action:'positions'|'looks'|'find',payload:Uint8Array<ArrayBuffer>,incremental=false){
  const {channel,key}=connection
  const auth={Authorization:'Bearer '+getAccessToken()}
  const id=hex(crypto.getRandomValues(new Uint8Array(32)))
  const iv=crypto.getRandomValues(new Uint8Array(12))
  const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encode('request:'+id)},key,payload)
  signal.throwIfAborted()
  const res=await fetch(workspaceService('/character-scan'),{method:'POST',body:new Blob([iv,data]),headers:{
    ...auth,'x-action':action+'-start','x-scan':id,'x-channel':channel,...(incremental?{'x-face-positions-incremental':'1'}:{})}})
  if(!res.ok)throw Error(res.status===409?'Mac Studio is busy. Try again shortly.':'Could not start the Studio pass.')
  return {id,channel,started:Date.now()}
}

export async function fetchPositions(report:Report,connection:StudioConnection,ticket:Ticket,signal:AbortSignal,
  update:(progress:Progress)=>void):Promise<PositionPatch|null>{
  const result=await fetchPass(connection,ticket,signal,update,'Locating faces')
  if(!result)return null
  return checkedPatch(report,(await positionRequest(report)).analysis,result)
}

export async function fetchPass(connection:StudioConnection,ticket:Ticket,signal:AbortSignal,
  update:(progress:Progress)=>void,message:string):Promise<unknown>{
  const {channel,key}=connection
  if(channel!==ticket.channel)throw Error('Reconnect the Mac Studio that started this pass.')
  for(;;){
    const res=await fetch(workspaceService('/character-scan'),{method:'POST',signal,cache:'no-store',headers:{
      'x-action':'poll','x-channel':channel,'x-scan':ticket.id}})
    if(res.status===410)return null
    if(res.status===200){
      const packet=new Uint8Array(await res.arrayBuffer())
      const bytes=await crypto.subtle.decrypt({name:'AES-GCM',iv:packet.slice(0,12),
        additionalData:encode('result:'+ticket.id)},key,packet.slice(12))
      return JSON.parse(new TextDecoder().decode(bytes))
    }
    if(res.status!==202)throw Error('Connection interrupted. Resume to check the Studio pass.')
    const state=await res.text()
    if(state==='failed')return null
    const progress=stageProgress(state,res.headers,ticket.started)
    update({...progress,message:state==='analyzing'?message:progress.message})
    await new Promise(resolve=>setTimeout(resolve,2500))
    signal.throwIfAborted()
  }
}
