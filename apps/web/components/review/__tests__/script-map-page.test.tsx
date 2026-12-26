import { Suspense } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { expect, it, vi } from 'vitest'
import ScriptMapPage from '@/app/(dashboard)/projects/[id]/assets/[assetId]/script-map/page'
import { api } from '@/lib/api'

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams('v=cut&s=pickup,green') }))
vi.mock('@/components/editorial/use-tracker-crumbs', () => ({ useTrackerCrumbs: () => {} }))
vi.mock('@/components/review/smart-cleanup', () => ({ useAiStatus: () => ({ data: { enabled: true } }) }))
vi.mock('@/lib/api', () => ({
  api: {
    get: async (url: string) => {
      if (url.endsWith('/assets')) return [{ id: 'green', name: 'GREEN' }, { id: 'pickup', name: 'Pickups 1107' }]
      if (url.endsWith('/screenplays')) return []
      return { status: 'failed', scenes: [], error: 'Cut off' }
    },
    post: vi.fn(async () => ({ status: 'running', scenes: [], completed: 40, total: 123 })),
  },
}))

it('sends GREEN first even when pickups were selected first and shows progress', async () => {
  const params = Promise.resolve({ id: 'project', assetId: 'film' })
  await act(async () => { render(<SWRConfig value={{ provider: () => new Map() }}>
    <Suspense><ScriptMapPage params={params} /></Suspense>
  </SWRConfig>) })
  await screen.findByRole('option', { name: 'GREEN' })
  fireEvent.change(screen.getByLabelText(/Original screenplay/), { target: { value: 'green' } })
  fireEvent.change(screen.getByLabelText(/B · Pickups 1107/), { target: { value: 'pickups' } })
  fireEvent.click(screen.getByRole('button', { name: 'Map scenes' }))
  expect(api.post).toHaveBeenCalledWith('/assets/film/versions/cut/transcript/script-map',
    { script_asset_ids: ['green', 'pickup'], roles: ['original', 'pickups'] })
  expect(await screen.findByText(/40 of 123 answered/)).toBeInTheDocument()
})
