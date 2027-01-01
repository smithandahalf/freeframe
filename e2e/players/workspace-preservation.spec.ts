import { expect, test } from '@playwright/test'
import { A, API, APP, ME, P, makeWorld, review, serveApi } from './workspace-world'

// Exercise real IndexedDB and non-extractable keys in a disposable browser
// profile. Run against both the preview and the opt-in root build.
test('Workspace reads the original encrypted cut and pairing without replacing either', async ({page}) => {
  test.skip(process.env.WORKSPACE_PREFIX !== '/workspace-preview' && process.env.WORKSPACE_ROOT !== '1',
    'Requires a Workspace build')
  const world = makeWorld()
  await serveApi(page, world)
  const {import:imp,cues}=world.sheet(null,'v3',3,'sheet.aaf')
  const cue=cues[0]
  cue.record_in=imp.start_frame+19*24
  cue.record_out=cue.record_in+5*24
  await page.route(API+'/assets/'+A+'/cue-sheet/cues/*/play',route=>{
    if(route.request().method()==='OPTIONS')return route.fallback()
    return route.fulfill({headers:{'access-control-allow-origin':APP,'access-control-allow-credentials':'true'},
      json:{cue_id:cue.id,source_name:cue.source_name,record_in:cue.record_in,record_out:cue.record_out,
        pieces:[{in:cue.record_in,out:cue.record_out,gain:1,sec:null}],placed:false,files:{}}})
  })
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
      faces:[{at:1,group:0,box:[0.2,0.2,0.2,0.2]},{at:4,group:3,box:[0.1,0.1,0.3,0.3]},
        {at:7,group:3,box:[0.3,0.3,0.2,0.2]},{at:8,group:2},{at:4.2,group:5,box:[0.1,0.1,0.3,0.3]}],
      voices:[{group:1,start:1,end:2},{group:4,start:20,end:21},{group:4,start:22,end:23},{group:6,start:19.4,end:19.9},{group:6,start:21.2,end:21.9}],
      related:[{kind:'voice',group:4,other:1,score:.9},{kind:'face',group:3,other:0,score:.96}]})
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
  const still=await page.evaluate(()=>document.createElement('canvas').toDataURL('image/jpeg'))
  await page.route('**/api/workspace-characters',route=>route.request().headers()['x-character-frame']==='1'?
    route.fulfill({json:{url:still}}):route.fallback())
  const path = review('/transcript?version=v3')
  await page.goto('/workspace-preview' + path)
  if (process.env.WORKSPACE_ROOT === '1') await expect(page).toHaveURL(APP + path)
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
  const batch=page.getByRole('button',{name:'Review suggestions (4)'})
  await batch.click()
  const matches=page.getByRole('dialog',{name:'Review suggestions'})
  await matches.getByRole('button',{name:'Select loaded faces and played clips (2)'}).click()
  await matches.getByRole('button',{name:'Confirm selected (2)'}).click()
  const undo=page.getByRole('button',{name:/Undo match/})
  await expect(page.getByText('Confirmed 2 suggested matches',{exact:true})).toBeVisible()
  await undo.click()
  await expect(batch).toBeVisible()
  await batch.click()
  const picker=matches.getByRole('combobox',{name:/Character for face at/}).first()
  await expect(picker).toBeEnabled()
  await picker.selectOption({label:'ASTRID'})
  await expect(matches.getByText(/Original suggestion · Example/)).toBeVisible()
  await matches.getByRole('button',{name:'Confirm selected (1)'}).click()
  await expect(page.getByText(/Appearance .* assigned to ASTRID/)).toBeVisible()
  await expect(page.getByRole('button',{name:'Review suggestions (3)'})).toBeVisible()
  await page.getByRole('button',{name:'Review nearby faces'}).click()
  const nearby=page.getByRole('dialog',{name:'Is this ASTRID?'})
  await expect(nearby.getByText('Unknown · check this face')).toBeVisible()
  await expect(nearby.getByRole('button',{name:'Confirm 0 as ASTRID'})).toBeDisabled()
  const tileCheck=nearby.getByRole('checkbox')
  await expect(tileCheck).toBeEnabled()
  await nearby.getByLabel('Frame with selected face outlined').click()
  await expect(tileCheck).toBeChecked()
  await nearby.getByLabel('Selected face',{exact:true}).click()
  await expect(tileCheck).not.toBeChecked()
  await tileCheck.check()
  await nearby.getByRole('button',{name:'Confirm 1 as ASTRID'}).click()
  await expect(page.getByText('Assigned 1 appearance to ASTRID')).toBeVisible()
  await undo.click()
  await expect(page.getByText(/Appearance .* assigned to ASTRID/)).toBeVisible()
  await undo.click()
  await expect(batch).toBeVisible()
  await page.getByRole('button',{name:/All voices/}).click()
  await page.getByRole('button',{name:'Confirm Example'}).click()
  await expect(page.getByText(/Clip .* assigned to Example/)).toBeVisible()
  await undo.click()
  await expect(batch).toBeVisible()
  await expect(page.getByText(/confirmed · .*unidentified · 1 excluded/)).toBeVisible()
  await page.getByRole('button',{name:'Review music overlaps'}).click()
  const music=page.getByRole('dialog',{name:'Voices during music'})
  await expect(music.getByRole('checkbox')).toHaveCount(4)
  // Two clips have possible speakers, two have no speaker evidence.
  await music.getByRole('button',{name:'Select full overlaps without speaker hints (2)'}).click()
  await expect(music.getByRole('checkbox',{checked:true})).toHaveCount(2)
  await expect(music.getByRole('checkbox',{checked:false})).toHaveCount(2)
  await music.getByRole('button',{name:'Exclude selected clips (2)'}).click()
  await expect(page.getByText('2 voice clips excluded')).toBeVisible()
  await page.getByRole('button',{name:'Undo exclusion'}).click()
  await expect(batch).toBeVisible()
  await page.getByRole('button',{name:'Ignore this clip'}).first().click()
  await expect(page.getByText(/confirmed · .*unidentified · 2 excluded/)).toBeVisible()
  await page.getByRole('button',{name:'Undo exclusion'}).click()
  await expect(page.getByText(/confirmed · .*unidentified · 1 excluded/)).toBeVisible()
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
