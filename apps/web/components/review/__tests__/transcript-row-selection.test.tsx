/**
 * The transcript's lit rows (fork): one line lit for a plain click or the
 * keys, and a run picked with ⌘/Ctrl- or Shift-click still shown as a run,
 * every line of it, in the shared full-row look.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { TranscriptPanel } from '../transcript-panel'
import { useReviewStore } from '@/stores/review-store'

const segments = [0, 1, 2, 3].map((i) => ({ start: i * 4, end: i * 4 + 3, text: `Line ${i}`, speaker: null }))

vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<typeof import('@/lib/api')>()),
  api: {
    get: vi.fn(async (path: string) =>
      path === '/assets/a1/versions/v1/transcript'
        ? { enabled: true, status: 'ready', segments, language: 'en', model: null, error: null, updated_at: null }
        : path.endsWith('/cleanup')
          ? { status: 'none', suggestions: [] }
          : null,
    ),
    patch: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
  },
}))

function ui() {
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <TranscriptPanel assetId="a1" versionId="v1" canRequest />
    </SWRConfig>
  )
}

const row = (i: number) => screen.getByText(`Line ${i}`).closest('[data-seg]') as HTMLElement
const lit = () => [...document.querySelectorAll('[data-seg][data-selected]')].map((el) => Number(el.getAttribute('data-seg')))

// jsdom has no IntersectionObserver (the panel's Back to playhead uses one).
class NoIO {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return []
  }
}
vi.stubGlobal('IntersectionObserver', NoIO)

beforeEach(() => {
  useReviewStore.setState({ playheadTime: 0 })
})

describe('transcript rows', () => {
  it('a plain click lights that one line, in the shared row look', async () => {
    render(ui())
    await screen.findByText('Line 2')
    fireEvent.click(row(2))
    await waitFor(() => expect(lit()).toEqual([2]))
    expect(row(2).className).toContain('ff-row')
    // No left bar and no separate "playing" lift any more.
    expect(row(2).className).not.toMatch(/before:|bg-white\/\[0\.07\]/)
  })

  it('⌘-click and Shift-click build a run, and every line of it stays lit', async () => {
    render(ui())
    await screen.findByText('Line 0')
    fireEvent.click(row(0))
    fireEvent.click(row(2), { metaKey: true })
    await waitFor(() => expect(lit()).toEqual([0, 2]))
    fireEvent.click(row(3), { shiftKey: true })
    await waitFor(() => expect(lit()).toEqual([0, 2, 3]))
    // Playback moving on doesn't take the run's light away.
    useReviewStore.setState({ playheadTime: 5 })
    await waitFor(() => expect(lit()).toEqual([0, 2, 3]))
  })

  it('a run ⌘-clicked down to one line still shows that line, not the one playing', async () => {
    render(ui())
    await screen.findByText('Line 0')
    fireEvent.click(row(1), { ctrlKey: true })
    fireEvent.click(row(3), { ctrlKey: true })
    fireEvent.click(row(1), { ctrlKey: true })
    useReviewStore.setState({ playheadTime: 0.5 })
    await waitFor(() => expect(lit()).toEqual([3]))
  })
})
