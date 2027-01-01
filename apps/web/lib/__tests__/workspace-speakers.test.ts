// @vitest-environment node
import {afterEach,expect,it,vi} from 'vitest'
import {POST} from '@/app/api/workspace-speakers/route'
import {approveSpeakers} from '../workspace-speakers'

vi.mock('../auth',()=>({getAccessToken:()=> 'test',refreshAccessToken:vi.fn()}))
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals()})
const items=[{index:0,speaker:'Guide'}]
const body={asset:'a',version:'v',revision:'r1',count:1,assignments:items}
const send=()=>approveSpeakers('a','v','r1',1,items)

it('only forwards signed preview requests to the private service',async()=>{
  const upstream=vi.fn().mockResolvedValue(new Response(null,{status:409}))
  vi.stubGlobal('fetch',upstream)
  const req=()=>new Request('https://example.invalid/api/workspace-speakers',{method:'POST',
    headers:{authorization:'Bearer test','content-type':'application/json'},body:JSON.stringify(body)})
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','')
  expect((await POST(req())).status).toBe(404)
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','/workspace-preview')
  vi.stubEnv('FF_WORKSPACE_SPEAKERS','1')
  expect((await POST(new Request('https://example.invalid'))).status).toBe(401)
  expect(upstream).not.toHaveBeenCalled()
  expect((await POST(req())).status).toBe(409)
  expect(upstream).toHaveBeenCalledWith('http://freeframe-workspace-speakers:8000/approve',
    expect.objectContaining({method:'POST',redirect:'error',headers:{authorization:'Bearer test','content-type':'application/json'}}))
})
it('sends a single revision and verifies the entire response',async()=>{
  const result={status:'ready',updated_at:'r2',segments:[{speaker:'Guide',speaker_manual:true}]}
  const request=vi.fn().mockResolvedValueOnce(Response.json(result))
    .mockResolvedValueOnce(Response.json({...result,segments:[{}]}))
    .mockResolvedValueOnce(new Response(null,{status:409}))
  vi.stubGlobal('fetch',request)
  expect(await send()).toEqual(result)
  expect(JSON.parse(request.mock.calls[0][1].body)).toEqual(body)
  await expect(send()).rejects.toThrow('verify')
  await expect(send()).rejects.toThrow('Nothing was saved')
  expect(request).toHaveBeenCalledTimes(3)
})
