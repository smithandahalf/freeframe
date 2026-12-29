import type {Candidate} from './cast-evidence'
import type {Appearance, Labels, Report} from './character-lab'
import {ambiguous, faceKey, type ReviewFace} from './face-review'
import {appearanceKey, clipKey, type Decision} from './recognition'

export type Suggestion={supported?:boolean;disputed?:boolean;row:Appearance;name:string;correctedName?:string;why:string;at:number;token:string}
export type Suggestions=Map<Appearance,Suggestion>

// The displayed group is a source of evidence, never the write target.
// A split, including an explicit unlink, already has a decision of its own.
export function castSuggestions(items:Candidate[], faces:Map<string,ReviewFace>, names:string[],
  labels:Labels, history:Decision[]){
  const suggestions:Suggestions=new Map()
  const allowed=new Set(names)
  const protectedIds=new Set(history.filter(d=>!['audit','omit','reject'].includes(d.action)).map(d=>d.id))
  const omitted=new Set(history.filter(d=>d.action==='omit'&&d.sample).map(d=>d.id+':'+d.sample!.join(':')))
  const rejected=new Set(history.filter(d=>d.action==='reject').map(d=>d.id+':'+d.name.toLowerCase()))
  for(const c of items){
    if(c.linked||c.carried||protectedIds.has(c.id)||Object.hasOwn(labels,c.id))continue
    for(const row of c.rows){
      if(row.sourceGroup!=null||omitted.has(row.id+':'+row.start+':'+row.end))continue
      const face=c.voice?undefined:faces.get(faceKey(c.id,row.start))
      if(c.voice?!row.clip:!face?.eligible||face.row!==row||ambiguous(face.guesses)||c.automatic)continue
      const name=c.voice?c.suggestion:face?.guesses[0]?.name
      if(!name||!allowed.has(name)||rejected.has(c.id+':'+name.toLowerCase()))continue
      const at=face?.at??row.start
      const disputed=!!face?.disputed||!!c.corrections&&[...c.corrections].some(n=>n.toLowerCase()!==name.toLowerCase())
      const why=disputed?'Check individually · another sample in this group was assigned a different name':face?.guesses[0]?.why??c.reason
      // A group vote alone cannot establish that this specific sample agrees.
      const supported=!disputed&&c.suggestion===name&&!!c.support?.some(line=>
        line.speaker?.trim()===name&&Math.min(line.end,row.end)-Math.max(line.start,row.start)>=
          Math.min(.45,(row.end-row.start)/2)&&line.start<=row.end&&line.end>row.start)
      const token=JSON.stringify([c.id,row.start,row.end,at,row.box??row.located?.box,name,why,supported])
      suggestions.set(row,{row,name,at,why,token,disputed,...(supported?{supported}:{})})
    }
  }
  // Overlapping voices or simultaneous faces cannot both be confidently
  // assigned to the same person. Leave them for manual identification.
  const ordered=[...suggestions.values()].sort((a,b)=>a.row.start-b.row.start)
  const last=new Map<string,Appearance>()
  for(const {row,name} of ordered){
    const key=(row.speaking?'voice:':'face:')+name.toLowerCase()
    const previous=last.get(key)
    if(previous&&(row.speaking?previous.end>row.start:previous.end>=row.start)){
      suggestions.delete(previous)
      suggestions.delete(row)
    }
    if(!previous||previous.end<row.end)last.set(key,row)
  }
  return suggestions
}

// Recheck the full selection on save. Reject stale or duplicate targets as a
// unit so the count on the undo entry always matches the button the editor used.
export function suggestionChanges(report:Report,labels:Labels,current:Suggestions,chosen:Suggestion[],names:string[]=[]){
  if(!chosen.length)return
  const changes:Labels={}
  for(const {row,name,token,correctedName} of chosen){
    // Keep the original suggestion intact for stale checks. A correction
    // must still be an available character when the editor confirms.
    if(correctedName!==undefined&&!names.includes(correctedName))return
    const live=current.get(row)
    if(!live||live.token!==token||live.name!==name||Object.hasOwn(labels,row.id))return
    const id=row.speaking?row.clip&&clipKey(report,row.clip):appearanceKey(report,row.id,row.start)
    if(!id||Object.hasOwn(labels,id)||Object.hasOwn(changes,id))return
    changes[id]=correctedName??name
  }
  return changes
}
