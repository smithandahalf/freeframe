import { Suspense } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { beforeEach, expect, it, vi } from 'vitest'
import ScriptMapPage from '@/app/(dashboard)/projects/[id]/assets/[assetId]/script-map/page'
import { api } from '@/lib/api'

const state = vi.hoisted(() => ({ now: { status: 'failed', scenes: [], error: 'Cut off' } as Record<string, unknown> }))
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams('v=cut&s=pickup,draft') }))
vi.mock('@/components/editorial/use-tracker-crumbs', () => ({ useTrackerCrumbs: () => {} }))
vi.mock('@/components/review/smart-cleanup', () => ({ useAiStatus: () => ({ data: { enabled: true } }) }))
vi.mock('@/lib/api', () => ({
  api: {
    get: async (url: string) => {
      if (url.endsWith('/assets')) return [{ id: 'draft', name: 'Second Draft' }, { id: 'pickup', name: 'Pickups May' }]
      if (url.endsWith('/screenplays')) return []
      return state.now
    },
    post: vi.fn(async () => ({ status: 'running', scenes: [], completed: 40, total: 123 })),
  },
}))

const open = async () => {
  const params = Promise.resolve({ id: 'project', assetId: 'film' })
  await act(async () => { render(<SWRConfig value={{ provider: () => new Map() }}>
    <Suspense><ScriptMapPage params={params} /></Suspense>
  </SWRConfig>) })
  await screen.findByRole('option', { name: 'Second Draft' })
}
const URL = '/assets/film/versions/cut/transcript/script-map'

beforeEach(() => {
  vi.mocked(api.post).mockClear()
  state.now = { status: 'failed', scenes: [], error: 'Cut off' }
})

it('takes the script called Pickups for pickups, though it was picked first', async () => {
  await open()
  fireEvent.click(screen.getByRole('button', { name: 'Map scenes' }))
  expect(api.post).toHaveBeenCalledWith(URL, { script_asset_ids: ['draft', 'pickup'], roles: ['original', 'pickups'] })
  expect(await screen.findByText(/40 of 123 answered/)).toBeInTheDocument()
})

it('maps with the original and the roles the user picks', async () => {
  await open()
  fireEvent.change(screen.getByLabelText(/Original screenplay/), { target: { value: 'pickup' } })
  fireEvent.change(screen.getByLabelText(/B · Second Draft/), { target: { value: 'revision' } })
  fireEvent.click(screen.getByRole('button', { name: 'Map scenes' }))
  expect(api.post).toHaveBeenCalledWith(URL, { script_asset_ids: ['pickup', 'draft'], roles: ['original', 'revision'] })
})

const made = { script_ids: ['draft', 'pickup'], roles: ['original', 'pickups'], scripts: ['Second Draft', 'Pickups May'], scenes: [], total: 123 }

it('goes on with a map that stopped, and says what is saved', async () => {
  state.now = { ...made, status: 'failed', completed: 80, error: 'Claude is busy' }
  await open()
  expect(screen.getByText(/80 of 123 scenes are saved/)).toBeInTheDocument()
  fireEvent.click(await screen.findByRole('button', { name: 'Resume mapping' }))
  expect(api.post).toHaveBeenCalledWith(URL, { script_asset_ids: ['draft', 'pickup'], roles: ['original', 'pickups'] })
})

it('asks about every scene again only when told to', async () => {
  state.now = { ...made, status: 'ready', completed: 123 }
  await open()
  fireEvent.click(await screen.findByRole('button', { name: 'Map again' }))
  expect(api.post).toHaveBeenCalledWith(URL, { script_asset_ids: ['draft', 'pickup'], roles: ['original', 'pickups'], fresh: true })
})
