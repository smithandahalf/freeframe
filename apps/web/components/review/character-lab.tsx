'use client'

import { matchWords } from '@/lib/tool-search'

import { SavedCutCheck } from './saved-cut-check'
import { workspaceEnabled } from '@/lib/workspace-mode'
import type { Assignment } from '@/lib/workspace-speakers'
import { useSceneIdentity } from '@/hooks/use-scene-identity'
import { SampleTranscript } from './sample-media'
import * as React from 'react'
import { flushSync } from 'react-dom'
import { TranscriptRows } from './transcript-rows'
import { CharacterPasses } from './character-passes'
import { positioned, positionRequest } from '@/lib/face-positions'
import { castPortraits, type CastPortraits, readPositions, writePositions, saveMatch } from '@/lib/character-archive'
import { ProjectCharacters } from './project-characters'
import { StudioLibrary } from './studio-library'
import { refKey,type LibraryStatus } from '@/lib/studio-library'
import { sourceRanges,sourceHints } from '@/lib/cast-source'
import { warmLabels,previousSources,saveSources } from '@/lib/character-archive'
import { ImproveRecognition } from './improve-recognition'
import { useCastLearning } from './use-cast-learning'
import { learnedCandidates } from '@/lib/cast-learning'
import { CastCarry } from './cast-carry'
import { CastBackup } from './cast-backup'
import { missingLinks } from '@/lib/cast-backup'
import {castSuggestions,suggestionChanges,type Suggestion} from '@/lib/cast-suggestions'
import { decisionCandidate, appearanceKey, clipKey, restoreOmissions, localSamples, splitSamples, ignoreDecision, library, reviewed, visibleReport, type Decision, type Dismiss } from '@/lib/recognition'
import { recognitionHistory, projectCast, type CastLink } from '@/lib/character-archive'
import { carryProjectMatches, identifyFaces, castEvidence, type Candidate } from '@/lib/cast-evidence'
import { SpeakerTools, SampleTools, assignmentNames, EditSample, SampleAssignment, type SampleSelection } from './face-assignment'
import type { Audition } from './cast-samples'
import { MusicVoices } from './music-voices'
import { CharacterDirectory } from './character-directory'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { menuContentClass, menuItemClass } from '@/components/shared/item-menu'
import { ChevronDown, GripVertical, Pencil } from 'lucide-react'
import { ScreenplayEdit, correctScene, type Correction } from './screenplay-edit'
import { SceneEvidence } from '@/components/editorial/scene-evidence'
import { useScriptActions, useReaderScript, readerScenes } from './script-actions'
import { LiveWords, ReadingTimer } from './live-screenplay'
import { StudioReview } from './studio-review'
import useSWR from 'swr'
import { studioPairing, type StudioConnection } from '@/lib/studio-pairing'
import { archiveReport, cutKey, forgetReport, forgetScan, pendingScan, rememberScan, restoreReport, saveNames, type Ticket } from '@/lib/character-archive'
import { analyze, cancelScan, pair, type Progress } from '@/lib/character-scan'
import { api } from '@/lib/api'
import { useReviewStore } from '@/stores/review-store'
import { useAuthStore } from '@/stores/auth-store'
import { usePictureRate } from '@/lib/vfx'
import { formatTimecode } from '@/lib/utils'
import { segmentAt, speakerColor, type TranscriptSegment } from '@/lib/transcripts'
import {identifyVoices,voiceProposals} from '@/lib/voice-identification'
import { confirmed, screenplayIndex, hints, indexReport, unlock, type Job, type Appearance } from '@/lib/character-lab'
import { type MatchEdit, activeLab, replaceLab, setLabScript, useLab } from '@/lib/character-session'
import { readLooks } from '@/lib/character-archive'
import { lookIndex,previousLooks } from '@/lib/wardrobe'
import { BatchDialog } from './face-batch'
import { faceReview, followUpFaces, type ReviewFace } from '@/lib/face-review'
import { recordClock } from '@/lib/record-clock'
import { pictureShots } from '@/lib/scene-identity'
import { mappedScenes, type MapState } from '@/lib/script-map'
import type { SheetRow } from '@/components/editorial/continuity-sheet'

const control='inline-flex min-h-7 shrink-0 items-center rounded border border-border px-2 text-xs text-text-secondary hover:bg-bg-hover disabled:opacity-50'
const field='h-8 min-w-0 rounded border border-border bg-bg-primary px-2 text-xs text-text-primary'
type SceneSheet={proposed_at?:string|null;version_id:string|null;rows:SheetRow[];script_scenes?:{key:string;heading:string;number?:string;status?:string}[]|null}
type Props={
  inline?:{visible?:Set<number>;change:(i:number,value:string)=>void;highlight:(text:string)=>React.ReactNode}
  onRead?:()=>void
  archiveOnly?:boolean;initialView?: "Characters" | "Screenplay";revision:string;canSave:boolean;audition:Audition;project:string;asset:string;version:string;segments:TranscriptSegment[]; close:()=>void;
  speakers?:string[];excluded?:string[];approveBatch?:(items:Assignment[])=>Promise<void>
  approve:(i:number,name:string,expected?:string)=>Promise<string|false>}

function exportJob(job:Job) {
  const a=document.createElement('a')
  const url=URL.createObjectURL(new Blob([JSON.stringify(job)],{type:'application/json'}))
  a.download='job.json'
  a.href=url
  a.click()
  window.setTimeout(()=>URL.revokeObjectURL(url),30000)
}

function ScanProgress({progress}:{progress:Progress}){
  const [now,setNow]=React.useState(()=>Date.now())
  React.useEffect(()=>{
    const timer=setInterval(()=>setNow(Date.now()),1000)
    return ()=>clearInterval(timer)
  },[])
  const seconds=Math.max(0,Math.floor((now-progress.started)/1000))
  return <div className="min-w-0 flex-1 space-y-1">
    <div className="flex justify-between gap-2">
      <span role="status">{progress.message}{progress.percent!=null?' · '+progress.percent+'%':''}</span>
      <span className="tabular-nums">{Math.floor(seconds/60)}:{String(seconds%60).padStart(2,'0')}</span>
    </div>
    <progress data-workspace-job="Character Lab" className="block h-1.5 w-full accent-accent" aria-label={progress.message} max={100} value={progress.percent}/>
  </div>
}

function groupTitle(id:string){
  return (id.startsWith('F')?'Face ':'Voice ')+String(Number(id.slice(1))+1).padStart(2,'0')
}

