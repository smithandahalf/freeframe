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
  const job={asset:'11111111-1111-1111-1111-111111111111',project:'project',version:'22222222-2222-2222-2222-222222222222',spans:[[0,1]]}
  const transcript={status:'ready',updated_at:'now',segments:[{start:0,end:1}]}
  const media={asset_type:'video',url:'https://media.invalid/movie.mp4'}
  vi.mocked(api.get).mockReset().mockResolvedValueOnce(transcript)
    .mockResolvedValueOnce({...transcript,updated_at:changed?'later':'now'})
  const connection=await pair(Buffer.alloc(32,1).toString('base64'))
  const {channel,key}=connection
  const confirmations=[{kind:'voice' as const,id:'a'.repeat(32)}]
  let last=''
  const claimed=vi.fn()
  let download=''
  vi.stubGlobal('fetch',async(url:string,options:RequestInit)=>{
    if(url.endsWith('/auth/me'))return new Response('{}')
    if(url.includes('/stream?')){
      download=url
      expect(options.headers).toEqual({authorization:'Bearer mock'})
      expect(options.redirect).toBe('error')
      return Response.json(media)
    }
    const h=new Headers(options.headers)
    const action=h.get('x-action')!
    if(action==='media'){
      h.set('x-forwarded-host','private.invalid')
      return POST(new Request('https://private.invalid/api/character-scan',{method:'POST',headers:h}))
    }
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
      expect(JSON.parse(Buffer.from(request).toString())).toEqual({job,url:media.url,confirmations:changed?undefined:confirmations})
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
  const scan=analyze(job,'now',connection,new AbortController().signal,()=>{},claimed,changed?undefined:{confirmations,accepted:vi.fn(),finished:vi.fn(),expired:vi.fn()})
  if(changed)await expect(scan).rejects.toThrow('transcript changed')
  else await expect(scan).resolves.toMatchObject({job})
  expect(download).toMatch('/assets/'+job.asset+'/stream?download=true&version_id='+job.version)
  expect(claimed).toHaveBeenCalledTimes(1)
  expect((await relay('poll',channel,last)).status).toBe(410)
})

it('keeps media authorization on the fixed internal API and refuses unsafe downloads',async()=>{
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','/workspace-preview')
  const id='aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
  const get=(version:string,authorization='Bearer session')=>POST(new Request('https://private.invalid/api/character-scan',{
    method:'POST',headers:{'x-action':'media','x-version':version,'x-asset':id,authorization}
  }))
  const upstream=vi.fn()
  vi.stubGlobal('fetch',upstream)
  expect((await get(id,'')).status).toBe(401)
  expect((await get('../other')).status).toBe(400)
  expect(upstream).not.toHaveBeenCalled()
  upstream.mockResolvedValueOnce(new Response(null,{status:403}))
  expect((await get(id)).status).toBe(403)
  upstream.mockResolvedValueOnce(Response.json({asset_type:'video',url:'http://storage.invalid/video'}))
  expect((await get(id)).status).toBe(502)
  upstream.mockResolvedValueOnce(Response.json({asset_type:'video',url:'https://storage.invalid/video'}))
  const response=await get(id)
  expect(response.headers.get('cache-control')).toContain('no-store')
  expect(await response.json()).toEqual({url:'https://storage.invalid/video'})
})

it('detaches on navigation and reconnects without another download or cancel',async()=>{
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','/workspace-preview')
  const connection=await pair(Buffer.alloc(32,9).toString('base64'))
  const resume={id:'a'.repeat(64),channel:connection.channel,started:1}
  const controller=new AbortController()
  const fetcher=vi.fn(async()=>{
    controller.abort()
    return new Response('analyzing',{status:202})
  })
  vi.stubGlobal('fetch',fetcher)
  await expect(analyze({project:'p',asset:'a',version:'v',spans:[]},'1',connection,controller.signal,vi.fn(),
    undefined,{resume,accepted:vi.fn(),finished:vi.fn(),expired:vi.fn()})).rejects.toMatchObject({name:'AbortError'})
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(fetcher).toHaveBeenCalledWith(expect.any(String),expect.objectContaining({headers:expect.objectContaining({
    'x-action':'poll','x-scan':resume.id
  })}))
})
