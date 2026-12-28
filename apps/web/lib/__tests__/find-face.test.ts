// @vitest-environment node
import {afterEach,expect,it,vi} from 'vitest'
import {POST} from '@/app/api/character-scan/route'
import {pair} from '../character-scan'
import {appearanceKey,splitSamples,visibleReport} from '../recognition'
import {indexReport,type Report,type FaceBox} from '../character-lab'
import {checkedCandidates,choicesFor,findFaces,manualBox,markPosition} from '../find-face'
import {positioned,positionRequest} from '../face-positions'
import {api} from '../api'

vi.mock('../auth',()=>({getAccessToken:()=> 'mock'}))
vi.mock('../api',()=>({api:{post:vi.fn(async()=>({url:'data:image/jpeg;base64,/9j/'}))}}))
afterEach(()=>vi.unstubAllGlobals())
const job={asset:'11111111-1111-1111-1111-111111111111',project:'33333333-3333-3333-3333-333333333333',
  version:'22222222-2222-2222-2222-222222222222',spans:[[0,1]]}
const report:Report={schema:1,job,seconds:10,voiceEnabled:true,voices:[{start:0,end:1,group:1}],
  faces:[{group:0,at:1},{group:0,at:4},{group:1,at:4},{group:2,at:5}]}
const box:FaceBox=[.6,.2,.1,.2]
const ref='a'.repeat(32)
const find={...job,schema:1,analysis:'test',frames:[],references:[ref]}
const candidate={box,reference:ref,score:.99,stable:true}

it('keeps the original index, corrections and ignores through manual selection and undo',async()=>{
  const id=appearanceKey(report,'F0',4)!
  const labels={F0:'Pilot',V1:'Guide',[id]:'Reader'}
  const history=[{id:'F2',action:'ignore' as const,name:'',at:1}]
  const before=structuredClone({report,labels,history})
  const rows=indexReport(visibleReport(splitSamples(report,labels),history)).appearances
  const row=rows.find(r=>r.id===id)!
  const state={ticket:{id:'prior',started:1,channel:'test'},patch:{analysis:(await positionRequest(report)).analysis,boxes:[{index:0,box}]}}
  const marked=await markPosition(report,row,4,state,box)
  expect(marked?.patch?.boxes).toEqual([{index:0,box},{index:1,box,manual:true}])
  const after=positioned(rows,report,marked!.patch!)
  expect(after.find(r=>r.id===id)?.box).toEqual(box)
  expect(after.find(r=>r.id==='F1')?.box).toBeUndefined()
  expect(after.find(r=>r.id==='F2')).toBeUndefined()
  expect((await markPosition(report,row,4,marked,null))?.patch).toEqual(state.patch)
  expect({report,labels,history}).toEqual(before)
  await expect(markPosition(report,row,4,marked,box)).rejects.toThrow()
  await expect(markPosition(report,row,4,{ticket:state.ticket},box)).rejects.toThrow()
  await expect(markPosition(report,row,1,state,box)).rejects.toThrow()
})

it('keeps taps in bounds and handles a reverse drag',()=>{
  const [x,y,w,h]=manualBox([1,1],[1,1],2)
  expect(x+w).toBeCloseTo(1)
  expect(y+h).toBeCloseTo(1)
  expect(h).toEqual(w*2)
  expect(manualBox([.75,.75],[.5,.25],2)).toEqual([.5,.25,.25,.5])
})

it('rejects stale frames, unknown references and invalid detections',()=>{
  const result={...find,candidates:[candidate]}
  expect(checkedCandidates(find,result)).toEqual([candidate])
  for(const change of [{analysis:'old'},{version:'other'},{candidates:[{...candidate,reference:'other'}]},
    {candidates:[{box:[.9,.1,.4,.2]}]},{candidates:[{box,look:{outfit:[1]}}]}])
    expect(()=>checkedCandidates(find,{...result,...change})).toThrow()
})

it('requires a unique stable match to the expected character for a likely flag',()=>{
  const entry={row:indexReport(report).appearances[1],key:'x',at:1,anchor:'Pilot',guesses:[],eligible:false}
  const rank=(rows:typeof candidate[])=>choicesFor(rows,[{kind:'face',id:ref,name:'Pilot'}],new Map(),entry,{current:new Map(),prior:[]},['Pilot'])
  expect(rank([candidate])[0].likely).toBe(true)
  expect(rank([candidate,candidate]).every(c=>!c.likely)).toBe(true)
  expect(rank([{...candidate,stable:false}])[0].likely).toBe(false)
})

it('routes only stills to a capable helper and clears the encrypted result',async()=>{
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','/workspace-preview')
  const connection=await pair(Buffer.alloc(32,9).toString('base64'))
  const {channel,key}=connection
  let cleared=false
  const relay=(action:string,id:string,body?:Blob,cap='')=>POST(new Request('https://preview.invalid/api/character-scan',{
    method:'POST',headers:{'x-action':action,'x-channel':channel,'x-scan':id,'x-character-find':cap,
      'x-character-looks':'1','x-face-positions':'1','content-length':String(body?.size??0)},body}))
  vi.stubGlobal('fetch',async(path:string,options:RequestInit)=>{
    if(path.endsWith('/auth/me'))return Response.json({})
    const headers=new Headers(options.headers),action=headers.get('x-action')
    expect(action).not.toBe('media')
    if(options.body)headers.set('content-length',String((options.body as Blob).size))
    const response=await POST(new Request('https://preview.invalid/api/character-scan',{...options,headers}))
    if(action==='clear')cleared=true
    if(action==='find-start'){
      const id=headers.get('x-scan')!
      expect((await relay('claim',id)).status).toBe(204)
      const claim=await relay('claim',id,undefined,'1')
      expect(claim.headers.get('x-action')).toBe('find-start')
      const packet=new Uint8Array(await claim.arrayBuffer())
      const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:packet.slice(0,12),additionalData:Buffer.from('request:'+id)},key,packet.slice(12))
      const payload=JSON.parse(Buffer.from(plain).toString())
      expect(Object.keys(payload)).toEqual(['find'])
      expect(payload.find.frames.map((r:{at:number})=>r.at)).toEqual([4,3.92,4.08])
      const iv=crypto.getRandomValues(new Uint8Array(12))
      const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:Buffer.from('result:'+id)},key,
        Buffer.from(JSON.stringify({...find,analysis:payload.find.analysis,candidates:[candidate]})))
      expect((await relay('complete',id,new Blob([iv,encrypted]))).status).toBe(204)
    }
    return response
  })
  expect(await findFaces(report,connection,{at:4,jpeg:'/9j/'},25,[ref],new AbortController().signal)).toEqual([candidate])
  expect(api.post).toHaveBeenCalledTimes(2)
  await vi.waitFor(()=>expect(cleared).toBe(true))
})
