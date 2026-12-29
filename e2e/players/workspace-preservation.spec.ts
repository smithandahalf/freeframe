import { expect, test } from '@playwright/test'
import { A, APP, ME, P, makeWorld, review, serveApi } from './workspace-world'

// Exercise real IndexedDB and non-extractable keys in a disposable browser
// profile. Run against both the preview and the opt-in root build.
test('Workspace reads the original encrypted cut and pairing without replacing either', async ({page}) => {
  test.skip(process.env.WORKSPACE_PREFIX !== '/workspace-preview' && process.env.WORKSPACE_ROOT !== '1',
    'Requires a Workspace build')
  const world = makeWorld()
  await serveApi(page, world)
  const job = {project:P, asset:A, version:'v3', spans:world.transcript('v3').segments.map(s=>[s.start,s.end])}
  await page.route('**/workspace-preview/seed', route=>route.fulfill({contentType:'text/html',body:'<title>Fixture</title>'}))
  await page.goto('/workspace-preview/seed')
  const id = JSON.stringify([ME,P,A,'v3'])
  const before = await page.evaluate(async ({id, job, owner})=>{
    const key = await crypto.subtle.generateKey({name:'AES-GCM', length:256},false,['encrypt','decrypt'])
    const bytes = (s:string)=>new TextEncoder().encode(s)
    async function seal(name:string, value:unknown) {
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const data = await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:bytes(name)},key,bytes(JSON.stringify(value)))
      return {iv,data}
    }
    const save = (dbName:string, store:string, rows:Record<string,unknown>)=>new Promise<void>((resolve,reject)=>{
      const open = indexedDB.open(dbName,1)
      open.onupgradeneeded = ()=>open.result.createObjectStore(store)
      open.onerror = ()=>reject(open.error)
      open.onsuccess = ()=>{
        const db = open.result, tx = db.transaction(store,'readwrite')
        for (const [k,v] of Object.entries(rows)) tx.objectStore(store).put(v,k)
        tx.onabort = ()=>reject(tx.error)
        tx.oncomplete = ()=>{db.close();resolve()}
      }
    })
    const report = await seal(id,{schema:1, job, seconds:30, voiceEnabled:true,
      faces:[{at:1,group:0,box:[0.2,0.2,0.2,0.2]}], voices:[{group:1,start:1,end:2}]})
    await save('ff-character-results','cuts',{
      [id]:{key, report, savedAt:123}, ['stamp:'+id]:123,
      ['names:'+id]:await seal('names:'+id,{F0:'Example',V1:'Example'}),
      ['feedback:'+id]:await seal('feedback:'+id+':123',[{id:'F2',action:'ignore',at:1,name:''}]),
      ['looks:'+id]:{id:'a',box:await seal('looks:'+id+':123',{revision:'a',looks:[{index:0,outfit:[1]}]})},
    })
    await save('ff-workspace-studio','accounts',{[owner]:{key,channel:'a'.repeat(64)}})
    return Array.from(new Uint8Array(report.data))
  },{id,job,owner:ME})
  // No access to live services. A missing server receipt must be visible.
  await page.route(url => url.origin === new URL(APP).origin &&
    /^\/(?:workspace-preview\/)?api\/(?:workspace-|character-scan)/.test(url.pathname),
    route => route.fulfill({status:503}))
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('/transcript?version=v3'))
  await page.getByRole('button',{name:'Characters',exact:true}).click()
  const tools = page.getByRole('button',{name:/^Analysis tools/})
  await expect(tools).toHaveAttribute('aria-expanded','false')
  await expect(page.getByRole('navigation',{name:'Character views'})).toBeVisible()
  await tools.click()
  await expect(tools).toHaveAttribute('aria-expanded','true')
  await tools.click()
  await page.getByRole('button',{name:/^Wardrobe · 1$/}).click()
  const dialog = page.getByRole('dialog',{name:'Character wardrobe'})
  await dialog.getByRole('button',{name:'Ignore outfit'}).click()
  await expect(dialog.getByText(/Outfit ignored/)).toBeVisible()
  await dialog.getByLabel('Outfit status').selectOption('Ignored')
  await dialog.getByRole('button',{name:'Restore outfit'}).click()
  await expect(dialog.getByText('Outfit restored.')).toBeVisible()
  await dialog.getByRole('button',{name:'Close'}).click()
  await page.getByRole('button',{name:'Advanced',exact:true}).click()
  await page.getByRole('menuitem',{name:'Check saved work'}).click()
  await expect(page.getByText(/Labels 2 · Decisions 1 · Ignores 1/)).toBeVisible()
  await expect(page.getByText(/no matching project save receipt/)).toBeVisible()
  await expect(page.getByText(/Wardrobe data saved/)).toBeVisible()
  await expect(page.getByText('Studio pairing saved',{exact:true})).toBeVisible()
  const after = await page.evaluate(id=>new Promise<number[]>((resolve,reject)=>{
    const open = indexedDB.open('ff-character-results',1)
    open.onerror = ()=>reject(open.error)
    open.onsuccess = ()=>{
      const read = open.result.transaction('cuts').objectStore('cuts').get(id)
      read.onsuccess = ()=>{open.result.close();resolve(Array.from(new Uint8Array(read.result.report.data)))}
      read.onerror = ()=>reject(read.error)
    }
  }),id)
  expect(after).toEqual(before)
})
