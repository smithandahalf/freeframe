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
    .toEqual(['Characters','Groups','Dialogue','Screenplay'])
  expect(screen.queryByText('Studio')).toBeNull()
  expect(screen.queryByLabelText('Encrypted character report')).toBeNull()
  await user.click(screen.getByText('Groups'))
  expect(screen.queryByText('Analyze this cut')).toBeNull()
  await user.click(screen.getByText('Advanced'))
  await user.click(await screen.findByRole('menuitem',{name:'Manual scan and import'}))
  expect(screen.getByLabelText('Encrypted character report')).toBeInTheDocument()
  await user.click(screen.getByText('← Back to Groups'))
  expect(screen.getByText('Groups')).toHaveAttribute('aria-pressed','true')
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

it('takes a completed scan directly to its groups',async()=>{
  storage.mockResolvedValueOnce({key:{extractable:false},channel:'test'})
  analyze.mockImplementation(async job=>({job,faces:[{at:0.1,group:0}],voices:[],voiceEnabled:false}))
  open()
  fireEvent.click(await screen.findByText('Analyze this cut'))
  expect(await screen.findByLabelText('Name Face 01')).toBeVisible()
  expect(screen.getByText('Groups')).toHaveAttribute('aria-pressed','true')
  expect(screen.queryByText('Analyze this cut')).toBeNull()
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
