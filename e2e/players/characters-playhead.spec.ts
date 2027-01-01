import { test, expect } from '@playwright/test'
import { randomBytes, createCipheriv } from 'node:crypto'
import { API, APP, A, P, review, makeWorld, serveApi } from './workspace-world'

test.beforeEach(async ({page})=>{
  page.setDefaultTimeout(12000)
})
test.afterEach(async ({page},info)=>{
  if(info.status!==info.expectedStatus)console.log('Generated test page:',page.url(),await page.locator('body').innerText({timeout:1000}).then(t=>t.slice(0,1200)).catch(()=>'unavailable'))
})
test('Character directory, line audition, encrypted Studio review and protected saves', async ({page}) => {
  test.setTimeout(60000)
  const w=makeWorld()
  await serveApi(page,w)
  const original=w.transcript('v3')
  const lines=original.segments.slice(0,3)
  let rev='generated-1'
  let writes=0
  const endpoint=API+'/assets/'+A+'/versions/v3/transcript'
  await page.route(endpoint+'**',async route=>{
    const req=route.request()
    if(req.method()==='OPTIONS'||(req.method()==='GET'&&!req.url().endsWith('/transcript')))return route.fallback()
    const headers={'access-control-allow-origin':APP,'access-control-allow-credentials':'true'}
    if(req.method()==='PATCH'){
      const body=req.postDataJSON()
      expect(req.url()).toBe(endpoint+'/segments/0')
      expect(body).toEqual({speaker:'ASTRID',expect_count:3,suggestion_revision:'generated-1'})
      writes++
      Object.assign(lines[0],{speaker_manual:true,speaker_confidence:1})
      rev='generated-2'
    }
    return route.fulfill({headers,json:{...original,segments:lines,updated_at:rev,speaker_review_guard:true}})
  })
  page.on('pageerror',e=>console.log('Page error',e.message))
  await page.goto((process.env.WORKSPACE_PREFIX??'')+review('/transcript?version=v3&review=1'))
  const button=(name:string)=>page.getByRole('button',{name,exact:true})
  await expect(button('Characters')).toBeVisible({timeout:12000})
  await button('Characters').click()
  await page.getByRole('button',{name:/^ASTRID.*2 lines/}).click()
  await expect(page.getByText('You said the road would hold until March.',{exact:true})).toBeVisible()
  const video=page.locator('[data-workspace-picture] [data-stage] video').first()
  await expect.poll(()=>video.evaluate((v:HTMLVideoElement)=>v.readyState)).toBeGreaterThanOrEqual(2)
  await video.evaluate((v:HTMLVideoElement)=>v.addEventListener('playing',()=>{v.dataset.audition='yes'}))
  const source = await video.evaluate((v:HTMLVideoElement)=>v.currentSrc)
  await page.getByTitle('Play just this line').first().click()
  await expect(video).toHaveAttribute('data-audition','yes')
  await expect.poll(()=>video.evaluate((v:HTMLVideoElement)=>({
    paused:v.paused, time:v.currentTime, source:v.currentSrc,
    withinLineEnd:Math.abs(v.currentTime-2.1)<.08,
  }))).toMatchObject({paused:true, withinLineEnd:true, source})
  await button('Advanced').click()
  await page.getByRole('menuitem',{name:'Match saved references'}).click()
  const rows=lines.map((s,i)=>({...s,i,locked:false,level:'high',name:s.speaker,possible:null,
    support:['voice','transcript'],conflicts:[],flags:[],presence:['INGRID'],motion:[],
    voice:s.speaker,script:null,voiceMatch:{score:.86,gap:.22,references:3},
    scriptMatch:null,cleanSeconds:Number((s.end-s.start).toFixed(3)),groups:[i]}))
  const payload={schema:'studio-review-2',project:P,asset:A,version:'v3',origin:APP,revision:rev,rows}
  const key=randomBytes(32),iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv)
  const buffer=Buffer.concat([iv,cipher.update(JSON.stringify(payload)),cipher.final(),cipher.getAuthTag()])
  await page.getByLabel('Studio report',{exact:true}).setInputFiles({name:'fixture.ffreview',mimeType:'application/octet-stream',buffer})
  await page.getByLabel('Studio report key').fill(key.toString('base64'))
  await button('Open in this tab').click()
  await expect(page.getByText('On screen · INGRID')).toBeVisible()
  expect(writes).toBe(0)
  page.on('dialog',dialog=>dialog.accept())
  await button('Confirm ASTRID').click()
  await expect(page.getByText('Saved one speaker.')).toBeVisible()
  expect(writes).toBe(1)
  rev='changed-by-other-editor'
  await button('Confirm NILS').click()
  await expect(page.getByText(/transcript changed/i)).toBeVisible()
  expect(writes).toBe(1)
})

