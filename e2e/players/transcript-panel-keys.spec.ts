import { test, expect, type Page } from '@playwright/test'
import { makeWorld, review, serveApi } from './transcript-world'

const row = (i:number) => '[data-seg="' + i + '"]'
async function ready(page:Page) {
  await page.waitForFunction(selector => !!document.querySelector(selector)?.getBoundingClientRect().height, row(0), {timeout:45000})
  return page.evaluate(async () => {
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
    return {
      ms: Math.round(performance.now() - (performance.getEntriesByName('open').at(-1)?.startTime ?? 0)),
      rows: document.querySelectorAll('[data-seg]').length,
      nodes: document.getElementsByTagName('*').length,
      videos: document.querySelectorAll('video').length,
      heapMB: Math.round((performance as any).memory?.usedJSHeapSize/1048576) || null
    }
  })
}
for (const baseline of [true,false]) {
  test('long transcript cold open ' + (baseline?'original':'preview'), async ({page},info) => {
    test.setTimeout(120000)
    await serveApi(page,makeWorld())
    await page.goto(review('/transcript?version=v3' + (baseline?'&baseline=1':'')),{waitUntil:'commit'})
    const m = await ready(page)
    console.log('TT398',info.project.name,baseline?'original':'preview',JSON.stringify(m))
    if (baseline) expect(m.rows).toBe(2000)
    else expect(m.rows).toBeLessThan(200)
  })
}
test('20 round trips between tools and Transcript', async ({page},info) => {
  test.setTimeout(180000)
  await serveApi(page,makeWorld())
  await page.goto(review('/transcript?version=v3'))
  await ready(page)
  for(let i=0;i<20;i++) {
    const tool = i%2 ? 'continuity':'vfx'
    await page.locator('[data-tab="'+tool+'"]').click()
    await page.waitForURL('**/'+tool+'*')
    await page.locator(row(0)).waitFor({state:'detached'})
    const tab = page.locator('[data-tab="transcript"]')
    await tab.waitFor()
    await tab.evaluate(el => el.addEventListener('click',()=>performance.mark('open'),{once:true,capture:true}))
    await tab.click()
    const m = await ready(page)
    console.log('TT398',info.project.name,'return',i+1,JSON.stringify(m))
    expect(m.rows).toBeLessThan(200)
    expect(m.videos).toBeLessThanOrEqual(2)
  }
})
test('scroll, filtering, editing, selection and playing a line', async ({page},info) => {
  await serveApi(page,makeWorld())
  await page.goto(review('/transcript?version=v3'))
  await ready(page)
  await page.locator(row(0)).evaluate(el=>{
    let p=el.parentElement
    while(p && !/auto|scroll/.test(getComputedStyle(p).overflowY)) p=p.parentElement
    if(!p) throw Error('Missing scroll parent')
    p.scrollTop=p.scrollHeight
  })
  await expect(page.locator(row(1999))).toBeAttached()
  const search=page.getByLabel('Search the transcript')
  await search.fill('Dialogue 1999')
  await expect(page.locator('[data-seg]')).toHaveCount(1)
  const last=page.locator(row(1999))
  await last.hover()
  await last.getByLabel('Edit line').click()
  await last.getByLabel('Line text').fill('Temporary unsaved text')
  await last.getByLabel('Cancel').click()
  await expect(last).toContainText('Dialogue 1999')
  await search.fill('Dialogue 1 on')
  await expect(page.locator(row(1))).toBeVisible()
  await search.fill('')
  await page.locator(row(1)).click()
  await page.keyboard.press('Shift+ArrowDown')
  await expect(page.getByLabel('Clear selection')).toBeVisible()
  await page.getByLabel('Clear selection').click()
  await page.locator(row(1)).dblclick()
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('video')).some(v=>!v.paused && v.currentTime>=3 && v.currentTime<6))
  console.log('TT398',info.project.name,'interactions passed')
})
