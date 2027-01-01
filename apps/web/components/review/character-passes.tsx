'use client'

import * as React from 'react'
import {FacePositionPass} from './face-position-pass'
import {FindRemaining} from './find-remaining'
import {SampleTools} from './face-assignment'
import {WardrobePass} from './wardrobe-pass'

// One owner per saved analysis. Keep the two passes in distinct slots as
// their saved states load independently, and interlock starts until saved.
export function CharacterPasses({positions,wardrobe,actions,children}:{
  actions?:React.ReactNode;children?:React.ReactNode
  positions?:React.ComponentProps<typeof FacePositionPass>
  wardrobe?:React.ComponentProps<typeof WardrobePass>
}){
  const [expanded,toggle]=React.useState(false)
  const [starting,setStarting]=React.useState<'positions'|'wardrobe'>()
  const tools=React.useContext(SampleTools)
  const [running,setRunning]=React.useState(false)
  const state=positions?.state
  const locating=starting==='positions'||!!state&&(!state.patch||!!state.recovery)
  const matching=starting==='wardrobe'||!!wardrobe?.state?.pending
  return <>
    <div className="flex shrink-0 flex-wrap items-center gap-1">
    {wardrobe&&<WardrobePass key="wardrobe" {...wardrobe} locating={locating||running}
      onStarting={active=>setStarting(active?'wardrobe':undefined)}/>}
      {actions}
      <button type="button" aria-expanded={expanded} onClick={()=>toggle(!expanded)}
        className="rounded border border-border px-2 py-1 text-text-primary hover:bg-bg-hover">
        Analysis tools{locating?' · Locating faces':running?' · Searching':matching?' · Matching':''} {expanded?'▴':'▾'}
      </button>
    </div>
    <div hidden={!expanded} className="max-h-[40%] shrink-0 space-y-2 overflow-auto rounded border border-border p-2">
    {tools?.finder&&tools.faces&&wardrobe&&positions&&<FindRemaining
      finder={tools.finder} faces={tools.faces} tc={wardrobe.tc} blocked={locating||matching}
      running={running} setRunning={setRunning}/>}
    {positions&&<FacePositionPass key="positions" {...positions} matching={matching||running}
      onStarting={active=>setStarting(active?'positions':undefined)}/>}
    {children}
    </div>
  </>
}
