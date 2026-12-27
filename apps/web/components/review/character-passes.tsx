'use client'

import * as React from 'react'
import {FacePositionPass} from './face-position-pass'
import {WardrobePass} from './wardrobe-pass'

// One owner per saved analysis. Keep the two passes in distinct slots as
// their saved states load independently, and interlock starts until saved.
export function CharacterPasses({positions,wardrobe}:{
  positions?:React.ComponentProps<typeof FacePositionPass>
  wardrobe?:React.ComponentProps<typeof WardrobePass>
}){
  const [starting,setStarting]=React.useState<'positions'|'wardrobe'>()
  const state=positions?.state
  const locating=starting==='positions'||!!state&&(!state.patch||!!state.recovery)
  const matching=starting==='wardrobe'||!!wardrobe?.state?.pending
  return <>
    {wardrobe&&<WardrobePass key="wardrobe" {...wardrobe} locating={locating}
      onStarting={active=>setStarting(active?'wardrobe':undefined)}/>}
    {positions&&<FacePositionPass key="positions" {...positions} matching={matching}
      onStarting={active=>setStarting(active?'positions':undefined)}/>}
  </>
}
