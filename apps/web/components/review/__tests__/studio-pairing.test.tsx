import { fireEvent, render, screen } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { afterEach, expect, it, vi } from 'vitest'
import { CharacterLab } from '../character-lab'

const { storage, analyze, pair }=vi.hoisted(()=>({storage:vi.fn(async()=>undefined as unknown),analyze:vi.fn(),pair:vi.fn()}))
vi.mock('@/lib/studio-pairing',()=>({studioPairing:storage}))
vi.mock('@/lib/character-scan',()=>({analyze,pair}))
vi.mock('@/lib/api',()=>({api:{get:async()=>({rows:[]})}}))
vi.mock('@/lib/vfx',()=>({usePictureRate:()=>24,useSourceBase:()=>null}))
vi.mock('@/lib/character-session',()=>({useLab:()=>null}))
vi.mock('../character-directory',()=>({CharacterDirectory:()=>null}))
vi.mock('@/stores/auth-store',()=>({useAuthStore:Object.assign(()=> 'editor',{getState:()=>({user:{id:'editor'}})})}))
vi.mock('@/stores/review-store',()=>({useReviewStore:()=>-1}))

function open(){
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','/workspace-preview')
  return render(<SWRConfig value={{provider:()=>new Map()}}>
    <CharacterLab project="project" asset="film" version="cut" revision="1" segments={[]}
      close={vi.fn()} approve={vi.fn()} audition={vi.fn()} canSave={false} />
  </SWRConfig>)
}
afterEach(()=>{vi.resetAllMocks();vi.unstubAllEnvs()})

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
