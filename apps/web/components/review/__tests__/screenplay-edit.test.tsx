import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { beforeEach, expect, it, vi } from 'vitest'
import { ScreenplayEdit, correctScene, type Correction } from '../screenplay-edit'

const {get,patch,put}=vi.hoisted(()=>({get:vi.fn(),patch:vi.fn(),put:vi.fn()}))
vi.mock('@/lib/api',()=>({api:{get,patch,put}}))
const row={id:'b',number:'2',start:5,end:10,location:'FIELD',description:'Old text',int_ext:'EXT',dn:'DAY',
  by:{description:'claude'},notes:'',characters:[],script_key:null}
const earlier={...row,id:'a',start:0,end:5,number:'1',notes:'Keep'}
const sheet={version_id:'cut',rows:[earlier,row]}
const line={start:3,end:4,speaker:'Guide',text:'Look left.'}
const segments=[line,{...line,start:6,end:7,text:'Now right.'}]
const scene:Correction={kind:'scene',row,sheet,revision:'1'}
const dialogue:Correction={kind:'line',line,index:0,count:2,revision:'1'}
const transcript={updated_at:'1',status:'ready',segments}
const close=vi.fn()
function open(target:Correction){
  render(<SWRConfig value={{provider:()=>new Map()}}><ScreenplayEdit target={target} asset="film" version="cut"
    tc={String} segments={segments} close={close}/></SWRConfig>)
}
beforeEach(()=>{vi.resetAllMocks();put.mockImplementation(async(_,body)=>({...sheet,...body}))})

it('preserves the separate continuity description on heading edits',async()=>{
  get.mockResolvedValue(sheet)
  open(scene)
  expect(screen.queryByLabelText('Description')).toBeNull()
  fireEvent.change(screen.getByLabelText('Location'),{target:{value:'RIVER'}})
  fireEvent.click(screen.getByText('Save scene'))
  await waitFor(()=>expect(put).toHaveBeenCalledWith('/assets/film/continuity/sheet',{
    rows:[earlier,{...row,location:'RIVER',by:{description:'claude',location:'you'}}]}))
  expect(patch).not.toHaveBeenCalled()
})

it('removes the false break only after confirmation, retaining the prior row and both lines',async()=>{
  get.mockResolvedValue(sheet)
  open(scene)
  fireEvent.click(screen.getByText('Remove scene break…'))
  expect(put).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Remove scene break'))
  await waitFor(()=>expect(put).toHaveBeenCalledWith('/assets/film/continuity/sheet',{rows:[{...earlier,end:10}]}))
  expect(patch).not.toHaveBeenCalled()
})

it('can put a heading before the previous line without reordering sheet rows',async()=>{
  get.mockResolvedValueOnce(sheet).mockResolvedValueOnce(transcript)
  open(scene)
  fireEvent.click(screen.getByText('Before previous line'))
  fireEvent.click(screen.getByText('Save scene'))
  await waitFor(()=>expect(put).toHaveBeenCalledWith('/assets/film/continuity/sheet',{
    rows:[{...earlier,end:3},{...row,start:3}]}))
  expect(()=>correctScene(sheet.rows,{...row,start:0},false)).toThrow()
  expect(correctScene([row,earlier],{...row,start:3},false).map(r=>r.id)).toEqual(['b','a'])
})

it('updates a manual speaker and words together',async()=>{
  get.mockResolvedValue(transcript)
  patch.mockResolvedValue({...transcript,updated_at:'2'})
  open(dialogue)
  fireEvent.change(screen.getByLabelText('Speaker'),{target:{value:'Visitor'}})
  fireEvent.change(screen.getByLabelText('Dialogue'),{target:{value:'Look up.'}})
  fireEvent.click(screen.getByText('Save line'))
  await waitFor(()=>expect(patch).toHaveBeenCalledWith('/assets/film/versions/cut/transcript/segments/0',
    {speaker:'Visitor',text:'Look up.',expect_count:2}))
  expect(put).not.toHaveBeenCalled()
})

it('refuses a stale sheet and does not overwrite another editor',async()=>{
  get.mockResolvedValue({...sheet,rows:[row]})
  open(scene)
  expect(screen.queryByLabelText('Description')).toBeNull()
  fireEvent.change(screen.getByLabelText('Location'),{target:{value:'RIVER'}})
  fireEvent.click(screen.getByText('Save scene'))
  expect(await screen.findByRole('alert')).toHaveTextContent('Continuity changed')
  expect(put).not.toHaveBeenCalled()
})
it('refuses a replaced transcript even when the line count matches',async()=>{
  get.mockResolvedValue({...transcript,updated_at:'2'})
  open(dialogue)
  fireEvent.change(screen.getByLabelText('Speaker'),{target:{value:''}})
  fireEvent.click(screen.getByText('Save line'))
  expect(await screen.findByRole('alert')).toHaveTextContent('transcript changed')
  expect(patch).not.toHaveBeenCalled()
})
