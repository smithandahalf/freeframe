import type { CutChanges } from './edit-history'

export function commands(project: string, path: string, query: string) {
  const root = '/projects/' + project
  const asset = path.split(root + '/assets/')[1]?.split('/')[0]
  const tools = [
    ['Project files',root], ['Title designer and credits',root+'/titles'],
    ['Screenplay writer',root+'/scripts'], ['Sound effects library','/sfx'],
    ['Running times',root+'/running-times'], ['Tracker links and change history',root+'/tracker-links'],
  ]
  if (asset && /^[\w-]+$/.test(asset)) {
    for (const [segment,title] of Object.entries({
      '':'Review cut', transcript:'Transcript', 'transcript?view=characters':'Character Lab',
      'transcript?view=screenplay':'Screenplay in transcript', 'transcript?view=map':'Script map', sync:'Cut list',
      vfx:'VFX tracker', 'sync?view=opticals':'Opticals', 'cue-sheet':'Music cue sheet',
      adr:'ADR', continuity:'Continuity', changes:'Picture changes', conform:'Conform',
    })) tools.push([title,root+'/assets/'+asset+(segment?'/'+segment:'')])
  }
  const words = query.replace(/^>/,'').trim().toLowerCase().split(/\s+/)
  const aliases: Record<string,string> = {
    'Character Lab':'cast faces voices wardrobe speakers characters',
    'Music cue sheet':'score temp master songs soundtrack',
    'Sound effects library':'sfx audio', 'Title designer and credits':'crawl cards',
    'Picture changes':'compare gang diff', 'ADR':'dialogue recording',
    'Cut list':'shots sync', 'VFX tracker':'visual effects', 'Continuity':'scenes',
  }
  return tools.filter(([title])=>words.every(w=>(title+' '+(aliases[title]??'')).toLowerCase().includes(w)))
}

export function toolDestination(path: string, version: string | null) {
  if (!version || !/\/assets\/[^/?]+(?:\/transcript)?$/.test(path.split('?')[0])) return path
  return path + (path.includes('?') ? '&' : '?') + 'version=' + encodeURIComponent(version)
}

export function changesForReview(c: CutChanges) {
  const manual = new Set(c.hand)
  const rows = Object.entries(c.items).map(([key,item])=>{
    const parts = c.per_use && /^(.*)@(-?\d+)$/.exec(key)
    return {
      name: parts ? parts[1] : key, at: parts ? Number(parts[2]) : null,
      previous:item.from ?? null, cue:item.from_cue ?? '', delta:item.delta,
      status:String(item.kind), pairing:item.unsure?'Check':manual.has(key)?'Manual':item.kind==='new'?'New':'Matched'
    }
  })
  for (const r of c.removed) rows.push({name:r.name,at:null,previous:r.record_in??null,cue:r.cue??'',delta:-r.frames,status:'removed',pairing:'Removed'})
  return rows.sort((a,b)=>Number(b.pairing==='Check')-Number(a.pairing==='Check') ||
    (a.at??Infinity)-(b.at??Infinity))
}

export function sheet(rows: (string|number|null)[][]) {
  return rows.map(row=>row.map(cell=>{
    if (typeof cell==='number') return String(cell)
    const value = (cell??'').replace(/[\t\r\n]+/g,' ')
    return /^\s*[=+@-]/.test(value) ? "'"+value : value
  }).join('\t')).join('\r\n')
}

export function downloadSheet(name:string, rows:Parameters<typeof sheet>[0]) {
  const url = URL.createObjectURL(new Blob([sheet(rows)],{type:'text/tab-separated-values;charset=utf-8'}))
  const link = document.createElement('a')
  link.href=url
  link.download=name+'.tsv'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(url),10000)
}

export type Task = { title:string; source:string; detail:string; done?:boolean }
export type History = {past:Task[][]; now:Task[]; future:Task[][]}
export const empty:History = {past:[],now:[],future:[]}
export function revise(s:History, action:Task[]|'undo'|'redo'):History {
  if (action==='undo') return s.past.length ?
    {past:s.past.slice(1),now:s.past[0],future:[s.now,...s.future]} : s
  if (action==='redo') return s.future.length ?
    {past:[s.now,...s.past],now:s.future[0],future:s.future.slice(1)} : s
  return {past:[s.now,...s.past.slice(0,49)],now:action,future:[]}
}

export function sceneStats(elements:{type:string; synopsis?:string|null}[], pages:number[]) {
  const map = new Map<number,{end:number;lines:number;action:number}>()
  let current
  for (const [index,e] of elements.entries()) {
    if (e.type==='scene') {
      current={end:pages[index],lines:0,action:0}
      map.set(index,current)
    } else if (current) {
      current.end=pages[index]
      if (e.type==='dialogue') current.lines++
      if (e.type==='action') current.action++
    }
  }
  return map
}

export function snapPercent(value:number, pixels:number, free:boolean) {
  if (!free && pixels>0 && Math.abs(value-50)*pixels/100<=5) return 50
  return Math.round(value*10)/10
}
