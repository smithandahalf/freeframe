// @vitest-environment node
import {afterEach,expect,it,vi} from 'vitest'
import {POST} from '@/app/api/character-scan/route'
import {finishPositions,recoveryInputs,checkedPatch,positionRequest,positioned,requestPositions,fetchPositions} from '../face-positions'
import {indexReport,type Report} from '../character-lab'
import {pair} from '../character-scan'
vi.mock('../auth',()=>({getAccessToken:()=> 'mock'}))
vi.mock('../api',()=>({api:{get:vi.fn()}}))
afterEach(()=>{vi.unstubAllGlobals()})

const job={asset:'11111111-1111-1111-1111-111111111111',project:'33333333-3333-3333-3333-333333333333',
  version:'22222222-2222-2222-2222-222222222222',spans:[[0,1]]}
const report:Report={schema:1,job,seconds:12,voiceEnabled:true,voices:[{start:0,end:1,group:7}],
  faces:[{group:1,at:2,mouth:.7},{group:0,at:2,mouth:.4},{group:1,at:2.2},{group:0,at:4,box:[0,0,.2,.2]}]}
const box=[.6,.2,.1,.3]
it('matches original indexes even in a two-shot and never replaces scan data',async()=>{
  const before=structuredClone(report)
  const request=await positionRequest(report)
  expect(request.faces).toEqual([[1,2,.7],[0,2,.4],[1,2.2,null],[0,4,null]])
  const result={...request,boxes:[{index:1,box},{index:2,box},{index:3,box}]}
  const patch=checkedPatch(report,request.analysis,result)
  const rows=indexReport(report).appearances
  const updated=positioned(rows,report,patch)
  expect(updated.map(a=>a.box)).toEqual([undefined,undefined,box,[0,0,.2,.2]])
  expect(updated[0]).toBe(rows[0])
  expect(rows[2].box).toBeUndefined()
  expect(report).toEqual(before)
  for(const invalid of [{analysis:'wrong'},{version:'wrong'},{boxes:[{index:4,box}]},
    {boxes:[{index:0,box},{index:0,box}]},{boxes:[{index:1,box:[.6,.2,.8,.1]}]}]){
    expect(()=>checkedPatch(report,request.analysis,{...result,...invalid})).toThrow()
  }
})

it.each([false,true])('only a compatible helper can claim a sealed position pass (incremental %s)',async incremental=>{
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','/workspace-preview')
  const connection=await pair(Buffer.alloc(32,4).toString('base64'))
  const {channel,key}=connection
  const media='https://synthetic.invalid/video'
  vi.stubGlobal('fetch',async(url:string,options:RequestInit)=>{
    if(url.endsWith('/auth/me'))return Response.json({})
    const headers=new Headers(options.headers)
    if(headers.get('x-action')==='media'){
      expect(headers.get('x-version')).toBe(job.version)
      return Response.json({url:media})
    }
    if(options.body)headers.set('content-length',String((options.body as Blob).size))
    return POST(new Request('https://preview.invalid/api/character-scan',{...options,headers}))
  })
  const signal=new AbortController().signal
  const inputs=incremental?recoveryInputs(report,indexReport(report).appearances):undefined
  const ticket=await requestPositions(report,connection,signal,inputs)
  const send=(action:string,body?:Blob,cap='',extra='')=>fetch('https://preview.invalid/api/character-scan',{
    method:'POST',headers:{'x-action':action,'x-channel':channel,'x-scan':ticket.id,'x-face-positions':cap,'x-face-positions-incremental':extra,'x-character-library':'3'},body})
  expect((await send('claim')).status).toBe(204)
  if(incremental)expect((await send('claim',undefined,'1')).status).toBe(204)
  const claim=await send('claim',undefined,'1',incremental?'1':'')
  expect(claim.headers.get('x-action')).toBe('positions-start')
  const packet=new Uint8Array(await claim.arrayBuffer())
  const payload=await crypto.subtle.decrypt({name:'AES-GCM',iv:packet.slice(0,12),
    additionalData:Buffer.from('request:'+ticket.id)},key,packet.slice(12))
  const positions=await positionRequest(report)
  expect(JSON.parse(Buffer.from(payload).toString())).toEqual({positions:{...positions,...inputs},url:media})
  await send('analyzing')
  const iv=crypto.getRandomValues(new Uint8Array(12))
  const result={schema:1,asset:job.asset,version:job.version,analysis:positions.analysis,boxes:[{index:0,box}]}
  const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:Buffer.from('result:'+ticket.id)},key,Buffer.from(JSON.stringify(result)))
  expect((await send('complete',new Blob([iv,encrypted]))).status).toBe(204)
  expect(await fetchPositions(report,connection,ticket,signal,vi.fn())).toEqual({analysis:result.analysis,boxes:result.boxes})
  expect((await send('clear')).status).toBe(204)
})

it('pairs a later box with its own frame and keeps the original editing boundary',()=>{
  const rows=indexReport(report).appearances
  const patch={analysis:'test',boxes:[{index:2,box:box as [number,number,number,number]}]}
  const patched=positioned(rows,report,patch)
  expect(patched[1]).toMatchObject({start:2,end:2.2,located:{at:2.2,box}})
  expect(patched[1].box).toBeUndefined()
  expect(patched[2].located).toBeUndefined()
  const native=indexReport({...report,faces:report.faces.map((f,i)=>i===2?{...f,box:patch.boxes[0].box}:f)})
  expect(native.appearances[1]).toEqual(patched[1])
  const duplicate={...report,faces:[...report.faces,report.faces[2]]}
  expect(positioned(rows,duplicate,patch)[1].located).toBeUndefined()
  expect(positioned([{...rows[1],end:2}],report,patch)[0].located).toBeUndefined()
})


it('only targets unlocated visible appearances in original scan order after a split or ignore',()=>{
  const before=structuredClone(report)
  const patch={analysis:'a',boxes:[{index:1,box:box as [number,number,number,number]}]}
  const rows=positioned(indexReport(report).appearances,report,patch)
  const split=rows.map(r=>r.id==='F1'?{...r,sourceGroup:1,id:'F99'}:r)
  expect(recoveryInputs(report,split,patch)).toEqual({missing:[0,2],anchors:[[1,box],[3,report.faces[3].box]]})
  expect(recoveryInputs(report,split.filter(r=>r.id!=='F99'),patch).missing).toEqual([])
  expect(report).toEqual(before)
})

it('preserves earlier markers on cancellation, expiry, conflicting results and retry',()=>{
  const ticket={id:'old',channel:'paired',started:1},next={...ticket,id:'next'}
  const patch={analysis:'a',boxes:[{index:0,box:box as [number,number,number,number]}]}
  const pending={ticket,patch,recovery:{ticket:next,missing:[1]}}
  const incoming=checkedPatch(report,'a',{schema:1,asset:job.asset,version:job.version,analysis:'a',
    boxes:[{index:0,box:[.1,.1,.2,.2]},{index:1,box},{index:2,box},{index:3,box}]})
  expect(finishPositions(pending,null)).toEqual({ticket,patch})
  expect(finishPositions(pending,incoming)).toEqual({ticket:next,patch:{analysis:'a',lastPass:{at:expect.any(Number),requested:1,added:1,retry:true},boxes:[...patch.boxes,{index:1,box}]}})
  expect(()=>finishPositions(pending,{analysis:'b',boxes:[]})).toThrow()
  expect(patch.boxes).toHaveLength(1)
})
