// Portable suggestion report. Only the Mac CLI can read the enrollment vault.
// Supply a curated projection instead of serializing model internals.
import {randomBytes, webcrypto} from 'node:crypto'
import {writeFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'

export async function seal(input) {
  const {project,asset,version,origin,revision,segments,results} = input
  if (![project,asset,version,origin,revision].every(x=>typeof x==='string' && x) ||
      !segments.length || segments.length>50000 || segments.length!==results.length)
    throw Error('Invalid scope or line count')
  const rows=results.map((r,i)=>{
    const s=segments[i]
    const base={i,start:s.start,end:s.end,text:s.text, speaker:s.speaker||'',
      locked:s.speaker_manual===true||s.speaker_confidence===1}
    if (base.locked!==!!r.locked) throw Error('Lock mismatch')
    if (base.locked) return base
    return {...base,level:r.level,name:r.name??null,possible:r.possible??null,
      support:r.support,conflicts:r.conflicts,flags:r.flags,presence:r.presence,motion:r.motion,
      voice:r.voice?.name??null,script:r.script?.name??null,
      voiceMatch:r.voice?{score:r.voice.score,gap:r.voice.gap,references:r.voice.references}:null,
      scriptMatch:r.script?{similarity:r.script.similarity,scene:r.script.scene,neighbors:r.script.neighbors}:null,
      cleanSeconds:r.cleanSeconds,groups:r.groups}
  })
  const raw=randomBytes(32), iv=randomBytes(12)
  const key=await webcrypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt'])
  const plain=Buffer.from(JSON.stringify({schema:'studio-review-2',project,asset,version,origin,revision,rows}))
  if (plain.length>32*1024*1024-28) throw Error('Report too large')
  const bytes=await webcrypto.subtle.encrypt({name:'AES-GCM',iv},key,plain)
  plain.fill(0)
  return {bytes:Buffer.concat([iv,Buffer.from(bytes)]),code:raw.toString('base64')}
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const chunks=[]
  for await(const chunk of process.stdin) chunks.push(chunk)
  const {bytes,code}=await seal(JSON.parse(Buffer.concat(chunks).toString('utf8')))
  writeFileSync(process.argv[2],bytes,{flag:'wx',mode:0o600})
  console.error('Review report key (keep separate from the file)')
  console.error(code)
}
