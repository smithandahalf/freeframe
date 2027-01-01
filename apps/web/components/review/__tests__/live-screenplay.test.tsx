import { act, fireEvent, render, screen } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { afterEach, expect, it, vi } from 'vitest'
import { useReviewStore } from '@/stores/review-store'
import { speakerColor } from '@/lib/transcripts'
import { api } from '@/lib/api'
import { CharacterLab } from '../character-lab'

vi.mock('@/lib/api', () => ({ api: { get: vi.fn(), patch: vi.fn() } }))
vi.mock('@/lib/vfx', () => ({ usePictureRate: () => 24, useSourceBase: () => null }))
vi.mock('@/lib/character-session', () => ({ useLab: () => null }))
vi.mock('../studio-review', () => ({ StudioReview: () => null }))
vi.mock('@/stores/auth-store', () => ({ useAuthStore: () => 'editor' }))

function move(time: number) {
  act(() => useReviewStore.getState().setPlayheadTime(time))
}

function open(inline=false,extra=false) {
  const sheet = { version_id: 'cut', script_scenes:extra?[{key:'A',heading:'EXT. PLATFORM - DAY'},{key:'C',heading:'41 OMITTED 41'},{key:'D',heading:'INT. GARAGE',status:'omitted'}]:[], rows: [
    ...(extra?[{id:'c',number:'41',location:'ARCHIVE',script_key:'C',start:5,end:6},{id:'d',number:'42',location:'REMOVED',script_key:'D',start:4,end:5}]:[]),
    { id: 'a', number: '12', start: 1, end: 6, location: 'PLATFORM', script_key:'A', description:'Continuity summary' },
    { id: 'b', number: '15', start: 6, end: 9, location: 'TRACKS', script_key:'B', description:'AI notes' },
  ] }
  const segments = [
    { start: 2, end: 4, text: 'Stand  back!', speaker: 'Conductor' },
    { start: 10, end: 12, text: 'All clear.', speaker: 'Porter' },
  ]
  return render(<SWRConfig value={{ provider: () => new Map(), revalidateOnMount: false,
    fallback: { '/assets/film/continuity/sheet': sheet,
      '/assets/film/versions/cut/transcript/script-actions': { placements:{}, scenes:[
        {key:'A',blocks:[{id:'a'.repeat(64),text:'The train arrives.'},...(extra?[{id:'c'.repeat(64),text:'Steam rises.'}]:[])]},
        {key:'B',blocks:[{id:'b'.repeat(64),text:'A light fades.'}]},
      ]} } }}>
    <CharacterLab inline={inline?{change:vi.fn(),highlight:text=>text}:undefined} initialView="Screenplay" project="project" asset="film" version="cut"
      revision="1" segments={segments} close={vi.fn()} approve={vi.fn()} audition={vi.fn()} canSave={false} />
  </SWRConfig>)
}

afterEach(() => { useReviewStore.getState().reset() })

it('follows words, pauses, and reverse seeks on the monitor clock', () => {
  const { container } = open()
  move(2)
  const row = container.querySelector('[data-reading="0"]')!
  expect(row).toHaveAttribute('aria-current', 'time')
  expect(row.textContent).toContain('Stand  back!')
  expect(row.querySelector('mark')).toHaveTextContent('Stand')
  expect(screen.getByText('Conductor')).toHaveClass('font-bold')
  move(3.5)
  expect(row.querySelector('mark')).toHaveTextContent('back!')
  expect(screen.getByRole('timer')).toHaveTextContent('0:01.5 / 0:02.0')
  move(2.1)
  expect(row.querySelector('mark')).toHaveTextContent('Stand')
  move(4)
  expect(container.querySelector('mark')).toBeNull()
  expect(row).not.toHaveAttribute('aria-current')
  expect(screen.getByRole('timer')).toHaveTextContent('0:03.0 / 0:05.0')
})

