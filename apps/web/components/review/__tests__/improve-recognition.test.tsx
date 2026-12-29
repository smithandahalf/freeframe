import {fireEvent,render,screen} from '@testing-library/react'
import {expect,it,vi} from 'vitest'
import {ImproveRecognition} from '../improve-recognition'
import {decisionCandidate,library,recognitionQueue,reviewed,type Decision} from '@/lib/recognition'
import type {Candidate} from '@/lib/cast-evidence'

vi.mock('@/stores/review-store',()=>({useReviewStore:()=>vi.fn()}))
const voice:Candidate={id:'V0',name:'Pilot',suggestion:'Pilot',linked:false,rank:4,manual:false,
  voice:true,reason:'Voice overlaps 2 lines',photo:undefined,ref:{kind:'voice',group:0,id:'a'.repeat(32)},
  rows:[{id:'V0',start:1,end:3,speaking:true}]}
const face:Candidate={...voice,id:'F0',voice:false,ref:undefined,suggestion:'',name:'',rank:0,
  rows:[{id:'F0',start:5,end:5,speaking:false}]}
it('prioritizes suggestions, keeps a rejection specific to one name, and never overwrites links',()=>{
  const d:Decision={id:'V0',action:'reject',name:'Pilot',at:1}
  expect(recognitionQueue([face,voice],[])[0]).toBe(voice)
  expect(reviewed([voice],[d])[0].suggestion).toBe('')
  expect(reviewed([{...voice,suggestion:'Guard'}],[d])[0].suggestion).toBe('Guard')
  expect(reviewed([{...voice,linked:true}],[d])[0].name).toBe('Pilot')
  expect(recognitionQueue([voice],[{...d,action:'mixed'}])).toEqual([])
  expect(recognitionQueue([voice],[{...d,action:'later'}])).toEqual([])
  expect(recognitionQueue([voice],[{...d,action:'ignore'}])).toEqual([])
  expect(library([{kind:'face',id:'1',name:'Pilot'},{kind:'voice',id:'1',name:'Pilot'},{kind:'voice',id:'2',name:''}]))
    .toEqual([{name:'Pilot',face:1,voice:1}])
})
it('guides one decision at a time, supports undo and requires explicit confirmation',()=>{
  const change=vi.fn(),link=vi.fn(),audition=vi.fn()
  const panel=(history:Decision[])=><ImproveRecognition items={reviewed([voice,face],history)} history={history}
    change={change} link={link} audition={audition} tc={String} names={['Pilot']} busy={false}/>
  const view=render(panel([]))
  fireEvent.click(screen.getByText('Play clip'))
  expect(audition).toHaveBeenCalledWith(1,3,expect.any(Object))
  fireEvent.click(screen.getByText('Not sure'))
  expect(link).not.toHaveBeenCalled()
  view.rerender(panel(change.mock.calls[0][0]))
  expect(screen.getByText('Who is this?')).toBeVisible()
  fireEvent.click(screen.getByText('Review decisions (1)'))
  fireEvent.click(screen.getByText('Undo'))
  expect(change).toHaveBeenLastCalledWith([])
  view.rerender(panel([]))
  fireEvent.click(screen.getByText('Confirm Pilot'))
  expect(link).toHaveBeenCalledExactlyOnceWith(voice,'Pilot')
})

it('omits just the selected occurrence and separates whole-group choices',()=>{
  const change=vi.fn()
  const rows=[1,4,7].map(start=>({id:'F0',start,end:start+.5,speaking:false}))
  render(<ImproveRecognition items={[{...face,rows}]} history={[]} change={change}
    link={vi.fn()} audition={vi.fn()} tc={String} names={[]} busy={false}/>)
  fireEvent.click(screen.getByLabelText('Next appearance'))
  fireEvent.click(screen.getByText('Exclude this appearance'))
  expect(change).toHaveBeenCalledWith([expect.objectContaining({id:'F0',action:'omit',sample:[4,4.5]})])
  expect(recognitionQueue([face],change.mock.calls[0][0])).toEqual([face])
  fireEvent.click(screen.getByText('Ignore entire group (3)'))
  fireEvent.click(screen.getByText('Unnamed extra'))
  expect(change).toHaveBeenLastCalledWith([expect.objectContaining({id:'F0',action:'ignore',answer:'Unnamed extra'})])
})

it('browses suggestions without recording a decision',()=>{
  const link=vi.fn(),change=vi.fn()
  render(<ImproveRecognition items={[voice,face]} history={[]} change={change} link={link}
    audition={vi.fn()} tc={String} names={['Pilot']} busy={false}/>)
  fireEvent.keyDown(screen.getByRole('group',{name:'Voice 1 clips'}),{key:'ArrowDown'})
  expect(screen.getByText('Who is this?')).toBeVisible()
  fireEvent.keyDown(screen.getByRole('group',{name:'Face 1 appearances'}),{key:'ArrowUp'})
  expect(screen.getByText('Is this Pilot?')).toBeVisible()
  expect(change).not.toHaveBeenCalled()
  expect(link).not.toHaveBeenCalled()
})

it('reopens the exact hidden clip and leaves it ignored on cancel',()=>{
  const d:Decision={action:'omit',id:'V0',sample:[4,6],at:42,name:''}
  const job={asset:'a',project:'p',version:'v',spans:[]}
  const voices=[{group:0,start:4,end:5},{group:0,start:4,end:6}]
  const card=decisionCandidate({job,faces:[],voices,voiceEnabled:true,seconds:8,schema:1},{},[d],d)!
  expect(card.rows).toHaveLength(1)
  expect(card.rows[0].clip).toBe(voices[1])
  const change=vi.fn(),correct=vi.fn(),audition=vi.fn()
  render(<ImproveRecognition items={[]} history={[d]} inspect={()=>card} correct={correct} change={change}
    link={vi.fn()} names={['Pilot']} audition={audition} tc={String} busy={false}/>)
  fireEvent.click(screen.getByText('Review decisions (1)'))
  fireEvent.click(screen.getByText(/Voice 1 · Ignored/))
  fireEvent.click(screen.getByText('Play clip'))
  expect(audition).toHaveBeenCalledWith(4,6,expect.any(Object))
  fireEvent.click(screen.getByText('Identify voice'))
  fireEvent.click(screen.getByText('Cancel'))
  expect(correct).not.toHaveBeenCalled()
  expect(change).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Undo decision'))
  expect(change).toHaveBeenCalledWith([])
})