test('label a silent listener locally and correct one dialogue assignment',async ({page})=>{
  const w=makeWorld()
  await serveApi(page,w)
  const original=w.transcript('v3')
  const segments=original.segments.slice(0,3)
  let writes=0
  await page.route(API+'/assets/'+A+'/versions/v3/transcript**',async route=>{
    const req=route.request()
    if(req.method()==='OPTIONS'||(req.method()==='GET'&&!req.url().endsWith('/transcript')))return route.fallback()
    if(req.method()==='PATCH'){
      expect(req.url()).toContain('/segments/1')
      expect(req.postDataJSON()).toEqual({speaker:'INGRID',expect_count:3,suggestion_revision:'revision-0'})
      writes++
      Object.assign(segments[1],{speaker:'INGRID',speaker_manual:true,speaker_confidence:1})
    }
    return route.fulfill({headers:{'access-control-allow-origin':APP,'access-control-allow-credentials':'true'},
      json:{...original,segments,updated_at:'revision-'+writes,speaker_review_guard:true}})
  })
  await page.goto((process.env.WORKSPACE_PREFIX??'')+review('/transcript?version=v3'))
  const button=(name:string)=>page.getByRole('button',{name,exact:true})
  await expect(button('Characters')).toBeVisible({timeout:12000})
  await button('Characters').click()
  const packet={schema:1,job:{project:P,asset:A,version:'v3',spans:segments.map(s=>[s.start,s.end])},
    seconds:10,voiceEnabled:false,voices:[],faces:[{group:0,at:.6},{group:0,at:.9}]}
  const key=randomBytes(32),iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv)
  const buffer=Buffer.concat([iv,cipher.update(JSON.stringify(packet)),cipher.final(),cipher.getAuthTag()])
  await button('Advanced').click()
  await page.getByRole('menuitem',{name:'Manual scan and import'}).click()
  await page.getByLabel('Encrypted character report').setInputFiles({name:'fixture.ffcast',mimeType:'application/octet-stream',buffer})
  await page.getByLabel('Report unlock code').fill(key.toString('base64'))
  await button('Open report').click()
  await button('Advanced').click()
  await page.getByRole('menuitem',{name:'Detection groups'}).click()
  await page.getByLabel('Name Face 01').fill('INGRID')
  await expect(button('Characters')).toBeVisible({timeout:12000})
  await button('Characters').click()
  await page.getByRole('button',{name:/^INGRID.*0 lines.*1 on screen/}).click()
  // With an imported report the cast opens the matching controls first.
  await expect(page.getByRole('button',{name:/^Faces · 1 linked/})).toHaveAttribute('aria-pressed','true')
  await button('On screen 1').click()
  await expect(button('On screen 1')).toHaveAttribute('aria-pressed','true')
  expect(writes).toBe(0)
  await button('← Cast').click()
  await page.getByRole('button',{name:/^NILS.*1 lines/}).click()
  await button('Dialogue 1').click()
  await button('Assign').click()
  await page.getByLabel('Correct speaker').fill('INGRID')
  page.once('dialog',d=>d.accept())
  await button('Save').click()
  await expect(page.getByText('Speaker saved.')).toBeVisible()
  expect(writes).toBe(1)
})

