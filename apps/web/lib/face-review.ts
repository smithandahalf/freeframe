import {wardrobeMatcher,type Wardrobe} from './wardrobe'
import type {Candidate} from './cast-evidence'
import type {Lab} from './character-session'
import type {CastLink} from './character-archive'
import type {Appearance} from './character-lab'
import {reviewEvidence,type Decision} from './recognition'
import type {Shot} from './scene-identity'
import type {TranscriptSegment} from './transcripts'

type Scene={number?:string;start:number;end:number;characters:string[]}
export type Guess={name:string;why:string;visual:boolean;score:number}
export type ReviewFace={disputed?:boolean;photo?:Candidate['photo'];key:string;row:Appearance;at:number;anchor?:string;shot?:Shot;clip?:string;scene?:Scene;guesses:Guess[];eligible:boolean}
export const faceKey=(id:string,start:number)=>id+':'+start
const norm=(s:string)=>s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ')

// Separate detector groups can cover consecutive frames of one shot.
// Only an editor-confirmed sighting can seed this short-range hint. Never
// chain it across cuts or use a nearby position to displace another guess.
function nearby(a:ReviewFace,b:ReviewFace){
  if(!a.shot||a.shot!==b.shot||Math.abs(a.at-b.at)>.4)return false
  const x=a.row.box??a.row.located?.box,y=b.row.box??b.row.located?.box
  if(!x||!y)return false
  const w=Math.min(x[0]+x[2],y[0]+y[2])-Math.max(x[0],y[0])
  const h=Math.min(x[1]+x[3],y[1]+y[3])-Math.max(x[1],y[1])
  return w>0&&h>0&&w*h>=.65*Math.max(x[2]*x[3],y[2]*y[3])
}

