// Generated evidence only. No film, vault or model needed.
// Run with FF_PYTHON pointing to a Python environment with NumPy.
import {strict as assert} from 'node:assert'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {seal} from './review-report.mjs'
import {manifest,timingJob,openStudio} from '../../apps/web/lib/studio-review.ts'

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
