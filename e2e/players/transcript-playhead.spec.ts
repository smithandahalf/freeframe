import { expect, test } from '@playwright/test'
import { A, FPS, makeWorld, review, serveApi } from './workspace-world'

// Reproduce a late restore with variable heights inside the 10-second fixture.
test('restore a wrapped transcript deep in the list and keep the active line visible', async ({ page },info) => {
  const world = makeWorld()
  const step = 0.0049
  const segments = Array.from({length:2000},(_,i)=>({
    start:i*step, end:(i+1)*step, speaker:['Tess','Andy','Moderator',''][i%4],
    text: 'Dialogue ' + i + (i%3 ? '' : ' and on it goes, a long line that wraps over two or three rows of the panel, as people do when they talk at length'),
  }))
  const original = world.transcript
  world.transcript = (id:string) => ({...original(id), segments})
  await serveApi(page,world)
  await page.addInitScript(key => {
    sessionStorage.setItem(key,JSON.stringify({frame:200,num:24000,den:1001,at:1}))
  },'ff:playhead:'+A+':v3')
  await page.goto((process.env.WORKSPACE_PREFIX ?? '')+review('/transcript?version=v3&review=1'))
  const index = Math.floor((200.5/FPS)/step)
  const row = page.locator('[data-seg="'+index+'"]')
  await expect(row).toBeAttached()
  for (let i=0;i<12;i++) {
    await page.waitForTimeout(400)
    const rect = await row.evaluate(el=>{
      const box=el.closest('.ff-dock-room')!.getBoundingClientRect()
      const r=el.getBoundingClientRect()
      return {above:r.top-box.top,below:box.bottom-r.bottom}
    })
    console.log('Deep restore',info.project.name,index,i,rect)
    expect(rect.above).toBeGreaterThanOrEqual(-2)
    expect(rect.below).toBeGreaterThanOrEqual(-2)
  }
  await row.evaluate(el=>{
    const list=el.closest('.ff-dock-room')!
    list.dispatchEvent(new WheelEvent('wheel',{bubbles:true}))
    list.scrollTop=0
  })
  await expect(page.locator('[data-seg="0"]')).toBeInViewport()
  await page.setViewportSize({width:1050,height:720})
  await page.waitForTimeout(400)
  await expect(page.locator('[data-seg="0"]')).toBeInViewport()
})
