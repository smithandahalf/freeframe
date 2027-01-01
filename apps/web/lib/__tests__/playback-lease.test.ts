// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { POST } from '../../app/api/workspace-playback/route'
import { GET } from '../../app/api/workspace-playback/[...path]/route'

const asset = 'a1111111-1111-1111-1111-111111111111'
const version = 'b2222222-2222-2222-2222-222222222222'
const path = '/workspace-preview/api/workspace-playback/'
const origin = 'https://review.test'
const proxy = vi.fn()
beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','/workspace-preview')
  vi.stubEnv('NEXT_PUBLIC_SECURE_PLAYBACK','1')
  vi.stubEnv('FF_WORKSPACE_SPEAKERS','1')
  vi.stubGlobal('fetch',proxy)
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetAllMocks() })
function request(id = asset) {
  const body = JSON.stringify({asset:id,version})
  return new Request(origin+path, {method:'POST', body,
    headers:{ authorization:'Bearer example', 'content-length':String(body.length) }})
}
it('only sends a scoped, short-lived HTTP-only cookie and the MP4 availability', async () => {
  proxy.mockResolvedValue(Response.json({mp4:true}, {headers:{'x-playback-ticket':'secret'}}))
  const response = await POST(request())
  expect(response.headers.get('set-cookie')).toBe('__Secure-ff-play=secret; Path='+path+asset+'/'+version+'/; Max-Age=300; Secure; HttpOnly; SameSite=Strict')
  expect(response.headers.has('x-playback-ticket')).toBe(false)
  expect(await response.json()).toEqual({mp4:true})
  expect(proxy.mock.calls[0][0]).toBe('http://freeframe-workspace-speakers:8000/playback/'+asset+'/'+version+'/lease')
})
it('rejects malformed ids and unauthenticated playback before proxying', async () => {
  expect((await POST(request('../bad'))).status).toBe(400)
  expect((await GET(new NextRequest(origin+path),{params:Promise.resolve({path:[asset,version,'shot.mp4']})})).status).toBe(401)
  expect(proxy).not.toHaveBeenCalled()
})
it('forwards only range and the ticket, without exposing upstream cookies or locations', async () => {
  proxy.mockResolvedValue(new Response('ab',{status:206,headers:{'Content-Range':'bytes 0-1/45','Set-Cookie':'unrelated','Location':'private'}}))
  const req = new NextRequest(origin+path,{headers:{cookie:'other=value; __Secure-ff-play=secret',range:'bytes=0-1'}})
  const response = await GET(req,{params:Promise.resolve({path:[asset,version,'shot.mp4']})})
  expect(response.status).toBe(206)
  expect(response.headers.get('content-range')).toBe('bytes 0-1/45')
  expect(response.headers.has('location')).toBe(false)
  expect(response.headers.has('set-cookie')).toBe(false)
  expect(Object.fromEntries(proxy.mock.calls[0][1].headers)).toEqual({'x-playback-ticket':'secret',range:'bytes=0-1'})
  expect(proxy.mock.calls[0][1].redirect).toBe('error')
})

it('keeps root leases and media on the official service with the preview offline', async () => {
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH', '')
  vi.stubEnv('NEXT_PUBLIC_WORKSPACE', '1')
  const root = '/api/workspace-playback'
  const key = asset + '/' + version
  const backend = 'http://workspace-private:8000/playback/' + key
  proxy.mockResolvedValueOnce(Response.json({mp4:true}, {headers:{'x-playback-ticket':'ticket'}}))
  const lease = await POST(new Request(origin + root, request()))
  expect(lease.headers.get('set-cookie')).toBe(
    '__Secure-ff-play=ticket; Path=' + root + '/' + key + '/; Max-Age=300; Secure; HttpOnly; SameSite=Strict',
  )
  expect(proxy.mock.calls[0][0]).toBe(backend + '/lease')
  proxy.mockResolvedValueOnce(new Response(null, {status:403}))
  const req = new NextRequest(origin + root + '/' + key + '/0/seg_000.m4s', {
    headers: {cookie:'__Secure-ff-play=ticket'},
  })
  const response = await GET(req, {params:Promise.resolve({path:[asset,version,'0','seg_000.m4s']})})
  expect(proxy.mock.calls[1][0]).toBe(backend + '/0/seg_000.m4s')
  expect(response.status).toBe(403)
  expect(response.headers.get('cache-control')).toContain('no-store')
})