// These rankings are display-only. Never feed them into identification or training.
export function faceReview(items:Candidate[],lab:Lab,names:string[],links:CastLink[],history:Decision[],
  shots:Shot[],scenes:Scene[],script:Scene[],segments:TranscriptSegment[],wardrobe?:Wardrobe){
  const allowed=new Map(names.map(n=>[norm(n),n]))
  const faces=items.filter(c=>!c.voice)
  const blocked=new Set(history.filter(d=>['mixed','ignore','later'].includes(d.action)).map(d=>d.id))
  const rejected=new Set(history.filter(d=>d.action==='reject').map(d=>d.id+':'+norm(d.name)))
  const known=new Map(links.filter(l=>l.kind==='face'&&!l.paused).map(l=>[l.id,l.name]))
  const similar=new Map<string,Map<string,number>>()
  function add(id:string,name:string|undefined,score:number){
    if(!name||score<.85||blocked.has(id))return
    const list=similar.get(id)??new Map<string,number>()
    list.set(name,Math.max(score,list.get(name)??0))
    similar.set(id,list)
  }
  const anchors=new Map(faces.filter(c=>c.linked&&!blocked.has(c.id)).map(c=>[c.id,c.name]))
  const {lines}=lab.index
  const extras=reviewEvidence(lab,history)
  for(const m of extras.matches??[])if(m.kind==='face')add('F'+m.group,known.get(m.reference),m.score)
  for(const m of extras.related??[])if(m.kind==='face'){
    add('F'+m.group,anchors.get('F'+m.other),m.score)
    add('F'+m.other,anchors.get('F'+m.group),m.score)
  }
  const dialogue=new Map<string,TranscriptSegment[]>()
  lines.forEach((line,i)=>{
    const s=segments[i]
    if(!s?.speaker||line.concurrent||line.moving.length!==1)return
    const id=line.moving[0]
    const list=dialogue.get(id)??[]
    list.push(s)
    dialogue.set(id,list)
  })
  const confirmed=new Map<string,ReviewFace[]>()
  const inShot=new Map<Shot,ReviewFace[]>()
  const all=new Map<string,ReviewFace>()
  for(const c of faces)for(const row of c.rows){
    const at=row.box?row.start:row.located?.at??(c.photo&&c.photo.at>=row.start&&c.photo.at<=row.end?c.photo.at:row.start)
    const shot=shots.find(s=>s.a<=at&&at<s.b)
    const clip=shot?.clip
    const scene=scenes.find(s=>s.start<=at&&at<s.end)??script.find(s=>s.start<=at&&at<s.end)
    const key=faceKey(c.id,row.start)
    const entry:ReviewFace={key,at,shot,clip,scene,row,guesses:[],
      photo:c.photo,
      eligible:!c.linked&&!blocked.has(c.id)&&!Object.hasOwn(lab.labels,c.id)&&!!(row.box||row.located)}
    all.set(key,entry)
    if(c.linked){
      if(!blocked.has(c.id))entry.anchor=allowed.get(norm(c.name))
      if(entry.anchor&&entry.shot&&row.sourceGroup==null){
        const rows=inShot.get(entry.shot)??[]
        rows.push(entry)
        inShot.set(entry.shot,rows)
      }
      const name=norm(c.name),list=confirmed.get(name)??[]
      list.push(entry)
      confirmed.set(name,list)
    }
  }
  const compare=wardrobe?.current.size?wardrobeMatcher(wardrobe,confirmed,norm):undefined
  for(const c of faces){
    if(c.linked||blocked.has(c.id)||Object.hasOwn(lab.labels,c.id))continue
    for(const row of c.rows){
      const entry=all.get(faceKey(c.id,row.start))!
      const {clip,scene,at}=entry
      const scores=new Map<string,Guess>()
      function vote(raw:string,score:number,why:string,visual=false){
        const k=norm(raw),name=allowed.get(k)
        if(!name||rejected.has(c.id+':'+k))return
        const prev=scores.get(k)
        if(prev?.why.includes(why))return
        scores.set(k,{name,score:(prev?.score??0)+score,visual:visual||!!prev?.visual,why:prev?prev.why+' · '+why:why})
      }
      if(c.suggestion)vote(c.suggestion,5,c.reason,c.automatic||/similar|project match|same source frames/i.test(c.reason))
      for(const [name,score] of similar.get(c.id)??[])vote(name,score>=.94?5:3,'Similar confirmed face',true)
      // Keep independent evidence for siblings via reviewEvidence. Sharing
      // an original group with a corrected appearance is not a new vote.
      for(const s of dialogue.get(c.id)??[])if(s.start<=row.end&&s.end>row.start)vote(s.speaker!,3,'Mouth movement during dialogue')
      if(compare){
        for(const [name,v] of compare(entry,scores.keys())){
          if(v.independent||scores.has(norm(name)))vote(name,v.score,v.why)
        }
      }
      if(scores.size&&entry.shot&&entry.eligible){
        const neighbors=(inShot.get(entry.shot)??[]).filter(r=>nearby(entry,r))
        const names=new Set(neighbors.map(r=>r.anchor!))
        const neighbor=neighbors[0]?.anchor
        // Blocking and framing often repeat. Position can explain a visual
        // match, but cannot introduce a name or turn a tie into a batch.
        if(neighbor&&names.size===1&&scores.get(norm(neighbor))?.visual)
          vote(neighbor,0,'Nearby face at the same position in this shot')
      }
      // Cast lists only support independent evidence. A reaction shot can
      // show someone other than the character named in the script.
      const independent=new Set(scores.keys())
      const mapped=script.find(s=>s.start<=at&&at<s.end)
      if(scene!==mapped)for(const name of scene?.characters??[])vote(name,1,'In scene cast')
      for(const name of mapped?.characters??[])vote(name,1,'In script scene')
      for(const [k,g] of scores){
        if(!independent.has(k)){scores.delete(k);continue}
        const refs=confirmed.get(k)??[]
        if(refs.some(r=>r.row.start<=row.end&&row.start<=r.row.end)){scores.delete(k);continue}
        if(clip&&refs.some(r=>r.clip===clip))vote(g.name,3,'Confirmed in this source clip')
        else if(scene&&refs.some(r=>r.scene===scene))vote(g.name,1,'Confirmed in this scene')
      }
      entry.guesses=[...scores.values()].filter(g=>g.score>=3).sort((a,b)=>b.score-a.score).slice(0,2)
      if(entry.guesses.length&&c.corrections&&[...c.corrections].some(n=>norm(n)!==norm(entry.guesses[0].name)))
        entry.disputed=true
    }
  }
  // Include unmarked candidates in the collision check. A missing
  // outline doesn't rule out a second person with the same suggestion.
  const active=new Map<string,ReviewFace>()
  for(const r of [...all.values()].sort((a,b)=>a.row.start-b.row.start)){
    const guess=r.guesses[0]
    if(!guess)continue
    const k=norm(guess.name),prev=active.get(k)
    if(prev&&prev.row.end>=r.row.start){prev.eligible=false;r.eligible=false}
    if(!prev||prev.row.end<r.row.end)active.set(k,r)
  }
  return all
}

