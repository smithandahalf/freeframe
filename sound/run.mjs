import http from 'http';import fs from 'fs';import {spawn} from 'child_process';import {say,PLAN} from './ana.mjs'
const T={html:'text/html',mjs:'text/javascript',m3u8:'application/vnd.apple.mpegurl',m4s:'video/iso.segment',mp4:'video/mp4'}
const srv=http.createServer((q,r)=>{const p='.'+q.url.split(/[?#]/)[0];if(!fs.existsSync(p)||fs.statSync(p).isDirectory()){r.writeHead(404);return r.end()}
 const b=fs.readFileSync(p),h={'content-type':T[p.split('.').pop()]||'application/octet-stream','accept-ranges':'bytes'},m=/bytes=(\d+)-(\d*)/.exec(q.headers.range||'')
 if(m){const e=m[2]?Math.min(+m[2],b.length-1):b.length-1;r.writeHead(206,{...h,'content-range':`bytes ${m[1]}-${e}/${b.length}`,'content-length':e-m[1]+1});return r.end(b.subarray(+m[1],e+1))}
 r.writeHead(200,{...h,'content-length':b.length});r.end(b)}).listen(8123)
const url=(d,o)=>'http://localhost:8123/aud.html?'+Math.random()+'#'+encodeURIComponent(JSON.stringify({dir:d,o}))
const sleep=ms=>new Promise(r=>setTimeout(r,ms)),which=process.argv[2],only=process.argv[3]
const plan=PLAN.filter(p=>!only||new RegExp(only).test(p[0]))
if(which!=='safari'){const pw=await import('playwright');const b=await pw[which].launch(which==='chromium'?{executablePath:process.env.CHROME}:{});console.log('SOUND engine',b.version())
 for(const [n,rate,d,o] of plan){const g=await b.newPage();try{await g.goto(url(d,o));await g.waitForFunction(()=>window.ready);await g.click('#go');await g.waitForFunction(()=>window.result,null,{timeout:90000});say(which+' '+n,rate,await g.evaluate(()=>window.result))}catch(e){console.log('SOUND',which,n,'FAILED',String(e).slice(0,160))}await g.close()}await b.close()}
else{const D=spawn('safaridriver',['-p','4555']);await sleep(2000);const w=async(m,p,b)=>{const r=await fetch('http://localhost:4555'+p,{method:m,body:b&&JSON.stringify(b)});const j=await r.json();if(j.value?.error)throw Error(j.value.message);return j.value}
 const s=await w('POST','/session',{capabilities:{alwaysMatch:{browserName:'safari'}}});console.log('SOUND Safari',s.capabilities.browserVersion);const S='/session/'+s.sessionId
 for(const [n,rate,d,o] of plan){try{await w('POST',S+'/url',{url:url(d,o)});for(let i=0;i<40&&!(await w('POST',S+'/execute/sync',{script:'return !!window.ready',args:[]}));i++)await sleep(250)
  const el=await w('POST',S+'/element',{using:'css selector',value:'#go'});await w('POST',S+`/element/${Object.values(el)[0]}/click`,{});let r=null;for(let i=0;i<180&&!r;i++){await sleep(500);r=await w('POST',S+'/execute/sync',{script:'return window.result&&JSON.stringify(window.result)',args:[]})}say('safari '+n,rate,r&&JSON.parse(r))}catch(e){console.log('SOUND safari',n,'FAILED',String(e).slice(0,200))}}
 await w('DELETE',S).catch(()=>{});D.kill()}
srv.close();process.exit(0)
