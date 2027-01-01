import { Suspense } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { beforeEach, expect, it, vi } from 'vitest'
import ScriptMapPage from '@/app/(dashboard)/projects/[id]/assets/[assetId]/script-map/page'
import { ScriptMapView } from '../script-map-view'
import { useReviewStore } from '@/stores/review-store'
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
      if (url.endsWith('/vfx')) return { import: { version_id: 'cut', fps: 24, start_frame: 86400,
        cut_points: [86400, 86520, 86640], cut_clips: ['18-1', '18-2', 'Filler'] } }
      if (url.endsWith('/timecode')) return { fps: 24 }
      if (url.endsWith('/versions')) return []
      if (url.endsWith('/transcript')) return { status: 'ready', segments: [{ start: 1, end: 9 }] }
      if (url.endsWith('/continuity/sheet')) return { version_id: 'cut', rows: state.now.continuity ?? [] }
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

const pickup = { id: 'B1', script_index: 1, start: 0, end: 10, heading: 'EXT. PARK', status: 'in_cut',
  characters: [], page: 1, confidence: 0.9 }

it('shows clip evidence beside an unnumbered pickup without changing its map ID', async () => {
  state.now = { ...made, status: 'ready', scenes: [pickup] }
  await open()
  fireEvent.click(await screen.findByText('AAF 18 · strong'))
  expect(screen.getByText('B1')).toBeInTheDocument()
  expect(screen.getByText('18-1 · 18-2')).toBeInTheDocument()
  expect(api.post).not.toHaveBeenCalled()
})

it('uses an editor’s saved Continuity number instead of the competing AAF hint', async () => {
  state.now = { ...made, status: 'ready', scenes: [pickup],
    continuity: [{ start: 0, end: 10, number: '18X', by: { number: 'you' } }] }
  await open()
  expect(await screen.findByText('Continuity · 18X')).toBeInTheDocument()
  expect(screen.queryByText(/AAF 18/)).toBeNull()
})

it('shows a corrected Continuity description separately from the original heading', async()=>{
  state.now={...made,status:'ready',scenes:[pickup],continuity:[
    {start:0,end:10,number:'3',location:'GARDEN',description:'The gate opens.',by:{description:'you'}}]}
  await open()
  expect(await screen.findByText(/GARDEN The gate opens/)).toBeVisible()
  expect(screen.getByText('EXT. PARK')).toBeVisible()
  expect(api.post).not.toHaveBeenCalled()
})

it('returns standalone links to the same version and transcript panel', async () => {
  state.now = { ...made, status: 'ready', scenes: [{ ...pickup, start: 1.125 }] }
  await open()
  const back = '/projects/project/assets/film?panel=transcript&version=cut'
  expect(screen.getByText('Back to video')).toHaveAttribute('href', back)
  expect(screen.getByTitle('Play this scene')).toHaveAttribute('href', back + '&t=1.125')
})

it('plays placed scenes in the existing player and closes without starting another map', async () => {
  const close = vi.fn()
  state.now = { ...made, status: 'ready', scenes: [{ ...pickup, start: 2.25 }] }
  render(<SWRConfig value={{ provider: () => new Map() }}>
    <ScriptMapView projectId="project" assetId="film" versionId="cut" scriptIds={['draft','pickup']} close={close} />
  </SWRConfig>)
  const play = await screen.findByRole('button', { name: /Play scene B1/ })
  fireEvent.click(play)
  expect(useReviewStore.getState().seekTarget).toMatchObject({ time: 2.25, play: true })
  expect(play.closest('li')).toHaveAttribute('aria-current', 'time')
  fireEvent.click(screen.getByRole('button', { name: 'Transcript' }))
  expect(close).toHaveBeenCalledOnce()
  expect(api.post).not.toHaveBeenCalled()
})

it('links to the adjusted Continuity start without rewriting the script estimate', async()=>{
  state.now={...made,status:'ready',scenes:[pickup],continuity:[{start:1,end:10,number:'3'}]}
  await open()
  expect(await screen.findByRole('link',{name:/Continuity range/})).toHaveAttribute('href',expect.stringContaining('&t=1'))
  expect(screen.getByTitle('Play this scene')).toHaveAttribute('href',expect.stringContaining('&t=0'))
  expect(api.post).not.toHaveBeenCalled()
})

it('finds cast and heading together without remapping the script',async()=>{
  state.now={...made,status:'ready',scenes:[{...pickup,characters:['Leo']},{...pickup,id:'B9',heading:'INT. SHOP',characters:['Mia']}]}
  await open()
  const field=await screen.findByLabelText('Search mapped scenes')
  fireEvent.change(field,{target:{value:'leo park'}})
  expect(screen.getByText('EXT. PARK')).toBeVisible()
  expect(screen.queryByText('INT. SHOP')).toBeNull()
  fireEvent.click(screen.getByText('1 found · Clear'))
  expect(screen.getByText('INT. SHOP')).toBeVisible()
  expect(api.post).not.toHaveBeenCalled()
})
