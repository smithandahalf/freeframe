import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { CharacterDirectory } from '../character-directory'
import { castEvidence } from '@/lib/cast-evidence'
import { indexReport, type Appearance } from '@/lib/character-lab'
import { assignmentNames, SampleAssignment, EditSample, SampleTools } from '../face-assignment'
import { CastSamples, type Audition } from '../cast-samples'

vi.mock('@/lib/api',()=>({api:{post:vi.fn(async(_:string,{asset,version,target}:{asset:string;version:string;target:number})=>({url:'https://preview.invalid/'+asset+'/'+version+'/'+target}))}}))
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
  expect(audition.mock.calls.map(a=>a[2]?.last)).toEqual([false,false,true])
  fireEvent.click(screen.getByLabelText('Previous clip'))
  expect(audition).toHaveBeenLastCalledWith(3,5,expect.any(Object))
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
  fireEvent.click(screen.getByText('Preview appearances'))
  expect(screen.getByText('Hide preview').nextElementSibling?.children).toHaveLength(4)
  expect(link).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Assign 4 appearances to Pilot'))
  expect(link).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({id:'F0'}),expect.objectContaining({id:'F1'})],'Pilot')
  fireEvent.click(screen.getByText('All faces (3)'))
  fireEvent.click(screen.getByLabelText('Select Face 1'))
  fireEvent.click(screen.getByLabelText('Select Face 3'))
  expect(screen.getByText('Assign 4 appearances')).toBeDisabled()
  fireEvent.change(screen.getByLabelText('Character for selected faces'),{target:{value:'Captain'}})
  fireEvent.click(screen.getByText('Assign 4 appearances to Captain'))
  expect(link).toHaveBeenLastCalledWith([expect.objectContaining({id:'F0'}),expect.objectContaining({id:'F2'})],'Captain')
  expect(save).not.toHaveBeenCalled()
})

import {act} from '@testing-library/react'
import {Moments} from '../cast-samples'
import {SamplePlayer,SampleTranscript} from '../sample-media'

it('follows the sampled clips, shows matching words and ignores a cancelled sequence',()=>{
  const rows=[0,10,20,30,40].map(start=>({start,end:start+7,text:'Words at '+start}))
  const audition=vi.fn<Audition>()
  render(<SampleTranscript.Provider value={rows}><Moments rows={rows} title="Voice" voice tc={String} stop={()=>{}} audition={audition}/></SampleTranscript.Provider>)
  fireEvent.click(screen.getByText('▶ Play 3 samples'))
  expect(screen.getByText('Playing sample 1 of 3')).toBeVisible()
  expect(screen.getByText('1 of 5')).toBeVisible()
  act(()=>audition.mock.calls[0][2]?.done(true))
  expect(screen.getByText('Playing sample 2 of 3')).toBeVisible()
  expect(screen.getByText('3 of 5')).toBeVisible()
  expect(screen.getByText('20 – 25')).toBeVisible()
  expect(screen.getByText('Words at 20')).toBeVisible()
  fireEvent.click(screen.getByLabelText('Next clip'))
  act(()=>audition.mock.calls[1][2]?.done(true))
  expect(screen.getByText('Playing')).toBeVisible()
  expect(screen.getByText('4 of 5')).toBeVisible()
  expect(screen.getByText('Words at 30')).toBeVisible()
  expect(audition).toHaveBeenCalledTimes(3)
  fireEvent.click(screen.getByText('Stop'))
  expect(audition.mock.calls[2][2]?.signal.aborted).toBe(true)
})

