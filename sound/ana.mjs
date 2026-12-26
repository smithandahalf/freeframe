export const RATE={23976:24000/1001,24:24,25:25,2997:30000/1001,5994:60000/1001}
const med=a=>a.slice().sort((x,y)=>x-y)[a.length>>1]
export function say(name,rate,r){if(!r||r.err)return console.log('SOUND',name,'FAILED',r?.err);const fps=RATE[rate],step=Math.floor(Math.round(fps)/2)/fps
 const at=x=>{const w=r.clock.filter(k=>Math.abs(k[0]-x)<.12).map(k=>k[1]-k[0]);return w.length>3?x+med(w):NaN}
 const pts=r.beeps.map(at).filter(Number.isFinite);const inner=pts.filter(t=>t>.1&&t<r.dur-.1).map(t=>[t,(t-Math.round(t/step)*step)*1000]);const e=inner.map(x=>x[1])
 if(!e.length)return console.log('SOUND',name,'no clicks heard; beeps',r.beeps.length,'dur',r.dur,'buf',r.buf0,r.log.slice(0,3).join(' '))
 const st=[];let c=e[0];inner.forEach(([t,x],i)=>{if(i+2<e.length&&Math.abs(x-c)>9&&Math.abs(e[i+1]-c)>9){st.push(`${(x-c).toFixed(0)}@${t.toFixed(2)}`);c=x}})
 console.log('SOUND',name.padEnd(30),`start ${med(e.slice(0,4)).toFixed(1)} middle ${med(e).toFixed(1)} end ${med(e.slice(-6)).toFixed(1)} spread ${Math.min(...e).toFixed(1)}..${Math.max(...e).toFixed(1)} n${e.length} | head ${pts[0]<.1?(pts[0]*1000).toFixed(1):'none'} tail ${pts.filter(t=>t>r.dur-.1).map(t=>((t-r.dur)*1000).toFixed(1)).join(',')||'none'} dur ${r.dur.toFixed(4)} buf ${r.buf0.slice(0,60)} | steps ${st.length} ${st.slice(0,8).join(' ')} ${r.log.slice(0,2).join(' ')}`)}
export const PLAN=[]
for(const r of [24,23976,25,2997,5994])for(const w of ['now','edit'])PLAN.push([`${r}-${w} play`,r,`${r}-${w}`,{until:7}],[`${r}-${w} next`,r,`${r}-${w}`,{mode:'next',n:40,gap:700,until:34}])
for(const w of ['now','edit','trim'])PLAN.push([`24-${w} end`,24,`24-${w}`,{at:55}],[`24-${w} current`,24,`24-${w}`,{mode:'current',n:40,gap:700,until:34}],[`24-${w} load`,24,`24-${w}`,{mode:'load',n:30,gap:700,until:26}],[`24-${w} seek`,24,`24-${w}`,{mode:'seek',n:14,gap:1500,until:1}],[`24-${w} loop`,24,`24-${w}`,{mode:'loop',n:5,gap:10,until:1}])
for(const w of ['now','edit'])PLAN.push([`24-${w} Safari's own player`,24,`24-${w}`,{native:1,until:7}])
for(const w of ['now','fixed'])PLAN.push([`download ${w}`,24,'x',{file:`dl-${w}.mp4`,until:7}],[`download ${w} end`,24,'x',{file:`dl-${w}.mp4`,at:55}])
