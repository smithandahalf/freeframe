import {expect,it,vi} from 'vitest'
import {render,screen,fireEvent,waitFor} from '@testing-library/react'
import {SWRConfig} from 'swr'
import {MusicBrowser} from '../music-browser'
import {api} from '@/lib/api'

vi.mock('@/stores/auth-store',()=>({useAuthStore:()=> 'owner'}))
vi.mock('@/lib/api',()=>({api:{post:vi.fn()},ApiError:Error}))
vi.mock('../music-bulk-add',()=>({MusicBulkAdd:()=>null}))
vi.mock('../music-files',()=>({MusicFilesCell:()=>null}))
const track={favorite:false,collections:[],suggestions:[],projects:[],source_name:'File',id:'1',title:'Night'}
const data={library:[track,{...track,id:'2',title:'Day',projects:['p']}],projects:[{id:'p',name:'Film',edit:true}],tracks:[{...track,uses:2}]}

it('filters unassigned files, asks before sharing and sends only selected entries',async()=>{
  vi.mocked(api.post).mockResolvedValue(data)
  const confirm=vi.spyOn(window,'confirm').mockReturnValue(false)
  render(<SWRConfig value={{provider:()=>new Map()}}><MusicBrowser/></SWRConfig>)
  fireEvent.click(await screen.findByRole('button',{name:/Unassigned/}))
  expect(screen.queryByDisplayValue('Day')).toBeNull()
  fireEvent.click(screen.getByLabelText('Select Night'))
  fireEvent.change(screen.getByLabelText('Assign to project'),{target:{value:'p'}})
  fireEvent.click(screen.getByText('Add to Film'))
  expect(api.post).toHaveBeenCalledTimes(1)
  confirm.mockReturnValue(true)
  fireEvent.click(screen.getByText('Add to Film'))
  await waitFor(()=>expect(api.post).toHaveBeenCalledWith('/workspace-music',{action:'assign',project:'p',ids:['1']}))
  await screen.findByText('Added to Film')
  confirm.mockRestore()
})

it('protects cues and shows project fields',async()=>{
  vi.mocked(api.post).mockResolvedValue(data)
  render(<SWRConfig value={{provider:()=>new Map()}}><MusicBrowser shared project="p" asset="a"/></SWRConfig>)
  expect(await screen.findByLabelText('Select Night')).toBeDisabled()
  expect(screen.getByText('Usage fee')).toBeVisible()
  expect(screen.getByText('Clearance')).toBeVisible()
})

it('combines words from separate music fields and clears the search',async()=>{
  vi.mocked(api.post).mockResolvedValue(data)
  render(<SWRConfig value={{provider:()=>new Map()}}><MusicBrowser/></SWRConfig>)
  await screen.findByLabelText('Select Night')
  fireEvent.change(screen.getByLabelText('Find music'),{target:{value:'FILE night'}})
  expect(screen.queryByLabelText('Select Day')).toBeNull()
  fireEvent.click(screen.getByText('1 found · Clear search'))
  expect(screen.getByLabelText('Select Day')).toBeVisible()
})