test('Transcript opens Screenplay directly and keeps the same paused monitor through all three views', async ({ page }) => {
  const w = makeWorld()
  await serveApi(page, w)
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('/transcript?version=v3'))
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const video = page.locator('[data-workspace-picture] [data-stage] video').first()
  await expect(button('Screenplay')).toBeVisible()
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2)
  await video.evaluate((v: HTMLVideoElement) => { v.pause(); v.dataset.originalMonitor = 'true' })
  await button('Screenplay').click()
  await expect(button('Screenplay')).toHaveAttribute('aria-pressed', 'true')
  await page.getByLabel('Paper', { exact: true }).check()
  await page.getByLabel('Times', { exact: true }).check()
  const line = page.locator('[data-reading="1"]')
  await line.click()
  await expect(line).toHaveAttribute('aria-current', 'time')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused && !v.seeking && Math.abs(v.currentTime - 2.3) < .06)).toBeTruthy()
  await button('Characters').click()
  await expect(button('Characters')).toHaveAttribute('aria-pressed', 'true')
  await button('← Transcript').click()
  await expect(button('Screenplay')).toBeVisible()
  await expect(video).toHaveAttribute('data-original-monitor', 'true')
  expect(await video.evaluate((v: HTMLVideoElement) => v.paused && Math.abs(v.currentTime - 2.3) < .06)).toBeTruthy()
})

test('dragging a screenplay heading previews the break and saves the adjacent Continuity ranges', async ({page})=>{
  await serveApi(page,makeWorld())
  const row = {int_ext:'INT',dn:'DAY',characters:[],notes:'Keep',script_key:null,description:'',by:{}}
  const sheet = {version_id:'v3',rows:[
    {...row,id:'one',number:'1',location:'PLATFORM',start:0,end:3},
    {...row,id:'two',number:'2',location:'GATE',start:3,end:10},
  ]}
  let saves = 0
  await page.route(API+'/assets/'+A+'/continuity/sheet',async route=>{
    if(route.request().method()==='OPTIONS')return route.fallback()
    if(route.request().method()==='PUT'){
      sheet.rows=route.request().postDataJSON().rows
      saves++
    }
    await route.fulfill({json:sheet,headers:{'access-control-allow-origin':APP,'access-control-allow-credentials':'true'}})
  })
  await page.goto((process.env.WORKSPACE_PREFIX??'')+review('/transcript?version=v3'))
  await page.getByRole('button',{name:'Screenplay',exact:true}).click()
  const heading=page.getByRole('button',{name:/2 INT GATE DAY/})
  const line=page.locator('[data-reading="1"]')
  for(const after of [false,true]){
    // Saving adds a status line. Keep both ends visible before mouse-down
    // so Playwright doesn't scroll the heading out from under the pointer.
    await line.evaluate(el => el.scrollIntoView({block: 'center', behavior: 'instant'}))
    const size=await line.boundingBox()
    await heading.dragTo(line,{targetPosition:{x:30,y:after?(size?.height??30)-3:2}})
    const dialog=page.getByRole('dialog',{name:'Move scene heading?'})
    await expect(dialog).toContainText(after?'After':'Before')
    expect(saves).toBe(after?1:0)
    await dialog.getByRole('button',{name:'Move scene',exact:true}).click()
    await expect(dialog).toBeHidden()
    const at=after?3.6:2.3
    expect(sheet.rows.map(r=>[r.start,r.end,r.notes])).toEqual([[0,at,'Keep'],[at,10,'Keep']])
    await expect.poll(async()=>heading.evaluate(h=>!!(h.compareDocumentPosition(document.querySelector('[data-reading="1"]')!)&Node.DOCUMENT_POSITION_FOLLOWING))).toBe(!after)
  }
  await page.reload()
  const mode = page.getByRole('button',{name:'Screenplay',exact:true})
  await expect(mode.or(heading).first()).toBeVisible()
  if (!await heading.isVisible()) await mode.click()
  await expect(heading).toBeVisible()
  await expect.poll(async()=>heading.evaluate(h=>!!(h.compareDocumentPosition(document.querySelector('[data-reading="1"]')!)&Node.DOCUMENT_POSITION_PRECEDING))).toBe(true)
  expect(saves).toBe(2)
})
