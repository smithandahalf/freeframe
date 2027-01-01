// @vitest-environment-options {"url":"https://test/"}
import { act, renderHook, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { beforeEach, expect, it, vi } from 'vitest'
import { useAssetStream } from '../use-asset-stream'

const post = vi.hoisted(() => {
  vi.stubEnv('NEXT_PUBLIC_SECURE_PLAYBACK', '1')
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH', '')
  return vi.fn()
})
vi.mock('@/lib/api', () => ({ api: { post } }))
function open() {
  const cache = new Map()
  return renderHook(() => useAssetStream('/assets/a/stream?version_id=b'), {
    wrapper: ({ children }) => <SWRConfig value={{provider: () => cache, shouldRetryOnError: false}}>{children}</SWRConfig>
  })
}
beforeEach(() => { post.mockReset() })
it('reports a rejected opening without leaking a URL and retries the same cut immediately', async () => {
  post.mockRejectedValueOnce({status:403,detail:'private'}).mockResolvedValue({mp4:true})
  const { result } = open()
  await waitFor(() => expect(result.current.openingError).toBe('Playback access was denied for this cut.'))
  expect(result.current.url).toBeNull()
  act(() => result.current.retryOpening?.())
  await waitFor(() => expect(result.current.url).toBe('https://test/api/workspace-playback/a/b/master.m3u8'))
  expect(result.current.openingError).toBeUndefined()
  expect(post).toHaveBeenCalledTimes(2)
})

it('attaches a missing decoder when renewed access succeeds after the first failure', async () => {
  post.mockRejectedValueOnce({status:503}).mockResolvedValue({mp4:false})
  const { result } = open()
  await waitFor(() => expect(result.current.openingError).toBeTruthy())
  await act(async () => { window.dispatchEvent(new Event('online')) })
  expect(result.current.url).toBe('https://test/api/workspace-playback/a/b/master.m3u8')
  expect(result.current.openingError).toBeUndefined()
})
