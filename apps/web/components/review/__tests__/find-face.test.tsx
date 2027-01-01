import {fireEvent,render,screen,waitFor} from '@testing-library/react'
import {it,expect,vi} from 'vitest'
import {FaceLocator} from '../find-face'
import {EditSample,SampleTools} from '../face-assignment'
import {type Finder,findFaces,markPosition} from '@/lib/find-face'
import {type ReviewFace} from '@/lib/face-review'
vi.mock('@/lib/find-face',async original=>({
  ...await original<typeof import('@/lib/find-face')>(),
  still:vi.fn(async()=>({at:3,jpeg:'/9j/'})),
  findFaces:vi.fn(async()=>[{box:[.1,.2,.15,.3]},{box:[.6,.2,.15,.3]}]),
  markPosition:vi.fn(async()=>({patch:{boxes:[]}}))
}))

function mount(paired:boolean,details:Partial<ReviewFace>={}){
  const job={asset:'film',project:'p',version:'v',spans:[]}
  const entry:ReviewFace={row:{id:'F1',start:3,end:3,speaking:false},at:3,key:'F1:3',eligible:false,guesses:[],...details}
  const finder:Finder={report:{schema:1,job,seconds:10,faces:[{group:1,at:3}],voices:[],voiceEnabled:false},
    connection:paired?{channel:'test',key:{} as CryptoKey}:undefined,links:[],wardrobe:{current:new Map(),prior:[]},blocked:false,state:null,save:vi.fn()}
  const edit=vi.fn()
  render(<SampleTools.Provider value={{...job,faces:new Map([[entry.key,entry]]),names:[],quick:vi.fn()}}>
    <EditSample.Provider value={edit}><FaceLocator finder={finder} entry={entry} at={3} tc={String}/></EditSample.Provider>
  </SampleTools.Provider>)
  return {finder,entry,edit}
}

it('lets the editor pick a face from a two-shot without auto-saving a name',async()=>{
  const {finder,entry,edit}=mount(true)
  fireEvent.click(screen.getByText('Find face'))
  const second=await screen.findByText('Face 2')
  expect(screen.getByText('Mark face only')).toBeDisabled()
  fireEvent.click(second)
  fireEvent.click(screen.getByText('Mark face only'))
  await waitFor(()=>expect(finder.save).toHaveBeenCalledOnce())
  expect(markPosition).toHaveBeenCalledWith(finder.report,entry.row,3,null,[.6,.2,.15,.3])
  expect(edit).not.toHaveBeenCalled()
})

it('can drag over the loaded still without Studio and identify only this appearance',async()=>{
  vi.mocked(findFaces).mockClear()
  const {finder,entry,edit}=mount(false)
  expect(screen.getByText('Find face')).toBeDisabled()
  fireEvent.click(screen.getByText('Mark manually'))
  const img=await screen.findByAltText('Frame to mark')
  Object.defineProperties(img,{naturalWidth:{value:480},naturalHeight:{value:270}})
  const frame=img.parentElement!
  frame.setPointerCapture=vi.fn()
  frame.getBoundingClientRect=()=>new DOMRect(0,0,400,200)
  fireEvent.pointerDown(frame,{button:0,clientX:100,clientY:50})
  fireEvent.pointerUp(frame,{clientX:200,clientY:150})
  expect(screen.queryByText('Skip to next')).toBeNull()
  expect(screen.getByText(/Choose Cancel/)).toBeVisible()
  fireEvent.click(screen.getByText('Mark face & assign character…'))
  await waitFor(()=>expect(edit).toHaveBeenCalledWith({id:'F1',start:3,only:true}))
  expect(markPosition).toHaveBeenCalledWith(finder.report,entry.row,3,null,[.25,.25,.25,.5])
  expect(findFaces).not.toHaveBeenCalled()
})

it('shows the linked name and reference separately from numbered detections',async()=>{
  mount(true,{anchor:'Guide',photo:{at:2,group:1,jpeg:'/9j/'}})
  fireEvent.click(screen.getByText('Find face'))
  await screen.findByText('Face 2')
  expect(screen.getByText('Find Guide')).toBeVisible()
  expect(screen.getByAltText('Group reference')).toBeVisible()
  expect(screen.getByText('Mark face only')).toBeDisabled()
})
