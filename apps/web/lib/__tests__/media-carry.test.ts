// @vitest-environment node
import {afterEach,expect,it,vi} from 'vitest'
import {POST} from '@/app/api/character-scan/route'
import {comparisonPlan,studioPairs} from '../cast-carry'
import {pair} from '../character-scan'

vi.mock('../auth',()=>({getAccessToken:()=> 'mock'}))
vi.mock('../api',()=>({api:{}}))
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals()})
const prior={asset:'1'.repeat(8)+'-1111-1111-1111-111111111111',version:'22222222-2222-2222-2222-222222222222',
  analysis:'a'.repeat(64),faces:[[1,null] as [number,null]],voices:[[2,3] as [number,number]],spans:[]}
const current={...prior,analysis:'b'.repeat(64),version:'33333333-3333-3333-3333-333333333333'}
const span={kind:'picture' as const,source:'a'.repeat(64),startUs:0,endUs:3000000,sourceStartUs:0,sync:'verified' as const}
it('prefers verified timing separately for picture and audio, even when only one cut lacks an AAF',()=>{
  const full={...prior,spans:[span,{...span,kind:'sound' as const}]}
  expect(comparisonPlan(full,current)).toEqual({aaf:[],media:['face','voice']})
  expect(comparisonPlan(full,{...current,spans:[span]})).toEqual({aaf:['face'],media:['voice']})
  expect(comparisonPlan(full,full)).toEqual({aaf:['face','voice'],media:[]})
  expect(comparisonPlan(prior,{...current,voices:[]})).toEqual({aaf:[],media:['face']})
})

it('uses the paired encrypted relay for two version-specific downloads without starting a scan',async()=>{
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','/workspace-preview')
  const connection=await pair('A'.repeat(43)+'=')
  const actions:string[]=[]
  const encode=(s:string)=>new TextEncoder().encode(s)
  const matches=[{kind:'voice',priorIndex:0,currentIndex:0}]
  vi.stubGlobal('fetch',async(url:string,init:RequestInit)=>{
    const headers=new Headers(init.headers)
    if(!url.startsWith('/workspace-preview/')){
      expect(headers.get('authorization')).toBe('Bearer mock')
      if(url.endsWith('/auth/me'))return new Response(null)
      const version=new URL(url).searchParams.get('version_id')
      return Response.json({asset_type:'video',url:'https://media.invalid/'+version})
    }
    const action=headers.get('x-action')!
    actions.push(action)
    if(init.body instanceof Blob)headers.set('content-length',String(init.body.size))
    const res=await POST(new Request('https://preview.invalid'+url,{...init,headers}))
    if(action!=='media-carryover-start')return res
    expect(res.status).toBe(201)
    const id=headers.get('x-scan')!
    const worker=(action:string,cap=false,body?:Blob)=>POST(new Request('https://preview.invalid/',{
      method:'POST',body,headers:{'x-channel':connection.channel,'x-scan':id,'x-action':action,
        'x-character-carryover':'1','x-character-media-carryover':cap?'1':'0','content-length':String(body?.size??0)}}))
    expect((await worker('claim')).status).toBe(204)
    const claim=await worker('claim',true)
    expect(claim.headers.get('x-action')).toBe(action)
    const packet=new Uint8Array(await claim.arrayBuffer())
    const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:packet.slice(0,12),additionalData:encode('request:'+id)},connection.key,packet.slice(12))
    const {carryover}=JSON.parse(new TextDecoder().decode(plain))
    expect(carryover.prior).toEqual({...prior,url:'https://media.invalid/'+prior.version})
    expect(carryover.current).toEqual({...current,url:'https://media.invalid/'+current.version})
    expect((await worker('analyzing')).status).toBe(204)
    const iv=crypto.getRandomValues(new Uint8Array(12))
    const result=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encode('result:'+id)},connection.key,
      encode(JSON.stringify({schema:1,priorAnalysis:prior.analysis,currentAnalysis:current.analysis,matches})))
    expect((await worker('complete',true,new Blob([iv,result]))).status).toBe(204)
    return res
  })
  expect(await studioPairs('film',{...prior,spans:[span]},current,connection,new AbortController().signal,true)).toEqual(matches)
  expect(actions).toEqual(['media','media','media-carryover-start','poll','clear'])
})

it('clears the comparison on cancellation and never submits inaccessible uploads',async()=>{
  const connection=await pair('A'.repeat(43)+'=')
  const controller=new AbortController()
  const actions:string[]=[]
  let allow=false
  vi.stubGlobal('fetch',async(_:string,init:RequestInit)=>{
    const action=new Headers(init.headers).get('x-action')!
    actions.push(action)
    if(action==='media')return allow?Response.json({url:'https://media.invalid/cut'}):new Response(null,{status:403})
    if(action==='media-carryover-start')controller.abort()
    return new Response(null,{status:204})
  })
  await expect(studioPairs('film',prior,current,connection,controller.signal,true)).rejects.toThrow(/access/)
  expect(actions).toEqual(['media','media'])
  allow=true
  await expect(studioPairs('film',prior,current,connection,controller.signal,true)).rejects.toThrow()
  expect(actions.slice(-2)).toEqual(['media-carryover-start','clear'])
})
