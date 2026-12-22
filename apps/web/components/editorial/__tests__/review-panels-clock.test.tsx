/**
 * Review's VFX and Cues panels place the cut's frames in the picture by the
 * same rule as the standalone tools (fork, lib/record-clock): a 24 fps cut
 * from 01:00:00:00, a shot and a cue ten seconds in, against pictures with
 * their own rates and timecode. Clicking the row lands where it should.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { VfxPanel } from '../vfx-panel'
import { CuePanel } from '../cue-panel'
import { useReviewStore } from '@/stores/review-store'
import type { AssetVersion } from '@/types'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/projects/p1/assets/a1',
  useSearchParams: () => new URLSearchParams(),
}))

const imp = {
  file_name: 'NL104.aaf', sequence_name: 'NL104', fps: 24, start_frame: 86400, reels: [], tracks: [],
  shot_count: 1, updated_at: null, frame_offset: 0, cut_points: [86400, 86640, 86400 + 24 * 3600],
}
const shot = {
  key: 's1', shot_id: 'NL104_010', label: 'NL104_010', reel: 1, record_in: 86640, record_out: 86688,
  description: 'Sky replacement', status: 'in_progress', vendor: '', due_date: '', notes: '',
}
const cue = {
  id: 'c1', cue_number: '1M1', reel: 1, source_name: 'Aurora', record_in: 86640, record_out: 86880,
  usage: 'BI', scene: '', notes: '', needs_review: false, title: 'Aurora', composer: 'A. Composer', publisher: '', pro: '',
}

vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<typeof import('@/lib/api')>()),
  api: {
    get: vi.fn(async (path: string) =>
      path === '/assets/a1/vfx'
        ? { import: imp, shots: [shot], columns: [], handles: 8 }
        : path === '/assets/a1/cue-sheet'
          ? { import: imp, cues: [cue] }
          : null,
    ),
    patch: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
}))

class NoIO {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return []
  }
}
vi.stubGlobal('IntersectionObserver', NoIO)

/** The picture on screen: its rate, its own start, its length. */
function picture(fps: number, startFrames: number, hasStart: boolean, duration: number | null = null) {
  useReviewStore.setState({
    tcBase: { fps, startFrames, dropFrame: false, hasStart, sync: 0 },
    currentVersion: { id: 'v1', version_number: 1, files: [{ fps, duration_seconds: duration }] } as unknown as AssetVersion,
    playheadTime: 0,
    seekTarget: null,
  })
}

const wrap = (ui: React.ReactNode) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>
const landed = () => useReviewStore.getState().seekTarget?.time ?? NaN

beforeEach(() => {
  useReviewStore.setState({ seekTarget: null })
})

describe('Review VFX panel', () => {
  const open = async () => {
    render(wrap(<VfxPanel assetId="a1" projectId="p1" versionId="v1" canEdit={false} />))
    fireEvent.click(await screen.findByText('NL104_010'))
  }

  it('true 24, a matching 01:00:00:00 start: ten seconds in (mid-frame)', async () => {
    picture(24, 86400, true)
    await open()
    expect(landed()).toBeCloseTo(10 + 0.5 / 24, 9)
    expect(screen.queryByTestId('clock-note')).toBeNull()
  })

  it('a review copy reset to 00:00:00:00: still ten seconds in, and says so', async () => {
    picture(24, 0, true)
    await open()
    expect(landed()).toBeCloseTo(10 + 0.5 / 24, 9)
    expect(screen.getByTestId('clock-note').textContent).toMatch(/own timecode doesn't match/)
  })

  it('no embedded timecode: ten seconds in', async () => {
    picture(24, 0, false)
    await open()
    expect(landed()).toBeCloseTo(10 + 0.5 / 24, 9)
  })

  it('a 25 fps copy as long as the cut: running time, ten seconds in, and says it is assumed', async () => {
    picture(25, 90000, true, 3600 + 10)
    await open()
    expect(landed()).toBeCloseTo(10 + 0.5 / 24, 9)
    expect(screen.getByTestId('clock-note').textContent).toMatch(/25 fps and the cut 24: placed by running time, assumed/)
  })

  it('a 25 fps copy 4% short: speed-conformed, 9.6 s in', async () => {
    picture(25, 90000, true, 3456 + 5)
    await open()
    expect(landed()).toBeCloseTo(9.6 + 0.5 / 25, 9)
  })

  it('23.976 picture of the "24" AAF: 240 frames of 1001/24000 s', async () => {
    picture(24000 / 1001, 86400, true)
    await open()
    expect(landed()).toBeCloseTo((240.5 * 1001) / 24000, 9)
  })
})

describe('Review Cues panel', () => {
  const open = async () => {
    render(wrap(<CuePanel assetId="a1" projectId="p1" versionId="v1" canEdit={false} />))
    fireEvent.click((await screen.findAllByText(/1M1/))[0])
  }

  it('a review copy reset to 00:00:00:00: ten seconds in', async () => {
    picture(24, 0, true)
    await open()
    expect(landed()).toBeCloseTo(10, 9)
  })

  it('a 25 fps copy from 01:00:00:00 with nothing to say how: running time, flagged', async () => {
    picture(25, 90000, true)
    await open()
    expect(landed()).toBeCloseTo(10, 9)
    expect(screen.getByTestId('clock-note').textContent).toMatch(/assumed/)
  })
})
