import {fireEvent,render,screen,waitFor} from '@testing-library/react'
import {expect,it,vi} from 'vitest'
import {castSuggestions,suggestionChanges} from '@/lib/cast-suggestions'
import {castEvidence} from '@/lib/cast-evidence'
import {faceReview} from '@/lib/face-review'
import {indexReport,type Report} from '@/lib/character-lab'
import {restoreOmissions,ignoreDecision,splitSamples,visibleReport} from '@/lib/recognition'
import {SuggestedMatches} from '../suggested-matches'
import {CharacterDirectory} from '../character-directory'
import {CastSamples} from '../cast-samples'
import {EditSample,SampleTools} from '../face-assignment'

vi.mock('@/stores/review-store',()=>({useReviewStore:()=>vi.fn()}))
vi.mock('../sample-media',async original=>({
  ...await original<typeof import('../sample-media')>(),
  FramePreview:({onReady}:{onReady:()=>void})=><button onClick={onReady}>Load</button>,
  SelectedFrame:({onReady}:{onReady:()=>void})=><button onClick={onReady}>Load</button>
}))
const job={project:'p',asset:'a',version:'v',spans:[]}
const report:Report={schema:1,job,seconds:10,voiceEnabled:true,
  faces:[{at:1,group:1,box:[.1,.1,.3,.3]},{at:3,group:1,box:[.2,.1,.3,.3]},{at:6,group:1}],
  voices:[{start:1,end:2,group:2},{start:4,end:5,group:2}]}
const index=indexReport(report)
const lab={job,index,labels:{},audio:true}
const names=['Pilot','Guide']
const items=castEvidence(lab,[['F1',index.appearances.filter(r=>!r.speaking)],['V2',index.appearances.filter(r=>r.speaking)]],[],[])
  .map((c,i)=>({...c,suggestion:names[i]}))
const faces=faceReview(items,lab,names,[],[],[],[],[],[])
const suggestions=castSuggestions(items,faces,names,{},[])
const [first,second,voice,other]=[...suggestions.values()]

