import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ShotPreview } from '../shot-preview'

vi.mock('@/hooks/use-video-player', () => ({
  useVideoPlayer: () => ({ videoRef: { current: null }, isPlaying: false, isLoading: false }),
}))
vi.mock('swr', () => ({ default: () => ({ data: undefined }) }))

const pct = (el: HTMLElement) => parseFloat(el.style.left)

describe('ShotPreview frame marks', () => {
  it('puts In at the start of the first frame, Out at the end of the last, and the frame on screen as a block between', () => {
    // 10 frames at 24 fps from frame 48: start is half a frame in (shotSeconds).
    const f = 1 / 24
    render(
      <ShotPreview
        assetId="a"
        versionId={undefined}
        src="x.mp4"
        shot={{ key: 's', title: 'S', start: 2 + f / 2, end: 2 + 10 * f }}
        onClose={() => {}}
        handles={4}
        pad={4 * f}
      />,
    )
    const inMark = pct(screen.getByTestId('preview-in'))
    const outMark = pct(screen.getByTestId('preview-out'))
    const frame = screen.getByTestId('preview-frame')
    // Padding of 4 frames either side of 10: 18 frames on the bar.
    expect(inMark).toBeCloseTo((4 / 18) * 100, 3)
    expect(outMark).toBeCloseTo((14 / 18) * 100, 3)
    // Opening on the first frame: its block starts exactly at In, one frame wide.
    expect(pct(frame)).toBeCloseTo(inMark, 3)
    expect(parseFloat(frame.style.width)).toBeCloseTo((1 / 18) * 100, 3)
  })
})
