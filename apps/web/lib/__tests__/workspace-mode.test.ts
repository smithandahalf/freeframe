// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { afterEach, expect, it, vi } from 'vitest'
import { workspaceEnabled, workspaceService } from '../workspace-mode'
import { api } from '../api'
import { POST } from '@/app/api/workspace-characters/route'
vi.mock('../auth', () => ({ getAccessToken: () => 'test', refreshAccessToken: vi.fn() }))
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

it.each([
  ['/workspace-preview', '0', true],
  ['', '1', true],
  ['', '0', false],
  ['/other', '1', false],
] as const)('selects Workspace at "%s" with switch %s', (base, flag, active) => {
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH', base)
  vi.stubEnv('NEXT_PUBLIC_WORKSPACE', flag)
  expect(workspaceEnabled()).toBe(active)
  for (const path of ['/character-scan', '/workspace-characters', '/workspace-speakers',
    '/workspace-music', '/workspace-transcription', '/workspace-playback'] as const) {
    expect(workspaceService(path)).toBe(base + '/api' + path)
  }
})

it('routes the root UI to its own authenticated service with preview offline', async () => {
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH', '')
  vi.stubEnv('NEXT_PUBLIC_WORKSPACE', '1')
  vi.stubEnv('FF_WORKSPACE_SPEAKERS', '1')
  const mock = vi.fn().mockImplementation(async () => Response.json({}))
  vi.stubGlobal('fetch', mock)
  for (const path of ['/workspace-characters', '/workspace-transcription', '/workspace-music', '/workspace-playback']) {
    await api.post(path, {})
    expect(mock.mock.calls.at(-1)?.[0]).toBe('/api' + path)
  }
  expect((await POST(new Request('https://example.invalid/api/workspace-characters'))).status).toBe(401)
  expect(mock).toHaveBeenCalledTimes(4)
  await POST(new Request('https://example.invalid/api/workspace-characters', {
    method:'POST', headers:{ authorization:'Bearer test','content-type':'application/json' }, body:'{}',
  }))
  expect(mock.mock.calls.at(-1)?.[0]).toBe('http://workspace-private:8000/characters')
})

it('requires protected playback when building Workspace at the official address', () => {
  const config = (workspace:string, secure:string, base = '') => execFileSync(process.execPath,
    ['-e', "require('./next.config.js')"], {
      env: { ...process.env, NEXT_PUBLIC_WORKSPACE:workspace, NEXT_PUBLIC_SECURE_PLAYBACK:secure, NEXT_PUBLIC_BASE_PATH:base },
      stdio:'pipe',
    })
  expect(() => config('1', '0')).toThrow(/NEXT_PUBLIC_SECURE_PLAYBACK/)
  expect(() => config('1', '1')).not.toThrow()
  expect(() => config('0', '0')).not.toThrow()
  expect(() => config('0', '0', '/workspace-preview')).not.toThrow()
})

it('uses the production private service only for an explicitly parallel preview', async () => {
  const { workspaceBackend } = await import('../workspace-mode')
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH', '/workspace-preview')
  vi.stubEnv('FF_PARALLEL_WORKSPACE', '0')
  expect(workspaceBackend()).toBe('http://freeframe-workspace-speakers:8000')
  vi.stubEnv('FF_PARALLEL_WORKSPACE', '1')
  expect(workspaceBackend()).toBe('http://workspace-private:8000')
  expect(workspaceService('/workspace-playback')).toBe('/workspace-preview/api/workspace-playback')
})
