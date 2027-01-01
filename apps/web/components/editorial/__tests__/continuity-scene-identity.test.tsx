import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { expect, it, vi } from 'vitest'
import { ContinuitySheet } from '../continuity-sheet'

const { put } = vi.hoisted(() => ({ put: vi.fn() }))
vi.mock('@/lib/api', () => ({ api: { get: vi.fn(), put } }))
vi.mock('@/lib/collab', () => ({ useCollab: () => null }))
vi.mock('@/lib/character-session', () => ({ useLab: () => null }))
vi.mock('@/lib/vfx', () => ({ useSourceBase: () => null }))
vi.mock('@/hooks/use-entry-center', () => ({ useEntryCenter: () => null }))
vi.mock('@/components/editorial/workspace-player', () => ({ WorkspacePlayer: () => null }))
vi.mock('@/components/editorial/vfx-thumb', () => ({ VfxThumb: () => null }))

function open(canEdit: boolean) {
  const blank = { id: 'a', number: '', by: {}, start: 0, end: 10, location: 'Station', characters: [],
    description: '', notes: '', int_ext: '', dn: '', script_key: null }
  const saved = { ...blank, id: 'b', start: 10, end: 20, number: '80X', by: { number: 'you' } }
  const sheet = { version_id: 'cut', rows: [blank, saved], shots: [], has: { aaf: true }, cast: [], duration: 20, job: {} }
  const fallback = {
    '/assets/film/continuity/sheet': sheet,
    '/assets/film/vfx': { import: { version_id: 'cut', fps: 24, start_frame: 0,
      cut_points: [0, 120, 240, 360], cut_clips: ['18-1', '18-2', '80-1', '80-2'] } },
    '/assets/film/versions/cut/transcript': { status: 'ready', segments: [{ start: 1, end: 19 }] },
  }
  put.mockReset().mockImplementation(async (_key, { rows }) => ({ ...sheet, rows }))
  render(<SWRConfig value={{ provider: () => new Map(), fallback, revalidateOnMount: false }}>
    <ContinuitySheet projectId="project" assetId="film" canEdit={canEdit} />
  </SWRConfig>)
  return saved
}

it('saves only an accepted number and preserves a manual number', async () => {
  const saved = open(true)
  expect(put).not.toHaveBeenCalled()
  expect(screen.queryByText(/AAF 80/)).toBeNull()
  fireEvent.click(screen.getByText('AAF 18 · strong'))
  fireEvent.click(screen.getByText('Use 18'))
  await waitFor(() => expect(put).toHaveBeenCalledWith('/assets/film/continuity/sheet', {
    rows: [expect.objectContaining({ number: '18', by: { number: 'you' } }), saved],
  }), { timeout: 3000 })
})

it('does not offer a write to a viewer', () => {
  open(false)
  expect(screen.getByText('AAF 18 · strong')).toBeInTheDocument()
  expect(screen.queryByText('Use 18')).toBeNull()
  expect(put).not.toHaveBeenCalled()
})
