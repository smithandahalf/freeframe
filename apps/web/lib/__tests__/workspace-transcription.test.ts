// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/workspace-transcription/route'
import { api } from '../api'
vi.mock('../auth',()=>({getAccessToken:()=> 'test',refreshAccessToken:vi.fn()}))
vi.mock('../server-api',()=>({INTERNAL_API_URL:'http://api:8000'}))
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs()})
const args={asset:'11111111-1111-1111-1111-111111111111',version:'22222222-2222-2222-2222-222222222222',language:'en',fresh:false}
const request=(body:unknown=args,authorization='Bearer test')=>new Request('https://private.invalid/api/workspace-transcription',{
  method:'POST',headers:{authorization,'content-type':'application/json','x-forwarded-host':'private.invalid',cookie:'test=1'},body:JSON.stringify(body)
})

it('routes only preview transcription starts internally and keeps browser-specific storage out of worker requests',async()=>{
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','/workspace-preview')
  const mock=vi.fn().mockResolvedValue(Response.json({status:'queued'},{status:202}))
  vi.stubGlobal('fetch',mock)
  await api.post('/workspace-transcription',args)
  expect(mock.mock.calls[0][0]).toBe('/workspace-preview/api/workspace-transcription')
  mock.mockResolvedValueOnce(Response.json({status:'queued'},{status:202}))
  expect((await POST(request())).status).toBe(202)
  expect(mock.mock.calls[1]).toEqual(['http://api:8000/assets/'+args.asset+'/versions/'+args.version+'/transcript',{
    method:'POST',headers:{authorization:'Bearer test','content-type':'application/json'},
    body:JSON.stringify({language:'en',fresh:false}),cache:'no-store',redirect:'error',signal:expect.anything()
  }])
})
it('rejects invalid routes, unsigned calls and invalid fresh flags and preserves editor denials',async()=>{
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','')
  const mock=vi.fn().mockResolvedValue(Response.json({detail:'denied'},{status:403}))
  vi.stubGlobal('fetch',mock)
  expect((await POST(request())).status).toBe(404)
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','/workspace-preview')
  expect((await POST(request(args,''))).status).toBe(401)
  expect((await POST(request({...args,version:'../other'}))).status).toBe(400)
  expect((await POST(request({...args,fresh:'false'}))).status).toBe(400)
  expect(mock).not.toHaveBeenCalled()
  expect((await POST(request())).status).toBe(403)
  expect(mock).toHaveBeenCalledTimes(1)
})
