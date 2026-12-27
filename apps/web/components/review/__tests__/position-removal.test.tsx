import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { FacePositionPass } from '../face-position-pass'
import { writePositions } from '@/lib/character-archive'

vi.mock('@/lib/character-archive',()=>({writePositions:vi.fn()}))
vi.mock('@/lib/character-scan',()=>({cancelScan:vi.fn()}))
vi.mock('@/lib/face-positions',()=>({}))

it('requires a separate confirmation before removing a saved position pass',async()=>{
  const archive={savedAt:1,key:{} as CryptoKey}
  const state={ticket:{id:'job',channel:'test',started:1},patch:{analysis:'test',boxes:[]}}
  const refresh=vi.fn()
  render(<FacePositionPass id="cut" archive={archive} state={state} added={4} available={0} refresh={refresh}
    report={{schema:1,job:{asset:'film',version:'v',project:'p',spans:[]},seconds:10,voiceEnabled:true,voices:[],faces:[]}}/>)
  fireEvent.click(screen.getByText('Remove added positions'))
  fireEvent.click(screen.getByText('Cancel'))
  expect(writePositions).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Remove added positions'))
  expect(writePositions).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Yes, remove positions'))
  await waitFor(()=>expect(refresh).toHaveBeenCalledOnce())
  expect(writePositions).toHaveBeenCalledWith('cut',archive,state,null)
})
