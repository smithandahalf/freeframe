import { act, render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { HoverVideo } from '../hover-frame'
import { useVideoPlayer } from '@/hooks/use-video-player'

vi.mock('@/hooks/use-video-player', () => ({
  useVideoPlayer: vi.fn(() => ({ videoRef: { current: null } })),
}))

it('opens only on sustained hover at the latest time and unmounts on leave', () => {
  vi.useFakeTimers()
  try {
    const view = (time: number | null) => <HoverVideo src="/film.m3u8" time={time} />
    const { container, rerender } = render(view(1))
    rerender(view(null))
    act(() => vi.advanceTimersByTime(150))
    expect(useVideoPlayer).not.toHaveBeenCalled()
    rerender(view(2))
    act(() => vi.advanceTimersByTime(70))
    rerender(view(3))
    act(() => vi.advanceTimersByTime(30))
    const options = vi.mocked(useVideoPlayer).mock.calls.at(-1)?.[1]
    expect(options).toMatchObject({ detached: true, thumbnail: true })
    expect(options?.startAt?.()).toBe(3)
    expect(container.querySelector('video')).toBeTruthy()
    rerender(view(null))
    expect(container.querySelector('video')).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})
