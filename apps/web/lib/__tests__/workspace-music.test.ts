// @vitest-environment node
import {afterEach,expect,it,vi} from 'vitest'
import {api} from '../api'
import {POST} from '@/app/api/workspace-music/route'

vi.mock('../auth',()=>({getAccessToken:()=> 'test',refreshAccessToken:vi.fn()}))
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs()})

it('routes the project file commit through preview only and retains the normal upload endpoint',async()=>{
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','/workspace-preview')
  const fetcher=vi.fn().mockImplementation(async()=>Response.json({}))
  vi.stubGlobal('fetch',fetcher)
  const asset='11111111-1111-1111-1111-111111111111'
  const upload={slot:'temp',source_name:'Test'}
  const path='/assets/'+asset+'/cue-sheet/music-file'
  await api.post(path+'/upload',{})
  await api.put(path,upload)
  expect(fetcher.mock.calls[0][0]).toContain(path+'/upload')
  expect(fetcher.mock.calls[1][0]).toBe('/workspace-preview/api/workspace-music')
  expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({action:'upload',asset,upload})
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','')
  await api.put(path,upload)
  expect(fetcher.mock.calls[2][0]).toContain(path)
  expect(fetcher.mock.calls[2][1].method).toBe('PUT')
})

it('keeps the music bridge private',async()=>{
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','/workspace-preview')
  vi.stubEnv('FF_WORKSPACE_SPEAKERS','1')
  const fetcher=vi.fn()
  vi.stubGlobal('fetch',fetcher)
  expect((await POST(new Request('https://example.invalid'))).status).toBe(401)
  expect(fetcher).not.toHaveBeenCalled()
})