export function CharacterLab({inline,onRead,archiveOnly=false,initialView="Characters",project,asset,version,segments,close,approve,approveBatch,speakers,excluded,audition,revision,canSave}:Props){
  const speakerTools=React.useContext(SpeakerTools)
  const [improving,improve]=React.useState<boolean|Decision>(false)
  const [mode,setMode]=React.useState<'Characters'|'Review'|'Groups'|'Dialogue'|'Screenplay'>(initialView)
  const [advanced,setAdvanced]=React.useState<'references'|'manual'|'check'|null>(null)
  const dialogueFile=React.useRef<HTMLInputElement>(null)
  const [error,setError]=React.useState('')
  const [message,setMessage]=React.useState('')
  const [busy,setBusy]=React.useState(false)
  const [filter,setFilter]=React.useState('')
  const [group,setGroup]=React.useState('')
  const [offset,setOffset]=React.useState(0)
  const [correction,setCorrection]=React.useState<Correction|null>(null)
  const [actions,setActions]=React.useState(true)
  const [words,setWords]=React.useState(true)
  const [paper,setPaper]=React.useState(false)
  const [times,setTimes]=React.useState(false)
  const file=React.useRef<HTMLInputElement>(null)
  const password=React.useRef<HTMLInputElement>(null)
  const pending=React.useRef(0)
  const user=useAuthStore(s=>s.user?.id)
  React.useEffect(()=>()=>{pending.current++},[project,asset,version,user])
  const job=React.useMemo(()=>({project,asset,version,spans:segments.map(s=>[s.start,s.end])}),[project,asset,version,segments])
  const [sample,selectSample]=React.useState<SampleSelection|null>(null)
  const saved=useLab(project,asset,version)
  const archiveId=user?cutKey(user,job):''
  const archive=saved?.archive
  const {data:photos,mutate:updatePhotos}=useSWR(
    archive&&archiveId&&mode==='Characters'?['portraits',archiveId,archive.savedAt]:null,
    ()=>castPortraits(archiveId,archive!))
  const choosePhoto=archive&&archiveId?async(name:string,photo?:CastPortraits[string])=>{
    try{
      await updatePhotos(await castPortraits(archiveId,archive,{name,photo}),{revalidate:false})
      setMessage(photo?'Saved cast photo for '+name+'.':'Reset cast photo for '+name+'.')
    }catch{setError('Could not save the cast photo. Reopen the cut and try again.')}
  }:undefined
  const sourceReport=saved?.report
  const {data:positions,mutate:reloadPositions,error:positionError}=useSWR(
    workspaceEnabled()&&archiveId&&archive&&sourceReport?.faces.length
      ?['face-positions',archiveId,archive.savedAt]:null,async()=>{
      const state=await readPositions(archiveId,archive!)
      if(state?.patch&&state.patch.analysis!==(await positionRequest(sourceReport!)).analysis)
        throw Error('Face positions do not belong to this analysis.')
      return state
    },{revalidateOnFocus:false})
  const lab=React.useMemo(()=>{
    if(!saved)return null
    const index=saved.index
    const lines=JSON.stringify(saved.job.spans)===JSON.stringify(job.spans)?index.lines:index.align(job.spans)
    const appearances=positions?.patch&&sourceReport?positioned(index.appearances,sourceReport,positions.patch):index.appearances
    return appearances===index.appearances&&lines===index.lines?saved:{...saved,index:{...index,lines,appearances}}
  },[saved,job,positions,sourceReport])
  const counts=React.useMemo(()=>{
    let available=0,added=0
    lab?.index.appearances.forEach((a,i)=>{
      if(a.speaking)return
      if(!a.box&&!a.located)available++
      else if(!saved?.index.appearances[i].box&&!saved?.index.appearances[i].located)added++
    })
    return {available,added}
  },[saved,lab])
  const seek=useReviewStore(s=>s.seekTo)
  const fps=usePictureRate(asset,version,null)
  const tc=(t:number)=>formatTimecode(t,fps)
  const active=useReviewStore(s=>improving||mode==='Groups'?-1:segmentAt(segments,s.playheadTime))
  const {data:sheet,isLoading:loadingSheet}=useSWR<SceneSheet>(!archiveOnly&&(mode==='Screenplay'||mode==='Characters'||advanced==='references')?'/assets/'+asset+'/continuity/sheet':null,
    (k:string)=>api.get<SceneSheet>(k),{dedupingInterval:5000,revalidateOnFocus:false})
  const hasSheet = sheet?.version_id === version && (sheet.rows.length > 0 || !!sheet.proposed_at)
  const [compareScript,setCompareScript]=React.useState(false)
  const useMap = !archiveOnly && !loadingSheet && !hasSheet && (mode === 'Screenplay' || mode === 'Characters' || advanced === 'references')
  const {data:map}=useSWR<MapState>((useMap||!archiveOnly&&(mode==='Characters'||mode==='Screenplay'&&compareScript)) && version ? `/assets/${asset}/versions/${version}/transcript/script-map` : null,
    (url:string)=>api.get<MapState>(url), {dedupingInterval:2800,refreshInterval: result => result?.status === 'running' ? 3000 : 0})
  const sourceRows=React.useMemo(()=>hasSheet ? [...sheet.rows].sort((a,b)=>a.start-b.start) : mappedScenes(map),[hasSheet,sheet,map])
  const { resolve: identify,picture,clock } = useSceneIdentity(project, asset, sourceRows.length || (lab && mode==='Characters'&&!archiveOnly) ? version : null, sheet ?? null, segments)
  const evidenceByScene = React.useMemo(() => new Map(sourceRows.map(row =>
    [row.id, row.by?.number === 'you' ? null : identify(row)])), [sourceRows, identify])
  const scriptScenes=React.useMemo(()=>new Map((sheet?.version_id===version ? sheet.script_scenes??[] : [])
    .map(scene=>[scene.key,scene])),[sheet,version])
  const [sheetBreaks,setSheetBreaks]=React.useState(false)
  const reader=useReaderScript(mode==='Screenplay'&&!archiveOnly&&!!sourceRows.length,asset,version,!hasSheet&&!!map)
  const headings = React.useMemo(() => sourceRows.flatMap(row => {
    if(mode==='Screenplay'){
      const linked=row.script_key?scriptScenes.get(row.script_key):undefined
      if(linked?.status==='omitted'||linked?.status==='not_in_cut')return []
      const heading=linked?.heading
      const omitted=/^(?:[A-Z]?\d+[A-Z]*\.?\s+)?\(?OMITTED\)?\.?(?:\s+[A-Z]?\d+[A-Z]*\.?)?$/i
      if(omitted.test(row.location?.trim()??'')||omitted.test(heading?.trim()??'')||
        omitted.test(row.number?.trim()??''))return []
      if(heading && ![row.by?.location,row.by?.int_ext,row.by?.dn].includes('you')){
        return {...row,number:row.by?.number==='you'?row.number:linked.number||row.number,location:heading,int_ext:'',dn:''}
      }
      if(row.script_key||!hasSheet)return row
    }
    const hint = evidenceByScene.get(row.id)
    if (!hint?.number || hint.number === row.number) return row
    const label = 'AAF ' + hint.number + (hint.confidence === 'strong' ? '' : '?')
    return { ...row, number: [row.number, label].filter(Boolean).join(' · ') }
  }), [sourceRows, evidenceByScene, mode, scriptScenes,hasSheet])
  const scenes=React.useMemo(()=>mode==='Screenplay'&&hasSheet&&!sheetBreaks
    ?readerScenes(headings,reader.data):headings,[mode,hasSheet,sheetBreaks,headings,reader.data])
  const context=React.useMemo(()=>{
    const headings=new Map((sheet?.script_scenes??[]).map(s=>[s.key,s.heading] as const))
    return scenes.map(r=>({start:r.start,end:r.end,scene:[r.number,
      [r.int_ext,r.location,r.dn].filter(Boolean).join(' ') || (r.script_key && headings.get(r.script_key))].filter(Boolean).join(' · ')}))
  },[sheet,scenes])
  const evidence = lab?.index.lines
  const guesses = React.useMemo<Record<string,string>>(
    () => mode==='Groups'&&evidence ? hints(segments, evidence) : {}, [segments, evidence,mode]
  )
  const groups=React.useMemo(()=>{
    const result=new Map<string,Appearance[]>()
    for(const a of lab?.index.appearances??[]){
      const group=result.get(a.id)??[]
      group.push(a)
      result.set(a.id,group)
    }
    return [...result.entries()].sort((a,b)=>b[1].length-a[1].length)
  },[lab?.index])
  const [studio,setStudio]=React.useState<{user:string; connection?:StudioConnection; temporary?:boolean}>()
  const paired=studio?.user===user ? studio?.connection : undefined
  const castKey=user&&typeof indexedDB!=='undefined'?['local-project-cast',user,project] as const:null
  const {data:stored,mutate:updateCast,error:castError}=useSWR(castKey,([,owner,p])=>projectCast(owner,p),{dedupingInterval:5000})
  const links=React.useMemo(()=>stored?.filter(l=>l.name&&!l.paused),[stored])
  async function applyStatus(status:LibraryStatus){
    if(!user)return
    const paused=new Set(status.references.filter(r=>r.state==='suspended').map(refKey))
    const current=await projectCast(user,project)
    const next=current.map(r=>!!r.paused===paused.has(refKey(r))?r:{...r,paused:paused.has(refKey(r))})
    const changed=next.some((r,i)=>r!==current[i])
    await updateCast(changed?await projectCast(user,project,next):current,{revalidate:false})
  }
  const allLinks=React.useMemo(()=>stored?.filter(l=>l.name),[stored])
  const {data:history,mutate:setHistory,error:historyError}=useSWR(
    archiveId&&archive?['recognition-history',archiveId,archive.savedAt]:null,
    ()=>recognitionHistory(archiveId,archive!))
  React.useLayoutEffect(()=>{
    if(!saved?.report||archive&&!history)return
    const exclusions=JSON.stringify([...(history??[]).filter(d=>d.action==='ignore'||d.action==='omit'),
      ...localSamples(saved.report,saved.labels)])
    if(exclusions===(saved.exclusions??'[]'))return
    replaceLab({...saved,exclusions,index:indexReport(visibleReport(splitSamples(saved.report,saved.labels),history??[]))})
  },[saved,history,archive])
  const {result:learning,retry:refreshLearning}=useCastLearning({
    owner:user,project,archiveId,lab:saved,connection:paired,stored,history,excluded,
    enabled:mode==='Characters'&&!castError&&!historyError
  })
  const activeLinks=React.useMemo(()=>learning?.blocked?.size?links?.filter(l=>!learning.blocked!.has(refKey(l))):links,[links,learning])
  const canMatch=!!archive&&!!user&&!!picture?.cut_src&&!!clock&&!archiveOnly&&mode==='Characters'
  const ranges=React.useMemo(()=>sourceRanges(canMatch?groups:[],picture,clock),[canMatch,groups,picture,clock])
  const {data:prior}=useSWR(canMatch&&ranges.size?['cast-sources',user,project,version]:null,
    ()=>previousSources(user!,project,version),{revalidateOnFocus:false})
  const source=React.useMemo(()=>sourceHints(ranges,prior??[],activeLinks??[]),[ranges,prior,activeLinks])
  const rawCandidates=React.useMemo(()=>lab&&mode!=='Screenplay'?castEvidence(lab,groups,segments,activeLinks??[],scenes,source,history):[],[lab,mode,groups,segments,activeLinks,scenes,source,history])
  React.useEffect(()=>{
    if(!canMatch||!archive||!allLinks||!lab)return
    const known=new Map(allLinks.filter(l=>l.kind==='face').map(l=>[l.id,l.name]))
    const anchors=(lab.index.extras?.references??[]).flatMap(r=>{
      const id='F'+r.group
      if(r.kind!=='face'||!known.has(r.id)||known.get(r.id)!==lab.labels[id])return []
      return (ranges.get(id)??[]).map(span=>({...span,ref:r.id}))
    })
    void saveSources(archiveId,archive,anchors).catch(()=>setError('Could not save AAF matches on this device.'))
  },[archiveId,canMatch,archive,allLinks,lab,ranges])
  const candidates=React.useMemo<Candidate[]>(()=>{
    const items=history?reviewed(rawCandidates,history):rawCandidates
    if(!lab||!items.length||archive&&!history||castError||!activeLinks)return items
    const paused=new Set(stored?.filter(l=>l.paused||!l.name).map(refKey))
    const eligible=items.filter(c=>!c.ref||!paused.has(refKey(c.ref)))
    const voices=identifyVoices(eligible,lab,segments,history??[],excluded)
    const identified=identifyFaces(voices,lab,history??[],excluded??[],scenes,picture,clock)
    const carried=carryProjectMatches(identified,lab,activeLinks,history??[],excluded??[],source)
    const byId=new Map(carried.map(c=>[c.id,c]))
    const results=items.map(c=>byId.get(c.id)??c)
    return learning?.matches?learnedCandidates(results,learning.matches,lab.labels):results
  },[lab,segments,history,rawCandidates,excluded,archive,castError,activeLinks,stored,scenes,picture,clock,source,learning])
  const inherited=candidates.filter(c=>c.carried)
  const manualOnly=React.useMemo(()=>new Set(candidates.filter(c=>c.manual).map(c=>c.id)),[candidates])
  const protectedGroups=React.useMemo(()=>{
    const ids=new Set(allLinks?.map(l=>l.kind+l.id))
    return new Set(candidates.filter(c=>c.ref&&ids.has(c.ref.kind+c.ref.id)).map(c=>c.id))
  },[candidates,allLinks])
  const projectNames=React.useMemo(()=>(links??[]).map(l=>l.name),[links])
  const scriptNames=React.useMemo(()=>[
    ...(map?.status==='ready'?map.scenes.flatMap(s=>s.status==='in_cut'||s.status==='partial'?s.characters??[]:[]):[])
  ],[map])
  const lastMatch=saved?.undo?.at(-1)
  async function changeMatch(description:string,changes:Record<string,string>,refs:NonNullable<Candidate['ref']>[],undo?:MatchEdit,decision?:Decision,imported?:Decision[]){
    if(!user||!saved||busy||writing)return false
    setBusy(true)
    setError('')
    try{
      const before=refs.length||undo?.refs.length?await projectCast(user,project):[]
      const after=[...before]
      const labels={...saved.labels}
      const edit:MatchEdit=undo??{
        description,decision,imported,
        labels:Object.entries(changes).map(([id,name])=>({id,before:labels[id],after:name})),
        refs:refs.map(ref=>({kind:ref.kind,id:ref.id,
          before:before.find(row=>refKey(row)===refKey(ref))?.name??'',
          after:changes[(ref.kind==='voice'?'V':'F')+ref.group]})).filter(r=>r.before!==r.after),
      }
      for(const row of edit.labels){
        if(undo&&labels[row.id]!==row.after)throw Error('Label changed.')
        if(undo&&row.before===undefined)delete labels[row.id]
        else labels[row.id]=undo?row.before!:row.after
      }
      for(const ref of edit.refs){
        const i=after.findIndex(row=>refKey(row)===refKey(ref))
        if(undo&&after[i]?.name!==ref.after)throw Error('Match changed.')
        // Preserve current sync revision and pause state. An empty name
        // propagates removal of a newly added project link.
        const name=undo?ref.before:ref.after
        if(i>=0)after[i]={...after[i],name}
        else after.push({id:ref.id,kind:ref.kind,name})
      }
      const cast=edit.refs.length?{before,after}:undefined
      const restore=edit.decision
      if(restore&&(!history||!saved.archive||(!undo&&!history.includes(restore))))throw Error('Decisions changed.')
      let feedback=restore&&history?{before:history,after:undo?
        [...history,restore].sort((a,b)=>b.at-a.at):history.filter(d=>d!==restore)}:undefined
      if(edit.imported){
        if(!history||!saved.archive)throw Error('Missing decision history.')
        const batch=new Set(edit.imported.map(d=>JSON.stringify([d.id,d.at,d.action,d.sample])))
        feedback={before:history,after:undo?
          history.filter(d=>!batch.has(JSON.stringify([d.id,d.at,d.action,d.sample]))):[...edit.imported,...history]}
      }
      if(undo&&saved.report&&history){
        const rows=feedback?.after??history
        const next=restoreOmissions(saved.report,saved.labels,labels,rows)
        if(next!==rows)feedback={before:history,after:next}
      }
      if(saved.archive)await saveMatch(archiveId,saved.archive,saved.labels,labels,cast,feedback??(history?{before:history}:undefined))
      else if(cast)await projectCast(user,project,after)
      const current=activeLab()
      if(current&&current.report===saved.report&&current.labels===saved.labels){
        const stack=current.undo??[]
        replaceLab({...current,labels,undo:undo?stack.slice(0,-1):[...stack.slice(-29),edit]})
      }
      if(feedback)await setHistory(feedback.after,{revalidate:false})
      if(cast)await updateCast(after,{revalidate:false})
      setRecent({})
      setMessage(undo?'Match undone.':'')
      return true
    }catch{
      setError('Could not save this match. Reopen the cut to check the latest names.')
      return false
    }finally{setBusy(false)}
  }
  async function link(item:Candidate|Candidate[],name:string){
    const items=Array.isArray(item)?item:[item]
    if(!items.length)return false
    const refs=items.flatMap(c=>c.ref&&!c.carried?[c.ref]:[])
    const description=items.length===1?(items[0].voice?'voice':'face group'):items.length+' face groups'
    return changeMatch(name?'Linked '+description+' to '+name:'Unlinked '+description,
      Object.fromEntries(items.map(c=>[c.id,name])),refs)
  }
  const query=matchWords(filter)
  const matches=mode!=='Groups'?[]:groups.filter(([id])=>query([groupTitle(id),lab?.labels[id],guesses[id]]))
  const turns=groups.find(([id])=>id===group)?.[1]??[]
  const proposals=React.useMemo(()=>{
    if(mode!=='Dialogue'&&mode!=='Review')return []
    const proposals=lab?voiceProposals(lab,candidates,segments):[]
    return segments.map((s,i)=>({s,i,...(proposals[i]??{name:'',why:'',review:false,evidence:[],confidence:''})}))
  },[mode,segments,lab,candidates])
  const results=proposals.filter(p=>mode!=='Review'||(!confirmed(p.s)&&(p.review||p.name&&p.name!==p.s.speaker))).filter(p=>query([p.name,p.why,p.confidence,...p.evidence,p.s.text,p.s.speaker]))
  const lines=React.useMemo(()=>{
    if(mode!=='Screenplay')return []
    const text=segments.map((s,i)=>({start:s.start,i,scene:null as SheetRow|null}))
    // Keep original transcript indices for edits and search. Each heading
    // gets its own negative index so following one never mounts every scene.
    return [...text,...scenes.map((scene,index)=>({start:scene.start,i:-1-index,scene}))].sort((a,b)=>a.start-b.start || (a.scene && b.scene ? 0 : a.i-b.i))
  },[segments,scenes,mode])
  const scriptActions=useScriptActions(mode==='Screenplay'&&actions&&!inline?.visible&&!archiveOnly&&!!scenes.length,
    asset,version,revision,scenes,segments,reader,hasSheet?undefined:map)
  const lineFilter = inline?.visible
  const readingRows = React.useMemo(() => lineFilter
    ? lines.filter(row => !row.scene && lineFilter.has(row.i))
    : lines, [lines, lineFilter])
  const sceneIndex = useReviewStore(state => {
    if (mode !== 'Screenplay') return -1
    const time = state.playheadTime
    // Scene ranges may overlap. Prefer the most recent heading still in range.
    for (let i = scenes.length - 1; i >= 0; i--) {
      if (time >= scenes[i].start && time < scenes[i].end) return i
    }
    return -1
  })
  const currentScene = scenes[sceneIndex]
  const [story,setStory]=React.useState('')
  const byCharacter=React.useMemo(()=>{
    const result=new Map<string,Set<string>>()
    if(mode!=='Screenplay')return result
    const removed=new Set(excluded?.map(name=>name.toLowerCase()))
    const add=(name:string|undefined,id:string)=>{
      if(!name||removed.has(name.toLowerCase()))return
      const ids=result.get(name)??new Set<string>()
      ids.add(id)
      result.set(name,ids)
    }
    let first=0
    for(const scene of scenes){
      for(const name of scene.characters??[])add(name,scene.id)
      while(first<segments.length&&segments[first].end<=scene.start)first++
      for(let j=first;j<segments.length&&segments[j].start<scene.end;j++)
        if(segments[j].end>scene.start)add(segments[j].speaker,scene.id)
    }
    return result
  },[scenes,segments,mode,excluded])
  const route=byCharacter.get(story)
  const stops=route?scenes.filter(s=>route.has(s.id)):scenes
  // In a gap keep the following line in view without lighting it as speech.
  const nextLine = useReviewStore(s => {
    if (mode !== 'Screenplay' || active >= 0) return active
    let lo = 0, hi = segments.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (segments[mid].start <= s.playheadTime) lo = mid + 1
      else hi = mid
    }
    return lo
  })
  const reading = Math.min(nextLine, segments.length - 1)
  // Follow a heading before its first line or in a silent scene. During a
  // pause mid-scene, avoid scrolling back up past the dialogue just read.
  const followScene = active < 0 && currentScene && (nextLine === 0 ||
    segments[nextLine - 1]?.start < currentScene.start) ? sceneIndex : -1
  const script=React.useRef<HTMLDivElement>(null)
  const manual=React.useRef(0)
  const [moving,setMoving]=React.useState<Extract<Correction,{kind:'scene'}>|null>(null)
  const [dropLine,setDropLine]=React.useState<{i:number;after:boolean}|null>(null)
  const endMove=()=>{setMoving(null);setDropLine(null);manual.current=Date.now()+5000}
  const placeHeading=(e:React.DragEvent<HTMLDivElement>,i:number,drop=false)=>{
    if(!moving&&!scriptActions.drag)return
    e.preventDefault()
    e.stopPropagation()
    const rect=e.currentTarget.getBoundingClientRect()
    const after=e.clientY>=rect.top+rect.height/2
    const line=segments[i], next=segments[i+1]
    const at=after?Math.min(line.end,next?.start??Infinity):line.start
    if(!drop){
      e.dataTransfer.dropEffect='move'
      if(dropLine?.i!==i||dropLine.after!==after)setDropLine({i,after})
      return
    }
    endMove()
    setError('');setMessage('')
    if(scriptActions.drag){
      if (segments[i-1]?.start===line.start || next?.start===line.start)
        return setError('These lines start together. Choose a different line.')
      return scriptActions.drop(i,after)
    }
    if(!moving)return
    if(moving.sheet!==sheet || moving.revision!==revision || moving.sheet.version_id!==version)
      return setError('The cut changed. Please drag the heading again.')
    if((after && at<=line.start)||(!after && segments[i-1]?.start===at))
      return setError('These lines start together. Choose a different break.')
    if(at===moving.row.start)return
    try{
      correctScene(moving.sheet.rows,{...moving.row,start:at},false)
      setCorrection({...moving,move:{start:at,index:i,after}})
    }catch(err){setError(err instanceof Error?err.message:'Choose a different scene break.')}
  }
  React.useEffect(()=>{
    if(moving||scriptActions.drag||inline?.visible||mode!=='Screenplay'||(reading<0&&followScene<0)||Date.now()<manual.current)return
    const list=script.current
    const row=followScene >= 0
      ? list?.querySelector<HTMLElement>('[data-active-scene]')
      : list?.querySelector<HTMLElement>('[data-reading="'+reading+'"]')?.parentElement
    if(list&&row && (row.offsetTop < list.scrollTop+24 || row.offsetTop+row.offsetHeight>list.scrollTop+list.clientHeight-36))
      list.scrollTop=Math.max(0,row.offsetTop-list.clientHeight*.4)
  },[reading,followScene,mode,lines,actions,times,inline?.visible,moving,scriptActions.drag])
  const [remember,setRemember]=React.useState(true)
  const libraryCode=React.useRef<HTMLInputElement>(null)
  async function pairLibrary(){
    if(!user||busy)return
    setBusy(true)
    try{
      const connection=await pair(libraryCode.current?.value.trim()||'')
      const {studioLibrary}=await import('@/lib/studio-library')
      const status=await studioLibrary(connection,project)
      if(useAuthStore.getState().user?.id!==user)return
      await applyStatus(status)
      if(remember)await studioPairing(user,connection)
      setStudio({user,connection})
      setError('')
    }catch{setError('Check the pairing code and that the updated Mac Studio helper is running.')}
    finally{setBusy(false)}
  }
  React.useEffect(()=>{
    if(!user || !workspaceEnabled())return
    let active=true
    studioPairing(user).then(connection=>{
      if(active)setStudio({user,connection})
    }).catch(()=>{if(active)setStudio({user,temporary:true})})
    return ()=>{active=false}
  },[user])
  async function disconnect(){
    if(!user || busy)return
    setBusy(true)
    try{
      await studioPairing(user,null)
      setStudio({user})
      setError('');setMessage('Mac Studio pairing forgotten on this device.')
    }catch{
      setStudio({user,temporary:true})
      setError('Disconnected for now. Could not clear stored pairing. Check website storage.')
    }finally{setBusy(false)}
  }
  const [loaded,setLoaded]=React.useState('')
  const [ticket,setTicket]=React.useState<Ticket>()
  const [progress,setProgress]=React.useState<Progress>()
  const [retry,setRetry]=React.useState(false)
  const [writing,setWriting]=React.useState(false)
  const lastWrite=React.useRef(0)
  React.useEffect(()=>{
    if(!archiveId || typeof indexedDB==='undefined')return
    let active=true
    const cut={project,asset,version}
    const load=async()=>{
      const initial=activeLab()
      if(initial?.archive&&initial.job.project===project&&initial.job.asset===asset&&initial.job.version===version){
        const labels=await warmLabels(archiveId,initial.archive).catch(()=>undefined)
        if(labels)return {cached:initial,labels}
      }
      return restoreReport(archiveId,cut)
    }
    Promise.all([pendingScan(archiveId),load()]).then(([pending,entry])=>{
      if(!active)return
      setRetry(false)
      setTicket(pending)
      if(entry&&'cached' in entry){
        if(JSON.stringify(entry.labels)!==JSON.stringify(entry.cached.labels))replaceLab({...entry.cached,labels:entry.labels,undo:[]})
      }else if(entry){
        const {key,savedAt,report,labels}=entry
        replaceLab({archive:{key,savedAt},job:report.job,report,index:indexReport(report),audio:report.voiceEnabled,labels})
      }
    }).catch(()=>{if(active)setError('Could not open saved results on this device.')})
      .finally(()=>{if(active)setLoaded(archiveId)})
    return ()=>{active=false}
  },[archiveId,project,asset,version])
  const restoring=typeof indexedDB!=='undefined' && (loaded!==archiveId||!!castKey&&!links&&!castError)
  function nameGroup(id:string,name:string){nameGroups({[id]:name})}
  function nameGroups(changes:Record<string,string>){
    if(!lab)return
    const labels={...lab.labels,...changes}
    if(saved)replaceLab({...saved,labels})
    if(lab.archive){
      const serial=++lastWrite.current
      setWriting(true)
      void saveNames(archiveId,lab.archive.key,labels).catch(()=>setError('Could not save group names on this device.'))
        .finally(()=>{if(lastWrite.current===serial)setWriting(false)})
    }
  }
  async function removeReport(){
    if(!window.confirm('Delete this cut’s analysis from this device? Project matches and transcript edits will remain.'))return
    try{
      await forgetReport(archiveId)
      replaceLab(null);improve(false);setGroup('');setOffset(0);setAdvanced(null);setMode('Characters');setFilter('');setMessage('');setError('')
    }catch{setError('Could not delete the saved analysis.')}
  }
  const connectionCode=React.useRef<HTMLInputElement>(null)
  const scan=React.useRef<AbortController|null>(null)
  React.useEffect(()=>()=>{
    scan.current?.abort()
  },[user,project,asset,version])
  async function cancel(){
    if(!ticket)return
    try{
      await cancelScan(ticket)
      scan.current?.abort()
      await forgetScan(archiveId)
      setTicket(undefined);setMessage('Analysis canceled.');setError('')
    }catch{setError('Could not cancel. Check the connection and try again.')}
  }
  async function start(resume?:Ticket){
    if(!user || busy || scan.current)return
    const controller=new AbortController()
    scan.current=controller
    setBusy(true);setRetry(false);setError('');setMessage('')
    try {
      const connection=paired ?? await pair(connectionCode.current?.value.trim() || '')
      if(controller.signal.aborted)return
      let archive:Awaited<ReturnType<typeof archiveReport>>|undefined
      const report=await analyze(job,revision,connection,controller.signal,setProgress,()=>{
        if(paired || controller.signal.aborted || useAuthStore.getState().user?.id!==user)return
        setStudio({user,connection,temporary:!remember || studio?.temporary})
        if(remember)void studioPairing(user,connection).catch(()=>{
          setStudio(current=>current?.connection===connection ? {...current,temporary:true} : current)
        })
      },{
        resume,
        // Unlinking is reversible. Only Advanced can permanently delete Mac samples.
        confirmations:links?.map(({kind,id}:CastLink)=>({kind,id})),
        accepted:async handle=>{
          try{await rememberScan(archiveId,handle)}
          catch{throw Error('Could not save this scan on the device. Check available storage and whether the cut is already being analyzed.')}
          if(!controller.signal.aborted)setTicket(handle)
        },
        expired:async()=>{await forgetScan(archiveId);setTicket(undefined)},
        finished:async result=>{
          try{archive=await archiveReport(archiveId,result)}
          catch{throw Error('Could not save results on this device. Free some space and choose Resume analysis to retrieve them.')}
          setTicket(undefined)
        }
      })
      if(controller.signal.aborted || useAuthStore.getState().user?.id!==user)return
      replaceLab({job,archive,report,index:indexReport(report),labels:{},audio:report.voiceEnabled})
      setMode(previous=>previous==='Groups'?'Characters':previous)
      setMessage('Analysis complete. No speakers were changed.')
    }catch(e){
      if(!controller.signal.aborted){
        setRetry(true)
        setError(e instanceof Error?e.message:'Unable to analyze this cut.')
      }
    }finally{
      setProgress(undefined);setBusy(false);scan.current=null
    }
  }
  const reconnect=React.useEffectEvent((handle:Ticket)=>{void start(handle)})
  React.useEffect(()=>{
    if(!archiveOnly && !restoring && !retry && ticket && paired?.channel===ticket.channel && !scan.current)reconnect(ticket)
  },[archiveOnly,restoring,ticket,paired,retry])
  async function open(){
    const f=file.current?.files?.[0], code=password.current?.value
    if(!f||!code){setError('Choose a report and enter its unlock code.');return}
    const ticket=++pending.current
    setBusy(true);setError('')
    try{
      const report=await unlock(f,code,job)
      if(ticket!==pending.current || useAuthStore.getState().user?.id!==user)return
      const archive=await archiveReport(archiveId,report)
      if(ticket!==pending.current || useAuthStore.getState().user?.id!==user)return
      replaceLab({job,archive,report,index:indexReport(report),labels:{},audio:report.voiceEnabled})
      setGroup('');setOffset(0);setFilter('');setAdvanced(null);setMode('Characters')
    }catch(e){setError(e instanceof Error?e.message:'Unable to open report.')}
    finally{if(password.current)password.current.value='';setBusy(false)}
  }
  async function readScript(file:File){
    if(!lab)return
    const ticket=++pending.current
    setError('')
    setBusy(true)
    try{
      if(file.size>8*1024*1024)throw Error()
      const dialogue=screenplayIndex(JSON.parse(await file.text()))
      if(ticket===pending.current){
        setLabScript(saved?.index??lab.index,dialogue)
        setMessage('Local script imported. Review suggestions in Dialogue.')
      }
    }catch{
      if(ticket===pending.current)setError('Choose a local screenplay or dialogue JSON file up to 8 MiB.')
    }finally{
      if(ticket===pending.current)setBusy(false)
    }
  }
  async function save(i:number,name:string) {
    if(!canSave){setError('This server does not support protected speaker saves.');return}
    if(busy || !name || confirmed(segments[i]))return
    if(!window.confirm('Save “'+name+'” to this line in the real project?'))return
    setBusy(true);setError('');setMessage('')
    try{
      if(await approve(i,name))setMessage('Speaker saved.')
      else setError('Unable to save. Check the transcript before trying again.')
    }catch{setError('Unable to save this speaker.')}
    finally{setBusy(false)}
  }
  const editLine=(i:number)=>setCorrection({kind:'line',index:i,line:segments[i],count:segments.length,revision})
  const inputId=React.useId()
  const reviewing=mode==='Review'
  const pageStart=reviewing?Math.min(offset,Math.max(0,Math.floor((results.length-1)/40)*40)):offset
  const page=results.slice(pageStart,pageStart+40)
  const blocked=new Set(excluded?.map(n=>n.trim().toLowerCase()))
  const eligible=(approveBatch&&reviewing?results:page).filter(p=>{
    const line=lab?.index.lines[p.i]
    return line&&!blocked.has(p.name.toLowerCase())&&p.confidence==='high'&&!p.s.speaker&&!p.review&&p.name&&p.name.length<=80&&
      ![...line.voices,...line.moving].some(id=>manualOnly.has(id))
  })
  const [omit,setOmit]=React.useState<{revision:string;keys:Set<string>}>({revision:'',keys:new Set()})
  const eligibleIds=new Set(eligible.map(p=>p.i))
  const skipped=omit.revision===revision?omit.keys:new Set<string>()
  const strong=eligible.filter(p=>!skipped.has(p.i+':'+p.name))
  async function savePage(){
    if((!canSave&&!approveBatch)||busy||!revision||!strong.length)return
    const summary=[...new Set(strong.map(p=>p.name))].map(n=>n+' ('+strong.filter(p=>p.name===n).length+')').join(', ')
    if(!window.confirm('Assign '+strong.length+' high-confidence lines '+(approveBatch?'across the filtered results':'on this page')+' in the real project? '+summary))return
    setBusy(true);setError('');setMessage('')
    if(approveBatch){
      try{
        await approveBatch(strong.map(p=>({index:p.i,speaker:p.name})))
        setMessage('Saved '+strong.length+' speaker assignments · '+summary)
      }catch(e){
        setError(e instanceof Error?e.message:'Could not verify speaker assignments. Check the transcript.')
      }finally{setBusy(false)}
      return
    }
    let expected=revision, count=0
    try{
      for(const p of strong){
        if(useAuthStore.getState().user?.id!==user)throw Error()
        const next=await approve(p.i,p.name,expected)
        if(!next)throw Error()
        expected=next
        count++
      }
    }catch{setError('Stopped saving. Check the current transcript before retrying.')}
    finally{setMessage('Confirmed '+count+' of '+strong.length+' speaker assignments.');setBusy(false)}
  }
  const reviewKey=archive&&archiveId?JSON.stringify([archiveId,archive.savedAt]):undefined
  const [recent,setRecent]=React.useState<{cut?:string;decisions?:Decision[]}>({})
  const originalCount=React.useMemo(()=>sourceReport&&mode==='Characters'?
    indexReport({...sourceReport,job:{...sourceReport.job,spans:[]}}).appearances.length:0,[sourceReport,mode])
  const excludedCount=Math.max(0,originalCount-(lab?.index.appearances.length??0))
  async function decide(next:Decision[],decisions?:Decision[]){
    if(!archive||busy||!history||!saved)return false
    setBusy(true)
    setMessage('')
    try{
      await saveMatch(archiveId,archive,saved.labels,saved.labels,undefined,{before:history,after:next})
      await setHistory(next,{revalidate:false})
      setRecent({cut:reviewKey,decisions})
      return true
    }catch{setError('Could not save this decision. Reopen the cut and try again.');return false}
    finally{setBusy(false)}
  }
  async function forgetPerson(name:string){
    if(!user||busy||!window.confirm('Unlink all project references for '+name+' across devices? Existing cut labels and transcript edits stay in place.'))return
    setBusy(true)
    try{
      const records=await projectCast(user,project)
      await updateCast(await projectCast(user,project,records.map(r=>r.name===name?{...r,name:''}:r)),{revalidate:false})
      setMessage('Removed project references for '+name+'. Existing cut labels remain.')
    }catch{setError('Could not remove project references.')}
    finally{setBusy(false)}
  }
  const people=React.useMemo(()=>library(allLinks??[]),[allLinks])
  async function restoreLinks(rows:CastLink[]){
    if(!user||busy)throw Error('Unavailable')
    setBusy(true)
    try{
      const records=await projectCast(user,project)
      const add=missingLinks(records,rows)
      if(add.length)await updateCast(await projectCast(user,project,[...records,...add]),{revalidate:false})
      return add.length
    }finally{setBusy(false)}
  }
  const dismiss:Dismiss|undefined=archive&&history?(item,reason,sample)=>{
    if(!sample&&item.linked)return
    const decision=ignoreDecision(item.id,reason,sample)
    void decide([decision,...history],[decision])
  }:undefined
  const inspectDecision=React.useCallback((d:Decision)=>{
    const current=candidates.find(c=>c.id===d.id)
    if(!d.sample&&current)return current
    if(!saved?.report||!history)return
    const c=decisionCandidate(saved.report,saved.labels,history,d)
    if(c&&positions?.patch)c.rows=positioned(c.rows,saved.report,positions.patch)
    return c
  },[candidates,saved,history,positions])
  async function correctDecision(d:Decision,item:Candidate,row:Appearance,name:string,all:boolean){
    if(!saved?.report||!history?.includes(d))return false
    // An omitted clip is shown alone even if it belongs to a larger group.
    const whole=all&&!d.sample
    const id=whole||row.sourceGroup!=null?item.id:item.voice?
      row.clip&&clipKey(saved.report,row.clip):appearanceKey(saved.report,item.id,row.start)
    if(!id){setError('Could not locate this sample. No changes made.');return false}
    const description=(item.voice?'Voice ':'Face ')+tc(row.start)+(name?' assigned to '+name:' unlinked')
    // When only one sample leaves a skipped group, keep the rest skipped.
    return changeMatch(description,{[id]:name},whole&&item.ref&&!item.carried?[item.ref]:[],undefined,
      whole||d.sample?d:undefined)
  }
  const ignored=history?.filter(d=>d.action==='ignore'||d.action==='omit')??[]
  const restore=(d:Decision)=>{if(history)void decide(history.filter(row=>row!==d))}
  const findSample=(sample:SampleSelection)=>candidates.find(c=>c.id===sample.id&&c.rows.some(r=>r.start===sample.start&&(!sample.clip||sample.clip===r.clip)))
  const sampleItem=sample&&findSample(sample)
  async function assignSample(name:string,all:boolean,sample:SampleSelection){
    const sampleItem=sample&&findSample(sample)
    if(!sample||!sampleItem||!saved?.report||busy||writing)return
    if(all){
      if(await link(sampleItem,name))selectSample(null)
      return
    }
    const id=sampleItem.rows.some(r=>r.sourceGroup!=null)?sample.id:sampleItem.voice?(sample.clip&&clipKey(saved.report,sample.clip)):appearanceKey(saved.report,sample.id,sample.start)
    if(!id){setError('Could not locate this sample. No changes made.');return}
    const description=(sampleItem.voice?'Clip ':'Appearance ')+tc(sample.start)+(name?' assigned to '+name:' unlinked')
    if(!await changeMatch(description,{[id]:name},[]))return
    // Keep the same sample in the picker after Unlink, even when it leaves
    // the current character's list and becomes its own unnamed group.
    selectSample(name?null:{id,start:sample.start})
  }
  const choices=React.useMemo(()=>assignmentNames(speakers,segments,[
    ...(links??[]).map(l=>l.name),...Object.values(saved?.labels??{}),
    ...(archiveOnly?candidates.map(c=>c.name||c.suggestion):[]),
  ],excluded),[speakers,segments,links,saved?.labels,archiveOnly,candidates,excluded])
  const picker=sample&&sampleItem&&<SampleAssignment key={sample.id+':'+sample.start} item={sampleItem}
    start={sample.start} target={sample.target} only={sample.only} tc={tc} busy={busy||writing}
    names={choices}
    close={()=>selectSample(null)} save={(name,all)=>assignSample(name,all,sample)}/>
  const wardrobeEnabled=workspaceEnabled()&&mode==='Characters'&&archiveId&&archive&&sourceReport
  const {data:looks,mutate:reloadLooks,error:lookError}=useSWR(
    wardrobeEnabled?['wardrobe',archiveId,archive!.savedAt]:null,()=>readLooks(archiveId,archive!),{revalidateOnFocus:false})
  const {data:priorLooks,error:priorLookError}=useSWR(wardrobeEnabled&&looks?.looks.length?['prior-wardrobe',archiveId]:null,
    ()=>previousLooks(user!,project,archiveId),{revalidateOnFocus:false})
  const wardrobe=React.useMemo(()=>({
    current:sourceReport&&looks?lookIndex(sourceReport,looks.looks):new Map(),prior:priorLooks??[]
  }),[sourceReport,looks,priorLooks])
  const faces=React.useMemo(()=>{
    if(!lab||mode!=='Characters'||archive&&!history)return
    const script=map?.status==='ready'?map.scenes.flatMap(s=>
      (s.status==='in_cut'||s.status==='partial')&&s.start!=null&&s.end!=null?
        [{start:s.start,end:s.end,characters:s.characters??[]}]:[]):[]
    const shots=picture?.fps&&clock?.fps&&!recordClock(picture,clock).assumed?pictureShots(version,picture,clock):[]
    return faceReview(candidates,lab,choices,activeLinks??[],history??[],shots,scenes,script,segments,wardrobe)
  },[lab,mode,archive,history,map,version,picture,clock,candidates,choices,activeLinks,scenes,segments,wardrobe])
  const portraits=React.useMemo(()=>{
    const result=new Map<string,string>()
    for(const c of candidates)if(!c.voice&&c.linked&&c.photo&&!result.has(c.name))result.set(c.name,c.photo.jpeg)
    for(const [name,photo] of Object.entries(photos??{})){
      if(candidates.some(c=>c.id===photo.id&&c.name===name&&c.rows.some(r=>r.start<=photo.at&&photo.at<=r.end)))
        result.set(name,photo.jpeg)
    }
    return result
  },[candidates,photos])
  const followUp=React.useMemo(()=>{
    const label=lastMatch?.labels.length===1?lastMatch.labels[0]:undefined
    if(faces&&label?.id.startsWith('F')&&label.after&&choices.includes(label.after)&&!historyError)
      return followUpFaces(faces,label.id,label.after,history??[])
  },[faces,lastMatch,choices,history,historyError])
  async function confirmFaces(rows:ReviewFace[],name:string,manual=false){
    if(!saved?.report||!choices.includes(name)||!rows.length||busy||writing||restoring)return false
    const changes:Record<string,string>={}
    for(const entry of rows){
      if(!entry.eligible||faces?.get(entry.key)!==entry||
        (manual?followUp?.name!==name||!followUp.rows.includes(entry):entry.guesses[0]?.name!==name))return false
      const id=appearanceKey(saved.report,entry.row.id,entry.row.start)
      if(!id||Object.hasOwn(saved.labels,id)||Object.hasOwn(changes,id))return false
      changes[id]=name
    }
    return changeMatch('Assigned '+rows.length+(rows.length===1?' appearance':' appearances')+' to '+name,changes,[])
  }
  const finder=faces&&archive&&sourceReport&&positions!==undefined&&!positionError?{
    report:sourceReport,state:positions,connection:paired,links:activeLinks??[],wardrobe,
    blocked:!!looks?.pending||!!ticket,
    save:async(next:typeof positions)=>{
      if(busy||writing||restoring)throw Error('Another edit is in progress.')
      await writePositions(archiveId,archive,positions,next)
      await reloadPositions(next,{revalidate:false})
    }
  }:undefined
  const suggestions=React.useMemo(()=>saved?.report&&faces&&!historyError&&(!archive||history)?
    castSuggestions(candidates,faces,choices,saved.labels,history??[]):undefined,
    [archive,candidates,choices,faces,history,historyError,saved])
  async function confirmSuggestions(chosen:Suggestion[]){
    if(!saved?.report||!suggestions||busy||writing||restoring)return false
    const changes=suggestionChanges(saved.report,saved.labels,suggestions,chosen,choices)
    if(!changes)return false
    const first=chosen[0]
    const description=chosen.length===1?(first.row.speaking?'Clip ':'Appearance ')+tc(first.at)+' assigned to '+(first.correctedName??first.name):
      'Confirmed '+chosen.length+' suggested matches'
    return changeMatch(description,changes,[])
  }
  const sampleTools={asset,version,suggestions,confirmSuggestions,names:choices,finder,faces,portraits,confirmFaces,quick:(selection:SampleSelection,name:string)=>{
    if(choices.includes(name))void assignSample(name,false,selection)
  }}
  const inGuide=!!(improving&&user&&archive&&history&&links)
  const sync=user&&workspaceEnabled()&&typeof indexedDB!=='undefined'&&
    <div hidden={mode!=='Characters'} className="shrink-0"><ProjectCharacters key={archiveId} audition={audition} owner={user} project={project} version={version}
      paired={paired} busy={busy||writing||restoring} seek={t=>seek(t,true)} tc={tc}/></div>
  const justExcluded=React.useMemo(()=>{
    if(!history||!recent.decisions||recent.cut!==reviewKey)return []
    const keys=new Set(recent.decisions.map(d=>JSON.stringify(d)))
    return history.filter(d=>keys.has(JSON.stringify(d)))
  },[history,recent,reviewKey])
  const latest=justExcluded[0]
  const musicReview=archive&&history&&activeLinks&&!castError&&!archiveOnly&&
    <MusicVoices key={reviewKey} asset={asset} version={version} base={clock} items={candidates}
      lines={segments} audition={audition} tc={tc} busy={busy||writing||restoring}
      exclude={rows=>decide([...rows,...history],rows)}/>
  const notice='flex shrink-0 items-center gap-2 rounded-md bg-teal-400/10 p-1.5 text-text-primary'
  const undoBar=<>{latest&&<div className={notice}>
    <button className={control} disabled={busy||writing||restoring} onClick={()=>history&&void decide(history.filter(d=>!justExcluded.includes(d)))}>Undo exclusion</button>
    <span role="status">{justExcluded.length>1?justExcluded.length+' voice clips':latest.action==='ignore'?'Group':latest.id.startsWith('V')?'Voice clip':'Appearance'} excluded</span>
  </div>}{lastMatch&&<div className={notice}>
    <button className={control+' bg-accent-muted text-text-primary'} disabled={busy||writing||restoring} title={'Undo · '+lastMatch.description}
      onClick={()=>void changeMatch(lastMatch.description,{},[],lastMatch)}><span aria-hidden>↶</span> Undo match</button>
    {followUp&&<BatchDialog key={JSON.stringify([asset,version,followUp.seed.key,followUp.name,followUp.rows.map(r=>[r.key,r.at,r.row.box??r.row.located?.box,r.shot?.a,r.scene?.start])])}
      {...followUp} manual tc={tc} busy={busy||writing||restoring} confirm={(rows,name)=>confirmFaces(rows,name,true)}/>}
    <span role="status" className="min-w-0 flex-1 truncate pr-20" title={lastMatch.description}>{lastMatch.description}</span>
  </div>}</>
  const recognition=user&&mode==='Characters'&&<>
    {(lookError||priorLookError)&&<p role="alert">Some wardrobe samples could not be opened. Your saved analysis is unchanged.</p>}
    {positionError&&<p role="alert">Could not open added face positions. Your original analysis is intact.</p>}
    <CharacterPasses key={archiveId} actions={archive&&<button title={improving?'Return to the cast':'Review saved face and voice suggestions one at a time. No new scan.'} className={control+' self-start bg-accent-muted text-text-primary'} disabled={busy||writing||!history||!links}
      onClick={()=>{setMessage('');improve(!improving)}}>{improving?'← Back to cast':'Improve recognition'}</button>}
      wardrobe={archive&&sourceReport&&wardrobeEnabled&&lab&&looks!==undefined&&!lookError&&faces?{
        id:archiveId,archive,report:sourceReport,rows:lab.index.appearances,positions:positions?.patch,
        connection:paired,refresh:()=>reloadLooks(),state:looks,faces,wardrobe,tc,names:choices,undoBar,
        locked:busy||writing||restoring,
        assign:async(entry,name)=>{
          if(!saved?.report||busy||writing||restoring||faces.get(entry.key)!==entry||
            (name?!choices.includes(name):!entry.anchor))return false
          const id=appearanceKey(saved.report,entry.row.id,entry.row.start)
          if(!id)return false
          return changeMatch('Appearance '+tc(entry.at)+(name?' assigned to '+name:' unlinked'),{[id]:name},[])
        }
      }:undefined}
      positions={archive&&sourceReport&&positions!==undefined&&!positionError?{
        id:archiveId,archive,report:sourceReport,rows:lab?.index.appearances,
        state:positions,connection:paired,refresh:()=>reloadPositions(),...counts
      }:undefined}>
    {archive&&<p>Analysis saved on this device · {new Date(archive.savedAt).toLocaleString()}</p>}
    {saved&&lab&&saved.index.lines!==lab.index.lines&&<p>Matched saved analysis to the current transcript.</p>}
    <div className="flex flex-wrap items-start gap-1">
    {archive&&history&&typeof indexedDB!=='undefined'&&workspaceEnabled()&&
      <CastCarry key={archiveId+archive.savedAt} owner={user} project={project} destination={archiveId} stamp={archive.savedAt}
        labels={saved!.labels} history={history} excluded={excluded} connection={paired} busy={busy||writing||restoring}
        tc={tc} preview={r=>r.id.startsWith('V')?audition(r.start,r.end):seek(r.start,true)}
        apply={rows=>{
          const time=Date.now()
          const omissions=rows.flatMap((r,i):Decision[]=>r.name===null?
            [{action:'omit',id:r.id,sample:[r.start,r.end],name:'',at:time+i}]:[])
          const changes=Object.fromEntries(rows.flatMap(r=>r.name===null?[]:[[r.key,r.name]]))
          return changeMatch('Copied '+rows.length+' decisions from another cut',changes,[],undefined,undefined,omissions)
        }}/>}
    {links&&<details className="min-w-0 max-h-64 flex-1 overflow-y-auto rounded border border-border p-1.5">
      <summary className="cursor-pointer text-text-primary">Project character library ({people.length})</summary>
      <p className="py-2">Project editors share names and decisions. Linked samples sync automatically from a paired device. Cut-only labels stay with their analysis.</p>
      {!people.length&&<p>No reusable matches saved yet.</p>}
      {people.map(p=><div key={p.name} className="flex items-center justify-between gap-1 py-1">
        <div className="break-words"><strong>{p.name}</strong><div>Faces {p.face} · Voices {p.voice}</div></div>
        <button className={control} disabled={busy} aria-label={'Forget project references for '+p.name} onClick={()=>void forgetPerson(p.name)}>Forget</button>
      </div>)}
      <details>
      <summary className="cursor-pointer py-2">Advanced · Mac Studio and backup</summary>
      {paired&&stored?<StudioLibrary key={paired.channel+project} project={project} connection={paired} records={stored}
        busy={busy||writing} setBusy={setBusy} report={applyStatus}/>:workspaceEnabled()&&saved&&studio?.user===user&&<div className="space-y-2">
          <input ref={libraryCode} type="password" autoComplete="off" placeholder="Pairing code" aria-label="Library pairing code" className={field+' w-full'}/>
          <label className="block"><input type="checkbox" checked={remember} onChange={e=>setRemember(e.target.checked)}/> Remember on this device</label>
          <button className={control} disabled={busy} onClick={()=>void pairLibrary()}>Pair Mac Studio</button>
        </div>}
      <CastBackup owner={user} project={project} links={allLinks??[]} disabled={busy} restore={restoreLinks}/>
      </details>
    </details>}
    </div>
    {learning&&<div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
      <span role="status">{learning.note}</span>
      {paired&&<button className={control} title="Check saved samples again without analyzing media" disabled={busy||writing} onClick={refreshLearning}>
        {learning.failed?'Retry matches':'Refresh matches'}
      </button>}
    </div>}
    {!!inherited.length&&<p className="text-xs text-text-secondary">From project matches · {inherited.filter(c=>!c.voice).length} face groups · {inherited.filter(c=>c.voice).length} voices. Check in All faces or All voices.</p>}
    </CharacterPasses>
    {historyError&&<p role="alert">Could not open saved recognition decisions.</p>}
    {inGuide&&history&&<SampleTranscript.Provider value={segments}><ImproveRecognition initial={typeof improving==="object"?improving:undefined} inspect={inspectDecision} correct={correctDecision} items={candidates} history={history}
      names={choices}
      audition={audition} tc={tc} link={link} busy={busy||writing} change={decide}/></SampleTranscript.Provider>}
  </>
  const editSample=saved?.report?selectSample:null
  if(archiveOnly)return <SampleTools.Provider value={sampleTools}><EditSample.Provider value={editSample}>{picker}<div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden p-2 text-xs text-text-secondary">
    <button className={control+' self-start'} onClick={close}>← Transcript</button>
    {error&&<p role="alert" className="text-red-400">{error}</p>}
    {message&&<p role="status">{message}</p>}
    {sync}
    {restoring?<p>Checking for saved analysis…</p>:lab?<>
      <p>Saved faces and voices · Dialogue matches will return when transcription finishes.</p>
      {recognition}
      {!inGuide&&<CharacterDirectory musicReview={musicReview} key={reviewKey} reviewKey={reviewKey} excludedCount={excludedCount} excluded={excluded} photos={photos} choosePhoto={choosePhoto} reviewDecision={improve} choices={choices} dismiss={dismiss} ignored={ignored} restore={restore} tc={tc} segments={segments} scenes={[]} lab={lab} active={-1} busy={busy}
        startFaces correct={()=>{}} save={save} canSave={false} audition={audition}
        candidates={candidates} projectNames={projectNames} references={activeLinks} scriptNames={scriptNames} link={link}/>}
      {undoBar}
    </>:!error&&<p>No local scan for this version. Shared samples appear under Saved identifications when available. To edit the original scan, open it on the device where you ran it.</p>}
  </div></EditSample.Provider></SampleTools.Provider>
  const count=mode==='Dialogue'||reviewing?results.length:group?turns.length:matches.length
  return <SampleTools.Provider value={sampleTools}><EditSample.Provider value={editSample}>{picker}<div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden p-2 text-xs text-text-secondary">
    {!inline&&<div className="flex flex-wrap items-center gap-1">
      <button className={control} onClick={close}>← Transcript</button>
      {speakerTools}
      {(['Characters','Review','Dialogue','Screenplay'] as const).map(m=><button key={m} aria-pressed={!advanced&&mode===m}
        className={control+' aria-pressed:bg-accent-muted aria-pressed:text-text-primary'}
        onClick={()=>{if(m==='Screenplay'&&onRead){onRead();return}manual.current=0;improve(false);setAdvanced(null);setMode(m);setGroup('');setOffset(0);setFilter('')}}>{m}</button>)}
      <Menu.Root>
        <Menu.Trigger className={control+' ml-auto gap-1 data-[state=open]:bg-bg-hover'} disabled={busy}>
          Advanced <ChevronDown size={13} aria-hidden />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Content align="end" sideOffset={6} collisionPadding={8} className={menuContentClass}>
            {user&&workspaceEnabled()&&<Menu.Item className={menuItemClass} onSelect={()=>{setError('');setAdvanced('check')}}>Check saved work</Menu.Item>}
            {lab&&<Menu.Item className={menuItemClass} onSelect={()=>{setAdvanced(null);setMode('Groups');setGroup('');setOffset(0);setFilter('')}}>Detection groups</Menu.Item>}
            {!!links?.length&&user&&<Menu.Item className={menuItemClass} onSelect={()=>{
              if(window.confirm('Unlink all project matches across devices? Existing cut labels will remain.'))
                void updateCast(projectCast(user,project,(stored??[]).map(l=>({...l,name:''}))),{revalidate:false}).catch(()=>setError('Could not remove project matches.'))
            }}>Forget project matches</Menu.Item>}
            <Menu.Item className={menuItemClass} onSelect={()=>{setError('');setAdvanced('references')}}>Match saved references</Menu.Item>
            {!saved && !ticket && !restoring && <Menu.Item className={menuItemClass} onSelect={()=>{setError('');setAdvanced('manual')}}>Manual scan and import</Menu.Item>}
            {lab && <Menu.Item className={menuItemClass} onSelect={()=>{
              if(lab.script)setLabScript(saved?.index??lab.index)
              else dialogueFile.current?.click()
            }}>{lab.script?'Forget local script':'Import dialogue JSON'}</Menu.Item>}
            {saved && <>
              <Menu.Separator className="my-1 border-t border-border"/>
              {paired && <Menu.Item className={menuItemClass} onSelect={()=>void disconnect()}>Disconnect Mac Studio</Menu.Item>}
              <Menu.Item className={menuItemClass} disabled={writing||!!positions&&(!positions.patch||!!positions.recovery)} onSelect={()=>void removeReport()}>Delete saved analysis</Menu.Item>
            </>}
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
      <input hidden ref={dialogueFile} type="file" accept=".json" aria-label="Local dialogue JSON"
        onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void readScript(f)}}/>
    </div>}
    {!inline&&sync}
    {advanced&&<button className={control+' self-start'} onClick={()=>{setAdvanced(null);setError('')}}>← Back to {mode}</button>}
    {useMap && scenes.length > 0 && <p>Scene headings from Script Map · AI estimates. Create a Continuity sheet to move headings.</p>}
    {error&&<p role="alert" className="text-red-400">{error}</p>}
    {message&&<p role="status">{message}</p>}
    {!inline&&castError&&<p>Project matches unavailable on this device.</p>}
    {saved?.archive&&lab&&mode!=='Screenplay'&&(mode!=='Characters'||writing)&&<p className="text-text-tertiary">{writing?'Saving names…':'Local scan · '+new Date(saved.archive.savedAt).toLocaleString()}</p>}
    {workspaceEnabled() && !inline && !saved && !advanced && (mode==='Characters'||progress||ticket) &&
      <div className="flex flex-wrap items-center gap-2 rounded border border-border p-2">
        {studio?.user!==user||restoring?<span role="status">Checking saved analysis…</span>:progress?<><ScanProgress progress={progress}/>
          {ticket&&<button className={control} onClick={()=>void cancel()}>Cancel</button>}
          {ticket&&<span className="w-full">Runs in the background. Return to this cut to see results.</span>}</>:<>
          <p className="w-full">{ticket?'Reconnect to the Mac running this analysis.':'Mac Studio runs in the background. Results are saved for this cut on this device.'}</p>
          {studio?.temporary && <p role="status">This pairing lasts only while Character Lab is open.</p>}
          {!paired&&!studio?.temporary&&<label className="flex items-center gap-2"><input type="checkbox" checked={remember}
            onChange={e=>setRemember(e.target.checked)}/>Remember Mac Studio on this device</label>}
          {!paired&&<input className={field+' flex-1'} type="password" autoComplete="off" ref={connectionCode}
            aria-label="Mac Studio connection code" placeholder="Paste code from Mac Studio helper"/>}
          <button className={control+' bg-accent-muted text-text-primary'} disabled={busy||!revision||!user}
            onClick={()=>void start(ticket)}>{ticket?'Resume analysis':'Analyze this cut'}</button>
          {ticket&&<button className={control} disabled={busy} onClick={()=>void cancel()}>Cancel</button>}
          {paired&&<button className={control} disabled={busy} onClick={()=>void disconnect()}>Disconnect</button>}
        </>}
      </div>}
      {correction && <ScreenplayEdit names={choices} target={correction} asset={asset} version={version} segments={segments} tc={tc}
        close={notice=>{setCorrection(null);if(notice)setMessage(notice)}} />}
    {advanced==='check'&&user?<SavedCutCheck key={archiveId} owner={user} project={project} asset={asset} version={version}/>
    :advanced==='references'?<StudioReview key={user} project={project} asset={asset} version={version} revision={revision}
      segments={segments} tc={tc} audition={audition} canSave={canSave} approve={approve} scenes={context} loadingSheet={loadingSheet} />
    :advanced==='manual'?<div className="mx-auto flex w-full max-w-md flex-col gap-4 overflow-y-auto px-4 py-6">
      <strong className="text-sm text-text-primary">Manual scan and import</strong>
      <p>Download the instructions for this cut. Run scan.sh on your Mac with job.json and a matching copy of the video.</p>
      <button className={control} onClick={()=>exportJob(job)}>Download scan instructions</button>
      <p>Open the .ffcast report from your Mac and enter its unlock code.</p>
      <input ref={file} type="file" accept=".ffcast" aria-label="Encrypted character report" />
      <input className={field} ref={password} type="password" autoComplete="off" aria-label="Report unlock code" placeholder="Report key" />
      <button className={control} disabled={busy} onClick={()=>void open()}>Open report</button>
      <p>The report and group names are saved on this device for this cut. Only speakers you explicitly save change the project.</p>
    </div>:mode==='Characters'?<>{recognition}{!inGuide&&<CharacterDirectory musicReview={musicReview} key={reviewKey} reviewKey={reviewKey} excludedCount={excludedCount} excluded={excluded} photos={photos} choosePhoto={choosePhoto} reviewDecision={improve} choices={choices} dismiss={dismiss} ignored={ignored} restore={restore} tc={tc} segments={segments} scenes={scenes} lab={lab} active={active}
      busy={busy} correct={editLine} save={save} canSave={canSave} audition={audition}
      candidates={candidates} projectNames={projectNames} references={activeLinks} scriptNames={scriptNames} link={link} />}{undoBar}</>:mode==='Screenplay'?<>
      <div className="flex flex-wrap items-center gap-3">
        <label><input type="checkbox" checked={actions} onChange={e=>setActions(e.target.checked)}/> Script action</label>
        {hasSheet&&!!reader.data?.scenes?.length&&<select aria-label="Scene placement" className="rounded border border-border bg-bg-primary p-1 text-xs"
          value={sheetBreaks?'sheet':'script'} onChange={e=>setSheetBreaks(e.target.value==='sheet')}>
          <option value="script">Follow script</option>
          <option value="sheet">Continuity breaks</option>
        </select>}
        {scriptActions.arrange}
        {scriptActions.status&&<span role="status" className="text-xs text-text-secondary">{scriptActions.status}</span>}
        <label title="Word positions are estimated from each line’s start and end times."><input type="checkbox" checked={words} onChange={e=>setWords(e.target.checked)}/> Words (estimated)</label>
        <label><input type="checkbox" checked={times} onChange={e=>setTimes(e.target.checked)}/> Times</label>
        <label><input type="checkbox" checked={paper} onChange={e=>setPaper(e.target.checked)}/> Paper</label>
        {!scenes.length&&<span>Dialogue only · no matching scene sheet loaded</span>}
      </div>
      {scenes.length>0&&<div className="flex items-center gap-2">
        {!!byCharacter.size&&<select className={field+' max-w-[34%]'} aria-label="Scenes by character"
          value={route?story:''} onChange={e=>setStory(e.target.value)}>
          <option value="">All scenes</option>
          {[...byCharacter].sort((a,b)=>b[1].size-a[1].size).map(([name,ids])=>
            <option key={name} value={name}>{name} · {ids.size}</option>)}
        </select>}
        <select className={field+' min-w-0 flex-1'} aria-label="Jump to scene"
          value={currentScene&&(!route||route.has(currentScene.id))?currentScene.id:''}
          onChange={e=>{const scene=scenes.find(s=>s.id===e.target.value);if(scene)seek(scene.start,true)}}>
          <option disabled value="">Jump to scene</option>
          {stops.map(s=><option key={s.id} value={s.id} label={[tc(s.start),s.number,s.location].filter(Boolean).join(' · ')}>{tc(s.start)}</option>)}
        </select>
        <button type="button" className={control} disabled={!currentScene||currentScene.end<=currentScene.start||!!route&&!route.has(currentScene.id)}
          onClick={()=>audition(currentScene.start,currentScene.end)}>Play scene</button>
      </div>}
      <details className="max-h-40 overflow-auto" onToggle={e=>setCompareScript(e.currentTarget.open)}>
        <summary className="cursor-pointer">Script Map · partial, missing or uncertain scenes</summary>
        {compareScript&&(!map?<p>Checking saved map…</p>:map.status!=='ready'?<p>No complete map for this cut.</p>:
          !map.scenes.some(s=>s.status!=='in_cut')?<p>All mapped scenes are in this cut.</p>:
          map.scenes.filter(s=>s.status!=='in_cut').map(s=><button type="button" className="block py-1 text-left enabled:hover:underline" key={s.id}
            disabled={s.start==null} onClick={()=>s.start!=null&&seek(s.start,true)}>
            {s.status==='not_in_cut'?'Not in cut':s.status==='partial'?'Partial':'Unsure'} · {s.script} · {s.heading}
          </button>))}
      </details>
      <ReadingTimer line={segments[active]} scene={currentScene} />
      <div ref={script} data-reading-scroll="" onWheel={()=>{manual.current=Date.now()+5000}} onTouchStart={()=>{manual.current=Date.now()+5000}}
        className={'relative min-h-0 flex-1 overflow-y-auto rounded-md font-mono text-sm leading-relaxed '+(paper?'bg-[#f6f2eb] text-[#242321]':'bg-bg-secondary text-text-primary')}>
        <article className="mx-auto max-w-[72ch] px-[6%] py-8">
          {inline?.visible?.size===0&&<p className="text-center">Nothing matches.</p>}
          <TranscriptRows rows={readingRows} hasSpeakers
            pinned={[moving ? -1-scenes.findIndex(r=>r.id===moving.row.id) : null, reading >= 0 ? reading : null, sceneIndex >= 0 ? -1 - sceneIndex : null]}>
          {({scene:r,i,start})=>r?<section key={'scene-'+r.id} data-active-scene={r===currentScene || undefined}
            className={'mb-4 mt-7 rounded border-l-[3px] px-3 py-2 '+(r===currentScene
              ? paper?'border-teal-700 bg-teal-100/80':'border-teal-400 bg-teal-400/10'
              :'border-transparent')}>
            {hasSheet && <button type="button" aria-label={'Edit scene at '+tc(start)} title="Edit scene"
              className="float-right rounded p-1 opacity-60 hover:bg-accent/10 hover:opacity-100"
              onClick={()=>setCorrection({kind:'scene',sheet,row:sheet.rows.find(row=>row.id===r.id)!,revision})}><Pencil size={14}/></button>}
            <button draggable={!!hasSheet} title={hasSheet?'Drag before or after a line to move this scene':undefined}
              onDragStart={e=>{
                const row=hasSheet&&sheet.rows.find(row=>row.id===r.id)
                if(!row)return e.preventDefault()
                e.dataTransfer.setData('application/x-freeframe-scene',row.id)
                e.dataTransfer.effectAllowed='move'
                setMoving({kind:'scene',row,sheet,revision})
              }} onDragEnd={endMove}
              onClick={()=>seek(start,true)} className={'text-left font-bold uppercase hover:underline '+(hasSheet?'cursor-grab active:cursor-grabbing':'')}>
              {hasSheet&&<GripVertical aria-hidden className="mr-1 inline opacity-60" size={15}/>}
              {[r.number,r.int_ext,r.location,r.dn].filter(Boolean).join('  ')||'Scene'}</button>
            {!r.script_key&&<SceneEvidence match={evidenceByScene.get(r.id)} />}
            {scriptActions.render('scene-'+r.id,r===currentScene)}
          </section>:<React.Fragment key={i}>
            {scriptActions.render('before-'+i)}
            <div className="relative"
            onDragOver={e=>placeHeading(e,i)} onDrop={e=>placeHeading(e,i,true)}>
            {(moving||scriptActions.drag)&&dropLine?.i===i&&
              <div aria-hidden className={'pointer-events-none absolute inset-x-0 z-10 h-0.5 bg-teal-400 '+(dropLine.after?'bottom-0':'top-0')}/>}
            <button type="button" aria-label={'Edit line '+(i+1)} title="Edit speaker and dialogue"
              className="absolute right-1 top-1 rounded p-1 opacity-60 hover:bg-accent/10 hover:opacity-100"
              onClick={()=>editLine(i)}><Pencil size={14}/></button>
            {inline&&<LineSpeaker paper={paper} confidence={segments[i].speaker_confidence} index={i} name={segments[i].speaker||''} names={choices} change={inline.change}/>}
            <button data-reading={i} aria-current={active===i?'time':undefined} onClick={()=>seek(start,true)} onDoubleClick={()=>seek(start,false,true)}
            className={'mb-2 block w-full rounded border-l-[3px] px-[12%] py-1 text-left '+(active===i
              ? paper?'border-amber-600 bg-amber-100':'border-amber-300 bg-amber-300/10'
              :'border-transparent hover:bg-accent/10')}>
            {times&&<span className="block text-[11px] opacity-60">{tc(start)}</span>}
            {!inline&&<span style={speakerStyle(segments[i].speaker,paper,segments[i].speaker_confidence)} className={'block text-center uppercase '+(active===i?'font-bold':'')}>{segments[i].speaker||'Unknown'}</span>}
            {inline?.visible?inline.highlight(segments[i].text):active===i&&words?<LiveWords line={segments[i]} />:segments[i].text}
          </button></div>
          {scriptActions.render('after-'+i)}</React.Fragment>}
          </TranscriptRows>
        </article>
      </div>
    </>:mode==='Groups'&&!lab?<div className="mx-auto flex max-w-sm flex-col items-center gap-3 p-6 text-center">
      <strong className="text-sm text-text-primary">Face and voice groups</strong>
      <p>{progress?'Your groups will appear here when analysis finishes.':'Analyze the cut in Characters to review and name matching faces and voices here.'}</p>
      {!progress&&<button className={control} onClick={()=>setMode('Characters')}>Go to Characters</button>}
    </div>:<>
      <div className="flex flex-wrap items-center gap-2">
        {group?<button className={control} onClick={()=>{setGroup('');setOffset(0)}}>← All groups</button>:
          <input type="search" aria-label="Search characters" className={field+' flex-1'} value={filter} placeholder={mode==='Dialogue'||reviewing?'Search words, character or evidence':'Find a face, voice or character'} onChange={e=>{setFilter(e.target.value);setOffset(0)}}/>}
        <span>{count?pageStart+1:0}–{Math.min(count,pageStart+40)} of {count}</span>
        <button className={control} disabled={!pageStart} onClick={()=>setOffset(Math.max(0,pageStart-40))}>Previous</button>
        <button className={control} disabled={pageStart+40>=count} onClick={()=>setOffset(pageStart+40)}>Next</button>
      </div>
      {mode==='Groups'&&lab&&!group&&<p>{lab.audio?'Voice and picture':'Picture only'} · Names here apply only to this cut. Change project links in Characters.</p>}
      {reviewing&&<div className="flex flex-wrap items-center gap-2">
        <p>{!lab?'Analyze this cut in Characters to check speaker suggestions.':'Check uncertain lines individually with Edit. Only strong matches on unassigned lines qualify.'}</p>
        {approveBatch&&!!eligible.length?<><button className={control+' bg-accent-muted'} disabled={busy||!revision||!strong.length} onClick={()=>void savePage()}>Approve {strong.length} strong matches</button>
          <span>Across all matching pages</span>
          <button className={control} disabled={busy} onClick={()=>setOmit({revision,keys:new Set()})}>All</button>
          <button className={control} disabled={busy} onClick={()=>setOmit({revision,keys:new Set(eligible.map(p=>p.i+':'+p.name))})}>None</button></>:
        !!strong.length&&(canSave?<button className={control} disabled={busy||!revision} onClick={()=>void savePage()}>Approve {strong.length} strong matches on this page</button>:<p>Bulk approval requires an updated server. Use Edit for individual lines.</p>)}
      </div>}
      {mode==='Dialogue'&&lab&&<p>Speaker suggestions use linked faces, linked voices and automatic voice matches{lab.script?' and your imported script':''}. Review each line before saving.</p>}
      <datalist id={inputId}>{[...new Set([...segments.map(s=>s.speaker),...Object.values(lab?.labels??{})])].filter(Boolean).map(n=><option key={n??''} value={n??''}/>)}</datalist>
      <div key={mode+group+offset} className="min-h-0 flex-1 overflow-y-auto">
        {mode==='Groups'&&lab&&!group&&matches.slice(offset,offset+40).map(([id,samples])=>
          <div key={id} className="flex flex-wrap items-center gap-2 border-b border-border py-2">
            <button className={control} onClick={()=>{setGroup(id);setOffset(0);seek(samples[0].start,true)}}>{groupTitle(id)} · {samples.length} ↗</button>
            <input disabled={protectedGroups.has(id)} title="Change project links in Characters" className={field+' flex-1'} list={inputId} maxLength={80} aria-label={'Name '+groupTitle(id)} placeholder={guesses[id]?'Suggested · '+guesses[id]:'Character name'}
              value={lab.labels[id]??''} onChange={e=>nameGroup(id,e.target.value)} />
            {guesses[id]&&!lab.labels[id]&&<button className={control} onClick={()=>nameGroup(id,guesses[id])}>Use {guesses[id]}</button>}
          </div>)}
        {group&&turns.slice(offset,offset+40).map((a,i)=><button key={i} className="block w-full rounded p-2 text-left hover:bg-bg-hover"
          onClick={()=>seek(a.start,true)} onDoubleClick={()=>seek(a.start,false,true)}>{groupTitle(a.id)} · {tc(a.start)} – {tc(a.end)}</button>)}
        {(mode==='Dialogue'||reviewing)&&page.map(({i,s,name,why,confidence,review,evidence})=>
          <div key={i} className={'flex items-center gap-2 rounded p-2 '+(active===i?'bg-accent-muted':'')}>
            {reviewing&&approveBatch&&eligibleIds.has(i)&&<input type="checkbox" disabled={busy} aria-label={'Assign '+name+' to line '+(i+1)} checked={!skipped.has(i+':'+name)} onChange={e=>{
              const keys=new Set(skipped)
              if(e.target.checked)keys.delete(i+':'+name)
              else keys.add(i+':'+name)
              setOmit({revision,keys})
            }}/>}
            <button className="flex-1 text-left" onClick={()=>seek(s.start,true)} onDoubleClick={()=>seek(s.start,false,true)}>
              <span className="text-text-tertiary">{tc(s.start)} · {s.speaker||'Unknown'}{name&&name!==s.speaker&&' → '+name}{lab && ' · '+confidence+' · '+why}</span>
              {review&&confidence!=='review'&&<span className="ml-1 font-medium">Review</span>}
              {evidence.length>0&&<span className="block">{evidence.join(' · ')}</span>}
              <span className="block text-sm text-text-primary">{s.text}</span>
            </button>
            <button className={control} aria-label={'Edit line '+(i+1)} disabled={busy} onClick={()=>editLine(i)}><Pencil size={14}/></button>
            {canSave&&name&&name!==s.speaker&&<button disabled={busy} className={control} onClick={()=>void save(i,name)}>Save {name}</button>}
          </div>)}
        {!count&&<p className="p-3">No matching entries.</p>}
      </div>
    </>}
  </div></EditSample.Provider></SampleTools.Provider>
}