it('targets the face at the cursor and makes applying to all an explicit choice',()=>{
  const job={asset:'film',version:'1',project:'p',spans:[]}
  const index=indexReport({schema:1,seconds:10,job,voiceEnabled:false,voices:[],faces:[1,3,6].map(at=>({at,group:0}))})
  const [item]=castEvidence({job,index,audio:false,labels:{F0:'Reader'}},[['F0',index.appearances]],[],[])
  const choose=vi.fn(),link=vi.fn(),save=vi.fn()
  const panel=render(<EditSample.Provider value={choose}><CastSamples items={[item]} names="list" busy={false}
    link={link} audition={vi.fn()} tc={String}/></EditSample.Provider>)
  fireEvent.click(screen.getByLabelText('Next appearance'))
  fireEvent.click(screen.getByText('Change character'))
  expect(choose).toHaveBeenCalledWith(expect.objectContaining({id:'F0',start:3}))
  expect(link).not.toHaveBeenCalled()
  panel.rerender(<SampleAssignment item={item} start={3} names={['Pilot']} save={save} close={vi.fn()} busy={false} tc={String}/>)
  fireEvent.click(screen.getByText('Unlink this appearance'))
  expect(save).toHaveBeenLastCalledWith('',false)
  fireEvent.click(screen.getByText('Pilot'))
  fireEvent.click(screen.getByText('Assign this appearance to Pilot'))
  expect(save).toHaveBeenLastCalledWith('Pilot',false)
  fireEvent.click(screen.getByText('All 3 appearances'))
  fireEvent.click(screen.getByText('Assign 3 appearances to Pilot'))
  expect(save).toHaveBeenLastCalledWith('Pilot',true)
})

it('offers the current voice clip first and labels the full group separately',()=>{
  const job={asset:'film',version:'1',project:'p',spans:[]}
  const voices=[1,3,6].map(start=>({start,end:start+1,group:0}))
  const index=indexReport({schema:1,seconds:10,job,voiceEnabled:true,voices,faces:[]})
  const [item]=castEvidence({job,index,audio:true,labels:{V0:'Reader'}},[['V0',index.appearances]],[],[])
  const choose=vi.fn(),save=vi.fn()
  const panel=render(<EditSample.Provider value={choose}><CastSamples items={[item]} names="list" busy={false}
    link={vi.fn()} audition={vi.fn()} tc={String}/></EditSample.Provider>)
  expect(screen.getByText('Reader').tagName).toBe('STRONG')
  fireEvent.click(screen.getByLabelText('Next clip'))
  fireEvent.click(screen.getByText('Change character'))
  expect(choose.mock.calls[0][0].clip).toBe(voices[1])
  panel.rerender(<SampleAssignment item={item} start={3} names={['Pilot']} save={save} close={vi.fn()} busy={false} tc={String}/>)
  fireEvent.click(screen.getByText('Unlink this clip'))
  expect(save).toHaveBeenLastCalledWith('',false)
  fireEvent.click(screen.getByText('Pilot'))
  fireEvent.click(screen.getByText('Assign this clip to Pilot'))
  expect(save).toHaveBeenLastCalledWith('Pilot',false)
  fireEvent.click(screen.getByText('All 3 clips'))
  fireEvent.click(screen.getByText('Assign 3 clips to Pilot'))
  expect(save).toHaveBeenLastCalledWith('Pilot',true)
})

it('uses the current speaker list, orders by line count and filters removed names from saved matches',()=>{
  const lines=['Guide','Pilot','pilot','Former','Former','Former'].map(speaker=>({speaker}))
  expect(assignmentNames(['Announcer','Guide','Pilot'],lines,[' former ','PILOT','Silent'],['FORMER']))
    .toEqual(['Pilot','Guide','Announcer','Silent'])
})

it('does not preselect a removed suggestion or alphabetize the ranked choices again',()=>{
  const job={asset:'film',version:'1',project:'p',spans:[]}
  const index=indexReport({schema:1,seconds:10,job,voiceEnabled:false,voices:[],faces:[{at:1,group:0}]})
  const [item]=castEvidence({job,index,audio:false,labels:{}},[['F0',index.appearances]],[],[])
  render(<SampleAssignment item={{...item,suggestion:'Former'}} target="Former" start={1} names={['Pilot','Guide']}
    save={vi.fn()} close={vi.fn()} busy={false} tc={String}/>)
  expect(screen.queryByText('Former')).toBeNull()
  expect(screen.getByText('Assign this appearance')).toBeDisabled()
  expect(screen.getAllByRole('button').slice(0,2).map(b=>b.textContent)).toEqual(['Pilot','Guide'])
})

