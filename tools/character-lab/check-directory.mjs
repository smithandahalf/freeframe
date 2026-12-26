import {strict as assert} from 'node:assert'
import {directory, auditionRange} from '../../apps/web/lib/character-directory.ts'
const scenes = [0,1,2].map(i=>({id:String(i),number:String(i+1),start:i*3,end:i*3+3,
  characters:i===0?['Tess','Tess','Pat']:[],location:'Hall',description:''}))
const lines = [
  {start:0,end:5,text:'Talking over a cut',speaker:'Cole',speaker_confidence:1},
  {start:1,end:2,text:'Overlapping',speaker:'Cole'},
  {start:3,end:4,text:'No speaker'},
  {start:6,end:7,text:'New scene',speaker:'Tess'},
]
const appearances = [
  {id:'F1',start:0,end:2,speaking:false},
  {id:'F2',start:1,end:2.5,speaking:false},
  {id:'V1',start:1,end:3,speaking:true},
  {id:'F3',start:2,end:3,speaking:false},
  {id:'F1',start:3,end:3,speaking:false},
]
const profiles=directory(lines,scenes,appearances,{F1:'Tess',F2:'Tess',V1:'Cole'})
assert.equal(profiles.length,4)
const [cole,tess,pat,unknown]=profiles
assert.equal(cole.dialogue[0].evidence,'Confirmed')
assert.equal(cole.picture.length,0)
assert.deepEqual(cole.scenes.map(s=>s.evidence),['Dialogue','Dialogue'])
assert.deepEqual(tess.scenes.map(s=>s.evidence),['Continuity + On screen','On screen','Dialogue'])
assert.equal(tess.dialogue[0].line,3)
assert.equal(tess.picture.length,2)
assert.equal(tess.picture[0].end,2.5)
assert.equal(pat.scenes[0].evidence,'Continuity')
assert.equal(unknown.dialogue[0].line,2)
assert.equal(unknown.name,'')
assert.equal(directory(lines,[],[],{}).length,3)
assert.equal(directory([],[],[],{}).length,0)
for (const fps of [24,24000/1001,25,30000/1001,60000/1001]) {
  assert.deepEqual(auditionRange(95/fps,96/fps,fps),[95/fps,96/fps])
  assert.deepEqual(auditionRange(95.4/fps,96.2/fps,fps),[95/fps,97/fps])
  assert.deepEqual(auditionRange(0,0,fps),[0,1/fps])
}
console.log('Character directory and audition ranges passed')
