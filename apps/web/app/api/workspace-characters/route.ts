// Only the NAS preview has the internal service. No client-supplied upstream URL.
export async function POST(req: Request) {
  const empty=(status:number)=>new Response(null,{status})
  if(process.env.NEXT_PUBLIC_BASE_PATH!=='/workspace-preview'||process.env.FF_WORKSPACE_SPEAKERS!=='1')return empty(404)
  const authorization=req.headers.get('authorization')
  if(!authorization?.startsWith('Bearer '))return empty(401)
  if(!req.headers.get('content-type')?.startsWith('application/json'))return empty(415)
  const limit=8*1024*1024
  if(Number(req.headers.get('content-length'))>limit)return empty(413)
  const body=await req.arrayBuffer()
  if(body.byteLength>limit)return empty(413)
  try{
    const url=req.headers.get('x-character-frame')==='1'?'http://freeframe-workspace-speakers:8000/cast-frame':
      req.headers.get('x-character-sources')==='1'?'http://freeframe-workspace-speakers:8000/cast-sources':'http://freeframe-workspace-speakers:8000/characters'
    const result=await fetch(url,{
      method:'POST',headers:{authorization,'content-type':'application/json'},body,
      redirect:'error',cache:'no-store',signal:AbortSignal.timeout(30000)
    })
    if(!result.ok)return empty(result.status)
    return new Response(result.body,{headers:{'content-type':'application/json','cache-control':'no-store'}})
  }catch{return empty(503)}
}
