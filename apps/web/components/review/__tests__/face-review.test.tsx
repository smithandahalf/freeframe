import {fireEvent,render,screen,waitFor,within} from '@testing-library/react'
import {expect,it,vi} from 'vitest'
import {castEvidence} from '@/lib/cast-evidence'
import {faceReview,reviewSet,ambiguous,followUpFaces} from '@/lib/face-review'
import {indexReport,type Appearance,type FaceBox,type Report} from '@/lib/character-lab'
import {appearanceKey,splitSamples,visibleReport,type Decision} from '@/lib/recognition'
import {FaceBatch,BatchDialog} from '../face-batch'
import {SampleAssignment,SampleTools} from '../face-assignment'

vi.mock('@/lib/api',()=>({api:{post:vi.fn(async(_:string,{target}:{target:number})=>({url:'https://preview.invalid/'+target}))}}))

const job={asset:'cut',version:'1',project:'p',spans:[]}
const box:FaceBox=[.2,.3,.3,.4]
const report:Report={schema:1,job,voiceEnabled:false,voices:[],seconds:30,
  faces:[{at:1,group:0,box},{at:2,group:1,box},{at:4,group:1,box},{at:5,group:2,box},
    {at:6,group:3,box},{at:9,group:1,box},{at:14,group:2,box},{at:17,group:4,box},{at:21,group:1}],
  related:[{kind:'face',group:1,other:0,score:.91},{kind:'face',group:2,other:0,score:.9}]}
const scene={start:0,end:7,characters:['Pilot','Guide']}
const shots=[{a:0,b:3,clip:'A'},{a:8,b:10,clip:'A'}]
function build(input=report,history:Decision[]=[],labels:Record<string,string>={F0:'Pilot'},names=['Pilot','Guide']){
  const index=indexReport(visibleReport(splitSamples(input,labels),history))
  const lab={job,index,audio:false,labels}
  const groups=new Map<string,Appearance[]>()
  for(const r of index.appearances)groups.set(r.id,[...groups.get(r.id)??[],r])
  return faceReview(castEvidence(lab,[...groups],[],[]),lab,names,[],history,shots,[scene],[scene],[])
}

it('uses script, scene and source clip context, without admitting a bystander or another scene',()=>{
  const all=build()
  const seed=all.get('F1:2')!
  expect(seed.guesses[0].why).toContain('script scene')
  expect(seed.guesses[0].why).toContain('source clip')
  expect(all.get('F3:6')?.guesses).toEqual([])
  expect(reviewSet(all,seed,'Pilot').map(r=>r.at)).toEqual([2,4,5,9])
  expect(reviewSet(all,all.get('F0:1')!,'Pilot').map(r=>r.at)).toEqual([2,4,5,9])
  expect(all.get('F1:21')?.eligible).toBe(false)
})

it('leaves out co-visible people, removed speakers, rejections, ignores and explicit corrections',()=>{
  const overlap=build({...report,faces:[...report.faces,{at:4,group:2,box},{at:1,group:3,box}]})
  expect(reviewSet(overlap,overlap.get('F1:2')!,'Pilot').map(r=>r.at)).toEqual([2,5,9])
  expect(build(report,[],{F0:'Pilot'},['Guide']).get('F1:2')?.guesses).toEqual([])
  const all=build(report,[{action:'reject',id:'F2',name:'Pilot',at:1},{action:'omit',id:'F1',sample:[4,4],name:'',at:2}])
  // Omitting an appearance retires the original group's visual evidence.
  expect(all.has('F1:4')).toBe(false)
  expect(all.get('F1:2')?.guesses).toEqual([])
  expect(all.get('F2:5')?.guesses).toEqual([])
  const corrected=build(report,[],{F0:'Pilot',[appearanceKey(report,'F1',4)!]:'Guide'})
  expect(corrected.has('F1:4')).toBe(false)
  expect(corrected.get('F1:2')?.guesses).toEqual([])
  expect(corrected.get(appearanceKey(report,'F1',4)!+':4')?.anchor).toBe('Guide')
})

it('keeps two close visual guesses for individual review',()=>{
  const all=build({...report,related:[...report.related!,{kind:'face',group:1,other:4,score:.91}]},[],{F0:'Pilot',F4:'Guide'})
  const r=all.get('F1:4')!
  expect(ambiguous(r.guesses)).toBe(true)
  expect(reviewSet(all,r,'Pilot')).toEqual([])
})

