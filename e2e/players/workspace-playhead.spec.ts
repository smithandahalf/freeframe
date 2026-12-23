import { test, expect } from '@playwright/test'
import { makeWorld, review, serveApi } from './workspace-world'

test('same paused picture across live tracker controls and Review handoff', async ({page}) => {
  test.setTimeout(120000)
  const w = makeWorld()
  page.on('console', m => { if(m.type()==='error') console.log('App error', m.text().slice(0,180)) })
  await serveApi(page,w)
  page.on('pageerror',e=>console.log('Workspace error',e.message))
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
  await page.getByRole('button',{name:'Tools'}).click()
  await page.getByRole('menuitem',{name:/^VFX/}).click()
  const selector='[data-workspace-picture] [data-stage] video'
  const picture=page.locator(selector)
  await page.waitForFunction(s=>(document.querySelector<HTMLVideoElement>(s)?.readyState ?? 0)>=2,selector)
  await expect(page.locator('[data-shot-row]').first()).toBeVisible()
  await picture.evaluate((v:HTMLVideoElement)=>{ v.pause(); v.currentTime=2.3; Object.assign(v,{workspaceOriginal:true}) })
  await expect.poll(()=>picture.evaluate((v:HTMLVideoElement)=>!v.seeking && v.currentTime>2.2)).toBe(true)
  for(const tab of ['cue-sheet','sync','opticals','adr','continuity','transcript','vfx']) {
    const before=await picture.elementHandle()
    const oldSlot=await before.evaluateHandle(v=>v.closest('[data-workspace-slot]'))
    if(tab==='opticals') await page.getByRole('tab',{name:'Opticals'}).click()
    else await page.locator('[data-tab="'+tab+'"]').click()
    await page.waitForFunction(s=> !s?.isConnected,oldSlot,{timeout:12000})
    await expect(picture).toHaveCount(1)
    await expect.poll(()=>picture.evaluate((v: HTMLVideoElement)=>[('workspaceOriginal' in v),v.paused,Math.round(v.currentTime*10),v.readyState>=2])).toEqual([true,true,23,true])
    if(tab==='cue-sheet') await expect(page.locator('[data-cue-row]').first()).toBeVisible()
    if(tab==='adr') await expect(page.locator('[title="Mark In here (I)"]').first()).toBeVisible()
    if(tab==='transcript') await expect(page.locator('[data-seg]').first()).toBeVisible()
    console.log('Workspace retained',tab)
  }
  await page.getByTestId('back-to-review').click()
  await expect(page.locator('[data-review-media] video')).toBeAttached()
  await expect(page.locator('[data-workspace-picture]')).toHaveCount(0)
  expect(w.writes.filter(x=>/set-current|edit-history/.test(x))).toEqual([])
})
