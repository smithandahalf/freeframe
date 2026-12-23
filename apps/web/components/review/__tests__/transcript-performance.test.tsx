import * as React from 'react'
import { act, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SWRConfig } from 'swr'
import { useReviewStore } from '@/stores/review-store'
import { TranscriptPanel } from '../transcript-panel'

vi.mock('@/components/review/tools-menu', () => ({ OpenWorkspaceButton: () => null }))
vi.mock('@/components/review/smart-cleanup', () => ({ SmartCleanup: () => null }))
vi.mock('@/stores/upload-store', () => ({ useUploadStore: () => [null, null, 0] }))
vi.mock('@/lib/api', () => ({ api: { get: vi.fn() } }))

const speakers = Array.from({ length: 40 }, (_, i) => 'Speaker ' + i)
const segments = Array.from({ length: 2000 }, (_, i) => ({
  text: 'Dialogue ' + i,
  start: i * 3,
  end: i * 3 + 2,
  speaker: speakers[i % speakers.length],
}))

afterEach(() => {
  vi.unstubAllGlobals()
  act(() => { useReviewStore.setState({ playheadTime: 0, seekTarget: null }) })
})

it.each([true, false])('bounds speaker menus and skips same-line renders (standalone=%s)', (keyboard) => {
  vi.stubGlobal('IntersectionObserver', class {
    observe() {}
    disconnect() {}
  })
  const fallback = {
    '/assets/film/versions/v1/transcript': { status: 'ready', segments, speakers, enabled: true },
  }
  const renderCount = vi.fn()
  const { container, getByPlaceholderText } = render(
    <SWRConfig value={{ provider: () => new Map(), fallback, revalidateOnMount: false }}>
      <React.Profiler id="transcript" onRender={renderCount}>
        <TranscriptPanel assetId="film" versionId="v1" canRequest keyboard={keyboard} />
      </React.Profiler>
    </SWRConfig>,
  )
  const menus = () => container.querySelectorAll('select[aria-label="Speaker of this line"]')
  const row = (i: number) => container.querySelector(`[data-seg="${i}"]`)
  expect(menus().length).toBeGreaterThan(0)
  expect(menus().length).toBeLessThan(70)
  act(() => { useReviewStore.getState().setPlayheadTime(1888 * 3) })
  expect(row(1888)).toHaveAttribute('data-selected')
  renderCount.mockClear()
  for (let i = 1; i <= 5; ++i) {
    act(() => { useReviewStore.getState().setPlayheadTime(1888 * 3 + i / 5) })
  }
  expect(renderCount).not.toHaveBeenCalled()
  expect(menus().length).toBeLessThan(70)

  fireEvent.change(getByPlaceholderText('Search the transcript'), { target: { value: 'Dialogue 1999' } })
  expect(menus()).toHaveLength(1)
  fireEvent.click(row(1999)!)
  expect(useReviewStore.getState().seekTarget?.time).toBe(1999 * 3)
})
