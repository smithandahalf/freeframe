import { getAccessToken } from './auth'
import type { PositionPatch, Ticket } from './character-archive'
import type { Appearance, FaceBox, Report } from './character-lab'
import { stageProgress, type Progress } from './character-scan'
import type { StudioConnection } from './studio-pairing'

const endpoint=process.env.NEXT_PUBLIC_BASE_PATH+'/api/character-scan'
const encode=(s:string)=>new TextEncoder().encode(s)
const hex=(bytes:Uint8Array)=>Array.from(bytes,n=>n.toString(16).padStart(2,'0')).join('')

export async function positionRequest(report:Report){
  const {asset,version,project}=report.job
  const source={schema:1,asset,version,project,seconds:report.seconds,
    faces:report.faces.map(f=>[f.group,f.at,f.mouth??null])}
  const hash=await crypto.subtle.digest('SHA-256',encode(JSON.stringify(source)))
  return {...source,analysis:hex(new Uint8Array(hash))}
}

function validBox(b:unknown):b is FaceBox{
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

export async function requestPositions(report:Report,connection:StudioConnection,signal:AbortSignal){
  const positions=await positionRequest(report)
  const {channel,key}=connection
  const id=hex(crypto.getRandomValues(new Uint8Array(32)))
  const auth={Authorization:'Bearer '+getAccessToken()}
  const media=await fetch(endpoint,{method:'POST',signal,cache:'no-store',headers:{
    ...auth,'x-action':'media','x-asset':positions.asset,'x-version':positions.version}})
  if(!media.ok)throw Error('Could not open this version of the cut.')
  const {url}=await media.json()
  if(typeof url!=='string'||!url.startsWith('https://'))throw Error('Mac Studio needs a secure download link.')
  const iv=crypto.getRandomValues(new Uint8Array(12))
  const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encode('request:'+id)},key,
    encode(JSON.stringify({url,positions})))
  signal.throwIfAborted()
  const res=await fetch(endpoint,{method:'POST',body:new Blob([iv,data]),headers:{
    ...auth,'x-action':'positions-start','x-scan':id,'x-channel':channel}})
  if(!res.ok)throw Error(res.status===409?'Mac Studio is busy. Try again shortly.':'Could not request face positions.')
  return {id,channel,started:Date.now()}
}

export async function fetchPositions(report:Report,connection:StudioConnection,ticket:Ticket,signal:AbortSignal,
  update:(progress:Progress)=>void):Promise<PositionPatch|null>{
  const {channel,key}=connection
  if(channel!==ticket.channel)throw Error('Reconnect the Mac Studio that started this pass.')
  const {analysis}=await positionRequest(report)
  for(;;){
    const res=await fetch(endpoint,{method:'POST',signal,cache:'no-store',headers:{
      'x-action':'poll','x-channel':channel,'x-scan':ticket.id}})
    if(res.status===410)return null
    if(res.status===200){
      const packet=new Uint8Array(await res.arrayBuffer())
      const bytes=await crypto.subtle.decrypt({name:'AES-GCM',iv:packet.slice(0,12),
        additionalData:encode('result:'+ticket.id)},key,packet.slice(12))
      return checkedPatch(report,analysis,JSON.parse(new TextDecoder().decode(bytes)))
    }
    if(res.status!==202)throw Error('Connection interrupted. Resume to check for face positions.')
    const state=await res.text()
    if(state==='failed')return null
    const progress=stageProgress(state,res.headers,ticket.started)
    update({...progress,message:state==='analyzing'?'Locating faces':progress.message})
    await new Promise(resolve=>setTimeout(resolve,2500))
    signal.throwIfAborted()
  }
}
