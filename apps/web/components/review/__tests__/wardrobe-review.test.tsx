import {fireEvent,render,screen,waitFor} from '@testing-library/react'
import {expect,it,vi} from 'vitest'
import {WardrobePass} from '../wardrobe-pass'
import {writeLooks} from '@/lib/character-archive'
import {lookIndex} from '@/lib/wardrobe'
import type {Report} from '@/lib/character-lab'
import type {ReviewFace} from '@/lib/face-review'

vi.mock('../sample-media',()=>({FramePreview:({onReady}:{onReady:()=>void})=><button onClick={onReady}>Load</button>}))
vi.mock('@/lib/character-archive',()=>({writeLooks:vi.fn()}))
const report:Report={schema:1,job:{asset:'film',version:'cut',project:'project',spans:[]},
  seconds:10,voiceEnabled:false,voices:[],faces:[{group:0,at:1,box:[.2,.2,.2,.2]}]}
const face:ReviewFace={key:'F0:1',row:{id:'F0',start:1,end:1,speaking:false,box:report.faces[0].box},
  at:1,eligible:true,guesses:[{name:'Pilot',why:'Scene',visual:true,score:5}]}
const state={revision:'1',looks:[{index:0,outfit:[1]}]}
const props={id:'cut',report,archive:{savedAt:1,key:{} as CryptoKey},rows:[face.row],state,
  faces:new Map([[face.key,face]]),wardrobe:{current:lookIndex(report,state.looks),prior:[]},names:['Pilot','Guide'],
  tc:String,refresh:vi.fn(),assign:vi.fn(async()=>true)}
it('requires the image and an explicit single appearance choice',async()=>{
  render(<WardrobePass {...props}/>)
  fireEvent.click(screen.getByText(/Wardrobe ·/))
  expect(screen.getByText('Confirm face')).toBeDisabled()
  fireEvent.click(screen.getByText('Load'))
  fireEvent.change(screen.getByLabelText('Character at 1'),{target:{value:'Guide'}})
  fireEvent.click(screen.getByText('Save face'))
  await screen.findByText(/assigned to Guide/)
  expect(props.assign).toHaveBeenCalledWith(face,'Guide')
  expect(writeLooks).not.toHaveBeenCalled()
})
it('excludes an ignored outfit from recognition and restores it without changing the face',async()=>{
  const assign=vi.fn()
  const view=render(<WardrobePass {...props} assign={assign}/>)
  fireEvent.click(screen.getByText(/Wardrobe ·/))
  fireEvent.click(screen.getByText('Ignore outfit'))
  await screen.findByText(/Outfit ignored/)
  const next=vi.mocked(writeLooks).mock.calls[0][3]!
  expect(lookIndex(report,next.looks).size).toBe(0)
  view.rerender(<WardrobePass {...props} state={next} wardrobe={{current:new Map(),prior:[]}} assign={assign}/>)
  fireEvent.change(screen.getByLabelText('Outfit status'),{target:{value:'Ignored'}})
  fireEvent.click(screen.getByText('Restore outfit'))
  await waitFor(()=>expect(writeLooks).toHaveBeenCalledTimes(2))
  expect(lookIndex(report,vi.mocked(writeLooks).mock.calls[1][3]!.looks).size).toBe(1)
  expect(assign).not.toHaveBeenCalled()
})
