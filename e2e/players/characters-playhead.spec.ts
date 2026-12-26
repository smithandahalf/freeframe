import { test, expect } from '@playwright/test'
import { randomBytes, createCipheriv } from 'node:crypto'
import { API, APP, A, P, review, makeWorld, serveApi } from './workspace-world'

test('Character directory, line audition, encrypted Studio review and protected saves', async ({page}) => {
  test.setTimeout(120000)
  const w=makeWorld()
  await serveApi(page,w)
  const original=w.transcript('v3')
  const lines=original.segments.slice(0,3)
  let rev='generated-1'
  let writes=0
  const endpoint=API+'/assets/'+A+'/versions/v3/transcript'
  await page.route(endpoint+'**',async route=>{
    const req=route.request()
    if(req.method()==='OPTIONS')return route.fallback()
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
  await page.goto((process.env.WORKSPACE_PREFIX??'')+review('/transcript?version=v3'))
  const button=(name:string)=>page.getByRole('button',{name,exact:true})
  await button('Characters').click()
  await page.getByRole('button',{name:/^ASTRID.*2 lines/}).click()
  await expect(page.getByText('You said the road would hold until March.',{exact:true})).toBeVisible()
  const video=page.locator('[data-workspace-picture] [data-stage] video').first()
  await expect.poll(()=>video.evaluate((v:HTMLVideoElement)=>v.readyState)).toBeGreaterThanOrEqual(2)
  await video.evaluate((v:HTMLVideoElement)=>v.addEventListener('playing',()=>{v.dataset.audition='yes'}))
  await page.getByTitle('Play just this line').first().click()
  await expect(video).toHaveAttribute('data-audition','yes')
  await expect.poll(()=>video.evaluate((v:HTMLVideoElement)=>v.paused&&Math.abs(v.currentTime-2.1)<.08)).toBeTruthy()
  await button('Studio').click()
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