it('opens appearance one without waiting for Next or seeking every group',async()=>{
  const job={asset:'film',version:'1',project:'p',spans:[]}
  const index=indexReport({schema:1,seconds:10,job,voiceEnabled:false,voices:[],
    faces:[{at:1,group:0},{at:2,group:1},{at:4,group:0,box:[.1,.1,.2,.2]}]})
  const groups:[string,Appearance[]][]=['F0','F1'].map(id=>[id,index.appearances.filter(r=>r.id===id)])
  const items=castEvidence({job,index,audio:false,labels:{}},groups,[],[])
  const show=vi.fn()
  const video=document.createElement('video')
  Object.defineProperty(video,'readyState',{value:1})
  render(<SampleTools.Provider value={{...job,names:[],quick:vi.fn()}}>
    <SamplePlayer.Provider value={{video:()=>video,show,fps:24}}>
    <CastSamples items={items} names="list" busy={false} link={vi.fn()} audition={vi.fn()} tc={String}/>
  </SamplePlayer.Provider></SampleTools.Provider>)
  const preview=await screen.findByAltText('Cut preview')
  expect(preview).toHaveAttribute('src','https://preview.invalid/film/1/'+(2+.45/24))
  expect(preview).not.toBeVisible()
  fireEvent.load(preview)
  expect(preview).toBeVisible()
  expect(show).toHaveBeenCalledExactlyOnceWith(1+.45/24)
  fireEvent.click(screen.getByLabelText('Next appearance'))
  expect(show).toHaveBeenLastCalledWith(4+.45/24)
  fireEvent.click(screen.getByRole('button',{name:/Compare appearances/}))
  expect(show).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByRole('button',{name:'1 · 1'}))
  expect(show).toHaveBeenLastCalledWith(1+.45/24)
  expect(screen.getByLabelText('Jump to appearance')).toHaveValue('0')
})

it('uses arrows within the focused card, plays adjacent groups and leaves the jump menu alone',()=>{
  const job={asset:'film',version:'1',project:'p',spans:[]}
  const voices=[1,3,6,8].map((start,i)=>({start,end:start+1,group:i<2?0:1}))
  const index=indexReport({schema:1,seconds:10,job,voiceEnabled:true,voices,faces:[]})
  const groups:[string,Appearance[]][]=['V0','V1'].map(id=>[id,index.appearances.filter(a=>a.id===id)])
  const items=castEvidence({job,index,audio:true,labels:{}},groups,[],[])
  const audition=vi.fn<Audition>()
  render(<CastSamples items={items} names="list" busy={false} link={vi.fn()} audition={audition} tc={String}/>)
  const [first,second]=screen.getAllByRole('group')
  expect(first).toHaveFocus()
  fireEvent.keyDown(first,{key:'ArrowRight'})
  expect(audition.mock.calls[0][0]).toBe(3)
  fireEvent.keyDown(first,{key:'ArrowDown'})
  expect(second).toHaveFocus()
  expect(audition.mock.calls[0][2]?.signal.aborted).toBe(true)
  fireEvent.keyDown(second,{key:'ArrowRight'})
  fireEvent.keyDown(second,{key:'ArrowLeft'})
  fireEvent.keyDown(second,{key:'ArrowUp'})
  expect(first).toHaveFocus()
  fireEvent.keyDown(screen.getAllByLabelText('Jump to clip')[0],{key:'ArrowLeft'})
  fireEvent.keyDown(first,{key:'ArrowLeft',metaKey:true})
  expect(audition.mock.calls.map(call=>call[0])).toEqual([3,6,8,6,3])
})

