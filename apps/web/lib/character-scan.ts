import { workspaceService } from '@/lib/workspace-mode'
import { api } from './api'
import { getAccessToken } from './auth'
import type { Ticket } from './character-archive'
import { unlock, type Report, type Job } from './character-lab'
import { transcriptKey, type Transcript } from './transcripts'

function hex(bytes: Uint8Array) {
  return Array.from(bytes, b => b.toString(16).padStart(2,'0')).join('')
}

export async function pair(code: string) {
  if (!crypto.subtle) throw Error('Open the workspace over HTTPS to connect.')
  if (!/^[A-Za-z0-9+/]{43}=$/.test(code)) throw Error('Paste the connection code shown on your Mac Studio.')
  const bytes = Uint8Array.from(atob(code), c => c.charCodeAt(0))
  const channel = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
  const key = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt','decrypt'])
  return {channel, key}
}

export type Progress = {message:string; percent?:number; started:number}
export function stageProgress(state:string,headers:Headers,started:number):Progress{
  const stage=headers.get('x-stage')
  const value=headers.get('x-percent')
  const percent=value!=null && /^(100|[1-9]?[0-9])$/.test(value)?Number(value):undefined
  const message=state==='waiting'?'Waiting for Mac Studio':state==='downloading'?'Downloading to Mac Studio':
    stage==='picture'?'Analyzing faces':stage==='voice'?'Analyzing voices':
    stage==='finishing'?'Preparing report':'Analyzing on Mac Studio'
  return {message,percent,started}
}
type Background = {
  forget?:{kind:'face'|'voice';id:string}[]
  confirmations?:{kind:'face'|'voice';id:string}[]
  resume?:Ticket
  accepted:(ticket:Ticket)=>Promise<void>
  finished:(report:Report)=>Promise<void>
  expired:()=>Promise<void>
}
export async function cancelScan(ticket:Ticket) {
  const res=await fetch(workspaceService('/character-scan'),{method:'POST',headers:{'x-action':'clear','x-channel':ticket.channel,'x-scan':ticket.id}})
  if(!res.ok && res.status!==410)throw Error('Could not cancel. Try again when the preview reconnects.')
}

export async function analyze(job: Job, revision: string, connection: Awaited<ReturnType<typeof pair>>,
  signal: AbortSignal, update: (progress:Progress)=>void, onClaim?:()=>void, background?:Background) {
  const {asset,version} = job
  const {channel,key} = connection
  const resume=background?.resume
  if(resume && resume.channel!==channel)throw Error('Use the connection code from the Mac running this scan.')
  const id = resume?.id ?? hex(crypto.getRandomValues(new Uint8Array(32)))
  const started=resume?.started??Date.now()
  const aad = (type:string) => new TextEncoder().encode(type+':'+id)
  const post = (action:string, body?:Blob) => fetch(workspaceService('/character-scan'), {
    method:'POST', body, signal:action==='clear'||action==='start'?undefined:signal,
    headers:{'x-channel':channel,'x-action':action,'x-scan':id,
      ...(action==='start'?{Authorization:'Bearer '+getAccessToken()}:{})}
  })
  const check = async () => {
    const current = await api.get<Transcript>(transcriptKey(asset,version))
    if (!revision || current.status !== 'ready' || current.updated_at !== revision ||
        JSON.stringify(current.segments.map(s=>[s.start,s.end])) !== JSON.stringify(job.spans))
      throw Error('The transcript changed. Refresh and analyze this cut again.')
    signal.throwIfAborted()
  }
  update({message:resume?'Reconnecting to Mac Studio':'Checking this cut',started})
  if(!resume){
    await check()
    const media = await fetch(workspaceService('/character-scan'), {
      method:'POST', signal, cache:'no-store',
      headers:{'x-action':'media','x-asset':asset,'x-version':version,Authorization:'Bearer '+getAccessToken()}
    })
    if (media.status === 422) throw Error('Choose a video cut.')
    if (!media.ok) throw Error('Cannot get a download link for this cut. Check your access and Studio media settings.')
    const {url} = await media.json()
    if (typeof url !== 'string' || !url.startsWith('https://')) throw Error('This cut needs an HTTPS download link.')
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const request = await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad('request')},key,
      new TextEncoder().encode(JSON.stringify({url,job,confirmations:background?.confirmations,forget:background?.forget})))
    const start = await post('start', new Blob([iv,request]))
    if (start.status === 409) throw Error('This Mac is already busy. Try again shortly.')
    if (!start.ok) throw Error('Cannot start analysis. Check your sign-in and workspace preview.')
    try{await background?.accepted({id,channel,started})}
    catch(e){
      await cancelScan({id,channel,started})
      throw e
    }
  }
  let confirmed = false
  let clear=false
  try {
    for (;;) {
      signal.throwIfAborted()
      const reply = await post('poll').catch(()=>null)
      signal.throwIfAborted()
      if(!reply || reply.status>=500 || reply.status===429){
        update({message:'Reconnecting to the preview',started})
        await new Promise(resolve=>setTimeout(resolve,5000))
        continue
      }
      if (reply.status === 200) {
        if (!confirmed) onClaim?.()
        const packet = new Uint8Array(await reply.arrayBuffer())
        const data = new Uint8Array(await crypto.subtle.decrypt({
          name:'AES-GCM',iv:packet.slice(0,12),additionalData:aad('result')
        },key,packet.slice(12)))
        const report = await unlock(new File([data.slice(32)], 'scan.ffcast'),
          btoa(String.fromCharCode(...data.slice(0,32))),job)
        await check()
        await background?.finished(report)
        clear=true
        return report
      }
      if(reply.status===410)await background?.expired()
      if (reply.status !== 202) throw Error('Mac Studio did not respond. Check the helper and connection code.')
      const state = await reply.text()
      if (!confirmed && (state === 'downloading' || state === 'analyzing')) {
        confirmed = true
        onClaim?.()
      }
      if (state === 'failed') {
        await background?.expired()
        clear=true
        throw Error('Analysis failed. Check the media address and scanner on Mac Studio.')
      }
      update(stageProgress(state,reply.headers,started))
      await new Promise(resolve=>setTimeout(resolve,2500))
    }
  } finally {
    // Navigation detaches the viewer. Only acknowledge a durable save,
    // an explicit cancel, or a terminal failure.
    if(clear || !background)void post('clear').catch(()=>{})
  }
}
