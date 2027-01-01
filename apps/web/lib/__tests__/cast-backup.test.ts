// @vitest-environment node
import {expect,it} from 'vitest'
import {backupLinks,missingLinks,readLinks} from '../cast-backup'

it('restores encrypted links only to the same account and project without reviving deletions',async()=>{
  const row={kind:'face' as const,name:'Navigator',id:'a'.repeat(32)}
  const password='synthetic backup only'
  const file=await backupLinks('editor','film',password,[row,{...row,id:'b'.repeat(32),name:''}])
  expect(await file.text()).not.toContain(row.name)
  expect(await readLinks('editor','film',password,file)).toEqual([row])
  await expect(readLinks('viewer','film',password,file)).rejects.toThrow()
  await expect(readLinks('editor','other',password,file)).rejects.toThrow()
  await expect(readLinks('editor','film','different password',file)).rejects.toThrow()
  expect(missingLinks([{...row,name:''}],[row])).toEqual([])
  expect(missingLinks([{...row,name:'Other'}],[row])).toEqual([])
  expect(missingLinks([],[row,row])).toEqual([row])
})
