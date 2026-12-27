'use client'

import * as React from 'react'
import {FacePositionPass} from './face-position-pass'
import {FindRemaining} from './find-remaining'
import {SampleTools} from './face-assignment'
import {WardrobePass} from './wardrobe-pass'

// One owner per saved analysis. Keep the two passes in distinct slots as
// their saved states load independently, and interlock starts until saved.
export function CharacterPasses({positions,wardrobe}:{
  positions?:React.ComponentProps<typeof FacePositionPass>
  wardrobe?:React.ComponentProps<typeof WardrobePass>
}){
  const [starting,setStarting]=React.useState<'positions'|'wardrobe'>()
  const tools=React.useContext(SampleTools)
  const [running,setRunning]=React.useState(false)
  const state=positions?.state
  const locating=starting==='positions'||!!state&&(!state.patch||!!state.recovery)
  const matching=starting==='wardrobe'||!!wardrobe?.state?.pending
  return <>
    {tools?.finder&&tools.faces&&wardrobe&&positions&&<FindRemaining
      finder={tools.finder} faces={tools.faces} tc={wardrobe.tc} blocked={locating||matching}
      running={running} setRunning={setRunning}/>}
    {wardrobe&&<WardrobePass key="wardrobe" {...wardrobe} locating={locating||running}
      onStarting={active=>setStarting(active?'wardrobe':undefined)}/>}
    {positions&&<FacePositionPass key="positions" {...positions} matching={matching||running}
      onStarting={active=>setStarting(active?'positions':undefined)}/>}
  </>
}
