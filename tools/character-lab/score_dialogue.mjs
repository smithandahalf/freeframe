// Offline benchmark only. Inputs contain editor labels and dialogue but no
// evaluation speaker truth. The encrypted report key arrives by pipe.
import { readFileSync } from 'node:fs'
import { indexReport, screenplayIndex, suggest, unlock } from '../../apps/web/lib/character-lab.ts'

import {json} from 'node:stream/consumers'
const data=await json(process.stdin)
const [reportFile]=process.argv.slice(2)
let faces=[], voices=data.turns
if(reportFile){
  const file=new File([readFileSync(reportFile)],'station.ffcast')
  const report=await unlock(file,data.key,data.job)
  faces=report.faces
  if(report.voiceEnabled){
    if(JSON.stringify(report.voices.map(v=>[v.start,v.end,v.group]))!==
       JSON.stringify(voices.map(v=>[v.start,v.end,v.group])))throw Error('Voice timings changed')
    voices=report.voices
  }
}
const labels={...data.voiceLabels}
const votes=new Map()
for(const hit of faces){
  const slate=data.slates.find(s=>s.start<=hit.at && hit.at<s.end)
  if(!slate)continue
  const id='F'+hit.group
  const group=votes.get(id)??[]
  group.push(slate.actor)
  votes.set(id,group)
}
for(const [id,names] of votes){
  if(data.ensemble && new Set(names).size!==1)continue
  if(new Set(names).size!==1)throw Error('Mixed calibration faces')
  if(names.length>=3)labels[id]=names[0]
}
if(reportFile && !data.ensemble && new Set(Object.entries(labels).filter(([key])=>key.startsWith('F')).map(([,name])=>name)).size!==3){
  throw Error('Missing a calibration face')
}
const output={}
for(const mode of data.modes){
  const start=performance.now()
  const index=indexReport({schema:1,job:data.job,seconds:data.duration,
    voices:mode==='picture'?[]:voices,voiceEnabled:mode!=='picture',
    faces:mode==='voice'?[]:faces})
  const context=mode==='combined'
  const script=context?screenplayIndex(data.script):undefined
  const decisions=data.segments.map((s,i)=>suggest(context?s:{start:s.start,end:s.end,text:''},
    index.lines[i],labels,script))
  output[mode]={decisions,ms:performance.now()-start}
}
process.stdout.write(JSON.stringify(output))
