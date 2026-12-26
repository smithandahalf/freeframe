import {validate, indexReport, suggest, hints, screenCast} from '../../apps/web/lib/character-lab.ts'

function check(ok, name) {
  if (!ok) throw Error(name)
  console.log('OK '+name)
}
function rejects(fn) {try {fn()}catch{return true}return false}
const job={project:'p',asset:'a',version:'v',spans:[[0,1],[1,2],[2,3],[3,4],[4,5],[5,6]]}
const faces=[0,1,2].flatMap(group=>[0,.125,.25,.375].map((at,i)=>({
  at:group+at,group,mouth:group===0?0.2:(i%2)*.25
})))
const voices=[{group:0,start:1,end:3},{group:1,start:2,end:3},{group:0,start:4,end:5}]
const report={schema:1,job,seconds:6,voiceEnabled:true,voices,faces:faces.reverse()}
const index=indexReport(validate(report,job))
const labels={F0:'Chris',F1:'Alex',V0:'Alex',F2:'Pat'}
const line=(i,names=labels,s={})=>suggest(s,index.lines[i],names)
check(!line(0).name,'reaction shot alone')
check(line(1).name==='Alex'&&line(1).why==='Voice + mouth motion','combined evidence')
check(!line(1,{...labels,V0:'Chris'}).name,'contradiction')
check(!line(2).name,'overlapping speech')
check(!line(3).name,'silence')
check(line(4).why==='Voice only','off-camera dialogue')
check(!line(1,labels,{speaker:'Pat',speaker_confidence:1}).name,'editor priority')
check(!line(1,{}).name,'no names inferred automatically')
check(screenCast({index,labels},0,1).join()==='Chris','silent screen appearance')
check(!screenCast({index,labels},4,5).length,'voice excluded from screen')
check(rejects(()=>validate(report,{...job,version:'other'})),'cut mismatch')
check(rejects(()=>validate(report,{...job,spans:[[0,3]]})),'stale timings')
check(rejects(()=>validate({...report,faces:[{at:10,group:1}]},job)),'invalid timestamps')
const segments=job.spans.map(()=>({speaker:'Alex',speaker_confidence:1}))
check(hints(segments,index.lines).V0==='Alex'&&!hints(segments,index.lines).F1,'votes need two supporting lines')
const silent=indexReport({...report,voices:[],voiceEnabled:false})
check(suggest({},silent.lines[1],labels).why==='Mouth motion only','picture-only analysis')
