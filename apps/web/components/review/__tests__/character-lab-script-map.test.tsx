import { render, screen } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { beforeEach, expect, it, vi } from 'vitest'
import { CharacterLab } from '../character-lab'

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('@/lib/api', () => ({ api: { get, post } }))
vi.mock('@/lib/vfx', () => ({ usePictureRate: () => 24 }))
vi.mock('@/lib/character-session', () => ({ useLab: () => null }))
vi.mock('../studio-review', () => ({ StudioReview: () => null }))
vi.mock('@/stores/auth-store', () => ({ useAuthStore: () => 'editor' }))
vi.mock('@/stores/review-store', () => ({ useReviewStore: () => -1 }))

function openScreenplay() {
  render(<SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
    <CharacterLab initialView="Screenplay" project="project" asset="film" version="cut"
      revision="1" segments={[]} close={vi.fn()} approve={vi.fn()} audition={vi.fn()} canSave={false} />
  </SWRConfig>)
}

beforeEach(() => { get.mockReset(); post.mockClear() })

it('uses only the current cut’s saved map when Continuity belongs to another version', async () => {
  get.mockResolvedValueOnce({ version_id: 'old', rows: [{ number: '99' }] })
    .mockResolvedValueOnce({ status: 'ready', scenes: [
      { id: 'B3', status: 'in_cut', heading: 'EXT. LAKE', start: 5, end: 10 },
      { id: 'A4', status: 'not_in_cut', heading: 'INT. ROOM', start: null, end: null },
    ] })
  openScreenplay()
  expect(await screen.findByText(/EXT. LAKE/)).toBeInTheDocument()
  expect(screen.queryByText(/INT. ROOM/)).toBeNull()
  expect(get).toHaveBeenLastCalledWith('/assets/film/versions/cut/transcript/script-map')
  expect(post).not.toHaveBeenCalled()
})

it('keeps matching Continuity rows without fetching a map', async () => {
  get.mockResolvedValueOnce({ version_id: 'cut', rows: [
    { id: 'row', start: 2, end: 6, number: '7', location: 'STATION' },
  ] })
  openScreenplay()
  expect(await screen.findByText(/STATION/)).toBeInTheDocument()
  expect(get).toHaveBeenCalledTimes(1)
  expect(post).not.toHaveBeenCalled()
})
