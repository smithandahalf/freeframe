import assert from 'node:assert/strict'
import {seal} from './review-report.mjs'
import {openStudio,manifest} from '../../apps/web/lib/studio-review.ts'

const scope={origin:'https://test.invalid',project:'p',asset:'a',version:'v',revision:'r1'}
const lines=['one','two','three','four','five'].map((text,i)=>({start:i,end:i+1,text}))
lines[3].speaker_manual=true
lines[4].speaker='Tess'
lines[4].speaker_confidence=1
const face={presence:['Tess'],motion:[],flags:[],support:['voice'],conflicts:[],voice:{name:'Cole',vector:[42]}}
const results=[{...face,name:'Cole',level:'high'},{...face,possible:'Cole',level:'medium',conflicts:['script'],script:{name:'Tess'}},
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
console.log('Studio report tests passed')