it('bolds only the active description and follows a silent scene', () => {
  const { container } = open()
  move(1.2)
  expect(screen.getByText('The train arrives.')).toHaveClass('font-bold')
  move(6)
  expect(screen.getByText('The train arrives.')).not.toHaveClass('font-bold')
  expect(screen.getByText('A light fades.')).toHaveClass('font-bold')
  expect(screen.getByText('Scene 15')).toBeInTheDocument()
  expect(container.querySelector('mark')).toBeNull()
  move(9)
  expect(screen.getByText('Between lines')).toBeInTheDocument()
  expect(container.querySelector('[data-active-scene]')).toBeNull()
})

it('can turn off estimates and still seek to an exact line', () => {
  const { container } = open()
  fireEvent.click(screen.getByLabelText('Words (estimated)'))
  fireEvent.click(container.querySelector('[data-reading="1"]')!)
  expect(useReviewStore.getState().seekTarget).toMatchObject({ time: 10, pause: true })
  expect(container.querySelector('mark')).toBeNull()
  expect(screen.getByText('Line · Porter')).toBeInTheDocument()
  fireEvent.click(screen.getByLabelText('Words (estimated)'))
  expect(container.querySelector('mark')).toHaveTextContent('All')
})


it.each([true,false])('matches transcript speaker colors in screenplay (inline %s)',inline=>{
  open(inline)
  for(const [i,name] of ['Conductor','Porter'].entries()){
    const cue=inline?screen.getByLabelText('Speaker of line '+(i+1)).parentElement:screen.getByText(name)
    expect(cue).toHaveStyle({color:speakerColor(name)})
  }
})

it('keeps the exact distant scene and speaker editable without mounting an entire feature', () => {
  vi.stubGlobal('IntersectionObserver',class { observe(){} disconnect(){} unobserve(){} })
  try {
    const segments=Array.from({length:1000},(_,i)=>({start:i*3,end:i*3+2,text:'Line '+i,speaker:'Guide'}))
    const rows=segments.map((line,i)=>({...line,id:String(i),location:'Place '+i,number:String(i),description:'Action '+i}))
    const change=vi.fn()
    const {container}=render(<SWRConfig value={{provider:()=>new Map(),revalidateOnMount:false,
      fallback:{'/assets/film/continuity/sheet':{version_id:'cut',rows}}}}>
      <CharacterLab inline={{change,highlight:text=>text}} initialView="Screenplay" project="project" asset="film"
        version="cut" revision="1" segments={segments} close={vi.fn()} approve={vi.fn()} audition={vi.fn()} canSave={false}/>
    </SWRConfig>)
    move(2701)
    expect(container.querySelector('[data-active-scene]')).toHaveTextContent('Place 900')
    expect(container.querySelector('[data-active-scene]')).not.toHaveTextContent('Action 900')
    expect(container.querySelector('[data-reading="900"]')).toHaveAttribute('aria-current','time')
    expect(container.querySelectorAll('[data-reading]').length).toBeLessThan(64)
    const speaker=screen.getByLabelText('Speaker of line 901')
    fireEvent.focus(speaker)
    fireEvent.change(speaker,{target:{value:'__none'}})
    expect(change).toHaveBeenCalledWith(900,'__none')
    move(4)
    expect(container.querySelector('[data-reading="1"]')).toHaveAttribute('aria-current','time')
  }finally{vi.unstubAllGlobals()}
})