it.each([true,false])('offers the supported name and reason without selecting it (voice %s)',voice=>{
  const job={asset:'film',version:'1',project:'p',spans:[]}
  const index=indexReport({schema:1,seconds:10,job,voiceEnabled:voice,voices:[],faces:[]})
  const [item]=castEvidence({job,index,audio:voice,labels:{}},[[voice?'V0':'F0',[]]],[],[])
  const save=vi.fn()
  render(<SampleAssignment item={{...item,suggestion:'Pilot',reason:'Project match'}} start={1} names={['Pilot','Guide']}
    save={save} close={vi.fn()} busy={false} tc={String}/>)
  expect(screen.getByText('Project match')).toBeVisible()
  const label='Assign this '+(voice?'clip':'appearance')
  expect(screen.getByText(label)).toBeDisabled()
  fireEvent.click(screen.getByText('Suggested · Pilot'))
  expect(save).not.toHaveBeenCalled()
  expect(screen.getByText(label+' to Pilot')).toBeEnabled()
})

it('hides removed speakers and selects a portrait without changing any links',()=>{
  const job={asset:'film',version:'1',project:'p',spans:[]}
  const index=indexReport({schema:1,seconds:10,job,voiceEnabled:false,voices:[],faces:[{group:0,at:2}],
    portraits:[{group:0,at:2,jpeg:'/9j/'}]})
  const lab={index,job,audio:false,labels:{F0:'Pilot'}}
  const candidates=castEvidence(lab,[['F0',index.appearances]],[],[])
  const choosePhoto=vi.fn(),link=vi.fn()
  render(<CharacterDirectory tc={String} lab={lab} candidates={candidates} link={link} audition={vi.fn()}
    projectNames={['Former']} excluded={[' former ']} choosePhoto={choosePhoto}
    scenes={[]} segments={[]} active={-1} busy={false} canSave={false} correct={vi.fn()} save={vi.fn()}/>)
  expect(screen.queryByText('Former')).toBeNull()
  fireEvent.click(screen.getByText('Pilot'))
  fireEvent.click(screen.getByText('Choose photo'))
  fireEvent.click(screen.getByLabelText('Use face at 2'))
  expect(choosePhoto).toHaveBeenCalledWith('Pilot',{id:'F0',at:2,jpeg:'/9j/'})
  expect(link).not.toHaveBeenCalled()
})


it.each([true,false])('quick assigns only the selected clip or appearance and keeps the detailed window (voice %s)',async voice=>{
  const job={asset:'film',version:'1',project:'p',spans:[]}
  const voices=[1,3].map(start=>({start,end:start+1,group:0}))
  const index=indexReport({schema:1,seconds:10,job,voiceEnabled:voice,voices:voice?voices:[],
    faces:voice?[]:[1,3].map(at=>({at,group:0}))})
  const id=voice?'V0':'F0'
  const items=castEvidence({job,index,audio:voice,labels:{}},[[id,index.appearances]],[],[])
  const quick=vi.fn(),open=vi.fn(),link=vi.fn()
  const unit=voice?'clip':'appearance'
  render(<SampleTools.Provider value={{...job,names:['Guide','Pilot'],quick}}>
    <EditSample.Provider value={open}><CastSamples items={items} names="list" busy={false}
      link={link} audition={vi.fn()} tc={String}/></EditSample.Provider>
  </SampleTools.Provider>)
  fireEvent.click(screen.getByLabelText('Next '+unit))
  fireEvent.keyDown(screen.getByLabelText('Quick assign this '+unit),{key:'Enter'})
  fireEvent.click(await screen.findByRole('menuitem',{name:'Pilot'}))
  expect(quick).toHaveBeenCalledWith(expect.objectContaining({id,start:3,...(voice?{clip:voices[1]}:{})}),'Pilot')
  expect(link).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Identify'))
  expect(open).toHaveBeenCalledWith(expect.objectContaining({id,start:3}))
})


