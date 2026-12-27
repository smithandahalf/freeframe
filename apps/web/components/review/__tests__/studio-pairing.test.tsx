import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SWRConfig } from 'swr'
import { afterEach, expect, it, vi } from 'vitest'
import { CharacterLab } from '../character-lab'

const { storage, analyze, pair }=vi.hoisted(()=>({storage:vi.fn(async()=>undefined as unknown),analyze:vi.fn(),pair:vi.fn()}))
vi.mock('@/lib/studio-pairing',()=>({studioPairing:storage}))
vi.mock('@/lib/character-scan',()=>({analyze,pair}))
vi.mock('@/lib/api',()=>({api:{get:async()=>({rows:[]})}}))
vi.mock('@/lib/vfx',()=>({usePictureRate:()=>24,useSourceBase:()=>null}))
const session=vi.hoisted(()=>({value:null as unknown}))
vi.mock('@/lib/character-session',()=>({useLab:()=>session.value,replaceLab:(value:unknown)=>{session.value=value}}))
vi.mock('../character-directory',()=>({CharacterDirectory:()=>null}))
vi.mock('@/stores/auth-store',()=>({useAuthStore:Object.assign(()=> 'editor',{getState:()=>({user:{id:'editor'}})})}))
vi.mock('@/stores/review-store',()=>({useReviewStore:()=>-1}))

function open(){
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','/workspace-preview')
  return render(<SWRConfig value={{provider:()=>new Map()}}>
    <CharacterLab project="project" asset="film" version="cut" revision="1" segments={[{start:0,end:1,text:'Good morning.',speaker:'Guide'}]}
      close={vi.fn()} approve={vi.fn()} audition={vi.fn()} canSave={false} />
  </SWRConfig>)
}
afterEach(()=>{session.value=null;vi.resetAllMocks();vi.unstubAllEnvs()})

it('remembers a claimed pairing across remounts, and disconnect deletes it',async()=>{
  const connection={key:{extractable:false},channel:'test'}
  pair.mockResolvedValue(connection)
  analyze.mockImplementation(async(_job,_rev,_conn,_signal,_progress,claimed)=>{
    claimed()
    throw Error('Stopped after claim')
  })
  const first=open()
  fireEvent.change(await screen.findByLabelText('Mac Studio connection code'),{target:{value:'generated'}})
  expect(screen.getByLabelText(/Remember Mac Studio/)).toBeChecked()
  fireEvent.click(screen.getByText('Analyze this cut'))
  await screen.findByText('Disconnect')
  expect(storage).toHaveBeenCalledWith('editor',connection)
  first.unmount()
  storage.mockResolvedValueOnce(connection)
  open()
  fireEvent.click(await screen.findByText('Disconnect'))
  expect(await screen.findByLabelText('Mac Studio connection code')).toBeVisible()
  expect(storage).toHaveBeenCalledWith('editor',null)
})

it('does not save an unclaimed code',async()=>{
  pair.mockResolvedValue({})
  analyze.mockRejectedValue(Error('No worker'))
  open()
  fireEvent.click(await screen.findByText('Analyze this cut'))
  expect(await screen.findByRole('alert')).toHaveTextContent('No worker')
  expect(storage.mock.calls).toEqual([['editor']])
})


it('keeps four primary tabs and puts both manual workflows under Advanced',async()=>{
  const user=userEvent.setup({pointerEventsCheck:0})
  open()
  await screen.findByText('Analyze this cut')
  expect(screen.getAllByRole('button').filter(b=>b.hasAttribute('aria-pressed')).map(b=>b.textContent))
    .toEqual(['Characters','Review','Dialogue','Screenplay'])
  expect(screen.queryByText('Studio')).toBeNull()
  expect(screen.queryByLabelText('Encrypted character report')).toBeNull()
  await user.click(screen.getByText('Review'))
  expect(screen.queryByText('Analyze this cut')).toBeNull()
  await user.click(screen.getByText('Advanced'))
  await user.click(await screen.findByRole('menuitem',{name:'Manual scan and import'}))
  expect(screen.getByLabelText('Encrypted character report')).toBeInTheDocument()
  await user.click(screen.getByText('← Back to Review'))
  expect(screen.getByText('Review')).toHaveAttribute('aria-pressed','true')
  await user.click(screen.getByText('Advanced'))
  await user.click(await screen.findByRole('menuitem',{name:'Match saved references'}))
  expect(screen.getByLabelText('Studio report')).toBeInTheDocument()
  expect(screen.getByText('Download dialogue and names')).toBeVisible()
})

it('allows line review before running analysis',async()=>{
  open()
  await screen.findByText('Analyze this cut')
  fireEvent.click(screen.getByText('Dialogue'))
  expect(screen.getByText('Good morning.')).toBeVisible()
  fireEvent.click(screen.getByLabelText('Edit line 1'))
  expect(screen.getByLabelText('Speaker')).toHaveValue('Guide')
  expect(analyze).not.toHaveBeenCalled()
})