it('only submits checked decoded appearances once, including across groups',async()=>{
  const faces=build()
  const confirmFaces=vi.fn(async()=>true)
  const mock=vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({drawImage:vi.fn(),strokeRect:vi.fn()} as unknown as CanvasRenderingContext2D)
  try{
    render(<SampleTools.Provider value={{...job,names:['Pilot'],faces,quick:vi.fn(),confirmFaces}}>
      <FaceBatch seed={faces.get('F1:2')!} tc={String} busy={false}/>
    </SampleTools.Provider>)
    fireEvent.click(screen.getByText('Review 4 possible matches'))
    const dialog=within(screen.getByRole('dialog'))
    await waitFor(()=>expect(dialog.getAllByAltText('Cut preview')).toHaveLength(3))
    expect(dialog.getByText('This scene (3)')).toHaveAttribute('aria-pressed','true')
    expect(dialog.queryByText(/9 · Same source clip/)).toBeNull()
    fireEvent.click(dialog.getByText('All matches (4)'))
    await waitFor(()=>expect(dialog.getAllByAltText('Cut preview')).toHaveLength(4))
    const images=dialog.getAllByAltText('Cut preview')
    for(const img of images.slice(0,3)){
      Object.defineProperties(img,{naturalWidth:{value:480},naturalHeight:{value:270}})
      fireEvent.load(img)
    }
    const first=dialog.getAllByRole('checkbox')[0]
    fireEvent.click(dialog.getAllByLabelText('Selected face')[0])
    expect(first).toBeChecked()
    fireEvent.click(dialog.getAllByLabelText('Frame with selected face outlined')[0])
    expect(first).not.toBeChecked()
    fireEvent.click(dialog.getByText('Select all loaded (3)'))
    const checks=dialog.getAllByRole('checkbox')
    expect(checks[3]).toBeDisabled()
    fireEvent.click(checks[1])
    fireEvent.click(dialog.getByText('Confirm 2 as Pilot'))
    expect(confirmFaces).toHaveBeenCalledExactlyOnceWith([faces.get('F1:2'),faces.get('F2:5')],'Pilot')
  }finally{mock.mockRestore()}
})


it('shows the two strongest guesses with the saved photo without choosing for the editor',()=>{
  const faces=build({...report,related:[...report.related!,{kind:'face',group:1,other:4,score:.91}]},[],{F0:'Pilot',F4:'Guide'})
  const index=indexReport(report)
  const lab={index,job,labels:{},audio:false}
  const item=castEvidence(lab,[['F1',index.appearances.filter(r=>r.id==='F1')]],[],[])[0]
  const save=vi.fn()
  render(<SampleTools.Provider value={{...job,faces,portraits:new Map([['Pilot','/9j/']]),names:['Guide','Pilot'],quick:vi.fn()}}>
    <SampleAssignment item={item} start={4} tc={String} names={['Guide','Pilot']} close={vi.fn()} save={save} busy={false}/>
  </SampleTools.Provider>)
  expect(screen.getByText('Possibly Pilot or Guide')).toBeVisible()
  expect(screen.getByText('Pilot').closest('button')?.querySelector('img')).toHaveAttribute('src','data:image/jpeg;base64,/9j/')
  expect(screen.getByText('Assign this appearance')).toBeDisabled()
  fireEvent.click(screen.getByText('Guide'))
  fireEvent.click(screen.getByText('Assign this appearance to Guide'))
  expect(save).toHaveBeenCalledExactlyOnceWith('Guide',false)
})

it('limits a shot to one edit and clears picks when moving to the full scene',async()=>{
  const faces=build({...report,faces:[...report.faces,{group:2,at:2.75,box}]})
  const confirmFaces=vi.fn(async()=>true)
  render(<SampleTools.Provider value={{...job,names:['Pilot'],faces,quick:vi.fn(),confirmFaces}}>
    <FaceBatch seed={faces.get('F0:1')!} tc={String} busy={false}/>
  </SampleTools.Provider>)
  fireEvent.click(screen.getByText('Review 5 possible matches'))
  const dialog=within(screen.getByRole('dialog'))
  expect(dialog.getByText('This shot (2)')).toHaveAttribute('aria-pressed','true')
  expect(dialog.getAllByRole('checkbox')).toHaveLength(2)
  const mock=vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({drawImage:vi.fn(),strokeRect:vi.fn()} as unknown as CanvasRenderingContext2D)
  try{
    const img=(await dialog.findAllByAltText('Cut preview'))[0]
    Object.defineProperties(img,{naturalWidth:{value:480},naturalHeight:{value:270}})
    fireEvent.load(img)
    fireEvent.click(dialog.getByText('Select all loaded (1)'))
    expect(dialog.getByText('Confirm 1 as Pilot')).toBeEnabled()
    fireEvent.click(dialog.getByText('This scene (4)'))
    expect(dialog.getAllByRole('checkbox')).toHaveLength(4)
    expect(dialog.getByText('Confirm 0 as Pilot')).toBeDisabled()
    expect(confirmFaces).not.toHaveBeenCalled()
  }finally{mock.mockRestore()}
})

