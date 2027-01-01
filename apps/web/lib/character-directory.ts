import type { TranscriptSegment } from './transcripts'
import type { Appearance, Labels } from './character-lab'

type Scene = { id:string; start:number; end:number; characters:string[]; number:string; location:string; description:string }
type Entry = { groupId?:string; located?:Appearance["located"]; box?:Appearance["box"]; start:number; end:number; text:string; line?:number; evidence:string }
export type Profile = { name:string; dialogue:Entry[]; picture:Entry[]; scenes:Entry[] }

export function auditionRange(start:number, end:number, fps:number) {
  const rate = Number.isFinite(fps) && fps > 0 ? fps : 24
  const first = Math.max(0, Math.floor(start * rate + 1e-6))
  return [first / rate, Math.max(first + 1, Math.ceil(end * rate - 1e-6)) / rate] as const
}

// Exact names only. Never merge two cast members by approximate spelling.
// Empty name is the unassigned dialogue bucket, not a character.
export function directory(lines:TranscriptSegment[], scenes:Scene[], appearances:Appearance[], labels:Labels, names:string[] = []) {
  const all = new Map<string,Profile>()
  function person(raw:string) {
    const name = raw.trim()
    let p = all.get(name)
    if (!p) {
      p = {name, dialogue:[], picture:[], scenes:[]}
      all.set(name,p)
    }
    return p
  }
  for(const n of names)if(n.trim())person(n)
  lines.forEach((s,line) => {
    person(s.speaker || '').dialogue.push({
      start:s.start, end:s.end, text:s.text, line,
      evidence: s.speaker_manual ? (s.speaker?'Confirmed':'Cleared by editor') : !s.speaker ? 'Unassigned' : s.speaker_confidence === 1 ? 'Confirmed' : 'Transcript',
    })
  })
  for (const a of appearances) {
    const name = labels[a.id]?.trim()
    if (a.speaking || !name) continue
    const shots = person(name).picture
    const last = shots[shots.length-1]
    // The report is sorted by start. Overlapping labelled groups count once.
    if (last && a.start <= last.end) last.end = Math.max(last.end,a.end)
    else shots.push({groupId:a.id,...(a.box?{box:a.box}:a.located?{located:a.located}:{}),start:a.start,end:a.end,text:'On screen',evidence:'Face group'})
  }
  const ends = new Map<Profile, number[]>()
  for (const p of all.values()) {
    let last = -1
    ends.set(p, p.dialogue.map(s => (last = Math.max(last, s.end))))
  }
  for (const scene of scenes) {
    const present = new Map<string,Set<string>>()
    function add(raw:string, source:string) {
      const name = raw.trim()
      if (!name) return
      const evidence = present.get(name) ?? new Set<string>()
      evidence.add(source)
      present.set(name,evidence)
    }
    for (const name of scene.characters) add(name,'Continuity')
    for (const p of all.values()) {
      if (!p.name) continue
      for (const kind of ['dialogue','picture'] as const) {
        const rows = p[kind]
        let lo=0, hi=rows.length
        while (lo<hi) {
          const mid=(lo+hi)>>>1
          if (rows[mid].start < scene.start) lo=mid+1
          else hi=mid
        }
        // A line can overlap an edit, including under another line.
        const inside = lo<rows.length && rows[lo].start<scene.end
        const previousEnd = kind === 'picture' ? rows[lo-1]?.end : ends.get(p)?.[lo-1]
        if (inside || (previousEnd ?? -1) > scene.start) add(p.name,kind==='picture'?'On screen':'Dialogue')
      }
    }
    for(const [name, sources] of present) {
      person(name).scenes.push({
        start:scene.start, end:scene.end,
        text:[scene.number,scene.location].filter(Boolean).join(' · ') || scene.description || 'Scene',
        evidence:[...sources].join(' + '),
      })
    }
  }
  return [...all.values()].sort((a,b)=>Number(!a.name)-Number(!b.name) ||
    b.dialogue.length-a.dialogue.length || a.name.localeCompare(b.name))
}
