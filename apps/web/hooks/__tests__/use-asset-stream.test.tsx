import * as React from 'react'
import { SWRConfig, useSWRConfig } from 'swr'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'

const get = vi.fn()
vi.mock('@/lib/api', () => ({ api: { get: (...a: unknown[]) => get(...a) } }))

import { streamPath, useAssetStream } from '../use-asset-stream'

let n = 0
beforeEach(() => {
  n = 0
  get.mockReset()
  get.mockImplementation(async () => ({ url: `https://nas.test/master.m3u8?token=${++n}` }))
})

/**
 * The server asked again now, as a player opening half a minute or more after
 * the last one does (SWR answers sooner ones itself, without asking).
 */
async function askAgain(mutate: (key: string) => Promise<unknown>, path: string) {
  const asked = get.mock.calls.length
  await act(async () => {
    await mutate(path)
  })
  expect(get.mock.calls.length).toBe(asked + 1)
}

/** One page's shared answers. */
function page() {
  const cache = new Map()
  return function Page({ children }: { children: React.ReactNode }) {
    return <SWRConfig value={{ provider: () => cache as never, dedupingInterval: 0 }}>{children}</SWRConfig>
  }
}

describe('useAssetStream', () => {
  it('a quick look opening asks again, and the viewer behind keeps its address', async () => {
    const wrapper = page()
    const both = renderHook(
      ({ look }: { look: boolean }) => {
        const main = useAssetStream(streamPath('a', 'v1'))
        const quick = useAssetStream(look ? streamPath('a', 'v1') : null)
        const { mutate } = useSWRConfig()
        return { main, quick, mutate }
      },
      { wrapper, initialProps: { look: false } },
    )
    await waitFor(() => expect(both.result.current.main).toContain('token=1'))
    const seen = new Set<string | null>()
    both.rerender({ look: true })
    seen.add(both.result.current.main)
    await waitFor(() => expect(both.result.current.quick).not.toBeNull())
    await askAgain(both.result.current.mutate, streamPath('a', 'v1'))
    seen.add(both.result.current.main)
    both.rerender({ look: false })
    seen.add(both.result.current.main)
    expect([...seen]).toEqual(['https://nas.test/master.m3u8?token=1'])
  })

  it('another version is another address', async () => {
    const h = renderHook(({ v }: { v: string }) => useAssetStream(streamPath('a', v)), { wrapper: page(), initialProps: { v: 'v1' } })
    await waitFor(() => expect(h.result.current).toContain('token=1'))
    h.rerender({ v: 'v2' })
    expect(h.result.current).toBeNull()
    await waitFor(() => expect(h.result.current).toContain('token=2'))
  })

  it('an address running out is replaced when a new one comes', async () => {
    const clock = vi.spyOn(Date, 'now')
    const start = 1_800_000_000_000
    clock.mockReturnValue(start)
    try {
      const path = streamPath('a', 'v9')
      const h = renderHook(() => ({ url: useAssetStream(path), mutate: useSWRConfig().mutate }), { wrapper: page() })
      await waitFor(() => expect(h.result.current.url).toContain('token=1'))
      clock.mockReturnValue(start + 13 * 60 * 60 * 1000)
      await askAgain(h.result.current.mutate, path)
      await waitFor(() => expect(h.result.current.url).toContain('token=2'))
    } finally {
      clock.mockRestore()
    }
  })

  it('no film, no request', () => {
    expect(renderHook(() => useAssetStream(null), { wrapper: page() }).result.current).toBeNull()
    expect(get).not.toHaveBeenCalled()
  })
})
