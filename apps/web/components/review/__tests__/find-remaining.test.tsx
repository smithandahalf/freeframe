import {useState} from 'react'
import {fireEvent,render,screen,waitFor} from '@testing-library/react'
import {beforeEach,it,expect,vi} from 'vitest'
import {FindRemaining} from '../find-remaining'
import {SampleTools} from '../face-assignment'
import type {Positions} from '@/lib/character-archive'
import type {ReviewFace} from '@/lib/face-review'
import {addFindResult,unmarked} from '@/lib/find-remaining'
import {findFaces,markPosition,still,type Finder} from '@/lib/find-face'
import {indexReport,type Report,type FaceBox} from '@/lib/character-lab'

vi.mock('@/lib/find-face',async original=>({
  ...await original<typeof import('@/lib/find-face')>(),
  still:vi.fn(async(_:Report,at:number)=>({at,jpeg:'/9j/'})),findFaces:vi.fn()
}))
vi.mock('@/lib/face-positions',async original=>({
  ...await original<typeof import('@/lib/face-positions')>(),positionRequest:async()=>({analysis:'scan'})
}))
const box:FaceBox=[.1,.1,.2,.2]
const stable={box,stable:true}
const job={asset:'film',project:'p',version:'v',spans:[]}
const report:Report={job,schema:1,voiceEnabled:true,seconds:9,voices:[{group:1,start:0,end:1}],
  faces:[{group:0,at:1,box},{group:1,at:2},{group:2,at:3},{group:3,at:4},{group:4,at:5}]}
const faces=new Map<string,ReviewFace>()
for(const row of indexReport(report).appearances){
  if(row.speaking||row.id==='F4')continue
  faces.set(row.id,{row,at:row.start,key:row.id,eligible:false,guesses:[]})
}
const finder:Finder={report,connection:{channel:'test',key:{} as CryptoKey},state:null,links:[],wardrobe:{current:new Map(),prior:[]},blocked:false,save:vi.fn()}
let saved:Positions|null=null
function Harness(){
  const [state,store]=useState(saved)
  const [running,run]=useState(false)
  const current={...finder,state,save:async(next:Positions|null)=>{saved=next;store(next)}}
  return <SampleTools.Provider value={{...job,faces,finder:current,names:[],quick:vi.fn()}}>
    <FindRemaining finder={current} faces={faces} tc={String} blocked={false} running={running} setRunning={run}/>
  </SampleTools.Provider>
}
beforeEach(()=>{saved=null;vi.clearAllMocks();vi.mocked(findFaces).mockReset()})

it('checks all gaps serially and opens ambiguous results without repeating a Studio search',async()=>{
  vi.mocked(findFaces).mockResolvedValueOnce([stable]).mockResolvedValueOnce([stable,{box:[.55,.2,.2,.2]}]).mockResolvedValueOnce([])
  render(<Harness/>)
  fireEvent.click(screen.getByText('Find all unmarked faces (3)'))
  await screen.findByText('Search complete.')
  expect(still).toHaveBeenCalledTimes(3)
  expect(saved?.patch?.boxes).toEqual([{index:1,box,automatic:true}])
  fireEvent.click(screen.getByText('Review unresolved (2)'))
  await screen.findByText('Face 2')
  expect(screen.getByText(/Review unresolved · 1 of 2/)).toBeVisible()
  expect(screen.getByText(/Skip it if you’re unsure/)).toBeVisible()
  fireEvent.click(screen.getByText('Skip to next'))
  await screen.findByText(/Review unresolved · 2 of 2/)
  expect(saved?.patch?.boxes).toHaveLength(1)
  fireEvent.click(screen.getByText('Skip to next'))
  fireEvent.click(await screen.findByText('Face 2'))
  fireEvent.click(screen.getByText('Mark face only'))
  await screen.findByText(/No faces found/)
  expect(findFaces).toHaveBeenCalledTimes(3)
  expect(saved?.patch?.boxes[1]).toEqual({index:2,box:[.55,.2,.2,.2],manual:true})
})

it('resumes after leaving without reprocessing saved results',async()=>{
  vi.mocked(findFaces).mockResolvedValueOnce([stable]).mockImplementationOnce(()=>new Promise(()=>{}))
  const view=render(<Harness/>)
  fireEvent.click(screen.getByText('Find all unmarked faces (3)'))
  await waitFor(()=>expect(findFaces).toHaveBeenCalledTimes(2))
  view.unmount()
  expect(vi.mocked(findFaces).mock.calls[1][5].aborted).toBe(true)
  vi.mocked(findFaces).mockResolvedValue([])
  render(<Harness/>)
  fireEvent.click(screen.getByText('Resume face search (2)'))
  await screen.findByText('Search complete.')
  expect(findFaces).toHaveBeenCalledTimes(4)
})

it('does not mark unstable, conflicting or shared frames and keeps undone results out of the queue',async()=>{
  const gap=unmarked(report,faces,null).todo[0]
  for(const result of [[{box,stable:false}],[{...stable,reference:'other'}],[stable,stable],[]])
    expect(addFindResult(finder,'scan',gap,result).patch?.boxes).toEqual([])
  const shared=unmarked({...report,faces:[...report.faces,{at:2,group:8}]},faces,null).todo[0]
  expect(addFindResult(finder,'scan',shared,[stable]).patch?.boxes).toEqual([])
  const marked=addFindResult(finder,'scan',gap,[stable])
  const undone=await markPosition(report,gap.entry.row,2,marked,null)
  expect(unmarked(report,faces,undone).review).toEqual([gap])
  expect(unmarked(report,faces,undone).todo).toHaveLength(2)
})
