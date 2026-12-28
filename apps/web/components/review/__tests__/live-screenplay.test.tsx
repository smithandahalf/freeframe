import { act, fireEvent, render, screen } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { afterEach, expect, it, vi } from 'vitest'
import { useReviewStore } from '@/stores/review-store'
import { speakerColor } from '@/lib/transcripts'
import { CharacterLab } from '../character-lab'

vi.mock('@/lib/api', () => ({ api: { get: vi.fn() } }))
vi.mock('@/lib/vfx', () => ({ usePictureRate: () => 24, useSourceBase: () => null }))
vi.mock('@/lib/character-session', () => ({ useLab: () => null }))
vi.mock('../studio-review', () => ({ StudioReview: () => null }))
vi.mock('@/stores/auth-store', () => ({ useAuthStore: () => 'editor' }))

function move(time: number) {
  act(() => useReviewStore.getState().setPlayheadTime(time))
}

function open(inline=false) {
  const sheet = { version_id: 'cut', rows: [
    { id: 'a', number: '12', start: 1, end: 6, location: 'PLATFORM', description: 'The train arrives.' },
    { id: 'b', number: '15', start: 6, end: 9, location: 'TRACKS', description: 'A light fades.' },
  ] }
  const segments = [
    { start: 2, end: 4, text: 'Stand  back!', speaker: 'Conductor' },
    { start: 10, end: 12, text: 'All clear.', speaker: 'Porter' },
  ]
  return render(<SWRConfig value={{ provider: () => new Map(), revalidateOnMount: false,
    fallback: { '/assets/film/continuity/sheet': sheet } }}>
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
    expect(container.querySelector('[data-active-scene]')).toHaveTextContent('Action 900')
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
