import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { FacePositionPass } from '../face-position-pass'
import { writePositions } from '@/lib/character-archive'

vi.mock('@/lib/character-archive',()=>({writePositions:vi.fn()}))
vi.mock('@/lib/character-scan',()=>({cancelScan:vi.fn()}))
import {requestPositions} from '@/lib/face-positions'
import {cancelScan} from '@/lib/character-scan'
vi.mock('@/lib/face-positions',async importOriginal=>({
  ...await importOriginal<typeof import('@/lib/face-positions')>(),requestPositions:vi.fn()
}))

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


it('keeps a completed patch available through a recovery request and cancellation',async()=>{
  const archive={savedAt:2,key:{} as CryptoKey}
  const state={ticket:{id:'original',channel:'test',started:1},patch:{analysis:'test',boxes:[]}}
  const ticket={id:'repair',channel:'test',started:2}
  vi.mocked(requestPositions).mockResolvedValue(ticket)
  const refresh=vi.fn()
  const props={id:'v2',archive,added:1,available:1,refresh,rows:[{id:'F0',start:1,end:1,speaking:false}],
    report:{schema:1 as const,job:{asset:'film',version:'v2',project:'p',spans:[]},seconds:10,voiceEnabled:true,voices:[],faces:[{group:0,at:1}]}}
  const view=render(<FacePositionPass {...props} state={state} connection={{channel:'test',key:archive.key}}/>)
  fireEvent.click(screen.getByText('Recover missing positions'))
  const pending={...state,recovery:{ticket,missing:[0]}}
  await waitFor(()=>expect(writePositions).toHaveBeenCalledWith('v2',archive,state,pending))
  view.rerender(<FacePositionPass {...props} state={pending}/>)
  expect(screen.queryByText('Remove added positions')).toBeNull()
  fireEvent.click(screen.getByText('Cancel position pass'))
  await waitFor(()=>expect(writePositions).toHaveBeenCalledWith('v2',archive,pending,state))
  expect(cancelScan).toHaveBeenCalledWith(ticket)
})