it('separates script-only mentions while keeping real speakers, project names and silent corrections',()=>{
  render(<CharacterDirectory projectNames={['Guide']} scriptNames={['15B','Fade Out','Driver','Removed']}
    excluded={['Removed']} candidates={[]} tc={String} scenes={[]} lab={{...lab,labels:{F1:'Driver'}}}
    segments={[{start:1,end:2,text:'Hello',speaker:'Pilot'}]} active={-1} canSave={false} busy={false}
    link={vi.fn()} correct={vi.fn()} save={vi.fn()} audition={vi.fn()}/>)
  for(const n of ['Guide','Pilot','Driver'])expect(screen.getByText(n)).toBeVisible()
  expect(screen.queryByText('15B')).toBeNull()
  fireEvent.click(screen.getByText('Include script only (2)'))
  expect(screen.getByText('Fade Out')).toBeVisible()
  expect(screen.queryByText('Removed')).toBeNull()
})
it('only splits the selected samples and rejects stale or protected choices as a unit',()=>{
  expect(suggestions.size).toBe(4)
  const changes=suggestionChanges(report,{},suggestions,[second,voice])!
  const result=splitSamples(report,changes)
  expect(result.faces[0]).toEqual(report.faces[0])
  expect(result.voices[1]).toEqual(report.voices[1])
  expect(changes['F'+result.faces[1].group]).toBe('Pilot')
  expect(changes['V'+result.voices[0].group]).toBe('Guide')
  expect(suggestionChanges(report,changes,suggestions,[first,voice])).toBeUndefined()
  expect(suggestionChanges(report,{},suggestions,[first,{...voice,name:'Pilot'}])).toBeUndefined()
  expect(suggestionChanges(report,{},suggestions,[first,first])).toBeUndefined()
  expect(castSuggestions(items,faces,names,{F1:''},[{action:'omit',id:'V2',sample:[1,2],name:'',at:1}]).size).toBe(1)
  expect(castSuggestions(items,faces,['Pilot'],{},[{action:'mixed',id:'F1',name:'',at:1}]).size).toBe(0)
  const history=[{action:'ignore' as const,id:'F1',name:'',at:1}]
  expect(visibleReport(result,[{...history[0],id:'V2'}]).voices).toHaveLength(1)
  expect(castSuggestions(items,faces,names,{},history).size).toBe(2)
  const tied=new Map(faces)
  const entry=tied.get('F1:1')!
  tied.set(entry.key,{...entry,guesses:[...entry.guesses,{...entry.guesses[0],name:'Guide'}]})
  expect(castSuggestions(items,tied,names,{},[]).has(first.row)).toBe(false)
})
it('withholds simultaneous faces with the same guess',()=>{
  const row={...first.row,id:'F9'}
  const overlap=new Map(faces)
  overlap.set('F9:1',{...faces.get('F1:1')!,key:'F9:1',row})
  const proposals=castSuggestions([...items,{...items[0],id:'F9',rows:[row]}],overlap,names,{},[])
  expect(proposals.has(row)).toBe(false)
  expect(proposals.has(first.row)).toBe(false)
  expect(proposals.has(second.row)).toBe(true)
})
it('keeps Identify available and confirms only the displayed appearance or clip',()=>{
  const confirmSuggestions=vi.fn(),edit=vi.fn()
  render(<SampleTools.Provider value={{...job,names,quick:vi.fn(),faces,suggestions,confirmSuggestions}}>
    <EditSample.Provider value={edit}>
      <CastSamples items={items} link={vi.fn()} audition={vi.fn()} names="names" busy={false} tc={String}/>
    </EditSample.Provider>
  </SampleTools.Provider>)
  expect(screen.getByText('Confirm Pilot')).toBeDisabled()
  fireEvent.click(screen.getByText('Load'))
  fireEvent.click(screen.getByText('Confirm Pilot'))
  expect(confirmSuggestions).toHaveBeenCalledWith([first])
  fireEvent.click(screen.getByLabelText('Next appearance'))
  expect(screen.getByText('Confirm Pilot')).toBeDisabled()
  fireEvent.click(screen.getAllByText('Identify')[0])
  expect(edit).toHaveBeenCalledWith(expect.objectContaining({start:3,id:'F1'}))
  fireEvent.click(screen.getByLabelText('Next clip'))
  fireEvent.click(screen.getByText('Confirm Guide'))
  expect(confirmSuggestions).toHaveBeenLastCalledWith([other])
})
it('checks only loaded faces and finished clips, clearing selection when filtering',async()=>{
  const confirm=vi.fn(async()=>true)
  render(<SuggestedMatches suggestions={suggestions} confirm={confirm} busy={false} tc={String}
    audition={(_a,_b,sequence)=>sequence?.done(true)}/>)
  fireEvent.click(screen.getByText('Review suggestions (4)'))
  fireEvent.click(screen.getAllByText('Play clip')[0])
  fireEvent.click(screen.getAllByText('Load')[0])
  fireEvent.click(screen.getByText(/Select loaded faces and played clips \(2\)/))
  expect(screen.getByText('Confirm selected (2)')).toBeEnabled()
  fireEvent.change(screen.getByLabelText('Sample type'),{target:{value:'Voices'}})
  expect(screen.getByText('Confirm selected (0)')).toBeDisabled()
  fireEvent.click(screen.getAllByText('Play clip')[0])
  fireEvent.click(screen.getAllByRole('checkbox')[0])
  fireEvent.click(screen.getByText('Confirm selected (1)'))
  await waitFor(()=>expect(confirm).toHaveBeenCalledWith([voice]))
})

it('keeps later ignores on their original samples after undoing a bulk or individual split',()=>{
  for(const chosen of [[voice],[second],[voice,second]]){
    const labels=suggestionChanges(report,{},suggestions,chosen)!
    const edits=chosen.map(s=>ignoreDecision(Object.keys(labels).find(k=>k[0]===s.row.id[0])!,'',s.row))
    const restored=restoreOmissions(report,labels,{},edits)
    expect(restored.map(d=>d.id)).toEqual(chosen.map(s=>s.row.id))
    const visible=visibleReport(report,restored)
    expect(visible.voices).toEqual(chosen.includes(voice)?report.voices.slice(1):report.voices)
    expect(visible.faces).toEqual(report.faces.filter(f=>!chosen.includes(second)||f.at!==second.row.start))
    expect(restoreOmissions(report,labels,labels,edits)).toBe(edits)
  }
})
it('respects case-insensitive rejections and withholds overlapping guesses within the same modality',()=>{
  const rejected=castSuggestions(items,faces,names,{},[{id:'V2',action:'reject',name:'GUIDE',at:1}])
  expect(rejected.has(voice.row)).toBe(false)
  const overlapping=items.map(c=>c.voice?{...c,rows:[voice.row,{...other.row,start:1.9}]}:c)
  expect([...castSuggestions(overlapping,faces,names,{},[]).values()].map(s=>s.name)).toEqual(['Pilot','Pilot'])
})

