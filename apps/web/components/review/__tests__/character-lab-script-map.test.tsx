import { fireEvent, render, screen } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { beforeEach, expect, it, vi } from 'vitest'
import { CharacterLab } from '../character-lab'

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('@/lib/api', () => ({ api: { get, post } }))
vi.mock('@/lib/vfx', () => ({ usePictureRate: () => 24, useSourceBase: () => null }))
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
  expect(get).toHaveBeenCalledWith('/assets/film/versions/cut/transcript/script-map')
  expect(post).not.toHaveBeenCalled()
})

it('keeps matching Continuity rows without fetching a map', async () => {
  get.mockResolvedValueOnce({ version_id: 'cut', rows: [
    { id: 'row', start: 2, end: 6, number: '7', location: 'STATION' },
  ] })
  openScreenplay()
  expect(await screen.findByText(/STATION/)).toBeInTheDocument()
  expect(get).not.toHaveBeenCalledWith('/assets/film/versions/cut/transcript/script-map')
  expect(post).not.toHaveBeenCalled()
})

it('uses the same AAF number in Screenplay and the character scene list', async () => {
  get.mockImplementation(async (url: string) => {
    if (url.endsWith('/sheet')) return { version_id: 'cut', rows: [
      { id: 'row', start: 0, end: 10, number: '', location: 'PARK', characters: [], by: {} },
    ] }
    if (url.endsWith('/vfx')) return { import: { version_id: 'cut', fps: 24, start_frame: 0,
      cut_points: [0, 120, 240], cut_clips: ['18-1', '18-2', 'Filler'] } }
  })
  render(<SWRConfig value={{ provider: () => new Map() }}>
    <CharacterLab initialView="Screenplay" project="project" asset="film" version="cut"
      revision="1" segments={[{ text: 'Hello', start: 2, end: 3, speaker: 'Guide' }]}
      close={vi.fn()} approve={vi.fn()} audition={vi.fn()} canSave={false} />
  </SWRConfig>)
  expect(await screen.findByText('AAF 18 · strong')).toBeInTheDocument()
  fireEvent.click(screen.getByText('Characters'))
  fireEvent.click(screen.getByText('Guide'))
  fireEvent.click(screen.getByText('Scenes 1'))
  expect(screen.getByText('AAF 18 · PARK')).toBeInTheDocument()
  expect(post).not.toHaveBeenCalled()
})

it('reads a verified historical snapshot instead of borrowing another version’s clips', async () => {
  const cut = { asset_id: 'film', version_id: 'cut', id: 'earlier' }
  const picture = { fps: 24, start_frame: 0, cut_points: [0, 120, 240] }
  get.mockImplementation(async (url: string) => {
    if (url.endsWith('/sheet')) return { version_id: 'newer', rows: [] }
    if (url.endsWith('/script-map')) return { status: 'ready', scenes: [
      { id: 'B3', status: 'in_cut', heading: 'EXT. LAKE', start: 0, end: 10 },
    ] }
    if (url === '/assets/film/vfx') return { import: { ...picture, version_id: 'newer', cut_clips: ['91-1', '91-2'] } }
    if (url.endsWith('/edit-history')) return [cut]
    if (url === '/edit-history/earlier/vfx') return { cut, import: { ...picture, cut_clips: ['56-1', '56-2'] } }
  })
  openScreenplay()
  expect(await screen.findByText('AAF 56 · check')).toBeInTheDocument()
  expect(screen.queryByText(/AAF 91/)).toBeNull()
  expect(post).not.toHaveBeenCalled()
})

it('shows missing scenes only when requested and keeps them out of the playable scene menu', async () => {
  get.mockImplementation(async (url:string)=>url.endsWith('/sheet')
    ? {version_id:'cut',rows:[{id:'a',start:1,end:2,number:'1',location:'GARDEN'}]}
    : url.endsWith('/script-map') ? {status:'ready',scenes:[{id:'x',status:'not_in_cut',heading:'EXT. RIVER',start:null,end:null}]} : [])
  openScreenplay()
  expect(await screen.findByText(/GARDEN/)).toBeInTheDocument()
  fireEvent.click(screen.getByText(/Script Map · partial/))
  expect(await screen.findByText(/EXT. RIVER/)).toBeDisabled()
  expect(screen.getByLabelText('Jump to scene').querySelectorAll('option')).toHaveLength(2)
})

it('narrows the scene menu by character without editing the scene sheet',async()=>{
  get.mockImplementation(async (url:string)=>url.endsWith('/sheet')?{version_id:'cut',rows:[
    {id:'a',start:1,end:3,characters:['Pilot'],location:'CABIN'},
    {id:'b',start:4,end:6,characters:['Guide'],location:'TRAIL'},
  ]}:[])
  openScreenplay()
  fireEvent.change(await screen.findByLabelText('Scenes by character'),{target:{value:'Pilot'}})
  const menu=screen.getByLabelText('Jump to scene')
  expect(menu.querySelector('option[value="a"]')).toBeTruthy()
  expect(menu.querySelector('option[value="b"]')).toBeNull()
  expect(post).not.toHaveBeenCalled()
})

it('reads action from the mapped draft when the transcript has no linked script', async () => {
  get.mockImplementation(async (path: string) => {
    if (path.endsWith('/continuity/sheet')) return {version_id:'cut',rows:[]}
    if (path.endsWith('/script-map')) return {status:'ready',script_ids:['draft'],scenes:[
      {id:'A1',script_index:0,n:1,status:'in_cut',heading:'INT. ROOM',start:1,end:5},
    ]}
    if (path.endsWith('/script-actions?mapped=true')) return {placements:{},scenes:[
      {script:'draft',n:1,key:'A',heading:'INT. ROOM',blocks:[{id:'b',text:'A lamp falls.'}]},
    ]}
  })
  openScreenplay()
  expect(await screen.findByText('A lamp falls.')).toBeInTheDocument()
  expect(get).toHaveBeenCalledWith('/assets/film/versions/cut/transcript/script-actions?mapped=true')
})