it('requires matching face evidence for nearby positions and never chains across edits',()=>{
  const scan={...report,related:[],faces:[{at:1,group:0,box},{at:1.25,group:1,box},
    {at:1.5,group:2,box},{at:9,group:3,box},{at:1.3,group:4,box:[.65,.1,.2,.2] as FaceBox}]}
  expect(build(scan).get('F1:1.25')?.guesses).toEqual([])
  const faces=build({...scan,related:[{kind:'face',group:1,other:0,score:.91}]})
  expect(faces.get('F1:1.25')?.guesses[0].why).toContain('Nearby')
  const seed=faces.get('F0:1')!
  expect(reviewSet(faces,seed,'Pilot').map(f=>f.at)).toEqual([1.25])
  expect(faces.get('F1:1.25')?.anchor).toBeUndefined()
  expect(build(scan,[{id:'F1',name:'Pilot',action:'reject',at:9}]).get('F1:1.25')?.guesses).toEqual([])
  expect(build(scan,[],{F0:'Pilot',F1:''}).get('F1:1.25')?.guesses).toEqual([])
})

it('keeps simultaneous lookalikes out of bulk review even when one has no outline',()=>{
  const all=build({...report,faces:[...report.faces,{at:4,group:2}]})
  expect(all.get('F1:4')?.eligible).toBe(false)
  expect(all.get('F2:4')?.eligible).toBe(false)
})

it('excludes an appearance spanning the edit from both sides of batch review',()=>{
  const all=build({...report,faces:[...report.faces,...[2.4,2.8,3.1].map(at=>({at,group:1,box}))].sort((a,b)=>a.at-b.at)})
  const crossing=all.get('F1:2')!
  expect(crossing.row.end).toBe(3.1)
  expect(reviewSet(all,crossing,'Pilot')).toEqual([])
  expect(reviewSet(all,all.get('F0:1')!,'Pilot')).not.toContain(crossing)
})

it('explains missing outlines in a batch and directs failed saves back to the cut',async()=>{
  const faces=build({...report,faces:[...report.faces,{at:6.75,group:1}]})
  const confirmFaces=vi.fn(async()=>false)
  const mock=vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({drawImage:vi.fn(),strokeRect:vi.fn()} as unknown as CanvasRenderingContext2D)
  try{
    render(<SampleTools.Provider value={{...job,names:['Pilot'],faces,quick:vi.fn(),confirmFaces}}>
      <FaceBatch seed={faces.get('F1:2')!} tc={String} busy={false}/>
    </SampleTools.Provider>)
    fireEvent.click(screen.getByText('Review 4 possible matches'))
    const dialog=within(screen.getByRole('dialog'))
    expect(dialog.getByText(/1 face excluded.*outline.*Find face/)).toBeVisible()
    const image=(await dialog.findAllByAltText('Cut preview'))[0]
    Object.defineProperties(image,{naturalWidth:{value:480},naturalHeight:{value:270}})
    fireEvent.load(image)
    fireEvent.click(dialog.getByText('Select all loaded (1)'))
    fireEvent.click(dialog.getByText('Confirm 1 as Pilot'))
    expect(await dialog.findByRole('alert')).toHaveTextContent(/Reopen the cut/)
    expect(dialog.getByText('Confirm 0 as Pilot')).toBeDisabled()
  }finally{mock.mockRestore()}
})

it('does not offer unverified siblings in the next batch after one wrong assignment',()=>{
  const key=appearanceKey(report,'F1',2)!
  const faces=build({...report,related:[]},[],{[key]:'Guide'})
  expect(faces.get(key+':2')?.anchor).toBe('Guide')
  for(const at of [4,9,21])expect(faces.get('F1:'+at)?.guesses).toEqual([])
  expect(reviewSet(faces,faces.get(key+':2')!,'Guide')).toEqual([])
})

it('offers separate unknown groups from the shot and scene without creating guesses or crossing decisions',()=>{
  const input={...report,related:[],faces:[0.5,1.1,2.3,2.9,4,5,6,9].map((at,group)=>({at,group,box}))}
  const id=appearanceKey(input,'F0',0.5)!
  const history:Decision[]=[{action:'reject',id:'F5',name:'Pilot',at:1}]
  const all=build(input,history,{[id]:'Pilot',F6:'Guide'})
  const batch=followUpFaces(all,id,'Pilot',history)!
  expect(batch.rows.map(r=>r.at)).toEqual([1.1,2.3,2.9,4])
  expect(batch.rows.every(r=>!r.guesses.length)).toBe(true)
  render(<SampleTools.Provider value={{...job,faces:all,names:['Pilot'],quick:vi.fn()}}>
    <BatchDialog {...batch} manual tc={String} busy={false} confirm={vi.fn()}/>
  </SampleTools.Provider>)
  fireEvent.click(screen.getByText('Review nearby faces'))
  expect(screen.getByText('This shot (3)')).toHaveAttribute('aria-pressed','true')
  fireEvent.click(screen.getByText('This scene (4)'))
  expect(screen.getAllByRole('checkbox')).toHaveLength(4)
  expect(screen.getByText('Select visual matches (0)')).toBeVisible()
  expect(screen.getByText('Confirm 0 as Pilot')).toBeDisabled()
})