it('keeps unselected face and voice suggestions after a split without restoring training references',()=>{
  const scan:Report={...report,
    faces:[...report.faces,{at:8,group:0}],
    voices:[...report.voices,{start:8,end:9,group:0}],
    related:[{kind:'face',group:1,other:0,score:.97},{kind:'voice',group:0,other:2,score:.9}],
    references:[{kind:'face',group:1,id:'f'},{kind:'voice',group:2,id:'v'}]}
  const labels={F0:'Pilot',V0:'Guide',...suggestionChanges(scan,{},suggestions,[first,voice])}
  const split=splitSamples(scan,labels)
  const view={...lab,report:scan,labels,index:indexReport(split)}
  const groups=['F0','F1','V0','V2'].map(id=>[id,view.index.appearances.filter(r=>r.id===id)] as [string,typeof index.appearances])
  const candidates=castEvidence(view,groups,[],[])
  const remaining=castSuggestions(candidates,faceReview(candidates,view,names,[],[],[],[],[],[]),names,labels,[])
  expect([...remaining.values()].map(s=>[s.row.start,s.name])).toEqual([[3,'Pilot'],[4,'Guide']])
  expect(view.index.extras.related).toEqual([])
  expect(view.index.extras.references).toEqual([])
  for(const c of candidates.filter(c=>!c.linked)){
    expect(c.name).toBe('')
    expect(c.ref).toBeUndefined()
    expect(c.manual).toBe(true)
  }
})

it('keeps project hints after individual ignores and respects paused links and rejections',()=>{
  const scan:Report={...report,matches:[{kind:'voice',group:2,reference:'v',score:.8},
    {kind:'face',group:1,reference:'f',score:.9}]}
  const history=[ignoreDecision('F1','',first.row),ignoreDecision('V2','',voice.row)]
  const view={...lab,report:scan,index:indexReport(visibleReport(scan,history))}
  function list(paused:boolean){
    const links=[{kind:'voice' as const,id:'v',name:'Guide',paused},{kind:'face' as const,id:'f',name:'Pilot',paused}]
    const candidates=castEvidence(view,items.map(c=>[c.id,view.index.appearances.filter(r=>r.id===c.id)]),[],links,[],undefined,history)
    const rows=faceReview(candidates,view,names,links,history,[],[],[],[])
    return castSuggestions(candidates,rows,names,{},history)
  }
  expect([...list(false).values()].map(s=>s.at)).toEqual([3,4])
  expect(view.index.extras.matches).toEqual([])
  expect(list(true).size).toBe(0)
  history.push({id:'V2',action:'reject',at:1,name:'GUIDE'},{id:'F1',action:'reject',at:1,name:'Pilot'})
  expect(list(false).size).toBe(0)
})

it('explains excluded faces and clears stale selections after a blocked save',async()=>{
  render(<SampleTools.Provider value={{...job,names,faces,quick:vi.fn()}}>
    <SuggestedMatches suggestions={suggestions} confirm={async()=>false} busy={false} tc={String} audition={vi.fn()}/>
  </SampleTools.Provider>)
  fireEvent.click(screen.getByText('Review suggestions (4)'))
  expect(screen.getByText(/1 face excluded.*outline.*Find face/)).toBeVisible()
  fireEvent.click(screen.getAllByText('Load')[0])
  fireEvent.click(screen.getByText('Select loaded faces and played clips (1)'))
  fireEvent.click(screen.getByText('Confirm selected (1)'))
  expect(await screen.findByRole('alert')).toHaveTextContent(/Reopen the cut/)
  expect(screen.getByText('Confirm selected (0)')).toBeDisabled()
})

