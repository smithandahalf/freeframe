import {fireEvent,render,screen} from '@testing-library/react'
import {expect,it,vi} from 'vitest'
import {CharacterPasses} from '../character-passes'
import {indexReport,type Report} from '@/lib/character-lab'
import {requestPass,requestPositions} from '@/lib/face-positions'

vi.mock('@/lib/face-positions',async original=>({
  ...await original<typeof import('@/lib/face-positions')>(),
  requestPass:vi.fn(),requestPositions:vi.fn(),
  fetchPositions:()=>new Promise(()=>{}),fetchPass:()=>new Promise(()=>{})
}))

const report:Report={schema:1,job:{asset:'film',version:'cut',project:'project',spans:[]},
  seconds:10,voiceEnabled:false,voices:[],faces:[{group:0,at:1,box:[.2,.2,.2,.2]},{group:1,at:5}]}
const archive={savedAt:1,key:{} as CryptoKey}
const common={id:'cut',archive,connection:{channel:'test',key:archive.key},refresh:vi.fn(),report,rows:indexReport(report).appearances}
const ticket={id:'job',channel:'test',started:1}
const wardrobe={...common,wardrobe:{current:new Map(),prior:[]},tc:String,state:null}
const positions={...common,available:1,added:0,state:null}

it('keeps one wardrobe control through repeated state changes and waits for position recovery',()=>{
  const view=render(<CharacterPasses wardrobe={wardrobe}/>)
  for(let i=0;i<8;i++){
    view.rerender(<CharacterPasses wardrobe={wardrobe} positions={{...positions,state:{ticket}}}/>)
    view.rerender(<CharacterPasses positions={positions}/>)
  }
  const patch={analysis:'test',boxes:[]}
  view.rerender(<CharacterPasses wardrobe={wardrobe} positions={{...positions,state:{ticket,patch,recovery:{ticket,missing:[1]}}}}/>)
  fireEvent.click(screen.getByRole('button',{name:'Wardrobe'}))
  const start=screen.getByRole('button',{name:'Check outfits on Mac Studio'})
  expect(start).toBeDisabled()
  expect(screen.getByText(/Face positions are in progress/)).toBeVisible()
  fireEvent.click(start)
  expect(requestPass).not.toHaveBeenCalled()
  view.rerender(<CharacterPasses wardrobe={wardrobe} positions={{...positions,state:{ticket,patch}}}/>)
  expect(start).toBeEnabled()
  fireEvent.click(screen.getByText('Close'))
  expect(screen.getAllByText('Wardrobe')).toHaveLength(1)
})

it('keeps the position pass idle while wardrobe runs',()=>{
  const state={revision:'r',looks:[],pending:{ticket,analysis:'a',indices:[0]}}
  const view=render(<CharacterPasses wardrobe={{...wardrobe,state}} positions={positions}/>)
  const add=screen.getByText('Add face positions')
  expect(add).toBeDisabled()
  fireEvent.click(add)
  expect(requestPositions).not.toHaveBeenCalled()
  view.rerender(<CharacterPasses wardrobe={wardrobe} positions={positions}/>)
  expect(add).toBeEnabled()
})
