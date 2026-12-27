import type { CastLink } from './character-archive'

const encode=(s:string)=>new TextEncoder().encode(s)
const identity=(owner:string,project:string)=>encode(JSON.stringify(['cast-links-v1',owner,project]))

async function backupKey(password:string,salt:Uint8Array<ArrayBuffer>){
  if(password.length<12)throw Error('Use at least 12 characters.')
  const material=await crypto.subtle.importKey('raw',encode(password),'PBKDF2',false,['deriveKey'])
  return crypto.subtle.deriveKey({name:'PBKDF2',salt,hash:'SHA-256',iterations:600000},material,
    {name:'AES-GCM',length:256},false,['encrypt','decrypt'])
}

export async function backupLinks(owner:string,project:string,password:string,links:CastLink[]){
  const salt=crypto.getRandomValues(new Uint8Array(16))
  const iv=crypto.getRandomValues(new Uint8Array(12))
  const key=await backupKey(password,salt)
  const bytes=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:identity(owner,project)},key,
    encode(JSON.stringify(links.filter(l=>l.name))))
  return new Blob([salt,iv,bytes],{type:'application/octet-stream'})
}

export async function readLinks(owner:string,project:string,password:string,file:Blob):Promise<CastLink[]>{
  if(file.size<44||file.size>32*1024*1024)throw Error('Invalid backup.')
  const data=new Uint8Array(await file.arrayBuffer())
  const key=await backupKey(password,data.slice(0,16))
  const bytes=await crypto.subtle.decrypt({name:'AES-GCM',iv:data.slice(16,28),additionalData:identity(owner,project)},key,data.slice(28))
  const rows=JSON.parse(new TextDecoder().decode(bytes))
  if(!Array.isArray(rows)||!rows.every(r=>r&&typeof r.name==='string'&&r.name.trim()&&r.name.length<=80&&
    (r.kind==='face'||r.kind==='voice')&&typeof r.id==='string'&&/^[a-f0-9]{32}$/.test(r.id)))throw Error('Invalid backup.')
  return rows.map(({kind,id,name})=>({kind,id,name}))
}

// Preserve newer choices, including explicit removals.
export function missingLinks(current:CastLink[],backup:CastLink[]){
  const seen=new Set(current.map(r=>r.kind+r.id))
  return backup.filter(r=>{
    if(seen.has(r.kind+r.id))return false
    seen.add(r.kind+r.id)
    return true
  })
}
