// Only aggregate labels and timings live here. Never retain URLs or project data.
export type Sample = { name:string; ms:number; failed?:boolean }
export const switches:Sample[] = []
export const requests:Sample[] = []
export const frames:Sample[] = []
const tools:Record<string,string> = {review:'Review',vfx:'VFX','cue-sheet':'Music',adr:'ADR',continuity:'Continuity',sync:'Cut list',opticals:'Opticals',changes:'Changes',transcript:'Transcript',conform:'Conform'}
let pending:{tool:string;at:number}|undefined
export function startSwitch(tool:string){
  if(Object.hasOwn(tools,tool))pending={tool,at:performance.now()}
}
function record(list:Sample[],sample:Sample){
  list.unshift(sample)
  if(list.length>60)list.pop()
}
export function finishSwitch(tool:string){
  if(pending?.tool!==tool)return
  const ms=Math.round(performance.now()-pending.at)
  pending=undefined
  if(ms<30000)record(switches,{name:tools[tool],ms})
}
export function resetPerformance(){
  switches.length=requests.length=frames.length=0
  pending=undefined
}
export function observeResources(){
  if(typeof PerformanceObserver==='undefined')return
  const observer=new PerformanceObserver(batch=>{
    for(const entry of batch.getEntries()){
      const path=new URL(entry.name,location.href).pathname
      if(!path.includes('/api/'))continue
      const ms=Math.round(entry.duration)
      const failed=((entry as PerformanceResourceTiming).responseStatus||0)>=400
      const name=/\/frame$/.test(path)?'Thumbnail':path.endsWith('/workspace-characters')?'Character Lab':
        path.includes('/script-map')?'Script Map':path.includes('/transcript')?'Transcript':
        path.includes('/continuity')?'Continuity':path.includes('/vfx')?'VFX':path.includes('/cue-sheet')?'Music':
        path.includes('/adr')?'ADR':'Other API'
      if(name==='Thumbnail')record(frames,{name,ms,failed})
      if(ms>=500||failed)record(requests,{name,ms,failed})
    }
  })
  try{observer.observe({entryTypes:['resource']})}catch{observer.disconnect()}
  return ()=>observer.disconnect()
}
