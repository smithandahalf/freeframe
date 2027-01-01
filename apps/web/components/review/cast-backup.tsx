'use client'
import * as React from 'react'
import { backupLinks, readLinks } from '@/lib/cast-backup'
import type { CastLink } from '@/lib/character-archive'

export function CastBackup({owner,project,links,restore,disabled}:{
  owner:string;project:string;links:CastLink[];restore:(rows:CastLink[])=>Promise<number>;disabled:boolean
}){
  const password=React.useRef<HTMLInputElement>(null)
  const file=React.useRef<HTMLInputElement>(null)
  const [status,setStatus]=React.useState('')
  const [working,setWorking]=React.useState(false)
  async function run(importing:boolean){
    const secret=password.current?.value??''
    if(secret.length<12)return setStatus('Enter a password of at least 12 characters.')
    const input=file.current?.files?.[0]
    if(importing&&!input)return setStatus('Choose a backup first.')
    setWorking(true)
    setStatus('')
    try{
      if(importing&&input){
        const rows=await readLinks(owner,project,secret,input)
        if(!window.confirm('Restore missing project links? Existing decisions and deleted references will be preserved.'))return
        const count=await restore(rows)
        setStatus('Restored '+count+' missing links.')
      }else{
        const url=URL.createObjectURL(await backupLinks(owner,project,secret,links))
        const a=document.createElement('a')
        a.href=url
        a.download='character-links.fflinks'
        a.click()
        window.setTimeout(()=>URL.revokeObjectURL(url),30000)
        setStatus('Download requested. Keep the password separately.')
      }
      if(password.current)password.current.value=''
    }catch{
      setStatus(importing?'Could not restore. Check the account, project, password and file.':'Could not create a backup.')
    }finally{setWorking(false)}
  }
  return <details className="my-2 rounded border border-border p-2">
    <summary className="cursor-pointer">Back up or restore character links</summary>
    <p className="my-2">Encrypted names and reference IDs only. Requires this account and project. Media, Mac samples and cut decisions are excluded. A lost password cannot be recovered.</p>
    <fieldset disabled={working||disabled} className="flex flex-wrap gap-2">
      <input className="w-full rounded bg-bg-primary p-2" type="password" autoComplete="new-password" ref={password}
        placeholder="Backup password · 12+ characters" aria-label="Backup password"/>
      <button className="text-accent disabled:opacity-50" disabled={!links.length} onClick={()=>void run(false)}>Download encrypted links</button>
      <input className="min-w-0 max-w-full" type="file" ref={file} accept=".fflinks" aria-label="Character links backup"/>
      <button className="text-accent" onClick={()=>void run(true)}>Restore missing links</button>
    </fieldset>
    <p role="status">{working?'Working…':status}</p>
  </details>
}
