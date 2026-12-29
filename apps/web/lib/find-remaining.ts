import type {Positions} from './character-archive'
import type {Report} from './character-lab'
import type {ReviewFace} from './face-review'
import type {Detection,Finder} from './find-face'

export type Gap={index:number;entry:ReviewFace;alone:boolean}

// Resolve original detection IDs once per pass, including cut-only splits.
// Count hidden detections too: a lone result could belong to the other person.
export function unmarked(report:Report,faces:Map<string,ReviewFace>,state:Positions|null){
  const indices=new Map<string,number>()
  const times=new Set<number>(),shared=new Set<number>()
  for(const [index,f] of report.faces.entries()){
    const key=f.group+':'+f.at
    indices.set(key,indices.has(key)?-1:index)
    if(times.has(f.at))shared.add(f.at)
    times.add(f.at)
  }
  const marked=new Set(state?.patch?.boxes.map(b=>b.index))
  const todo:Gap[]=[],review:Gap[]=[]
  for(const entry of faces.values()){
    const {row,at}=entry
    if(row.speaking||row.box||row.located||at<row.start||at>row.end)continue
    const group=row.sourceGroup??Number(row.id.slice(1))
    const index=indices.get(group+':'+at)
    if(index===undefined||index<0||report.faces[index].box||marked.has(index))continue
    const list=state?.patch?.searched?.[index]?review:todo
    list.push({index,entry,alone:!shared.has(at)})
  }
  const chronological=(a:Gap,b:Gap)=>a.entry.at-b.entry.at
  return {todo:todo.sort(chronological),review:review.sort(chronological)}
}

export function addFindResult(finder:Finder,analysis:string,gap:Gap,found:Detection[]):Positions{
  const {report,state,links}=finder
  const {index,entry,alone}=gap
  const prior=state?.patch
  const f=report.faces[index]
  if(!f||f.box||f.at!==entry.at||f.group!==(entry.row.sourceGroup??Number(entry.row.id.slice(1)))||
    state&&(!prior||state.recovery||prior.analysis!==analysis||prior.boxes.some(b=>b.index===index)||prior.searched?.[index]))
    throw Error('The position list changed. Reopen this cut to continue.')
  const boxes=[...prior?.boxes??[]]
  const candidate=found[0]
  const expected=entry.anchor??entry.guesses[0]?.name
  const name=candidate?.reference?links.find(l=>l.kind==='face'&&!l.paused&&l.id===candidate.reference)?.name:undefined
  const conflict=candidate?.reference&&(!name||expected&&name!==expected)
  if(alone&&found.length===1&&candidate.stable&&!conflict){
    boxes.push({index,box:candidate.box,automatic:true})
  }
  // Retain only the verified candidates, never the JPEGs. An undo keeps
  // the search result so a later pass won't silently mark that face again.
  const searched={...prior?.searched,[index]:found}
  return {ticket:{id:crypto.randomUUID(),started:Date.now(),channel:'find'},patch:{...prior,analysis,boxes,searched}}
}
