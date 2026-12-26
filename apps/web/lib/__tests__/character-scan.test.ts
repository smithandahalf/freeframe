// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/character-scan/route'
import { analyze, pair } from '../character-scan'
import { api } from '../api'

vi.mock('../auth',()=>({getAccessToken:()=> 'mock'}))
vi.mock('../api',()=>({api:{get:vi.fn()}}))
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();vi.restoreAllMocks()})

function relay(action:string,channel:string,id:string,body?:Blob) {
  return POST(new Request('https://preview.invalid/api/character-scan',{
    method:'POST',body,headers:{'x-action':action,'x-channel':channel,'x-scan':id,
      'content-length':String(body?.size||0),authorization:'Bearer mock'}
  }))
}

it('rejects unauthenticated starts and stays off outside preview',async()=>{
  const args=['start','b'.repeat(64),'a'.repeat(64)] as const
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','')
  expect((await relay(...args)).status).toBe(404)
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','/workspace-preview')
  vi.stubGlobal('fetch',async()=>new Response(null,{status:401}))
  expect((await relay(...args)).status).toBe(403)
})

it.each([true,false])('round trips only the open version, rejecting stale results (changed=%s)',async changed=>{
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','/workspace-preview')
  vi.stubGlobal('location',{origin:'https://preview.invalid'})
  const job={asset:'asset',project:'project',version:'second',spans:[[0,1]]}
  const transcript={status:'ready',updated_at:'now',segments:[{start:0,end:1}]}
  const media={asset_type:'video',url:'https://media.invalid/movie.mp4'}
  vi.mocked(api.get).mockReset().mockResolvedValueOnce(transcript).mockResolvedValueOnce(media)
    .mockResolvedValueOnce({...transcript,updated_at:changed?'later':'now'})
  const connection=await pair(Buffer.alloc(32,1).toString('base64'))
  const {channel,key}=connection
  let last=''
  vi.stubGlobal('fetch',async(url:string,options:RequestInit)=>{
    if(url.endsWith('/auth/me'))return new Response('{}')
    const h=new Headers(options.headers)
    const action=h.get('x-action')!
    const id=h.get('x-scan')!
    last=id
    const response=await relay(action,channel,id,options.body as Blob)
    if(action==='start'){
      expect((await relay(action,channel,id,options.body as Blob)).status).toBe(409)
      const claim=await relay('claim',channel,'')
      expect(claim.headers.get('x-scan')).toBe(id)
      expect((await relay('claim',channel,'')).status).toBe(204)
      expect((await relay('poll',channel,'bad')).status).toBe(410)
      const bytes=new Uint8Array(await claim.arrayBuffer())
      const request=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),
        additionalData:Buffer.from('request:'+id)},key,bytes.slice(12))
      expect(JSON.parse(Buffer.from(request).toString())).toEqual({job,url:media.url})
      await relay('analyzing',channel,id)
      const code=crypto.getRandomValues(new Uint8Array(32))
      const inner=await crypto.subtle.importKey('raw',code,'AES-GCM',false,['encrypt'])
      const iv=crypto.getRandomValues(new Uint8Array(12))
      const file=await crypto.subtle.encrypt({name:'AES-GCM',iv},inner,Buffer.from(JSON.stringify({
        job,schema:1,faces:[],voices:[],seconds:2,voiceEnabled:false})))
      const result=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:Buffer.from('result:'+id)},
        key,Buffer.concat([code,iv,new Uint8Array(file)]))
      expect((await relay('complete',channel,id,new Blob([iv,result]))).status).toBe(204)
    }
    return response
  })
  const scan=analyze(job,'now',connection,new AbortController().signal,()=>{})
  if(changed)await expect(scan).rejects.toThrow('transcript changed')
  else await expect(scan).resolves.toMatchObject({job})
  expect(api.get).toHaveBeenCalledWith('/assets/asset/stream?download=true&version_id=second')
  expect((await relay('poll',channel,last)).status).toBe(410)
})