function withinBounds(r:ReviewFace){
  return (!r.shot||r.row.start>=r.shot.a&&r.row.end<r.shot.b)&&
    (!r.scene||r.row.start>=r.scene.start&&r.row.end<r.scene.end)
}

export function ambiguous(guesses:Guess[]){
  return guesses.length>1&&guesses[0].score-guesses[1].score<3
}

export function reviewSet(all:Map<string,ReviewFace>,seed:ReviewFace,name:string){
  if(seed.disputed||!name||!withinBounds(seed)||(!seed.clip&&!seed.scene))return []
  if(seed.anchor?seed.anchor!==name:!seed.eligible||ambiguous(seed.guesses)||seed.guesses[0]?.name!==name)return []
  const rows=[...all.values()].filter(r=>r.eligible&&!r.disputed&&withinBounds(r)&&
    (seed.clip&&seed.clip===r.clip||seed.scene&&seed.scene===r.scene)&&
    !ambiguous(r.guesses)&&r.guesses[0]?.name===name&&(r.row.id===seed.row.id||r.guesses[0].visual&&(seed.anchor||seed.guesses[0].visual)))
    .sort((a,b)=>a.row.start-b.row.start)
  // Two faces on screen together cannot corroborate each other.
  const conflicts=new Set<ReviewFace>()
  let last:ReviewFace|undefined
  for(const r of rows){
    if(last&&last.row.end>=r.row.start){conflicts.add(last);conflicts.add(r)}
    if(!last||last.row.end<r.row.end)last=r
  }
  return conflicts.has(seed)?[]:rows.filter(r=>!conflicts.has(r))
}

export function missingOutlineMessage(faces:Map<string,ReviewFace>|undefined,name:string,
  seed?:ReviewFace,range?:string){
  if(!faces)return
  let count=0
  for(const r of faces.values()){
    if(r.row.box||r.row.located||!r.guesses.length||ambiguous(r.guesses)||name&&r.guesses[0].name!==name)continue
    if(seed){
      const shot=seed.shot&&seed.shot===r.shot
      const scene=seed.scene&&seed.scene===r.scene
      const clip=seed.clip&&seed.clip===r.clip
      if(!withinBounds(r)||!(range==='This shot'?shot:range==='This scene'?scene:scene||clip))continue
    }
    count++
  }
  if(count)return count+(count===1?' face excluded because it has no outline.':' faces excluded because they have no outlines.')+
    ' Use Find face in All faces to mark them before confirming.'
}

// Manual follow-up to one explicit assignment. Proximity is a way to find
// frames to inspect, never evidence for a name, training or a bulk suggestion.
export function followUpFaces(all:Map<string,ReviewFace>,id:string,name:string,history:Decision[]){
  const entries=[...all.values()]
  const seeds=entries.filter(r=>r.row.id===id&&r.anchor===name)
  if(!name||seeds.length!==1)return
  const seed=seeds[0]
  if(!withinBounds(seed))return
  const blocked=new Set(history.filter(d=>d.action==='reject'&&norm(d.name)===norm(name)).map(d=>d.id))
  const local=entries.filter(r=>seed.shot&&r.shot===seed.shot||seed.scene&&r.scene===seed.scene||
    !seed.shot&&!r.shot&&r.scene===seed.scene&&Math.abs(seed.at-r.at)<=3)
    .sort((a,b)=>a.row.start-b.row.start)
  const conflicts=new Set<ReviewFace>()
  let last:ReviewFace|undefined
  for(const r of local){
    if(last&&last.row.end>=r.row.start){conflicts.add(last);conflicts.add(r)}
    if(!last||last.row.end<r.row.end)last=r
  }
  const rows=local.filter(r=>r!==seed&&r.eligible&&!r.disputed&&r.row.sourceGroup==null&&!blocked.has(r.row.id)&&
    withinBounds(r)&&!conflicts.has(r)&&(!r.guesses.length||(!ambiguous(r.guesses)&&r.guesses[0].name===name)))
  if(rows.length)return {seed,rows,name}
}
