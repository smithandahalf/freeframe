import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SWRConfig } from 'swr'
import { useReviewStore } from '@/stores/review-store'
import { TranscriptPanel } from '../transcript-panel'
import { indexReport } from '@/lib/character-lab'

const job={project:'project',asset:'film',version:'v1',spans:[[0,1]]}
const scan=vi.hoisted(()=>vi.fn())
vi.mock('@/lib/character-scan',()=>({analyze:scan}))
vi.mock('@/lib/character-session',()=>({useLab:()=>({
  job,index:indexReport({schema:1,job,seconds:8,voiceEnabled:false,faces:[{at:1,group:0},{at:5,group:1}],voices:[]}),
  audio:false,labels:{F0:'Reader'}
})}))
vi.mock('@/stores/auth-store',()=>({useAuthStore:Object.assign(()=> 'editor',{getState:()=>({user:{id:'editor'}})})}))
vi.mock('@/components/review/tools-menu',()=>({OpenWorkspaceButton:()=> <button>Full workspace</button>}))
vi.mock('@/components/review/smart-cleanup',()=>({SmartCleanup:()=>null}))
vi.mock('@/stores/upload-store',()=>({useUploadStore:()=>[null,null,0]}))
vi.mock('@/lib/api',()=>({api:{get:vi.fn()}}))
vi.mock('@/lib/studio-pairing',()=>({studioPairing:vi.fn(async()=>undefined)}))
vi.mock('@/lib/vfx',()=>({usePictureRate:()=>24,useSourceBase:()=>null}))

afterEach(()=>{
  vi.unstubAllEnvs()
  useReviewStore.setState({currentAsset:null})
})
function open(status:string,editor=true,keyboard=true){
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','/workspace-preview')
  useReviewStore.setState({currentAsset:{id:'film',project_id:'project'} as NonNullable<ReturnType<typeof useReviewStore.getState>['currentAsset']>})
  const fallback={'/assets/film/versions/v1/transcript':{status,segments:[],enabled:true,error:'FFmpeg could not read the audio'}}
  render(<SWRConfig value={{provider:()=>new Map(),fallback,revalidateOnMount:false}}>
    <TranscriptPanel assetId="film" versionId="v1" keyboard={keyboard} canRequest={editor} audition={keyboard?vi.fn():undefined}/>
  </SWRConfig>)
}
it.each(['failed','queued','none'])('opens named and unidentified faces without a new scan when transcript is %s',status=>{
  open(status)
  fireEvent.click(screen.getByText('Open saved faces and voices'))
  expect(screen.getAllByText('Show in cut')).toHaveLength(2)
  expect(screen.getByText('Unlink')).toBeVisible()
  expect(screen.queryByText('Review')).toBeNull()
  expect(screen.queryByText('Analyze this cut')).toBeNull()
  fireEvent.click(screen.getByText('Unidentified (1)'))
  expect(screen.getAllByText('Show in cut')).toHaveLength(1)
  fireEvent.click(screen.getByText('← Transcript'))
  expect(screen.getByText('Open saved faces and voices')).toBeVisible()
  expect(scan).not.toHaveBeenCalled()
})
it('keeps the editor-only gate during failures',()=>{
  open('failed',false)
  expect(screen.queryByText('Open saved faces and voices')).toBeNull()
})

it('keeps a way out of the compact failure panel',()=>{
  open('failed',true,false)
  expect(screen.getByText('Full workspace')).toBeVisible()
  expect(screen.queryByText('Open saved faces and voices')).toBeNull()
})
