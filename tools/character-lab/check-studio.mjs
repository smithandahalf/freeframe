import assert from 'node:assert/strict'
import {seal} from './review-report.mjs'
import {openStudio,manifest,timingJob} from '../../apps/web/lib/studio-review.ts'

const scope={origin:'https://test.invalid',project:'p',asset:'a',version:'v',revision:'r1'}
const lines=['one','two','three','four','five'].map((text,i)=>({start:i,end:i+1,text}))
lines[3].speaker_manual=true
lines[4].speaker='Tess'
lines[4].speaker_confidence=1
const face={presence:['Tess'],motion:[],flags:[],support:['voice'],conflicts:[],cleanSeconds:1,groups:[0],voice:{name:'Cole',score:.71,gap:.19,references:3,vector:[42]}}
const results=[{...face,name:'Cole',level:'high'},{...face,possible:'Cole',level:'medium',conflicts:['script'],script:{name:'Tess',similarity:.93,scene:true,neighbors:1}},
  {...face,level:'low',voice:null,support:[]},{locked:true},{locked:true}]
const input={...manifest(scope,lines),results}
async function make(results){
  const {bytes,code}=await seal({...input,results})
  return (s=scope,l=lines,k=code)=>openStudio(new File([bytes],'fixture.ffreview'),k,s,l)
}
const read=await make(results)
const rows=await read()
assert.equal(rows.length,3)
assert.deepEqual(rows.map(r=>r.name),['Cole',null,null])
assert.equal(rows[1].possible,'Cole')
assert.deepEqual(rows[1].conflicts,['script'])
assert.equal(rows[1].script,'Tess')
assert.equal(rows[0].voice,'Cole')
assert.deepEqual(rows[0].presence,['Tess'])
assert.equal(JSON.stringify(rows).includes('vector'),false)
for(const key of Object.keys(scope))await assert.rejects(read({...scope,[key]:'wrong'}))
for(const change of [{start:.01},{text:'replacement'},{speaker_manual:true},{speaker:'Pat'}]){
  await assert.rejects(read(scope,[{...lines[0],...change},...lines.slice(1)]))
}
await assert.rejects(read(scope,lines,'bad-key'))
for(const change of [{support:['motion']},{conflicts:['script']},{name:'Tess'},{level:'unknown'}]){
  const invalid=await make([{...results[0],...change},...results.slice(1)])
  await assert.rejects(invalid())
}
await assert.rejects(seal({...input,results:results.slice(1)}))
assert.deepEqual(rows[0].voiceMatch,{score:.71,gap:.19,references:3})
assert.deepEqual(rows[1].scriptMatch,{similarity:.93,scene:true,neighbors:1})
assert.equal(rows[0].cleanSeconds,1)
assert.deepEqual(rows[0].groups,[0])
const scene=[{start:0,end:2,scene:'A'},{start:2,end:4,scene:'B'}]
assert.deepEqual(manifest(scope,lines,scene).segments.map(s=>s.scene),['A','A','B','B',undefined])
assert.equal(manifest(scope,[{...lines[0],scene:'original'}],scene).segments[0].scene,'original')
assert.equal(manifest(scope,[{...lines[0],end:3}],scene).segments[0].scene,undefined)
assert.equal(manifest(scope,lines,[...scene,...scene]).segments[0].scene,undefined)
assert.deepEqual(timingJob(scope,lines),{...scope,spans:lines.map(l=>[l.start,l.end])})
for(const extra of [{script:results[1].script},{motion:['Tess']},{motion:['Cole','Tess']},
  {support:['voice','script']},{voice:{...face.voice,score:.1}},{voice:{...face.voice,references:1}},
  {voice:{...face.voice,gap:.01}},{groups:[]},{groups:[1,1]},{cleanSeconds:.2},
  {flags:['conflicting evidence']},{script:{...results[1].script,name:'Cole',neighbors:4}}]){
  const bad=await make([{...results[0],...extra},...results.slice(1)])
  await assert.rejects(bad(),/Invalid Studio evidence/)
}
const altered=[{...lines[0],speaker:'Tess'},...lines.slice(1)]
const mismatch=await seal({...input,segments:altered})
await assert.rejects(openStudio(new File([mismatch.bytes],'wrong.ffreview'),mismatch.code,scope,altered),/Invalid Studio evidence/)
const matching=await make([{...results[0],script:{...results[1].script,name:'COLE'},support:['voice','script']},...results.slice(1)])
assert.equal((await matching())[0].name,'Cole')
// Both durations export as 0.850. Only the second meets the exact 0.85 s
// threshold for a voice-only high suggestion.
for (const end of [.8499,.85]) {
  const segment={start:0,end,text:'Rounding boundary'}
  const one=await seal({...manifest(scope,[segment]),results:[{...results[0],cleanSeconds:.85}]})
  const opened=openStudio(new File([one.bytes],'rounding.ffreview'),one.code,scope,[segment])
  if(end<.85)await assert.rejects(opened,/Invalid Studio evidence/)
  else assert.equal((await opened)[0].name,'Cole')
}
const absent=await make([{...results[0],motion:['Cole'],support:['voice','motion']},...results.slice(1)])
await assert.rejects(absent(),/Invalid Studio evidence/)
console.log('Studio report tests passed')
