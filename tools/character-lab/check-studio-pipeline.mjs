// Generated evidence only. No film, vault or model needed.
// Run with FF_PYTHON pointing to a Python environment with NumPy.
import {strict as assert} from 'node:assert'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {seal} from './review-report.mjs'
import {cleanDurations,speakerWords,manifest,timingJob,openStudio} from '../../apps/web/lib/studio-review.ts'

const scope={origin:'https://example.invalid',project:'p',asset:'a',version:'v',revision:'r'}
const text='The boat is on the river.'
const lines=[{start:0,end:2,text},{start:2,end:4,text,scene:'B'},{start:4,end:6,text:'Quiet now.'}]
const editor=manifest(scope,lines,[{start:0,end:4,scene:'A'}])
const job=timingJob(scope,lines)
const result=spawnSync(process.env.FF_PYTHON||'python3',['-B','-c',`
import json, sys, tempfile
from pathlib import Path
from studio_pair import load
from identify import suggest, screenplay

job,editor=json.load(sys.stdin)
with tempfile.TemporaryDirectory() as d:
    folder=Path(d)
    for key,obj in [('job',job),('editor',editor)]:
        (folder/(key+'.json')).write_text(json.dumps(obj))
    lines=load(folder,review=True)['segments']
script=[dict(text=lines[0]['text'],speaker=x,scene=x) for x in 'AB']
assert next(screenplay([dict(lines[0],scene=None)],script)) is None
refs=[dict(name=name,source=['a','v',i,i+1,'voice'],vector=v)
      for i,(name,v) in enumerate([('A',[1.,0.]),('A',[1.,0.]),('B',[0.,1.])])]
turns=[dict(start=0,end=4,group=0)]
print(json.dumps(list(suggest(lines,script,turns,[[1.,0.],[1.,0.],None],[],refs))))
`],{cwd:fileURLToPath(new URL('.',import.meta.url)),input:JSON.stringify([job,editor]),encoding:'utf8'})
assert.equal(result.status,0,result.stderr)
const {bytes,code}=await seal({...editor,results:JSON.parse(result.stdout)})
const rows=await openStudio(new File([bytes],'review.ffreview'),code,scope,lines)
assert.deepEqual(rows.map(r=>r.level),['high','medium','low'])
assert.deepEqual(rows.map(r=>r.script),['A','B',null])
assert.deepEqual(rows[1].conflicts,['script'])
assert.deepEqual(rows[0].voiceMatch,{score:1,gap:1,references:2})
assert.deepEqual(rows[1].scriptMatch,{similarity:1,scene:true,neighbors:0})
console.log('Generated scene mapping → Python classifier → encrypted Studio importer passed')

// Reproduce the same line boundaries and cues in the classifier and importer.
const edge=spawnSync(process.env.FF_PYTHON||'python3',['-B','-c',`
import json, random
import numpy as np
from identify import clean_span, suggest, words

a,b=[1.,0.],[0.,1.]
refs=[dict(name=name,source=['a','v',i,i+1,kind],vector=v)
      for kind in ('voice','face') for i,(name,v) in enumerate([('Groß',a),('Groß',a),('Tess',b)])]
def sample(lines,faces=()):
    turns=[dict(start=0,end=5,group=0)]
    return [lines,list(suggest(lines,[],turns,[a]*len(lines),faces,refs))]
def line(start,end,**extra):
    return dict(start=start,end=end,text="Hello.",**extra)
overlap=sample([line(0,1,speaker='Groß'),line(.4,1.4,speaker='Groß')])
assert all(r['level']=='medium' for r in overlap[1])
# Mouth movement is resolved on the clean first second. Across the
# entire line the same track mixes two faces and cannot be named.
faces=[dict(at=offset+i*.15,group=1,mouth=.2*(i%2),vector=np.array(v))
       for offset,v in [(0,a),(1,b)] for i in range(5)]
motion=sample([line(0,2),line(1,2,speaker_manual=True)],faces)
assert motion[1][0]['level']=='high' and motion[1][0]['motion']==['Groß'] and not motion[1][0]['presence']
unicode_case=sample([line(0,1,speaker='GROSS')])
assert unicode_case[1][0]['level']=='high'
random.seed(431)
timings=[line(0,5),line(1,2),line(3,4),line(5,6),line(6,8),line(6,8),line(9,12),line(10,10)]
for _ in range(250):
    t=random.randrange(140,1800)/10
    timings.append(line(t,t+random.randrange(0,23)/10))
random.shuffle(timings)
durations=[b-a for a,b in [clean_span(s,timings) for s in timings]]
names=['Groß','GROSS','GROẞ','Σίσυφος','ΣΊΣΥΦΟΣ','İpek','Ipek','ıpek','Ａｌｅｘ','O’Neil','Ꭰ','ꭰ','カナ','김','Straße','ﬀ','José']
print(json.dumps([overlap,motion,unicode_case,timings,durations,names,[' '.join(words(n)) for n in names]]))
`],{cwd:fileURLToPath(new URL('.',import.meta.url)),encoding:'utf8'})
assert.equal(edge.status,0,edge.stderr)
const [overlap,motion,unicodeCase,timings,durations,names,folded]=JSON.parse(edge.stdout)
assert.deepEqual([...cleanDurations(timings)],durations)
assert.deepEqual(names.map(speakerWords),folded)
async function importCase([segments,results]){
  const packet=await seal({...manifest(scope,segments),results})
  return openStudio(new File([packet.bytes],'test.ffreview'),packet.code,scope,segments)
}
assert.deepEqual((await importCase(overlap)).map(r=>r.level),['medium','medium'])
const promoted=overlap[1].map(r=>({...r,name:r.possible,possible:null,level:'high',cleanSeconds:1}))
const probes=await Promise.allSettled([importCase([overlap[0],promoted]),importCase(motion),importCase(unicodeCase)])

assert.deepEqual(probes.map(p=>p.status),['rejected','fulfilled','fulfilled'])

assert.deepEqual(probes[1].value[0].presence,[])
assert.deepEqual(probes[1].value[0].motion,['Groß'])
assert.equal(probes[2].value[0].name,'Groß')
await assert.rejects(importCase([overlap[0],promoted.map(r=>({...r,cleanSeconds:.4}))]), /Invalid Studio evidence/)
const badMotion={...motion[1][0],motion:['Tess']}
await assert.rejects(importCase([motion[0],[badMotion,motion[1][1]]]), /Invalid Studio evidence/)
console.log('Python parity passed for',timings.length,'timings and',names.length,'name samples')
