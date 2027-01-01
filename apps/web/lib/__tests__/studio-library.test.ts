// @vitest-environment node
import { afterEach,expect,it,vi } from 'vitest'
import { POST } from '@/app/api/character-scan/route'
import { pair } from '../character-scan'
import { enroll,studioLibrary,Unavailable,type LibraryStatus } from '../studio-library'

vi.mock('../auth',()=>({getAccessToken:()=> 'test'}))
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs()})
const ref={kind:'voice' as const,id:'a'.repeat(32)}
const revision='1'.repeat(32)
const empty={revision,references:[]}
it.each(['status','confirm','suspend','resume','forget'] as const)('exchanges %s through the actual preview relay, never serving a legacy worker',async action=>{
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','/workspace-preview')
  const connection=await pair(Buffer.alloc(32,7).toString('base64'))
  const {channel,key}=connection
  const result={revision,references:[{...ref,state:'confirmed'}]}
  const url='https://example.invalid/api/character-scan'
  function relay(headers:Headers,body?:Blob){
    if(body)headers.set('content-length',String(body.size))
    return POST(new Request(url,{method:'POST',headers,body}))
  }
  vi.stubGlobal('fetch',async(url:string,options:RequestInit)=>{
    if(url.endsWith('/auth/me'))return new Response('{}')
    expect(url).toBe('/workspace-preview/api/character-scan')
    const headers=new Headers(options.headers)
    const response=await relay(headers,options.body as Blob)
    if(headers.get('x-action')==='library-start'){
      const id=headers.get('x-scan')!
      const claim=new Headers({'x-action':'claim','x-channel':channel})
      expect((await relay(claim)).status).toBe(204)
      claim.set('x-character-library','2')
      const bytes=new Uint8Array(await (await relay(claim)).arrayBuffer())
      const decoded=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData:Buffer.from('request:'+id)},key,bytes.slice(12))
      expect(JSON.parse(Buffer.from(decoded).toString())).toEqual({library:{project:'p',action,...(action==='status'?{}:{revision,references:[ref]})}})
      const iv=crypto.getRandomValues(new Uint8Array(12))
      const body=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:Buffer.from('result:'+id)},key,Buffer.from(JSON.stringify(result)))
      expect((await relay(new Headers({'x-action':'complete','x-channel':channel,'x-scan':id}),new Blob([iv,body]))).status).toBe(204)
    }
    return response
  })
  const withName={...ref,name:'Local only'}
  expect(await studioLibrary(connection,'p',action==='status'?undefined:{action,revision,references:[withName]})).toEqual(result)
})
it('skips paused references and retries only atomic rejections, using fresh revisions',async()=>{
  const refs=['a','b','c','d'].map(c=>({...ref,id:c.repeat(32)}))
  const initial:LibraryStatus={...empty,references:[{...refs[3],state:'suspended'}]}
  let current=revision
  const result=await enroll(initial,refs,async u=>{
    expect(u.revision).toBe(current)
    expect(u.references).not.toContain(refs[3])
    if(u.references.includes(refs[1]))throw new Unavailable()
    current+='1'
    return {...initial,revision:current}
  })
  expect(result.missing).toBe(1)
  expect(current.length).toBe(34)
  const failed=vi.fn().mockRejectedValue(Error('stale'))
  await expect(enroll(initial,refs,failed)).rejects.toThrow('stale')
  expect(failed).toHaveBeenCalledTimes(1)
})
