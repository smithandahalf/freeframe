'use client'

import * as React from 'react'
import type { Candidate } from '@/lib/cast-evidence'
import { FramePreview } from './sample-media'

export function appearanceCount(count:number){
  return count+(count===1?' appearance':' appearances')
}

export function AppearancePreview({items,tc}:{items:Candidate[];tc:(at:number)=>string}){
  const [open,setOpen]=React.useState(false)
  return <div className="w-full">
    <button type="button" aria-expanded={open} className="text-accent hover:underline"
      onClick={()=>setOpen(!open)}>{open?'Hide preview':'Preview appearances'}</button>
    {open&&<div className="mt-2 grid max-h-[30vh] grid-cols-2 gap-2 overflow-y-auto text-xs">
      {items.map(item=>item.rows.map(row=>{
        const at=row.box?row.start:row.located?.at??(item.photo&&row.start<=item.photo.at&&item.photo.at<=row.end?item.photo.at:row.start)
        return <div key={item.id+':'+row.start} className="min-w-0 rounded-md bg-bg-primary p-2">
          <div className="mb-1 font-mono">{tc(at)}</div>
          <FramePreview at={at} box={row.box??row.located?.box}/>
        </div>
      }))}
    </div>}
  </div>
}