it('takes a completed scan directly to the cast',async()=>{
  storage.mockResolvedValueOnce({key:{extractable:false},channel:'test'})
  analyze.mockImplementation(async job=>({job,faces:[{at:0.1,group:0}],voices:[],voiceEnabled:false}))
  open()
  fireEvent.click(await screen.findByText('Analyze this cut'))
  await screen.findByText(/Analysis complete/ )
  expect(screen.getByText('Characters')).toHaveAttribute('aria-pressed','true')
  expect(screen.queryByText('Analyze this cut')).toBeNull()
  const user=userEvent.setup({pointerEventsCheck:0})
  await user.click(screen.getByText('Advanced'))
  await user.click(await screen.findByRole('menuitem',{name:'Detection groups'}))
  expect(await screen.findByLabelText('Name Face 01')).toBeVisible()
})

it('shows measured progress and detaches on unmount without canceling the Studio task',async()=>{
  let detached=false
  storage.mockResolvedValueOnce({key:{extractable:false},channel:'test'})
  analyze.mockImplementation(async(_job,_revision,_connection,signal,update)=>{
    update({started:Date.now(),message:'Analyzing faces',percent:37})
    await new Promise<void>(resolve=>signal.addEventListener('abort',()=>{detached=true;resolve()}))
    throw Error('detached')
  })
  const panel=open()
  fireEvent.click(await screen.findByText('Analyze this cut'))
  expect(await screen.findByRole('progressbar',{name:'Analyzing faces'})).toHaveAttribute('value','37')
  fireEvent.click(screen.getByText('Dialogue'))
  expect(screen.getByRole('progressbar')).toHaveAttribute('value','37')
  panel.unmount()
  expect(detached).toBe(true)
})

it('stops a reviewed page at a stale revision and excludes manual clears',async()=>{
  const {indexReport}=await import('@/lib/character-lab')
  const segments=[0,3,6].map(start=>({start,end:start+2,text:'Sample',speaker_manual:start===0}))
  const job={project:'project',asset:'film',version:'cut',spans:segments.map(s=>[s.start,s.end])}
  const index=indexReport({job,schema:1,seconds:9,voiceEnabled:true,voices:segments.map(s=>({...s,group:0})),faces:[]})
  for(const row of index.lines)row.moving=['F1']
  session.value={job,index,labels:{V0:'Guide',F1:'Guide'},audio:true}
  const approve=vi.fn().mockResolvedValueOnce('2').mockResolvedValueOnce(false)
  const prompt=vi.spyOn(window,'confirm').mockReturnValue(true)
  render(<CharacterLab {...job} segments={segments} close={vi.fn()} approve={approve} revision="1" canSave audition={vi.fn()}/>)
  fireEvent.click(screen.getByText('Review'))
  fireEvent.click(screen.getByText('Approve 2 strong matches on this page'))
  expect(await screen.findByText(/Confirmed 1 of 2/)).toBeVisible()
  expect(approve.mock.calls).toEqual([[1,'Guide','1'],[2,'Guide','2']])
  prompt.mockRestore()
})

it('approves checked lines across pages in one preview request without the old server flag',async()=>{
  const {indexReport}=await import('@/lib/character-lab')
  const segments=Array.from({length:45},(_,i)=>({start:i*3,end:i*3+2,text:'Sample '+i,speaker_manual:i===0}))
  const job={project:'project',asset:'film',version:'cut',spans:segments.map(s=>[s.start,s.end])}
  const index=indexReport({job,schema:1,seconds:140,voiceEnabled:true,voices:segments.map((s,i)=>({...s,group:i===1?1:0})),faces:[]})
  index.lines.forEach((line,i)=>{line.moving=[i===1?'F1':'F0']})
  session.value={job,index,labels:{V0:'Guide',F0:'Guide',V1:'Hidden',F1:'Hidden'},audio:true}
  const approve=vi.fn(),approveBatch=vi.fn().mockResolvedValue(undefined)
  const prompt=vi.spyOn(window,'confirm').mockReturnValueOnce(false).mockReturnValue(true)
  render(<CharacterLab {...job} segments={segments} close={vi.fn()} approve={approve} revision="1"
    approveBatch={approveBatch} excluded={['hidden']} canSave={false} audition={vi.fn()}/>)
  fireEvent.click(screen.getByText('Review'))
  fireEvent.click(screen.getByText('None'))
  expect(screen.getByText('Approve 0 strong matches')).toBeDisabled()
  fireEvent.click(screen.getByText('All'))
  fireEvent.click(screen.getByLabelText('Assign Guide to line 3'))
  fireEvent.click(screen.getByText('Next'))
  fireEvent.click(screen.getByText('Approve 42 strong matches'))
  expect(approveBatch).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Approve 42 strong matches'))
  expect(await screen.findByText(/Saved 42 speaker assignments/)).toBeVisible()
  expect(approveBatch).toHaveBeenCalledTimes(1)
  expect(approveBatch.mock.calls[0][0]).toEqual(segments.slice(3).map((_,i)=>({index:i+3,speaker:'Guide'})))
  expect(approve).not.toHaveBeenCalled()
  prompt.mockRestore()
})
