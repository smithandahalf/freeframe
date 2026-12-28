import { workspaceEnabled } from '@/lib/workspace-mode'
import { INTERNAL_API_URL } from '@/lib/server-api'

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const failure = (status:number,detail:string)=>Response.json({detail},{status})

// The API chooses the signing endpoint from Host/X-Forwarded-Host. The
// transcriber is a separate machine. As for character-scan/media, let the
// internal API choose its default storage address and enforce editor access.
export async function POST(req:Request) {
  if(!workspaceEnabled())return new Response(null,{status:404})
  const authorization=req.headers.get('authorization')
  if(!authorization?.startsWith('Bearer '))return failure(401,'Sign in to transcribe.')
  if(!req.headers.get('content-type')?.startsWith('application/json')||Number(req.headers.get('content-length'))>2048)
    return failure(400,'Invalid transcription request.')
  const args=await req.json().catch(()=>null)
  if(typeof args?.asset!=='string'||!uuid.test(args.asset)||typeof args.version!=='string'||!uuid.test(args.version)
    ||typeof args.language!=='string'||args.language.length>8||typeof args.fresh!=='boolean')
    return failure(400,'Invalid transcription request.')
  const path='/assets/'+args.asset+'/versions/'+args.version+'/transcript'
  const res=await fetch(INTERNAL_API_URL+path,{
    method:'POST',headers:{authorization,'content-type':'application/json'},
    body:JSON.stringify({language:args.language,fresh:args.fresh}),
    cache:'no-store',redirect:'error',signal:AbortSignal.timeout(30000)
  }).catch(()=>null)
  if(!res||!res.headers.get('content-type')?.includes('application/json'))
    return failure(502,'Could not confirm the request. Check transcription status before retrying.')
  return new Response(res.body,{status:res.status,headers:{'content-type':'application/json','cache-control':'no-store'}})
}
