import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { CharacterDirectory } from '../character-directory'
import { castEvidence } from '@/lib/cast-evidence'
import { indexReport, type Appearance } from '@/lib/character-lab'
import type { Audition } from '../cast-samples'

const seek=vi.hoisted(()=>vi.fn())
vi.mock('@/stores/review-store',()=>({useReviewStore:()=>seek}))

it('starts with people, plays three samples in order, and waits for confirmation',()=>{
  const segments=[0,3,6].map(start=>({start,end:start+2,text:'Hello',speaker:'Guide',speaker_confidence:.95}))
  const job={asset:'film',version:'1',project:'p',spans:segments.map(s=>[s.start,s.end])}
  const index=indexReport({schema:1,seconds:9,job,voiceEnabled:true,voices:segments.map(s=>({...s,group:0})),faces:[{group:0,at:1}]})
  const lab={index,job,audio:true,labels:{}}
  const groups:[string,Appearance[]][]=[['V0',index.appearances.filter(a=>a.speaking)],['F0',index.appearances.filter(a=>!a.speaking)]]
  const candidates=castEvidence(lab,groups,segments,[])
  const link=vi.fn(),save=vi.fn()
  const audition=vi.fn<Audition>((a,b,sequence)=>sequence?.done(true))
  render(<CharacterDirectory tc={String} lab={lab} candidates={candidates} link={link} audition={audition} projectNames={[]}
    scenes={[]} segments={segments} active={-1} busy={false} canSave={false} correct={vi.fn()} save={save}/>)
  fireEvent.click(screen.getByText('Guide'))
  fireEvent.click(screen.getByText('▶ Play 3 samples'))
  expect(audition.mock.calls.map(a=>a[0])).toEqual([0,3,6])
  fireEvent.click(screen.getByLabelText('Next clip'))
  expect(audition).toHaveBeenLastCalledWith(3,5)
  expect(link).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Link voice to Guide'))
  expect(link).toHaveBeenCalledWith(candidates[0],'Guide')
  fireEvent.click(screen.getByText(/Faces · 0 linked/))
  fireEvent.click(screen.getByText('Link face to Guide'))
  expect(link).toHaveBeenCalledWith(expect.objectContaining({id:'F0'}),'Guide')
  fireEvent.click(screen.getByText('Unidentified (2)'))
  expect(screen.getByText('Show in cut')).toBeVisible()
  fireEvent.click(screen.getByText('← Guide'))
  fireEvent.click(screen.getByText('← Cast'))
  fireEvent.click(screen.getByText('Unidentified (2)'))
  fireEvent.click(screen.getByText('Faces'))
  expect(screen.getByText('Show in cut')).toBeVisible()
  expect(save).not.toHaveBeenCalled()
})

it('keeps suggested appearances separate and updates the profile after a face is confirmed',()=>{
  const segments=[0,2].map(start=>({start,end:start+1,text:'Sample',speaker:'Reader',speaker_manual:true}))
  const job={asset:'film',version:'1',project:'p',spans:segments.map(s=>[s.start,s.end])}
  const faces=segments.flatMap(s=>[0,.1,.2,.3,.4].map((t,n)=>({at:s.start+t,group:0,mouth:n%2 ? .3 : .1})))
  const index=indexReport({schema:1,seconds:4,job,voiceEnabled:false,voices:[],faces,references:[]})
  const group:[string,Appearance[]][]=[['F0',index.appearances]]
  const link=vi.fn()
  function view(labels:Record<string,string>){
    const lab={index,job,audio:false,labels}
    return <CharacterDirectory tc={String} lab={lab} candidates={castEvidence(lab,group,segments,[])} link={link} audition={vi.fn()} projectNames={[]}
      scenes={[]} segments={segments} active={-1} busy={false} canSave={false} correct={vi.fn()} save={vi.fn()}/>
  }
  const panel=render(view({}))
  fireEvent.click(screen.getByText('Reader'))
  fireEvent.click(screen.getByRole('button',{name:/On screen 0/}))
  expect(screen.getByText('Suggested appearances · 2')).toBeVisible()
  expect(screen.getByText('Confirmed appearances · 0')).toBeVisible()
  fireEvent.click(screen.getByText(/Faces · 0 linked/))
  fireEvent.click(screen.getByText('Link face to Reader'))
  expect(link).toHaveBeenCalledWith(expect.objectContaining({id:'F0'}),'Reader')
  panel.rerender(view({F0:'Reader'}))
  fireEvent.click(screen.getByRole('button',{name:/On screen 2/}))
  expect(screen.getByText('Confirmed appearances · 2')).toBeVisible()
  expect(screen.queryByText('Suggested appearances · 2')).toBeNull()
  expect(screen.getByText('Unidentified (0)')).toBeVisible()
})

it('visits every detection and links only the checked face groups in one update',()=>{
  const job={asset:'film',version:'1',project:'p',spans:[]}
  const faces=[1,4,9].map(at=>({at,group:0})).concat([{at:4,group:1},{at:6,group:2}])
  const index=indexReport({schema:1,seconds:10,job,voiceEnabled:false,voices:[],faces})
  const lab={index,job,audio:false,labels:{}}
  const groups:[string,Appearance[]][]=['F0','F1','F2'].map(id=>[id,index.appearances.filter(a=>a.id===id)])
  const candidates=castEvidence(lab,groups,[],[])
  const link=vi.fn(),save=vi.fn()
  seek.mockClear()
  render(<CharacterDirectory tc={String} lab={lab} candidates={candidates} link={link} audition={vi.fn()} projectNames={['Pilot']}
    scenes={[]} segments={[]} active={-1} busy={false} canSave={false} correct={vi.fn()} save={save}/>)
  fireEvent.click(screen.getByText('Pilot'))
  fireEvent.click(screen.getAllByText('Show in cut')[0])
  fireEvent.click(screen.getByLabelText('Next appearance'))
  fireEvent.change(screen.getByLabelText('Jump to appearance'),{target:{value:'2'}})
  fireEvent.click(screen.getByLabelText('Previous appearance'))
  expect(seek.mock.calls).toEqual([[1,true],[4,true],[9,true],[4,true]])
  fireEvent.click(screen.getByLabelText('Select Face 1'))
  fireEvent.click(screen.getByLabelText('Select Face 2'))
  expect(link).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Link 2 face groups to Pilot'))
  expect(link).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({id:'F0'}),expect.objectContaining({id:'F1'})],'Pilot')
  fireEvent.click(screen.getByText('All faces'))
  fireEvent.click(screen.getByLabelText('Select Face 1'))
  fireEvent.click(screen.getByLabelText('Select Face 3'))
  expect(screen.getByText('Link 2 face groups')).toBeDisabled()
  fireEvent.change(screen.getByLabelText('Character for selected faces'),{target:{value:'Captain'}})
  fireEvent.click(screen.getByText('Link 2 face groups to Captain'))
  expect(link).toHaveBeenLastCalledWith([expect.objectContaining({id:'F0'}),expect.objectContaining({id:'F2'})],'Captain')
  expect(save).not.toHaveBeenCalled()
})
