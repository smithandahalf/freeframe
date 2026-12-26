import { api } from './api'
import { getAccessToken } from './auth'
import { unlock, type Job } from './character-lab'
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

export async function analyze(job: Job, revision: string, connection: Awaited<ReturnType<typeof pair>>,
  signal: AbortSignal, update: (message:string)=>void, onClaim?:()=>void) {
  const {asset,version} = job
  const {channel,key} = connection
  const id = hex(crypto.getRandomValues(new Uint8Array(32)))
  const endpoint = process.env.NEXT_PUBLIC_BASE_PATH + '/api/character-scan'
  const post = (action:string, body?:Blob) => fetch(endpoint, {
    method:'POST', body, signal:action==='clear'?undefined:signal,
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
  update('Checking this cut…')
  await check()
  const media = await fetch(endpoint, {
    method:'POST', signal, cache:'no-store',
    headers:{'x-action':'media','x-asset':asset,'x-version':version,Authorization:'Bearer '+getAccessToken()}
  })
  if (media.status === 422) throw Error('Choose a video cut.')
  if (!media.ok) throw Error('Cannot get a download link for this cut. Check your access and Studio media settings.')
  const {url} = await media.json()
  if (typeof url !== 'string' || !url.startsWith('https://')) throw Error('This cut needs an HTTPS download link.')
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const aad = (type:string) => new TextEncoder().encode(type+':'+id)
  const request = await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad('request')},key,
    new TextEncoder().encode(JSON.stringify({url,job})))
  const start = await post('start', new Blob([iv,request]))
  if (start.status === 409) throw Error('This Mac is already busy. Try again shortly.')
  if (!start.ok) throw Error('Cannot start analysis. Check your sign-in and workspace preview.')
  let confirmed = false
  try {
    for (;;) {
      const reply = await post('poll')
      if (reply.status === 200) {
        if (!confirmed) onClaim?.()
        const packet = new Uint8Array(await reply.arrayBuffer())
        const data = new Uint8Array(await crypto.subtle.decrypt({
          name:'AES-GCM',iv:packet.slice(0,12),additionalData:aad('result')
        },key,packet.slice(12)))
        const report = await unlock(new File([data.slice(32)], 'scan.ffcast'),
          btoa(String.fromCharCode(...data.slice(0,32))),job)
        await check()
        return report
      }
      if (reply.status !== 202) throw Error('Mac Studio did not respond. Check the helper and connection code.')
      const state = await reply.text()
      if (!confirmed && (state === 'downloading' || state === 'analyzing')) {
        confirmed = true
        onClaim?.()
      }
      if (state === 'failed') throw Error('Analysis failed. Check the media address and scanner on Mac Studio.')
      update(state==='waiting'?'Waiting for Mac Studio…':state==='downloading'?'Downloading this cut to Mac Studio…':'Analyzing on Mac Studio…')
      await new Promise(resolve=>setTimeout(resolve,2500))
    }
  } finally {
    void post('clear').catch(()=>{})
  }
}