it('corrects only the chosen face and played voice with the current character list',async()=>{
  const confirm=vi.fn(async()=>true)
  render(<SampleTools.Provider value={{...job,names,faces,quick:vi.fn()}}>
    <SuggestedMatches suggestions={suggestions} confirm={confirm} busy={false} tc={String}
      audition={(_a,_b,sequence)=>sequence?.done(true)}/>
  </SampleTools.Provider>)
  fireEvent.click(screen.getByText('Review suggestions (4)'))
  const facePicker=screen.getByLabelText('Character for face at 1')
  const voicePicker=screen.getByLabelText('Character for voice at 1')
  expect(facePicker).toBeDisabled()
  expect(voicePicker).toBeDisabled()
  fireEvent.click(screen.getAllByText('Load')[0])
  fireEvent.click(screen.getAllByText('Play clip')[0])
  fireEvent.change(facePicker,{target:{value:'Guide'}})
  fireEvent.change(voicePicker,{target:{value:'Pilot'}})
  expect(screen.getByLabelText('Character for face at 3')).toHaveValue('Pilot')
  expect(screen.getByLabelText('Character for voice at 4')).toHaveValue('Guide')
  expect(confirm).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Confirm selected (2)'))
  const chosen=[{...voice,correctedName:'Pilot'},{...first,correctedName:'Guide'}]
  await waitFor(()=>expect(confirm).toHaveBeenCalledWith(chosen))
  const changes=suggestionChanges(report,{},suggestions,chosen,names)!
  const result=splitSamples(report,changes)
  expect(changes['F'+result.faces[0].group]).toBe('Guide')
  expect(changes['V'+result.voices[0].group]).toBe('Pilot')
  expect(Object.keys(changes)).toHaveLength(2)
  expect(suggestionChanges(report,{},suggestions,chosen,['Pilot'])).toBeUndefined()
  expect(suggestionChanges(report,{},suggestions,[{...chosen[0],token:'old'}],names)).toBeUndefined()
})

it('flags an original scan conflicting with a correction and excludes it from select all',async()=>{
  const scan:Report={...report,faces:[...report.faces,{at:8,group:0}],
    related:[{kind:'face',group:1,other:0,score:.97}]}
  const labels={F0:'Pilot',...suggestionChanges(scan,{},suggestions,[{...first,correctedName:'Guide'}],names)}
  const view={...lab,report:scan,labels,index:indexReport(splitSamples(scan,labels))}
  const ids=[...new Set(view.index.appearances.map(r=>r.id))]
  const candidates=castEvidence(view,ids.map(id=>[id,view.index.appearances.filter(r=>r.id===id)]),[],[])
  const rows=faceReview(candidates,view,names,[],[],[],[],[],[])
  const left=castSuggestions(candidates,rows,names,labels,[])
  expect([...left.values()].map(s=>[s.at,s.disputed])).toEqual([[3,true]])
  render(<SuggestedMatches suggestions={left} confirm={vi.fn()} busy={false} tc={String} audition={vi.fn()}/>)
  fireEvent.click(screen.getByText('Review suggestions (1)'))
  fireEvent.click(screen.getByText('Load'))
  expect(screen.getByText(/Check individually/)).toBeVisible()
  expect(screen.getByText('Select loaded faces and played clips (0)')).toBeDisabled()
  expect(screen.getByRole('checkbox')).toBeEnabled()
})

it('plays a page in sequence and accepts only finished clips without selecting them',()=>{
  const audition=vi.fn()
  render(<SuggestedMatches suggestions={suggestions} confirm={vi.fn()} busy={false} tc={String} audition={(a,b,seq)=>{
    audition(a,b)
    seq?.done(a===1)
  }}/>)
  fireEvent.click(screen.getByText('Review suggestions (4)'))
  fireEvent.click(screen.getByText('Play clips on page'))
  expect(audition.mock.calls).toEqual([[1,2],[4,5]])
  expect(screen.getByText('Select loaded faces and played clips (1)')).toBeEnabled()
  expect(screen.getByText('Confirm selected (0)')).toBeDisabled()
})

it('requires confirmed dialogue on the actual clip before highlighting reference agreement',()=>{
  const withSupport=items.map(c=>({...c,support:[{start:1,end:2,text:'Hi',speaker:'Guide',speaker_manual:true}]}))
  const selected=[...castSuggestions(withSupport,faces,names,{},[]).values()].filter(e=>e.supported)
  expect(selected.map(e=>e.at)).toEqual([1])
  expect(selected[0].row.speaking).toBe(true)
})
