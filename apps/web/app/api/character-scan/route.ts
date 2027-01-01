import { workspaceEnabled, workspaceBackend } from '@/lib/workspace-mode'
import { readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { INTERNAL_API_URL } from '@/lib/server-api'


// One standalone preview process owns this volume. Keep only opaque packets,
// random handles and worker status here. The movie and keys never go to disk.
type Scan = {
  id: string
  channel: string
  state: 'waiting' | 'downloading' | 'analyzing' | 'complete' | 'failed'
  expires: number
  enrollment?: {project:string;generation:number;lease?:number}
  library?: boolean
  refresh?: boolean
  find?: boolean
  looks?: boolean
  positions?: boolean
  incremental?: boolean
  carryover?: boolean
  mediaCarry?: boolean
  stage?: string
  percent?: number
  packet?: string
  memory?: ArrayBuffer
}
const hex = /^[0-9a-f]{64}$/
const empty = (status: number) => new Response(null, {status})
const directory = process.env.FF_STUDIO_SPOOL
const scans = new Map<string,Scan>()
const keyOf = (scan:Scan) => scan.channel+'-'+scan.id
const active = (scan:Scan) => scan.state!=='complete' && scan.state!=='failed'

function discard(scan:Scan) {
  const key=keyOf(scan)
  if (directory) {
    rmSync(join(directory,key+'.json'),{force:true})
    if (scan.packet) rmSync(join(directory,scan.packet),{force:true})
  }
  scans.delete(key)
}

function prune() {
  for(const scan of scans.values()){
    if(scan.expires<=Date.now())discard(scan)
    else if(scan.enrollment?.lease&&scan.enrollment.lease<=Date.now()&&scan.state==='analyzing'){
      const newer=[...scans.values()].some(s=>s.channel===scan.channel&&s.enrollment?.project===scan.enrollment!.project&&
        s.enrollment!.generation>scan.enrollment!.generation)
      if(newer)discard(scan)
      else save({...scan,state:'waiting',enrollment:{...scan.enrollment,lease:undefined}})
    }
  }
}

let initialized=false
function restore() {
  if (!directory || initialized) return
  const files=readdirSync(directory)
  const packets=new Set<string>()
  for (const name of files) {
    if (!/^[a-f0-9]{64}-[a-f0-9]{64}\.json$/.test(name)) continue
    const scan:Scan=JSON.parse(readFileSync(join(directory,name),'utf8'))
    if (keyOf(scan)+'.json'!==name || (scan.packet && !/^[a-f0-9-]{36}\.bin$/.test(scan.packet))) continue
    scans.set(keyOf(scan),scan)
    if (scan.packet) packets.add(scan.packet)
  }
  // Clean incomplete uploads left by a container restart.
  for (const name of files) {
    if (/^[a-f0-9-]{36}\.(bin|tmp)$/.test(name) && !packets.has(name)) rmSync(join(directory,name),{force:true})
  }
  prune()
  initialized=true
}

function save(scan:Scan) {
  if (directory) {
    const tmp=join(directory,randomUUID()+'.tmp')
    writeFileSync(tmp,JSON.stringify(scan),{mode:0o600})
    renameSync(tmp,join(directory,keyOf(scan)+'.json'))
  }
  scans.set(keyOf(scan),scan)
}

async function payload(data:ArrayBuffer) {
  if (!directory) return {memory:data}
  const packet=randomUUID()+'.bin'
  await writeFile(join(directory,packet),new Uint8Array(data),{mode:0o600})
  return {packet}
}

async function bytes(scan:Scan) {
  if (scan.memory) return scan.memory
  return new Uint8Array(await readFile(join(directory!,scan.packet!)))
}

async function packet(req: Request, limit: number) {
  const size = Number(req.headers.get('content-length'))
  if (!Number.isSafeInteger(size) || size < 29 || size > limit) return null
  const bytes = await req.arrayBuffer()
  return bytes.byteLength === size ? bytes : null
}

// The API signs media for the requesting host. Ask over the fixed internal
// route so a private Review hostname never selects a Studio-inaccessible
// storage endpoint. Only the normal version-specific download API authorizes
// this operation. Never forward the app's Host, cookies or forwarding headers.
async function studioMedia(req: Request) {
  const authorization = req.headers.get('authorization')
  if (!authorization?.startsWith('Bearer ')) return empty(401)
  const asset = req.headers.get('x-asset') || ''
  const version = req.headers.get('x-version') || ''
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
  if (!uuid.test(asset) || !uuid.test(version)) return empty(400)
  const path = '/assets/' + asset + '/stream?download=true&version_id=' + version
  const res = await fetch(INTERNAL_API_URL + path, {
    headers: {authorization}, cache:'no-store', redirect:'error', signal:AbortSignal.timeout(15000)
  }).catch(() => null)
  if (!res?.ok) return empty(res && [401,403,404].includes(res.status) ? res.status : 502)
  const media = await res.json().catch(() => null)
  if (media?.asset_type !== 'video') return empty(422)
  if (typeof media.url !== 'string' || !media.url.startsWith('https://')) return empty(502)
  return Response.json({url:media.url}, {headers:{'cache-control':'private, no-store'}})
}

export async function POST(req: Request) {
  if (!workspaceEnabled()) return empty(404)
  const channel = req.headers.get('x-channel') || ''
  const id = req.headers.get('x-scan') || ''
  const action = req.headers.get('x-action')
  if (action === 'media') return studioMedia(req)
  if (!hex.test(channel)) return empty(400)
  restore()
  prune()
  const key=channel+'-'+id
  const scan=scans.get(key)
  const background=action==='library-enroll'
  const refresh=action==='refresh-start'
  const library=action==='library-start'||background||refresh
  const mediaCarry=action==='media-carryover-start'
  const carryover=mediaCarry||action==='carryover-start'
  const find=action==='find-start'
  const looks=action==='looks-start'
  const positions=action==='positions-start'
  const incremental=positions&&req.headers.get('x-face-positions-incremental')==='1'
  if (action === 'start' || library || find || looks || positions || carryover) {
    const authorization = req.headers.get('authorization')
    if (!hex.test(id) || !authorization?.startsWith('Bearer ')) return empty(401)
    const project=req.headers.get('x-project')||''
    const generation=Number(req.headers.get('x-generation'))
    if(background&&(!Number.isSafeInteger(generation)||generation<1||!project))return empty(400)
    const auth = await fetch(background?workspaceBackend()+'/characters':INTERNAL_API_URL + '/auth/me', {
      ...(background?{method:'POST',body:JSON.stringify({owner:req.headers.get('x-owner'),project})}:{}),
      headers: {authorization,'content-type':'application/json'}, cache:'no-store', redirect:'error', signal:AbortSignal.timeout(5000)
    }).catch(() => null)
    if (!auth?.ok) return empty(403)
    if(background&&(await auth.json()).generation!==generation)return empty(409)
    const data = await packet(req, (carryover ? 48 : positions||looks ? 24 : 2) * 1024 * 1024)
    if (!data) return empty(413)
    const stored=await payload(data)
    // Check again after async I/O, before committing the claimable request.
    if(background){
      const previous=[...scans.values()].filter(s=>s.channel===channel&&s.enrollment?.project===project)
      const existing=previous.find(s=>s.enrollment!.generation>=generation&&s.state!=='failed')
      if(existing){
        if(stored.packet)rmSync(join(directory!,stored.packet),{force:true})
        return existing.enrollment!.generation===generation?
          new Response(null,{status:200,headers:{'x-scan':existing.id}}):empty(409)
      }
      if(!scans.has(key)&&scans.size-previous.length<64){
        save({id,channel,library,enrollment:{project,generation},...stored,state:'waiting',expires:Date.now()+30*86400000})
        for(const old of previous)if(old.state!=='analyzing')discard(old)
        return new Response(null,{status:201,headers:{'x-scan':id}})
      }
      if(stored.packet)rmSync(join(directory!,stored.packet),{force:true})
      return empty(503)
    }
    const conflict=scans.has(key) || [...scans.values()].some(s=>s.channel===channel && active(s)&&!s.enrollment&&(refresh||!s.refresh))
    if (conflict || scans.size>=64 || [...scans.values()].filter(s=>active(s)&&!s.enrollment).length>=4) {
      if (stored.packet) rmSync(join(directory!,stored.packet),{force:true})
      return empty(conflict?409:503)
    }
    save({id,channel,library,refresh,find,looks,positions,incremental,carryover,mediaCarry,...stored,state:'waiting',expires:Date.now()+(library?20000:60000)})
    return empty(201)
  }
  if (action === 'claim') {
    const capability=req.headers.get('x-character-library')
    const jobs=[...scans.values()].filter(s=>s.channel===channel&&s.state==='waiting')
    const supportsPositions=req.headers.get('x-face-positions')==='1'
    const incrementalWorker=req.headers.get('x-face-positions-incremental')==='1'
    const supportsCarry=req.headers.get('x-character-carryover')==='1'
    const supportsMedia=req.headers.get('x-character-media-carryover')==='1'
    const waiting=jobs.find(s=>!s.enrollment&&!s.refresh&&
      (!s.find||req.headers.get('x-character-find')==='1')&&(!s.looks||req.headers.get('x-character-looks')==='1')&&(!s.carryover||(s.mediaCarry?supportsMedia:supportsCarry))&&(!s.positions||supportsPositions&&(!s.incremental||incrementalWorker))&&(!s.library||capability==='2'||capability==='3'))??
      jobs.find(s=>s.enrollment&&capability==='3')??
      jobs.find(s=>s.refresh&&req.headers.get('x-character-refresh')==='1')
    if (!waiting) return empty(204)
    const body=await bytes(waiting)
    if (scans.get(keyOf(waiting))!==waiting) return empty(204)
    if(waiting.enrollment){
      // Retain only the sealed request until the helper acknowledges it.
      save({...waiting,state:'analyzing',enrollment:{...waiting.enrollment,lease:Date.now()+60000}})
      return new Response(body,{headers:{'x-scan':waiting.id,'cache-control':'no-store'}})
    }
    save({id:waiting.id,channel,library:waiting.library,refresh:waiting.refresh,state:waiting.library||waiting.find?'analyzing':'downloading',
      stage:waiting.library||waiting.find?undefined:'download',expires:Date.now()+(waiting.library?60000:300000)})
    if (waiting.packet) rmSync(join(directory!,waiting.packet),{force:true})
    const headers=new Headers({'x-scan':waiting.id,'cache-control':'no-store'})
    if(waiting.refresh)headers.set('x-action','refresh-start')
    if(waiting.carryover)headers.set('x-action',waiting.mediaCarry?'media-carryover-start':'carryover-start')
    if(waiting.find)headers.set('x-action','find-start')
    if(waiting.looks)headers.set('x-action','looks-start')
    if(waiting.positions)headers.set('x-action','positions-start')
    return new Response(body,{headers})
  }
  if (!scan) return empty(410)
  if (action === 'clear') {
    discard(scan)
    return empty(204)
  }
  if (action === 'poll') {
    const headers=new Headers({'cache-control':'no-store'})
    if (scan.state==='complete') return new Response(await bytes(scan),{headers})
    if (scan.stage) headers.set('x-stage',scan.stage)
    if (scan.percent!=null) headers.set('x-percent',String(scan.percent))
    return new Response(scan.state,{status:202,headers})
  }
  if (action==='complete' && scan.state==='complete') return empty(204)
  if (scan.state!=='downloading' && scan.state!=='analyzing') return empty(409)
  if (action==='complete') {
    if (scan.state!=='analyzing') return empty(409)
    const result=await packet(req,32*1024*1024+60)
    if (!result) return empty(413)
    const stored=await payload(result)
    if (scans.get(key)?.state!=='analyzing') {
      if (stored.packet) rmSync(join(directory!,stored.packet),{force:true})
      return empty(409)
    }
    save({id,channel,enrollment:scan.enrollment,state:'complete',...stored,expires:Date.now()+(scan.library&&!scan.enrollment?60000:30*86400000)})
  } else if (action==='failed') {
    save({id,channel,enrollment:scan.enrollment,state:'failed',expires:Date.now()+(scan.enrollment?30000:86400000)})
  } else if (action==='analyzing' || action==='downloading') {
    if (scan.library) return empty(204)
    if (action==='downloading' && scan.state==='analyzing') return empty(204)
    const raw=req.headers.get('x-stage')||''
    const stage=action==='downloading'?'download':['picture','voice','finishing'].includes(raw)?raw:undefined
    const value=req.headers.get('x-percent')||''
    const percent=stage && /^(?:100|[1-9]?[0-9])$/.test(value)?Number(value):undefined
    save({id,channel,state:action,stage,percent,expires:Date.now()+300000})
  } else return empty(400)
  if(scan.enrollment&&scan.packet&&(action==='complete'||action==='failed'))rmSync(join(directory!,scan.packet),{force:true})
  return empty(204)
}