it('jumps to a marked appearance, seeks its exact detection and edits the appearance boundary',()=>{
  const job={asset:'film',version:'cut',project:'p',spans:[]}
  const index=indexReport({schema:1,seconds:10,job,voiceEnabled:false,voices:[],faces:[
    {at:1,group:0},{at:5,group:0},{at:5.2,group:0,box:[.2,.2,.2,.2]}]})
  const items=castEvidence({job,index,audio:false,labels:{}},[['F0',index.appearances]],[],[])
  const show=vi.fn(),edit=vi.fn(),video=document.createElement('video')
  Object.defineProperty(video,'readyState',{value:1})
  render(<SamplePlayer.Provider value={{video:()=>video,show,fps:24}}>
    <EditSample.Provider value={edit}><CastSamples items={items} names="list" busy={false}
      link={vi.fn()} audition={vi.fn()} tc={String}/></EditSample.Provider>
  </SamplePlayer.Provider>)
  expect(screen.getByText(/No face marked/)).toBeVisible()
  fireEvent.click(screen.getByText('Go to marked appearance 2'))
  expect(show).toHaveBeenLastCalledWith(5.2+.45/24)
  expect(screen.queryByText(/No face marked/)).toBeNull()
  fireEvent.click(screen.getByText('Identify'))
  expect(edit).toHaveBeenCalledWith(expect.objectContaining({id:'F0',start:5}))
})

it('retains the saved face when the still fails, retries and only labels a decoded preview',async()=>{
  const job={asset:'film',version:'retry',project:'p',spans:[]}
  const index=indexReport({schema:1,seconds:10,job,voiceEnabled:false,voices:[],
    portraits:[{at:8,group:1,jpeg:'/9j/'}],faces:[{at:1,group:0},{at:8,group:1,box:[.1,.1,.2,.2]}]})
  const items=castEvidence({job,index,audio:false,labels:{}},[['F0',[index.appearances[0]]],['F1',[index.appearances[1]]]],[],[])
  const video=document.createElement('video')
  Object.defineProperty(video,'readyState',{value:1})
  render(<SampleTools.Provider value={{...job,names:[],quick:vi.fn()}}>
    <SamplePlayer.Provider value={{video:()=>video,show:vi.fn(),fps:24}}>
      <CastSamples items={items} names="list" busy={false} link={vi.fn()} audition={vi.fn()} tc={String}/>
    </SamplePlayer.Provider>
  </SampleTools.Provider>)
  const first=await screen.findByAltText('Cut preview')
  fireEvent.error(first)
  await waitFor(()=>expect(screen.getByAltText('Cut preview')).not.toBe(first))
  fireEvent.error(screen.getByAltText('Cut preview'))
  expect(screen.getByText(/Face in this appearance/)).toBeVisible()
  expect(screen.queryByText('Show reference')).toBeNull()
  expect(screen.queryByText(/Preview ·/)).toBeNull()
  fireEvent.click(screen.getByText('Retry preview'))
  const ctx={drawImage:vi.fn(),strokeRect:vi.fn()}
  const mock=vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
  try{
    const img=await screen.findByAltText('Cut preview')
    Object.defineProperties(img,{naturalWidth:{value:480},naturalHeight:{value:270}})
    fireEvent.load(img)
    expect(screen.getByText('Identify the outlined face')).toBeVisible()
    expect(ctx.strokeRect).toHaveBeenCalledWith(48,27,96,54)
    expect(ctx.drawImage.mock.calls.map(call=>call[0])).toEqual([img,img])
  }finally{mock.mockRestore()}
})

it('skips silently and resumes a voice clip only for this review',()=>{
  const rows=[1,3].map(start=>({id:'V1',speaking:true,start,end:start+1}))
  const job={asset:'film',version:'1',project:'p',spans:[]}
  const index=indexReport({schema:1,seconds:9,job,voiceEnabled:true,voices:rows.map(r=>({...r,group:1})),faces:[]})
  const items=castEvidence({index,job,audio:true,labels:{}},[['V1',rows]],[],[])
  const audition=vi.fn(),link=vi.fn(),dismiss=vi.fn()
  const open=(key:string)=>render(<CastSamples reviewKey={key} items={items} names="" tc={String} busy={false}
    audition={audition} link={link} dismiss={dismiss}/>)
  const first=open('one')
  fireEvent.click(screen.getByText('Skip for now'))
  first.unmount()
  const back=open('one')
  expect(screen.getByText('2 of 2')).toBeTruthy()
  back.unmount()
  open('other')
  expect(screen.getByText('1 of 2')).toBeTruthy()
  for(const action of [audition,link,dismiss])expect(action).not.toHaveBeenCalled()
})
