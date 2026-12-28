// @vitest-environment node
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
    '/workspace-music', '/workspace-transcription'] as const) {
    expect(workspaceService(path)).toBe(base + '/api' + path)
  }
})

it('routes the root UI to its own authenticated service with preview offline', async () => {
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH', '')
  vi.stubEnv('NEXT_PUBLIC_WORKSPACE', '1')
  vi.stubEnv('FF_WORKSPACE_SPEAKERS', '1')
  const mock = vi.fn().mockImplementation(async () => Response.json({}))
  vi.stubGlobal('fetch', mock)
  for (const path of ['/workspace-characters', '/workspace-transcription', '/workspace-music']) {
    await api.post(path, {})
    expect(mock.mock.calls.at(-1)?.[0]).toBe('/api' + path)
  }
  expect((await POST(new Request('https://example.invalid/api/workspace-characters'))).status).toBe(401)
  expect(mock).toHaveBeenCalledTimes(3)
  await POST(new Request('https://example.invalid/api/workspace-characters', {
    method:'POST', headers:{ authorization:'Bearer test','content-type':'application/json' }, body:'{}',
  }))
  expect(mock.mock.calls.at(-1)?.[0]).toBe('http://workspace-private:8000/characters')
})