// Keep just one option per idle line, even for a feature with thousands of lines.
// Populate the native picker before WebKit handles the pointer's default action.
function speakerStyle(name:string|null|undefined,paper:boolean,confidence?:number|null){
  if(!name)return
  const color=speakerColor(name)
  // Transcript's palette is designed for a dark background.
  return {color:paper?'color-mix(in srgb, '+color+' 48%, black)':color,opacity:(confidence??1)<.75?.7:1}
}

function LineSpeaker({index,name,names,change,paper,confidence}:{paper:boolean;confidence?:number|null;index:number;name:string;names:string[];change:(i:number,n:string)=>void}){
  const [ready,prepare]=React.useState(false)
  const value=name&&names.includes(name)?name:'__none'
  return <div className="text-center">
    <span style={speakerStyle(value==='__none'?null:name,paper,confidence)} className="relative inline-flex items-center gap-1 font-semibold uppercase">
      {value==='__none'?'Unknown':name}<ChevronDown size={13}/>
      <select className="absolute inset-0 w-full cursor-pointer opacity-0" aria-label={'Speaker of line '+(index+1)}
        value={value} onPointerDown={()=>{if(!ready)flushSync(()=>prepare(true))}}
        onFocus={()=>prepare(true)} onBlur={()=>prepare(false)} onChange={e=>change(index,e.target.value)}>
        {ready?<><option value="__none">Unknown</option>
          {names.map(n=><option key={n} value={n}>{n}</option>)}<option value="__other">Other…</option>
        </>:<option value={value}>{name||'Unknown'}</option>}
      </select>
    </span>
  </div>
}
