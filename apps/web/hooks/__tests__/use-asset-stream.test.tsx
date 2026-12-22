import * as React from 'react'
import { SWRConfig } from 'swr'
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

/** One page's shared answers, asked again whenever something opens. */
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
        return { main, quick }
      },
      { wrapper, initialProps: { look: false } },
    )
    await waitFor(() => expect(both.result.current.main).toContain('token=1'))
    const seen = new Set<string | null>()
    both.rerender({ look: true })
    seen.add(both.result.current.main)
    await waitFor(() => expect(both.result.current.quick).not.toBeNull())
    await act(async () => {
      window.dispatchEvent(new Event('online')) // the connection back: asked again too
      await new Promise((r) => setTimeout(r, 50))
    })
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
      const both = renderHook(
        ({ look }: { look: boolean }) => {
          const main = useAssetStream(streamPath('a', 'v9'))
          useAssetStream(look ? streamPath('a', 'v9') : null)
          return main
        },
        { wrapper: page(), initialProps: { look: false } },
      )
      await waitFor(() => expect(both.result.current).toContain('token=1'))
      clock.mockReturnValue(start + 13 * 60 * 60 * 1000)
      await act(async () => {
        window.dispatchEvent(new Event('online')) // asked again, as an opening player does
        both.rerender({ look: true })
        await new Promise((r) => setTimeout(r, 50))
      })
      await waitFor(() => expect(both.result.current).toContain('token=2'))
    } finally {
      clock.mockRestore()
    }
  })

  it('no film, no request', () => {
    expect(renderHook(() => useAssetStream(null), { wrapper: page() }).result.current).toBeNull()
    expect(get).not.toHaveBeenCalled()
  })
})
