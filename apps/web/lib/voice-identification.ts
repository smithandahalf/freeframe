import type {Candidate} from './cast-evidence'
import type {Lab} from './character-session'
import {confirmed,suggest,type Labels} from './character-lab'
import type {Decision} from './recognition'
import type {TranscriptSegment} from './transcripts'

const normalize=(s:string)=>s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ')
const words=(s:string)=>normalize(s).replace(/[^\p{L}\p{N}]+/gu,' ').trim()

// This is a view over the original report, not a second set of user labels.
// Never feed its output back into castEvidence or the permanent library.
export function identifyVoices(items:Candidate[],lab:Lab,segments:TranscriptSegment[],history:Decision[],excluded:string[]=[]){
  const blocked=new Set(excluded.map(normalize))
  const withheld=new Set(history.filter(d=>d.action!=='audit'&&d.action!=='reject'&&d.action!=='omit').map(d=>d.id))
  const byId=new Map(items.map(c=>[c.id,c]))
  const turns=new Map<string,{line:number;name:string;strong:boolean}[]>()
  const veto=new Set<string>()
  lab.index.lines.forEach((line,i)=>{
    const s=segments[i]
    if(!s||line.concurrent||line.voices.size!==1||line.moving.length>1)return
    const id=[...line.voices][0]
    const candidate=byId.get(id)
    if(!candidate||candidate.manual||candidate.linked||!candidate.suggestion||lab.labels[id]!==undefined||
       withheld.has(id)||blocked.has(normalize(candidate.suggestion)))return
    const speaker=s.speaker?.trim()
    const match=lab.script?.get(words(s.text))
    const name=speaker||match||''
    const locked=confirmed(s)
    if(locked&&!speaker)return
    const expected=normalize(candidate.suggestion)
    if((locked&&speaker&&normalize(speaker)!==expected)||
       (match&&speaker&&normalize(match)!==normalize(speaker))||
       line.moving.some(f=>lab.labels[f]&&normalize(lab.labels[f])!==expected))veto.add(id)
    const rows=candidate.rows
    let lo=0,hi=rows.length
    while(lo<hi){const mid=(lo+hi)>>>1;if(rows[mid].start<s.start)lo=mid+1;else hi=mid}
    let seconds=0
    for(let j=Math.max(0,lo-1);j<rows.length&&rows[j].start<s.end;j++)
      seconds+=Math.max(0,Math.min(s.end,rows[j].end)-Math.max(s.start,rows[j].start))
    if(seconds<Math.max(.45,(s.end-s.start)*.55))return
    const list=turns.get(id)??[]
    list.push({line:i,name:normalize(name),strong:locked||!!match||(s.speaker_confidence??0)>=.75})
    turns.set(id,list)
  })
  const reasons=new Map<string,string>()
  const mouths=new Map<string,Map<string,Set<number>>>()
  for(const [id,entries] of turns){
    if(veto.has(id))continue
    const name=byId.get(id)!.suggestion
    const named=entries.filter(e=>e.name)
    const supporting=named.filter(e=>e.name===normalize(name))
    const unique=new Set(supporting.filter(e=>e.strong).map(e=>words(segments[e.line].text)).filter(t=>t.length>=4))
    if(unique.size<5||supporting.length<named.length*.9)continue
    reasons.set(id,supporting.length+' of '+named.length+' named lines agree · '+unique.size+' distinct strong matches')
    for(const e of entries){
      const face=lab.index.lines[e.line].moving[0]
      if(!face||e.name&&e.name!==normalize(name))continue
      const tally=mouths.get(face)??new Map<string,Set<number>>()
      const lines=tally.get(name)??new Set<number>()
      lines.add(e.line)
      tally.set(name,lines)
      mouths.set(face,tally)
    }
  }
  return items.map(c=>{
    const reason=reasons.get(c.id)
    if(veto.has(c.id))return {...c,name:'',suggestion:'',reason:'Conflicting speaker evidence · review'}
    if(reason)return {...c,automatic:true,reason}
    const matches=mouths.get(c.id)
    if(!matches||c.linked||withheld.has(c.id)||lab.labels[c.id]!==undefined||c.reason.startsWith('Conflicting'))return c
    const [[name,lines]]=[...matches]
    if(lines.size<2||history.some(d=>d.id===c.id&&d.action==='reject'&&d.name===name))return c
    if(matches.size>1||c.suggestion&&normalize(c.suggestion)!==normalize(name))
      return {...c,name:'',suggestion:'',reason:'Conflicting voice and face matches · review'}
    return {...c,name:c.manual?'':name,suggestion:name,reason:'Mouth movement with automatically identified voice on '+lines.size+' lines'}
  })
}

export function voiceProposals(lab:Lab,items:Candidate[],segments:TranscriptSegment[]){
  const auto:Labels=Object.fromEntries(items.filter(c=>c.voice&&c.automatic&&!c.carried).map(c=>[c.id,c.suggestion]))
  const labels={...auto,...lab.labels}
  return segments.map((s,i)=>{
    const line=lab.index.lines[i]
    const proposal=suggest(s,line,labels,lab.script)
    if(!confirmed(s)&&[...line.voices].some(id=>auto[id])){
      // Even a second agreeing cue cannot make automatic names bulk-eligible.
      return {...proposal,review:proposal.review||!s.speaker,confidence:'review' as const,
        why:proposal.name?'Automatically identified voice':proposal.why}
    }
    return proposal
  })
}