it('moves only script action and keeps the AI summary out of the reader', async () => {
  const {container} = open()
  expect(screen.queryByText('Continuity summary')).toBeNull()
  const block='a'.repeat(64)
  vi.mocked(api.patch).mockResolvedValueOnce({placements:{['a/'+block]:{start:2,after:true}},updated_at:'2'})
  fireEvent.click(screen.getByText('Arrange action'))
  fireEvent.dragStart(screen.getByText('The train arrives.'), {dataTransfer:{setData:vi.fn()}})
  const line=container.querySelector('[data-reading="0"]')!
  fireEvent(line, Object.assign(new Event('drop',{bubbles:true}),{clientY:10}))
  expect(await screen.findByTitle('Return action to scene heading')).toBeInTheDocument()
  expect(api.patch).toHaveBeenCalledWith('/assets/film/versions/cut/transcript/script-actions',
    {block,scene:'a',line:0,after:true,revision:'1'})
  expect(line.compareDocumentPosition(screen.getByText('The train arrives.')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

it('can place action by searching other scenes without dragging', async () => {
  open()
  vi.mocked(api.patch).mockResolvedValueOnce({placements:{},updated_at:'2'})
  fireEvent.click(screen.getByText('Arrange action'))
  fireEvent.click(screen.getByText('The train arrives.'))
  fireEvent.change(screen.getByLabelText('Find dialogue for action'),{target:{value:'Porter'}})
  fireEvent.click(screen.getByText('Before'))
  expect(await screen.findByText('Action moved in this cut only.')).toBeInTheDocument()
  expect(api.patch).toHaveBeenLastCalledWith('/assets/film/versions/cut/transcript/script-actions',
    {block:'a'.repeat(64),scene:'a',line:1,after:false,revision:'1'})
})


it('reads one plain action block up front and moves it together only in arrangement mode',async()=>{
  const {container}=open(false,true)
  const text='The train arrives. Steam rises.'
  const block=screen.getByText(text)
  expect(block.tagName).toBe('P')
  expect(block.closest('section')).toHaveTextContent('EXT. PLATFORM - DAY')
  expect(screen.queryByText(/ARCHIVE|OMITTED|GARAGE|REMOVED/)).toBeNull()
  expect(screen.queryByTitle(/Drag to dialogue/)).toBeNull()
  expect(block.compareDocumentPosition(container.querySelector('[data-reading="0"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  fireEvent.click(screen.getByText('Arrange action'))
  expect(screen.getByText(text)).toHaveAttribute('draggable','true')
  vi.mocked(api.patch).mockResolvedValueOnce({placements:{},updated_at:'2'})
  fireEvent.click(screen.getByText(text))
  fireEvent.click(screen.getByText('After'))
  expect(await screen.findByText('Action moved in this cut only.')).toBeInTheDocument()
  expect(api.patch).toHaveBeenLastCalledWith('/assets/film/versions/cut/transcript/script-actions',
    {block:'a'.repeat(64),companions:['c'.repeat(64)],scene:'a',line:0,after:true,revision:'1'})
  fireEvent.click(screen.getByText('Done arranging'))
  expect(screen.getByText(text).tagName).toBe('P')
})

it('removes a grouped action only from this cut and lets the editor restore it',async()=>{
  const {container}=open(false,true)
  const block='a'.repeat(64)
  const companion='c'.repeat(64)
  const text='The train arrives. Steam rises.'
  fireEvent.click(screen.getByText('Arrange action'))
  vi.mocked(api.patch).mockResolvedValueOnce({placements:{
    ['a/'+block]:{hidden:true},['a/'+companion]:{hidden:true}
  },updated_at:'2'})
  fireEvent.click(screen.getAllByRole('button',{name:'Remove action from this screenplay'})[0])
  expect(await screen.findByText('Removed action (1)')).toBeInTheDocument()
  expect(container.querySelector('article')).not.toHaveTextContent(text)
  expect(container.querySelector('article')).toHaveTextContent('Stand back!')
  expect(api.patch).toHaveBeenLastCalledWith('/assets/film/versions/cut/transcript/script-actions',
    {block,companions:[companion],scene:'a',line:null,after:false,hidden:true,revision:'1'})
  vi.mocked(api.patch).mockResolvedValueOnce({placements:{},updated_at:'3'})
  fireEvent.click(screen.getByText('Removed action (1)'))
  fireEvent.click(screen.getByText('Restore'))
  expect(await screen.findByText('Action restored.')).toBeInTheDocument()
  expect(container.querySelector('article')).toHaveTextContent(text)
})
