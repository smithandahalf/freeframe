import { test, expect } from '@playwright/test'
import { APP, START, FPS, makeWorld, review, serveApi } from './workspace-world'

test('same paused picture across live tracker controls and Review handoff', async ({page}) => {
  test.setTimeout(120000)
  const w = makeWorld()
  page.on('console', m => { if(m.type()==='error') console.log('App error', m.text().slice(0,180)) })
  await serveApi(page,w)
  page.on('pageerror',e=>console.log('Workspace error',e.message))
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
  await expect(page.locator('[data-tab="review"]')).toHaveAttribute('aria-current','page')
  await page.locator('button[data-tab="vfx"]').click()
  const selector='[data-workspace-picture] [data-stage] video'
  const picture=page.locator(selector)
  await page.waitForFunction(s=>(document.querySelector<HTMLVideoElement>(s)?.readyState ?? 0)>=2,selector)
  await expect(page.locator('[data-shot-row]').first()).toBeVisible()
  await picture.evaluate((v:HTMLVideoElement)=>{ v.pause(); v.currentTime=2.3; Object.assign(v,{workspaceOriginal:true}) })
  await expect.poll(()=>picture.evaluate((v:HTMLVideoElement)=>!v.seeking && v.currentTime>2.2)).toBe(true)
  for(const tab of ['cue-sheet','sync','opticals','adr','continuity','transcript','vfx']) {
    const before=await picture.elementHandle()
    const oldSlot=await before.evaluateHandle(v=>v.closest('[data-workspace-slot]'))
    await page.locator(tab === 'opticals' ? 'a[data-cut-view="opticals"]' : 'a[data-tab="'+tab+'"]').click()
    await page.waitForFunction(s=> !s?.isConnected,oldSlot,{timeout:12000})
    await expect(picture).toHaveCount(1)
    await expect.poll(()=>picture.evaluate((v: HTMLVideoElement)=>[('workspaceOriginal' in v),v.paused,Math.round(v.currentTime*10),v.readyState>=2])).toEqual([true,true,23,true])
    if (tab === 'sync' || tab === 'opticals') {
      await expect(page.locator('.ff-tool-head h1')).toHaveText(tab === 'sync' ? 'Cut List' : 'Opticals')
      await expect(page.locator('.ff-tool-head h1')).toBeInViewport()
    }
    const info = page.locator('.ff-tool-actions button[aria-label="About this tool"]')
    if (await info.count()) {
      const size = await info.evaluate(el => el instanceof HTMLElement ? [el.offsetWidth, el.offsetHeight] : [])
      expect(size).toEqual([32,32])
    }
    if(tab==='cue-sheet') await expect(page.locator('[data-cue-row]').first()).toBeVisible()
    if(tab==='adr') await expect(page.locator('[title="Mark In here (I)"]').first()).toBeVisible()
    if(tab==='transcript') await expect(page.locator('[data-seg]').first()).toBeVisible()
    await expect(page.locator('[data-picture-handoff]')).toHaveCount(0)
    if (tab === 'vfx' || tab === 'cue-sheet' || tab === 'adr' || tab === 'continuity') {
      const monitor = page.locator('.ff-monitor').first()
      await expect(monitor.locator('.ff-range-info')).toBeVisible()
      await monitor.getByRole('button',{name:'Zoom the bar in',exact:true}).click()
      await expect(monitor.getByTitle('The whole cut')).toHaveText('2×')
      const slider = monitor.getByRole('slider', {name:'Zoom the playbar'})
      await expect(slider).toHaveValue('1')
      await slider.fill('3')
      await expect(monitor.getByTitle('The whole cut')).toHaveText('8×')
      await monitor.getByTitle('The whole cut').click()
      await expect(slider).toHaveValue('0')
    }
    console.log('Workspace retained',tab)
  }
  await page.getByTestId('back-to-review').click()
  await expect(page.locator('[data-review-media] video')).toBeAttached()
  await expect(page).toHaveURL(/\/assets\/[^/?]+\?version=v3$/)
  if (process.env.WORKSPACE_PREFIX) expect(new URL(page.url()).pathname).toMatch(/^\/workspace-preview\//)
  await expect(page.locator('[data-workspace-picture]')).toHaveCount(0)
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('/conform'))
  await expect(page.locator('[data-tab="conform"]')).toHaveAttribute('aria-current','page')
  await expect(page.locator('[data-workspace-picture], [data-picture-handoff]')).toHaveCount(0)
  expect(w.writes.filter(x=>/set-current|edit-history/.test(x))).toEqual([])
})

test('full width tracker actions and scrollable lists on short and wide windows', async ({page},info) => {
  test.setTimeout(150000)
  const w = makeWorld()
  await serveApi(page,w)
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
  const nav=page.getByRole('navigation',{name:'Tools for this cut'})
  await expect.poll(()=>nav.locator('[data-tab]').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-tab'))))
    .toEqual(['review','vfx','cue-sheet','changes','sync','transcript','continuity','adr','conform'])
  await expect(nav.locator('[data-tab]').first()).toHaveText('Review')
  const sizes=[[1440,900],[1280,800],[900,700],[1920,1080]]
  const screenshot=async(name:string)=>{
    if(process.env.WORKSPACE_PREFIX) await page.screenshot({path:'workspace-screens/'+info.project.name+'-'+name+'.jpg',quality:80})
  }
  await page.setViewportSize({width:1440,height:900})
  await expect(page.locator('[data-review-media] video')).toBeAttached()
  await page.waitForFunction(()=> (document.querySelector<HTMLVideoElement>('[data-review-media] video')?.readyState ?? 0)>=2)
  await screenshot('review')
  for(const tab of ['vfx','cue-sheet','adr','continuity','sync','opticals','transcript']) {
    if (tab === 'opticals') {
      await page.locator('a[data-cut-view="opticals"]').click()
      await expect(page.locator('[data-cut-view="opticals"]')).toHaveAttribute('aria-current','page')
    } else {
      await nav.locator('button[data-tab="'+tab+'"],a[data-tab="'+tab+'"]').click()
    }
    await expect(nav.locator('[aria-current="page"]')).toHaveAttribute('data-tab',tab === 'opticals' ? 'sync' : tab)
    const selector:Record<string,string>={vfx:'[data-shot-row]', 'cue-sheet':'[data-cue-row]',adr:'[data-adr-row]',continuity:'.ff-work-scroll',sync:'[data-cut-row]',opticals:'[data-optical-row]',transcript:'[data-seg]'}
    await screenshot(tab+'-entry')
    await expect.soft(page.locator(selector[tab]).first()).toBeVisible()
    const table=['vfx','cue-sheet','adr','continuity'].includes(tab)
    for(const [width,height] of sizes){
      await page.setViewportSize({width,height})
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
      const metrics = await page.evaluate(table=>{
        const panel=document.querySelector<HTMLElement>(table?'.ff-work-scroll':'.ff-trans-split > :last-child, .ff-work-split .ff-dock-room')!
        const actions=document.querySelector<HTMLElement>('.ff-work-actions')
        const stage=document.querySelector<HTMLElement>('[data-workspace-picture] [data-stage]')!
        const box=panel.getBoundingClientRect()
        const first=panel.querySelector('tbody tr,[data-cut-row],[data-optical-row],[data-seg]')
        return {top:Math.round(box.top),bottom:Math.round(box.bottom), list:Math.round(box.height), picture:Math.round(stage.getBoundingClientRect().height),
          row:first?.clientHeight, controls:actions?.clientWidth, overflow:actions?actions.scrollWidth-actions.clientWidth:0,
          width:panel.clientWidth, full:panel.scrollWidth, page:document.documentElement.scrollWidth}
      },table)
      console.log('FIT',info.project.name,tab,width,JSON.stringify(metrics))
      await screenshot(tab+'-'+width)
      if (tab === 'sync') {
        const controls = page.locator('.ff-sync-split .ff-edit-controls')
        const clip = await controls.getByRole('button', { name: 'Clip info' }).boundingBox()
        const zoom = await controls.getByRole('slider', { name: 'Zoom the playbar' }).boundingBox()
        expect(clip).toBeTruthy()
        expect(zoom).toBeTruthy()
        expect.soft(zoom!.x).toBeGreaterThan(clip!.x + clip!.width)
        expect.soft(Math.abs(zoom!.y + zoom!.height / 2 - clip!.y - clip!.height / 2)).toBeLessThan(2)
      }
      if(tab==='adr') expect.soft(metrics.row).toBeLessThan(100)
      expect.soft(metrics.overflow).toBeLessThanOrEqual(2)
      if(metrics.controls) expect.soft(metrics.controls).toBeGreaterThan(width*0.7)
      if(tab==='opticals'||tab==='sync') expect.soft(metrics.width).toBeLessThanOrEqual(width*0.50)
      expect.soft(metrics.list).toBeGreaterThan(150)
      expect.soft(metrics.picture).toBeGreaterThan(85)
      expect.soft(metrics.bottom).toBeLessThanOrEqual(height+2)
      expect.soft(metrics.page).toBeLessThanOrEqual(width+1)
    }
  }
})

test('list width follows the tool, preserves the picture and resets', async ({page}) => {
  test.setTimeout(90000)
  await page.setViewportSize({width:1440,height:900})
  await serveApi(page,makeWorld())
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
  await page.locator('button[data-tab="sync"]').click()
  const grip = page.locator('.ff-list-divider')
  const width = () => grip.evaluate(el => Math.round(el.nextElementSibling!.getBoundingClientRect().width))
  await expect(grip).toBeVisible()
  const picture = page.locator('[data-workspace-picture] [data-stage] video')
  await expect.poll(() => picture.evaluate((v:HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2)
  const video = await picture.elementHandle()
  // WebKit briefly seeks 1.5 ms ahead during its initial redraw. Require
  // the exact starting time on both sides of the drag after that seek.
  const settledTime = () => video.evaluate((v: HTMLVideoElement) =>
    v.isConnected && v.paused && !v.seeking ? v.currentTime : -1)
  await page.locator('[data-cut-row="2"]').click()
  let time = -1
  await expect.poll(async () => {
    time = await settledTime()
    return time
  }).toBeCloseTo(18.5 / FPS, 6)
  const initial = await width()
  const box = (await grip.boundingBox())!
  await page.mouse.move(box.x+6,box.y+40)
  await page.mouse.down()
  await page.mouse.move(box.x-74,box.y+40,{steps:5})
  await page.mouse.up()
  await expect.poll(width).toBe(initial+80)
  await expect.poll(settledTime).toBe(time)
  await page.locator('a[data-tab="transcript"]').click()
  await expect(page.locator('.ff-trans-split')).toBeVisible()
  expect(await width()).not.toBe(initial+80)
  await page.locator('a[data-tab="sync"]').click()
  await expect(page.locator('.ff-sync-split')).toBeVisible()
  await expect.poll(width).toBe(initial+80)
  const saved = () => page.evaluate(() => localStorage.getItem('ff.workspace.list.sync'))
  const preference = await saved()
  const pictureBefore = await picture.elementHandle()
  await grip.dblclick()
  await expect(page.locator('nav[data-list-focus="sync"]')).toBeVisible()
  await expect.poll(width).toBeGreaterThan(initial+80)
  await expect(picture).toBeVisible()
  expect(await picture.evaluate((v, before) => v === before, pictureBefore)).toBe(true)
  await grip.dblclick()
  await expect.poll(width).toBe(initial+80)
  expect(await saved()).toBe(preference)
  await grip.dblclick({modifiers:['Alt']})
  await expect.poll(width).toBe(initial)
  await page.setViewportSize({width:800,height:800})
  await expect(grip).toBeHidden()
})

test('Review remembers an explicitly opened or closed sidebar across reloads and tools', async ({page}) => {
  await page.setViewportSize({width:1440,height:900})
  await serveApi(page,makeWorld())
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
  const toggle = page.getByTitle('Toggle sidebar',{exact:true})
  await expect(toggle).toHaveAttribute('aria-expanded','true')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded','false')
  await page.locator('button[data-tab="sync"]').click()
  await page.locator('a[data-cut-view="opticals"]').click()
  await expect(page.locator('[data-optical-row]').first()).toBeVisible()
  await page.locator('a[data-cut-view="sync"]').click()
  await expect(page.locator('[data-cut-row]').first()).toBeVisible()
  await page.getByTestId('back-to-review').click()
  await expect(toggle).toHaveAttribute('aria-expanded','false')
  await page.reload()
  await expect(toggle).toHaveAttribute('aria-expanded','false')
  await toggle.click()
  await page.reload()
  await expect(toggle).toHaveAttribute('aria-expanded','true')
})

test('full-width Review animates and shared trackers can keep playing', async ({page}) => {
  test.setTimeout(60000)
  await page.setViewportSize({width:1440,height:900})
  await page.emulateMedia({reducedMotion:'no-preference'})
  await serveApi(page,makeWorld())
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
  const panel = page.getByTitle('Toggle sidebar',{exact:true})
  await expect(panel).toBeVisible()
  if (await panel.getAttribute('aria-expanded') === 'true') await panel.click()
  await page.waitForFunction(() => (document.querySelector<HTMLVideoElement>('[data-review-media] video')?.readyState ?? 0) >= 2)
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      if (!document.querySelector('[data-picture-handoff="moving"]')) return
      document.body.dataset.sawMove = 'yes'
      observer.disconnect()
    })
    observer.observe(document.body,{subtree:true,attributes:true,attributeFilter:['data-picture-handoff']})
  })
  await page.locator('button[data-tab="sync"]').click()
  await expect(page.locator('body')).toHaveAttribute('data-saw-move','yes',{timeout:10000})
  await expect(page.locator('[data-picture-handoff]')).toHaveCount(0)
  const player = page.locator('[data-workspace-slot] [data-stage] video')
  const toggle = page.getByRole('button',{name:'Keep playing',exact:true})
  await expect(toggle).toHaveAttribute('aria-pressed','true')
  await player.evaluate(async (v:HTMLVideoElement) => {
    v.muted = true
    await v.play()
    v.addEventListener('pause', () => { v.dataset.interrupted = 'yes' })
    v.dataset.original = 'yes'
  })
  await page.locator('a[data-tab="transcript"]').click()
  await expect(page.locator('[data-seg]').first()).toBeVisible()
  await expect(page.locator('[data-picture-handoff]')).toHaveCount(0)
  await expect(player).toHaveAttribute('data-original','yes')
  const time = await player.evaluate((v:HTMLVideoElement)=>v.currentTime)
  await expect.poll(()=>player.evaluate((v:HTMLVideoElement)=>v.currentTime)).toBeGreaterThan(time)
  await expect(player).not.toHaveAttribute('data-interrupted','yes')
  await toggle.click()
  await page.locator('a[data-tab="vfx"]').click()
  await expect(page.locator('[data-shot-row]').first()).toBeVisible()
  await expect(toggle).toHaveAttribute('aria-pressed','false')
  await expect.poll(()=>player.evaluate((v:HTMLVideoElement)=>v.paused)).toBe(true)
  const zoom = page.locator('.ff-monitor .ff-playbar-zoom').first()
  await expect(zoom).toBeVisible()
  expect(await zoom.evaluate(el=>Math.abs(el.parentElement!.getBoundingClientRect().right-el.getBoundingClientRect().right))).toBeLessThan(24)
})

test('one playing decoder from Review through Cut List and Changes and back', async ({page}) => {
  test.setTimeout(60000)
  const w = makeWorld()
  await serveApi(page,w)
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
  const main = '[data-review-media] video[data-workspace-key]'
  await page.waitForFunction(s => (document.querySelector<HTMLVideoElement>(s)?.readyState ?? 0)>=2, main)
  await page.locator(main).evaluate(async (v: HTMLVideoElement) => {
    v.muted = true
    v.playbackRate = 0.5
    v.dataset.original = 'true'
    await v.play()
    // Establish the muted source after WebKit has started playback at 0.5x.
    v.muted = true
    v.addEventListener('pause',()=>{v.dataset.halted='true'})
    v.addEventListener('emptied',()=>{v.dataset.halted='true'})
  })
  await expect.poll(()=>page.locator(main).evaluate((v:HTMLVideoElement)=>v.muted && !v.paused && v.playbackRate === .5)).toBe(true)
  for (const [tool, target] of [
    ['sync','[data-workspace-slot] video[data-workspace-key]'],
    ['changes','[data-twin="current"] video'],
    ['review',main],
  ]) {
    await page.locator('[data-tab="'+tool+'"]').click()
    const v = page.locator(target)
    await expect(v).toHaveAttribute('data-original','true')
    await expect(page.locator('[data-picture-handoff]')).toHaveCount(0)
    const t = await v.evaluate((v:HTMLVideoElement)=>v.currentTime)
    await expect.poll(()=>v.evaluate((v:HTMLVideoElement)=>v.currentTime)).toBeGreaterThan(t)
    await expect(v).not.toHaveAttribute('data-halted','true')
    expect(await v.evaluate((v:HTMLVideoElement)=>v.muted), 'Mute on '+tool).toBe(true)
  }
})


test('Gang joins an inherited player on repeated visits without restarting the lead', async ({page}) => {
  test.setTimeout(90000)
  await serveApi(page,makeWorld({linkedMap:true,changeRows:4}))
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
  const reviewVideo = page.locator('[data-review-media] video[data-workspace-key]')
  await expect.poll(()=>reviewVideo.evaluate((v:HTMLVideoElement)=>v.readyState)).toBeGreaterThanOrEqual(2)
  await reviewVideo.evaluate((v:HTMLVideoElement)=>{
    v.muted=true
    v.dataset.original='true'
  })
  for(let visit=0; visit<3; visit++) {
    await reviewVideo.evaluate(async (v:HTMLVideoElement)=>{
      v.currentTime=0.5
      await v.play()
    })
    await expect.poll(()=>reviewVideo.evaluate((v:HTMLVideoElement)=>v.currentTime)).toBeGreaterThan(0.7)
    await page.locator('button[data-tab="changes"]').click()
    const lead=page.locator('[data-twin="current"] video')
    await expect(lead).toHaveAttribute('data-original','true')
    await expect.poll(()=>page.evaluate(()=>{
      const old=document.querySelector<HTMLVideoElement>('[data-twin="previous"] video')
      const live=document.querySelector<HTMLVideoElement>('[data-twin="current"] video')
      return !!old && !!live && old.readyState>=2 && !old.paused && !live.paused &&
        !old.seeking && !live.seeking && Math.abs(old.currentTime-live.currentTime)<0.1
    }),{timeout:7000}).toBe(true)
    await page.locator('[data-tab="review"]').click()
    await expect(reviewVideo).toHaveAttribute('data-original','true')
    await expect(page.locator('[data-twin] video')).toHaveCount(0)
    await expect(page.locator('video[data-workspace-key]')).toHaveCount(1)
    expect(await reviewVideo.evaluate((v:HTMLVideoElement)=>!v.paused && v.muted)).toBe(true)
    await reviewVideo.evaluate((v:HTMLVideoElement)=>v.pause())
  }
})

test('compare another file, restore it on reload and keep Review on the right asset',async ({page})=>{
  const w = makeWorld({withPeer:true})
  await serveApi(page,w)
  await page.setViewportSize({width:1440,height:900})
  await page.goto((process.env.WORKSPACE_PREFIX ?? '')+review('?version=v3'))
  await page.getByTitle('Compare versions',{exact:true}).click()
  await page.getByTitle('Compare another project video').click()
  await page.getByRole('button',{name:'Alternate cut.mov'}).click()
  await page.getByRole('button',{name:'Compare v1',exact:true}).click()
  await expect(page).toHaveURL(/peer=alternate/)
  await expect.poll(()=>w.requests.some(r=>r.includes('/assets/alternate/stream?version_id=peer-v1'))).toBe(true)
  await page.reload()
  await expect(page.getByTitle('Compare another project video')).toContainText('Alternate cut.mov')
  await page.getByRole('button',{name:'Close compare'}).click()
  await expect(page).not.toHaveURL(/peer=/)
  await expect(page.locator('[data-review-media]')).toHaveAttribute('data-picture-version','v3')
})

test('unmatched version opens Continuity setup without another version’s rows',async ({page})=>{
  await serveApi(page,makeWorld())
  await page.goto((process.env.WORKSPACE_PREFIX ?? '')+review('?version=v4'))
  await page.locator('button[data-tab="continuity"]').click()
  await expect(page.getByText(/no matching scene sheet/)).toBeVisible()
  await expect(page.getByText('Propose rows',{exact:true})).toHaveCount(0)
  await expect(page.locator('[data-picture-handoff]')).toHaveCount(0)
})

for (const [kind, id, text] of [
  ['cue-sheet', 'cue-1M3', '1M3'],
  ['vfx', 'NL104_020_010', 'NL104_020_010'],
] as const) {
  test('Review shot info focuses a specific overlapping row in ' + kind, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await serveApi(page, makeWorld())
    await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
    await page.waitForFunction(() => (document.querySelector<HTMLVideoElement>('[data-review-media] video')?.readyState ?? 0) >= 2)
    await page.getByRole('button', { name: 'Shot info', exact: true }).click()
    await page.locator('[data-review-media] video').evaluate((v: HTMLVideoElement) => {
      v.pause()
      v.currentTime = 4.19
    })
    const overlay = page.locator('[data-shot-info]')
    await expect(overlay.locator('[data-active-entry]')).toHaveCount(4)
    await overlay.getByRole('button', { name: new RegExp(text) }).click()
    await expect(page.locator('[data-collab-row="' + id + '"]')).toBeInViewport()
    const bar = page.locator('.ff-monitor .ff-edit-bar')
    await expect(bar.locator('button[data-selected]')).toHaveCount(1)
    await expect.poll(async () => Number(await bar.getAttribute('data-zoom'))).toBeGreaterThan(1)
    const video = page.locator('[data-workspace-picture] video').first()
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused && Math.abs(v.currentTime - 4.19) < .06)).toBe(true)
    const zoom = page.getByRole('slider', {name: 'Zoom the playbar'})
    await zoom.fill('2')
    await zoom.focus()
    await zoom.press('ArrowRight')
    await expect(bar).toHaveAttribute('data-zoom', '8')
    const frame = () => video.evaluate((v: HTMLVideoElement) =>
      v.paused && !v.seeking ? Math.floor(v.currentTime * 24000 / 1001) : -1)
    // Overlapping rows: the selected one wins even when a different one starts first.
    await page.keyboard.press('o')
    await expect.poll(frame).toBe(kind === 'vfx' ? 131 : 119)
    await page.keyboard.press('i')
    await expect.poll(frame).toBe(96)
    const from = async () => Number(await bar.getAttribute('data-view-start'))
    const initial = await from()
    const wheel = (deltaX: number, deltaY = 0) => bar.evaluate((el, d) =>
      el.dispatchEvent(new WheelEvent('wheel', { ...d, cancelable: true, bubbles: true })), { deltaX, deltaY })
    expect(await wheel(180)).toBe(false)
    await expect.poll(from).toBeGreaterThan(initial)
    expect(await wheel(-50000)).toBe(false)
    await expect.poll(from).toBe(0)
    expect(await wheel(-120)).toBe(false)
    expect(await wheel(0, 120)).toBe(true)
    expect(await frame()).toBe(96)
    await expect(zoom).toBeFocused()
    const overview = page.getByRole('slider', { name: 'Pan timeline' })
    const box = await overview.boundingBox()
    if (!box) throw new Error('Timeline overview missing')
    await page.mouse.move(box.x + box.width / 16, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.65, box.y + box.height / 2, {steps: 8})
    await page.mouse.up()
    await expect.poll(from).toBeGreaterThan(initial)
    expect(await frame()).toBe(96)
    await overview.focus()
    await page.keyboard.press('Space')
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(false)
    await expect.poll(from).toBeGreaterThan(0)
    await page.keyboard.press('Space')
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.locator('.ff-monitor').getByRole('button', { name: 'Quick Look', exact: true }).click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.locator('a[data-tab="sync"]').click()
    const strip = page.locator('[data-fit-shot]')
    await expect.poll(async () => Number(await strip.getAttribute('data-zoom'))).toBeGreaterThan(1)
    await page.getByRole('button', { name: 'Whole cut', exact: true }).last().click()
    await expect(strip).toHaveAttribute('data-zoom', '1')
    await page.locator('[data-cut-row="2"]').click()
    await expect(strip).toHaveAttribute('data-fit-shot', '2')
    await expect(strip.locator('[data-current-cut="2"]')).toContainText('Cut 3')
    await expect.poll(async () => Number(await strip.getAttribute('data-zoom'))).toBeGreaterThan(1)
  })
}

test('Transcript opens on both sides of a silent gap without seeking', async ({ page }) => {
  const w = makeWorld()
  const original = w.transcript
  w.transcript = id => ({
    ...original(id),
    segments: Array.from({length: 2000}, (_, i) => {
      const start = i < 1000 ? i * 0.003 : 6 + (i - 1000) * 0.003
      return { start, end: start + 0.002, speaker: 'ASTRID', text: 'Line ' + i + ' with wrapping dialogue. '.repeat(6) }
    }),
  })
  await serveApi(page, w)
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
  const media = page.locator('[data-review-media] video')
  const expectCountdown = async () => {
    const line = page.locator('[data-seg="1000"] [data-gap-countdown]')
    await expect(line).toBeInViewport()
    await expect.poll(() => line.evaluate(el => {
      const dot = el.nextElementSibling
      if (!dot) return false
      const rect = el.getBoundingClientRect()
      const color = getComputedStyle(el).backgroundColor
      return color === getComputedStyle(dot).backgroundColor &&
        color !== 'rgba(0, 0, 0, 0)' && color !== 'transparent' &&
        rect.width > 20 && Math.abs(rect.height - 1) < 0.1 && getComputedStyle(el).opacity === '0.8'
    })).toBe(true)
  }
  await page.waitForFunction(() => (document.querySelector<HTMLVideoElement>('[data-review-media] video')?.readyState ?? 0) >= 2)
  await media.evaluate((v: HTMLVideoElement) => { v.pause(); v.currentTime = 4.5 })
  await expect.poll(() => media.evaluate((v: HTMLVideoElement) => !v.seeking && v.currentTime > 4.4)).toBe(true)
  const toggle = page.getByTitle('Toggle sidebar', {exact:true})
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
  await page.locator('button[aria-pressed]').filter({hasText:/^Transcript$/}).first().click()
  await expectCountdown()
  await expect(page.locator('[data-seg][data-selected]')).toHaveCount(0)
  await page.locator('button[data-tab="transcript"]').click()
  await expect(page.locator('[data-dialogue-gap]')).toHaveText('Next line in 2s')
  await expectCountdown()
  for (const i of [999,1000]) await expect(page.locator('[data-seg="' + i + '"]')).toBeInViewport()
  const video = page.locator('[data-workspace-slot] [data-stage] video')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused && Math.abs(v.currentTime - 4.5) < 0.05)).toBe(true)
  await page.keyboard.press('ArrowDown')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => Math.abs(v.currentTime - 6) < 0.08)).toBe(true)
})

test('Picture Changes cycles in place through both monitors, compact desk and saved split', async ({page}) => {
  await page.setViewportSize({ width:1440, height:900 })
  await serveApi(page, makeWorld({changeRows:72,linkedMap:true}))
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
  await page.locator('button[data-tab="changes"]').click()
  const list = page.locator('.ff-changes-list')
  const height = () => list.evaluate(el => el.clientHeight)
  await expect(page.getByRole('group',{name:'Picture changes layout'})).toHaveCount(0)
  const cycle = page.locator('nav [data-cycle-view]')
  await expect(cycle).toHaveCount(1)
  const earlier = page.getByLabel('Earlier cut', {exact:true})
  const later = page.getByLabel('Later cut', {exact:true})
  const widthOf = async (el: typeof earlier) => el.evaluate(node => node.getBoundingClientRect().width)
  expect(await widthOf(earlier)).toBeGreaterThan(500)
  await expect(page.locator('.ff-cut-comparison label span')).toHaveText(['Earlier', 'Later'])
  expect(Math.abs(await widthOf(earlier) - await widthOf(later))).toBeLessThan(2)
  await expect(list.locator('tbody tr')).toHaveCount(72)
  const current = page.locator('[data-twin="current"] video')
  await current.evaluate(el => el.setAttribute('data-mounted','yes'))
  const balanced = await height()
  const previous = page.locator('[data-twin="previous"] video')
  await previous.evaluate(el => el.setAttribute('data-mounted','yes'))
  await cycle.click()
  await expect(page.locator('.ff-change-monitors[data-ff-focus]')).toHaveCount(1)
  await expect(cycle).toHaveAccessibleName('Focus list')
  await cycle.click()
  await expect.poll(height).toBeGreaterThan(balanced)
  await expect(cycle).toHaveAccessibleName('Restore layout')
  await expect(list.locator('tbody tr').first().locator('td')).toHaveCount(9)
  expect(await list.locator('tbody tr').first().evaluate(el=>el.clientHeight)).toBeLessThanOrEqual(26)
  const map = page.locator('.ff-pair svg[role="img"]').first()
  await expect(map).toBeVisible()
  for (const width of [1440, 900, 1280, 1440]) {
    await page.setViewportSize({width, height:900})
    await expect.poll(async () => {
      const picture = await current.boundingBox(), lanes = await map.boundingBox()
      return !!picture && !!lanes && picture.x + picture.width <= lanes.x &&
        lanes.x + lanes.width <= width && lanes.width > 160 && Math.abs(picture.y - lanes.y) < 110
    }).toBe(true)
  }
  await expect(previous).toHaveAttribute('data-mounted','yes')
  const y = await current.evaluate(el => el.getBoundingClientRect().top)
  await list.evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(list.locator('tbody tr').last()).toBeInViewport()
  await expect(list.locator('thead th').first()).toBeInViewport()
  await expect(current).toHaveAttribute('data-mounted','yes')
  expect(await current.evaluate(el => el.getBoundingClientRect().top)).toBe(y)
  await cycle.click()
  await expect.poll(height).toBe(balanced)
  await expect(cycle).toHaveAccessibleName('Focus picture')
  await expect(previous).toHaveAttribute('data-mounted','yes')
  await expect(current).toHaveAttribute('data-mounted','yes')
})

test('VFX follows a running film and only enters shot playback on deliberate selection', async ({page}) => {
  test.setTimeout(60000)
  await page.setViewportSize({width:1440,height:900})
  await serveApi(page,makeWorld())
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
  await page.locator('button[data-tab="sync"]').click()
  const selector = '[data-workspace-slot] [data-stage] video'
  const video = page.locator(selector)
  await page.waitForFunction(s => (document.querySelector<HTMLVideoElement>(s)?.readyState ?? 0) >= 2, selector)
  await video.evaluate(async (v:HTMLVideoElement) => {
    localStorage.setItem('ff:vfx-preview-loop','1')
    localStorage.setItem('ff:vfx-preview-muted','1')
    v.dataset.original = 'true'
    v.muted = true
    v.currentTime = 0.25
    await v.play()
  })
  await page.locator('a[data-tab="vfx"]').click()
  const mini = page.locator('[data-inline-shot]')
  await expect(video).toHaveAttribute('data-original','true')
  const row = page.locator('[data-collab-row="NL104_010_010"]')
  await expect(row).toHaveAttribute('data-current','')
  await expect(mini).toHaveCount(0)
  await expect.poll(() => video.evaluate((v:HTMLVideoElement) => !v.paused && v.currentTime > 2.6)).toBe(true)
  await expect(row).not.toHaveAttribute('data-current','')
  await row.getByText('NL104_010_010',{exact:true}).click()
  await expect(page.locator('.ff-shot-nav')).toContainText('NL104_010_010')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(mini.getByTitle('Loop (L)')).toHaveAttribute('aria-pressed','true')
  await expect(video).toHaveAttribute('data-original','true')
  const runningFrame = () => video.evaluate((v:HTMLVideoElement) => v.paused || v.seeking ? -1 : v.currentTime * 24000/1001)
  await expect.poll(runningFrame).toBeGreaterThan(42)
  await expect.poll(async () => { const n = await runningFrame(); return n >= 18 && n < 38 }).toBe(true)
  await page.keyboard.press('l')
  await expect(mini.getByTitle('Loop (L)')).toHaveAttribute('aria-pressed','false')
  await page.keyboard.press('o')
  await expect.poll(() => video.evaluate((v:HTMLVideoElement) => v.paused && Math.floor(v.currentTime * 24000/1001))).toBe(59)
  const nav = page.locator('.ff-shot-nav')
  const next = nav.getByRole('button', {name:'Next shot', exact:true})
  const prev = nav.getByRole('button', {name:'Previous shot', exact:true})
  const geometry = () => Promise.all([prev, next, nav.getByLabel('Quick Look'), mini.getByTitle('Replay (R)')].map(b => b.boundingBox()))
  const initial = await geometry()
  await next.click()
  await expect(nav).toContainText('NL104_010_020')
  await expect.poll(runningFrame).toBeGreaterThanOrEqual(72)
  expect(await geometry()).toEqual(initial)
  // Switch while a shot is still opening. A stale loop must not win.
  await next.click()
  await prev.click()
  await expect(nav).toContainText('NL104_010_020')
  await expect.poll(async () => { const n = await runningFrame(); return n >= 72 && n < 110 }).toBe(true)
  expect(await geometry()).toEqual(initial)
  await page.keyboard.press('ArrowUp')
  await expect(nav).toContainText('NL104_010_010')
  await expect.poll(async () => { const n = await runningFrame(); return n >= 18 && n < 60 }).toBe(true)
  // A stuck seek reports its requested time indefinitely. A fresh stream
  // clears the simulated fault. The original video must still be in place.
  await video.evaluate((v: HTMLVideoElement) => {
    // The shot fence removes its own seeking getter as the stream reopens.
    // Keep the simulated stall on this video through that transition too.
    const proto = HTMLVideoElement.prototype
    const previous = Object.getOwnPropertyDescriptor(proto, 'seeking')
    const read = previous?.get ?? Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'seeking')!.get!
    Object.defineProperty(proto, 'seeking', {
      configurable: true,
      get(this: HTMLVideoElement) { return this === v || read.call(this) },
    })
    Object.defineProperty(v, 'seeking', {configurable:true, get:() => true})
    v.addEventListener('loadedmetadata', () => {
      if (previous) Object.defineProperty(proto, 'seeking', previous)
      else Reflect.deleteProperty(proto, 'seeking')
      Reflect.deleteProperty(v, 'seeking')
      v.dataset.recovered = 'yes'
    }, {once:true})
  })
  await next.click()
  await expect(video).toHaveAttribute('data-recovered','yes',{timeout:12000})
  await expect.poll(async () => { const n = await runningFrame(); return n >= 72 && n < 110 },{timeout:8000}).toBe(true)
  expect(await geometry()).toEqual(initial)
  await page.keyboard.press('Escape')
  await expect(mini).toHaveCount(0)
  await expect(video).toHaveAttribute('data-original','true')
  await expect(page.locator('.ff-monitor .ff-edit-bar')).toBeVisible()
})

test('Review overlay jumps to a tracker start without leaving Review', async ({page}) => {
  await serveApi(page,makeWorld())
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
  const media = page.locator('[data-review-media] video')
  await expect.poll(() => media.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(1)
  await page.getByRole('button', {name:'Shot info',exact:true}).click()
  const frame = () => media.evaluate((v: HTMLVideoElement) =>
    v.paused && !v.seeking ? Math.floor(v.currentTime * 24000 / 1001) : -1)
  for (const [name, n] of [['Next VFX start',18],['Next Music start',84],['Previous VFX start',72]] as const) {
    await page.getByRole('button',{name,exact:true}).click()
    await expect.poll(frame).toBe(n)
  }
})

test('Ganged change map zoom controls both bars without seeking', async ({page}) => {
  await serveApi(page,makeWorld({linkedMap:true,changeRows:4}))
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
  await page.locator('button[data-tab="changes"]').click()
  const zoom = page.getByRole('slider',{name:/Zoom the change map/})
  await expect(zoom).toBeVisible()
  const pair = page.locator('[data-bar-span]')
  await expect.poll(() => pair.evaluateAll(nodes => nodes.filter(n => Number(n.getAttribute('data-bar-span')) > 0).length)).toBe(2)
  const parked = () => page.locator('[data-twin] video').evaluateAll(nodes => nodes.map(n => Math.floor((n as HTMLVideoElement).currentTime * 24)))
  const before = await parked()
  await zoom.fill('4')
  const bars = page.locator('[data-linked-bar]')
  await expect(bars).toHaveCount(2)
  const gang = page.getByRole('button', {name:'Gang',exact:true})
  await gang.click()
  await expect(bars).toHaveCount(0)
  await gang.click()
  await expect(bars).toHaveCount(2)
  await zoom.fill('0')
  await expect(bars).toHaveCount(0)
  expect(await parked()).toEqual(before)
})

test('Shift-drag marks without seeking or recentering either cut', async ({page}) => {
  await serveApi(page,makeWorld({linkedMap:true,changeRows:4,mapFrames:2400}))
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
  await page.locator('button[data-tab="changes"]').click()
  await page.getByRole('slider',{name:/Zoom the change map/}).fill('4')
  const bars = page.locator('[data-linked-bar]')
  await expect(bars).toHaveCount(2)
  const map = page.getByRole('img',{name:'Changes between the two cuts'})
  const marks = map.locator('rect[stroke-dasharray]')
  const clear = page.getByRole('button',{name:'Clear range'})
  const videos = page.locator('[data-twin] video')
  await expect.poll(()=>videos.evaluateAll(nodes=>nodes.filter(n=>{
    const v = n as HTMLVideoElement
    return v.readyState>=2 && v.paused && !v.seeking
  }).length)).toBe(2)
  const position = async () => ({
    times: await videos.evaluateAll(nodes=>nodes.map(n=>(n as HTMLVideoElement).currentTime)),
    ticks: await map.locator('path').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('d'))),
  })
  const before = await position()
  for (const [target,from,to] of [[map,.18,.35],[bars.first(),.8,.3],[bars.last(),.22,.75]] as const) {
    const r = (await target.boundingBox())!
    const y = r.y + r.height * (target===map ? .86 : .5)
    await page.keyboard.down('Shift')
    await page.mouse.move(r.x+from*r.width,y)
    await page.mouse.down()
    expect(await position()).toEqual(before)
    await page.mouse.move(r.x+to*r.width,y,{steps:8})
    await expect(marks).toHaveCount(2)
    expect(await position()).toEqual(before)
    await page.mouse.up()
    await page.keyboard.up('Shift')
    await expect(clear).toBeEnabled()
    expect(await position()).toEqual(before)
    await clear.click()
    await expect(marks).toHaveCount(0)
    expect(await position()).toEqual(before)
  }
})

test('manual tracker zoom stays local to its tool across switches and reloads', async ({page}) => {
  await page.setViewportSize({width:1440,height:900})
  await serveApi(page,makeWorld())
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
  const slider = page.getByRole('slider', {name:'Zoom the playbar'})
  const bar = page.locator('.ff-monitor .ff-edit-bar')
  await page.locator('button[data-tab="cue-sheet"]').click()
  await slider.fill('3')
  await expect(bar).toHaveAttribute('data-zoom', '8')
  await expect(bar.locator('.ff-frame-ruler i').first()).toBeVisible()
  await page.locator('a[data-tab="vfx"]').click()
  await expect(slider).toHaveValue('0')
  await slider.fill('2')
  await page.locator('a[data-tab="cue-sheet"]').click()
  await expect(slider).toHaveValue('3')
  await page.reload()
  await expect(slider).toHaveValue('3')
  await slider.fill('0')
  await expect(bar.locator('.ff-frame-ruler')).toHaveCount(0)
})

test('tracker zoom shortcuts, gap navigation and sync controls', async ({page}) => {
  test.setTimeout(90000)
  await page.setViewportSize({width:1308,height:810})
  await serveApi(page, makeWorld())
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
  const reviewTrack = page.locator('[data-review-timeline]')
  await page.waitForFunction(() => (document.querySelector<HTMLVideoElement>('[data-review-media] video')?.readyState ?? 0) >= 2)
  await page.keyboard.press('=')
  await expect(reviewTrack).toHaveAttribute('data-review-timeline','2')
  await page.keyboard.press('0')
  await expect(reviewTrack).toHaveAttribute('data-review-timeline','1')
  await page.locator('button[data-tab="vfx"]').click()
  const badge = page.getByRole('button',{name:/AAF picture sync/})
  const chip = badge.getByText('AAF', {exact:true})
  await expect(chip).toBeVisible()
  await expect(chip).toHaveCSS('font-size','10px')
  expect((await chip.boundingBox())!.height).toBeLessThanOrEqual(20)
  await badge.click()
  await page.getByRole('button',{name:'Set by hand'}).click()
  await expect(page.getByLabel('Picture offset in frames')).toHaveValue('0')
  await page.keyboard.press('Escape')
  await expect(page.getByLabel('Picture offset in frames')).toHaveCount(0)
  const video = page.locator('[data-workspace-slot] [data-stage] video')
  for (const kind of ['shot','cue']) {
    if (kind === 'cue') await page.locator('a[data-tab="cue-sheet"]').click()
    const monitor = page.locator('.ff-monitor')
    const bar = monitor.locator('.ff-edit-bar')
    await expect(bar).toBeVisible()
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(0)
    await video.evaluate((v: HTMLVideoElement) => {v.pause(); v.currentTime = 9.95})
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(9.9)
    await expect(monitor.getByText('Between entries')).toBeVisible()
    await expect(monitor.getByTitle('Reel timecode')).toBeVisible()
    const slider = monitor.getByRole('slider',{ name:'Zoom the playbar' })
    // Smooth rail, with snapping and keyboard control still available.
    expect(await slider.evaluate(el => el.parentElement?.childElementCount)).toBe(1)
    await slider.focus()
    await page.keyboard.press('ArrowRight')
    await expect(bar).toHaveAttribute('data-zoom','2')
    await page.keyboard.press('ArrowLeft')
    await expect(bar).toHaveAttribute('data-zoom','1')
    await page.keyboard.press('Shift+Equal')
    await expect(bar).toHaveAttribute('data-zoom','2')
    await page.keyboard.press('-')
    await expect(bar).toHaveAttribute('data-zoom','1')
    await expect(monitor.getByRole('button',{name:'Next '+kind,exact:true})).toBeEnabled()
    const previous = monitor.getByRole('button',{name:'Previous '+kind,exact:true})
    const before = await previous.boundingBox()
    await previous.click()
    if (kind === 'shot') {
      const mini = page.locator('[data-inline-shot]')
      // Shot 030 starts inside 020. Previous follows the latest In, as for cues.
      await expect(page.locator('.ff-shot-nav')).toContainText('NL104_020_030')
      expect(await previous.boundingBox()).toEqual(before)
      await page.keyboard.press('=')
      await expect(mini.locator('[data-shot-zoom]')).toHaveAttribute('data-shot-zoom','2')
      await page.keyboard.press('0')
      await expect(mini.locator('[data-shot-zoom]')).toHaveAttribute('data-shot-zoom','1')
      await page.keyboard.press('Escape')
      await expect(mini).toHaveCount(0)
    } else {
      await expect.poll(() => video.evaluate((v: HTMLVideoElement) => Math.floor(v.currentTime * 24000/1001))).toBe(180)
      expect(await previous.boundingBox()).toEqual(before)
    }
  }
  await page.locator('a[data-tab="changes"]').click()
  await expect(page.getByLabel('Earlier cut')).toBeVisible()
  await expect(page.locator('.ff-tool-head a').filter({hasText:/VFX tracker|Music cue sheet/})).toHaveCount(0)
})

test('tracker filter strip keeps comparison selection separate from local filters', async ({page}) => {
  await page.setViewportSize({width:1308, height:810})
  const w = makeWorld({trackerFilters:true})
  await serveApi(page,w)
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
  await page.locator('button[data-tab="vfx"]').click()
  for (const tool of ['vfx','cue-sheet']) {
    if (tool === 'cue-sheet') await page.locator('a[data-tab="cue-sheet"]').click()
    const strip = page.locator('.ff-filter-strip')
    const compare = strip.getByLabel('Compare this cut with')
    await expect(compare).toHaveValue('c2')
    const change = strip.getByRole('button',{name:'Change filters'})
    await expect(change).toContainText('1 changed')
    await change.click()
    const menu = page.getByRole('dialog',{name:'Changes since comparison cut'})
    await menu.getByText(/no longer in the cut/).click()
    await expect(menu.getByText('Previous entry')).toBeVisible()
    await menu.getByRole('button',{name:/1 (shot|cue) changed/}).click()
    await expect(menu).toHaveCount(0)
    await strip.getByLabel('Filter by reel').selectOption('2')
    if (tool === 'vfx') await strip.getByLabel('Filter by shot status').selectOption('Approved')
    await strip.getByRole('button',{name:'Clear filters'}).click()
    await expect(compare).toHaveValue('c2')
    await expect(strip.getByLabel('Filter by reel')).toHaveValue('all')
    if (tool === 'vfx') await expect(strip.getByLabel('Filter by shot status')).toHaveValue('all')
    await expect(strip.getByText('Clear filters')).toHaveCount(0)
    expect(await strip.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.clientHeight <= 32)).toBe(true)
  }
  expect(w.writes.filter(path => path.endsWith('/compare'))).toEqual([])
})

test('Transcript highlight leaves the clicked line and arrows follow playback', async ({ page }) => {
  await serveApi(page, makeWorld())
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
  await page.locator('button[data-tab="transcript"]').click()
  const picture = page.locator('[data-workspace-slot] [data-stage] video')
  await expect.poll(() => picture.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2)
  await picture.evaluate((v: HTMLVideoElement) => { v.muted = true })
  const rows = page.locator('.ff-trans-split [data-seg]')
  const lit = page.locator('.ff-trans-split [data-seg][data-selected]')
  await rows.nth(0).dblclick()
  await expect(lit).toHaveAttribute('data-seg', '0')
  await expect(lit).toHaveAttribute('data-seg', '1', { timeout: 8000 })
  await picture.evaluate((v: HTMLVideoElement) => v.pause())
  await page.keyboard.press('ArrowDown')
  await expect(lit).toHaveAttribute('data-seg', '2')
  await expect.poll(() => picture.evaluate((v: HTMLVideoElement) => v.paused && Math.abs(v.currentTime - 3.8) < 0.06)).toBe(true)
})

test('Focus expands the existing picture and restores the tool’s own layout', async ({page}) => {
  await page.setViewportSize({width:1440,height:900})
  await serveApi(page,makeWorld())
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
  await page.locator('button[data-tab="sync"]').click()
  const split = page.locator('.ff-sync-split')
  const list = split.locator(':scope > :last-child')
  const toggle = page.getByRole('button',{name:'Tool list',exact:true})
  const focus = page.getByRole('button',{name:'Focus picture',exact:true})
  const video = split.locator('[data-stage] video')
  await expect(list).toBeVisible()
  await expect(split.locator('.ff-context')).toBeVisible()
  await expect.poll(() => video.evaluate((v:HTMLVideoElement) => v.readyState)).toBeGreaterThan(1)
  await expect(page.locator('[data-picture-handoff]')).toHaveCount(0)
  await video.evaluate(v => v.setAttribute('data-before-focus','yes'))
  const width = await video.evaluate(v => v.clientWidth)
  await page.keyboard.press('Shift+f')
  await expect(page.locator('nav [data-cycle-view]')).toHaveAccessibleName('Focus list')
  await expect.poll(() => video.evaluate(v => v.clientWidth)).toBeGreaterThan(width)
  await page.keyboard.press('Escape')
  await expect(video).toHaveAttribute('data-before-focus','yes')
  await expect.poll(() => video.evaluate(v => v.clientWidth)).toBe(width)
  await toggle.click()
  await expect(list).toBeHidden()
  await page.locator('a[data-tab="transcript"]').click()
  await expect(page.locator('.ff-trans-split [data-seg]').first()).toBeVisible()
  await expect(toggle).toHaveAttribute('aria-expanded','true')
  await focus.click()
  await expect(page.locator('[data-ff-focus]')).toHaveCount(1)
  await page.locator('a[data-tab="sync"]').click()
  await expect(split).toBeVisible()
  await expect(page.locator('[data-ff-focus]')).toHaveCount(0)
  await expect(toggle).toHaveAttribute('aria-expanded','false')
  await toggle.click()
  await expect(list).toBeVisible()
})

test('Review side panels and trackers center the nearest interval without seeking', async ({page}) => {
  await page.setViewportSize({width:1440,height:900})
  const w = makeWorld()
  const sheet = w.sheet, vfx = w.vfx
  // 180.5 is in a gap, closer to the end of 59 (179) than the next In (183).
  const bounds = (i: number, base: number) => {
    const start = base + 3 * i + (i >= 60 ? 3 : 0)
    return { record_in:start, record_out:start + 2 }
  }
  w.sheet = (...args) => {
    const data = sheet(...args)
    return {...data,cues:Array.from({length:90},(_,i) => ({
      ...data.cues[0],id:'cue'+i, cue_number:String(i), ...bounds(i,data.import.start_frame),
    }))}
  }
  w.vfx = (...args) => {
    const data = vfx(...args)
    return {...data,shots:Array.from({length:90},(_,i) => ({
      ...data.shots[0],key:'shot'+i,shot_id:'shot'+i,...bounds(i,data.import.start_frame),
    }))}
  }
  await serveApi(page,w)
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
  const toggle = page.getByTitle('Toggle sidebar',{exact:true})
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
  const video = page.locator('[data-review-media] video')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(1)
  const at = 180.5 * 1001 / 24000
  await video.evaluate((v:HTMLVideoElement,t) => {v.pause();v.currentTime=t},at)
  await expect.poll(() => video.evaluate((v:HTMLVideoElement) => !v.seeking)).toBe(true)
  const centered = async (selector:string) => {
    const row = page.locator(selector)
    await expect(row).toBeInViewport()
    await expect.poll(() => row.evaluate(el => {
      const list = el.closest('.ff-dock-room')!
      const box = list.getBoundingClientRect(), r = el.getBoundingClientRect()
      const h = list.querySelector('thead')?.getBoundingClientRect().height ?? 0
      return Math.abs((r.top+r.bottom-box.top-box.bottom-h)/2)
    })).toBeLessThan(5)
  }
  for (const [label,id] of [['Cues','cue59'],['VFX','shot59']]) {
    await page.locator('button[aria-pressed]').filter({hasText:new RegExp("^"+label+"$")}).first().click()
    await centered('[data-nav-key="'+id+'"]')
    expect(await video.evaluate((v:HTMLVideoElement) => v.currentTime)).toBeCloseTo(at,2)
  }
  await page.locator('button[data-tab="vfx"]').click()
  await centered('[data-shot-row="59"]')
  await page.locator('a[data-tab="cue-sheet"]').click()
  await centered('[data-cue-row="59"]')
  const player = page.locator('[data-workspace-slot] [data-stage] video')
  await expect.poll(() => player.evaluate((v:HTMLVideoElement,t) => v.paused && Math.abs(v.currentTime - t) < .05,at)).toBe(true)
})

test('List Focus is temporary for hidden panels and ignores text entry', async ({page}) => {
  await page.setViewportSize({width:1440,height:900})
  await serveApi(page,makeWorld())
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
  const sidebar = page.getByTitle('Toggle sidebar',{exact:true})
  await expect(sidebar).toBeVisible()
  if (await sidebar.getAttribute('aria-expanded') === 'true') await sidebar.click()
  const nav = page.locator('nav[aria-label="Tools for this cut"]')
  const reviewVideo = page.locator('[data-review-media] video')
  await reviewVideo.evaluate(v => v.setAttribute('data-list-test','retained'))
  await page.keyboard.press('Shift+l')
  await expect(nav).toHaveAttribute('data-list-focus','review')
  const panel = page.locator('[data-review-list]')
  await expect(panel).toBeVisible()
  expect(await panel.evaluate(el => el.clientWidth)).toBeGreaterThan(700)
  await page.locator('.ff-review-divider').dblclick()
  await expect(panel).toHaveCount(0)
  await expect(reviewVideo).toHaveAttribute('data-list-test','retained')
  await page.locator('button[data-tab="transcript"]').click()
  const toggle = page.getByRole('button',{name:'Tool list',exact:true})
  const search = page.getByRole('textbox',{name:'Search the transcript'})
  await expect(search).toBeVisible()
  await search.focus()
  await page.keyboard.press('Shift+l')
  await expect(nav).not.toHaveAttribute('data-list-focus','transcript')
  await search.fill('')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded','false')
  await page.keyboard.press('Shift+l')
  await expect(nav).toHaveAttribute('data-list-focus','transcript')
  await expect(search).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(search).toBeHidden()
  await expect(toggle).toHaveAttribute('aria-expanded','false')
})

test('List Focus keeps the tracker picture, gives space back to rows and exits on tool change', async ({page}) => {
  await page.setViewportSize({width:1440,height:900})
  await serveApi(page,makeWorld({changeRows:72}))
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
  await page.locator('button[data-tab="vfx"]').click()
  const video = page.locator('.ff-monitor video').first()
  await expect.poll(() => video.evaluate((v:HTMLVideoElement)=>v.readyState)).toBeGreaterThan(1)
  await expect(page.locator('[data-picture-handoff]')).toHaveCount(0)
  await video.evaluate((v:HTMLVideoElement) => { v.pause(); v.dataset.kept='yes' })
  const list = page.locator('.ff-work-scroll').first()
  const height = () => list.evaluate(el=>el.clientHeight)
  const start = await height()
  const grip = page.getByRole('separator',{name:'Resize the picture'})
  await grip.dblclick()
  await expect.poll(height).toBeGreaterThan(start)
  await expect(video).toHaveAttribute('data-kept','yes')
  await page.keyboard.press('Shift+f')
  await expect(page.locator('[data-ff-focus]')).toHaveCount(1)
  await expect(page.locator('nav[data-list-focus]')).toHaveCount(0)
  await page.keyboard.press('Shift+l')
  await expect(page.locator('[data-ff-focus]')).toHaveCount(0)
  await expect(page.locator('nav[data-list-focus="vfx"]')).toHaveCount(1)
  expect(await video.evaluate((v:HTMLVideoElement) => v.paused)).toBe(true)
  await page.locator('a[data-tab="changes"]').click()
  const pair = page.locator('[data-twin] video')
  await expect(pair).toHaveCount(2)
  await expect(page.locator('nav[data-list-focus]')).toHaveCount(0)
  const pairGrip = page.getByRole('separator',{name:'Resize pictures and change list'})
  const pairHeight = () => page.locator('.ff-changes-list').evaluate(el=>el.clientHeight)
  const prior = await pairHeight()
  await pairGrip.dblclick()
  await expect.poll(pairHeight).toBeGreaterThan(prior)
  for (const v of await pair.all()) await expect(v).toBeVisible()
  await page.keyboard.press('Escape')
  await expect.poll(pairHeight).toBe(prior)
})

test('custom shot info and a saved list layout survive a visit without moving the picture', async ({page}) => {
  test.setTimeout(90000)
  await page.setViewportSize({width:1440,height:900})
  await serveApi(page,makeWorld())
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
  await page.waitForFunction(() => (document.querySelector<HTMLVideoElement>('[data-review-media] video')?.readyState ?? 0) >= 2)
  await page.getByRole('button',{name:'Shot info',exact:true}).click()
  const customize = page.getByRole('button',{name:'Customize shot info'})
  await customize.click()
  await page.getByRole('checkbox',{name:'Next edit'}).check()
  await page.getByRole('combobox',{name:'Position'}).selectOption('1')
  await page.keyboard.press('Escape')
  await expect(page.locator('[data-shot-info]')).toHaveClass(/right-3/)
  await customize.click()
  await expect(page.getByRole('checkbox',{name:'Next edit'})).toBeChecked()
  await page.keyboard.press('Escape')
  // A nonzero frame distinguishes the requested picture from a black decoder.
  await page.getByRole('button', {name:'Next VFX start',exact:true}).click()
  await page.locator('button[data-tab="cue-sheet"]').click()
  const bar = page.locator('.ff-monitor .ff-edit-bar')
  await expect(bar).toBeVisible()
  const video = page.locator('[data-workspace-picture] [data-stage] video')
  // WebKit may still be restoring the clock from its 1.5 ms redraw seek.
  // Require the requested position and the numbered picture on both sides.
  const checkPicture = async () => {
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => {
      if (!v.paused || v.seeking || v.readyState < 2) return null
      const canvas = document.createElement('canvas')
      canvas.width = 12
      canvas.height = 1
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(v, 0, 0, 12, 1)
      const px = ctx.getImageData(0, 0, 12, 1).data
      let frame = 0
      for (let bit = 0; bit < 12; bit++) if (px[4 * bit] > 128) frame |= 1 << bit
      return { frame, time: v.currentTime }
    })).toEqual({ frame: 18, time: expect.closeTo(18.5 / FPS, 3) })
  }
  await checkPicture()
  await page.getByRole('slider',{name:'Zoom the playbar'}).fill('3')
  await expect(bar).toHaveAttribute('data-zoom','8')
  await bar.locator('.ff-frame-ruler').dblclick({modifiers:['Shift']})
  await expect(bar).toHaveAttribute('data-zoom','1')
  await checkPicture()
  const nav = page.locator('nav[aria-label="Tools for this cut"]')
  await page.keyboard.press('Shift+l')
  await expect(nav).toHaveAttribute('data-list-focus','cue-sheet')
  await nav.locator('[data-cycle-view]').click({modifiers:['Shift']})
  await expect(nav.locator('[data-cycle-view]')).toHaveAttribute('data-pinned','2')
  await page.locator('a[data-tab="vfx"]').click()
  await expect(page.locator('[data-shot-row]').first()).toBeVisible()
  await expect(nav).not.toHaveAttribute('data-list-focus','vfx')
  await page.locator('a[data-tab="cue-sheet"]').click()
  await expect(nav).toHaveAttribute('data-list-focus','cue-sheet')
})

test('Related opens an overlapping cue on the same version from VFX', async ({page}) => {
  await page.setViewportSize({ width:1440,height:900 })
  await serveApi(page,makeWorld())
  await page.goto((process.env.WORKSPACE_PREFIX ?? '')+review('?version=v3'))
  await page.locator('button[data-tab="vfx"]').click()
  await page.waitForFunction(() => (document.querySelector<HTMLVideoElement>('[data-workspace-picture] [data-stage] video')?.readyState ?? 0)>=2)
  await page.locator('[data-workspace-picture] [data-stage] video').evaluate((v:HTMLVideoElement)=>{v.pause();v.currentTime=4.19})
  await page.getByRole('button',{name:'Related at playhead'}).click()
  await page.locator('[data-shot-info] [data-active-entry]').filter({hasText:'1M3'}).click()
  await expect(page.locator('[data-collab-row="cue-1M3"]')).toBeInViewport()
  expect(new URL(page.url()).searchParams.get('focusVersion')).toBe('v3')
})

for (const panel of ['sidebar', 'workspace']) {
  test('Transcript has one playback fill during ordinary playback and none in silence in the ' + panel, async ({page}) => {
    const w = makeWorld()
    const original = w.transcript
    w.transcript = id => ({...original(id), segments: [0, 1, 4].map((start,i)=>({
      speaker:'A', text:'Dialogue ' + i, start, end:start+1,
    }))})
    await serveApi(page,w)
    await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
    if (panel === 'workspace') await page.locator('button[data-tab="transcript"]').click()
    else {
      const toggle = page.getByTitle('Toggle sidebar',{exact:true})
      if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
      await page.locator('button[aria-pressed]').filter({hasText:/^Transcript$/}).first().click()
    }
    const video = page.locator(panel === 'workspace' ? '[data-workspace-slot] [data-stage] video' : '[data-review-media] video')
    const rows = page.locator('[data-seg]')
    const lit = page.locator('[data-seg][data-selected]')
    await expect(rows).toHaveCount(3)
    await expect.poll(()=>video.evaluate((v:HTMLVideoElement)=>v.readyState)).toBeGreaterThanOrEqual(2)
    const park = async (time:number) => {
      await video.evaluate((v:HTMLVideoElement,t)=>{v.pause();v.currentTime=t}, time)
      await expect.poll(()=>video.evaluate((v:HTMLVideoElement)=>!v.seeking)).toBe(true)
    }
    await park(.5)
    await expect(lit).toHaveAttribute('data-seg','0')
    await park(1.5)
    await expect(lit).toHaveAttribute('data-seg','1')
    expect(await rows.nth(0).locator(':scope > div').first().evaluate(el=>['transparent','rgba(0, 0, 0, 0)'].includes(getComputedStyle(el).backgroundColor))).toBe(true)
    const fill = page.locator('[data-seg] > [data-playback-fill]')
    await expect(fill).toHaveCount(1)
    await park(2.5)
    await expect(page.locator('[data-gap-position]')).toBeVisible()
    await expect(lit).toHaveCount(0)
    await expect(fill).toHaveCount(0)
    // Run across consecutive lines and a silent interval without selection gestures.
    await park(.4)
    await expect(lit).toHaveAttribute('data-seg','0')
    await video.evaluate(async (v:HTMLVideoElement)=>{v.muted=true;await v.play()})
    await expect(lit).toHaveAttribute('data-seg','1')
    await expect(page.locator('[data-seg="1"] > [data-playback-fill]')).toBeVisible()
    await expect(page.locator('[data-seg="0"] > [data-playback-fill]')).toHaveCount(0)
    await expect(fill).toHaveCount(0)
    await expect(page.locator('[data-gap-position]')).toBeVisible()
    await expect(page.locator('[data-seg="2"] > [data-playback-fill]')).toBeVisible()
    await expect(fill).toHaveCount(1)
  })
}

test('cut selector opens in place, keeps history management separate and follows the chosen picture', async ({page}) => {
  test.setTimeout(90000)
  const w = makeWorld()
  await serveApi(page,w)
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3&panel=transcript'))
  await page.locator('button[data-tab="vfx"]').click()
  const badge = page.locator('.ff-cut-badge')
  const picker = badge.getByRole('button',{name:/^Cut history/})
  const video = page.locator('[data-workspace-picture] [data-stage] video')
  await expect.poll(()=>video.evaluate((v:HTMLVideoElement)=>v.readyState)).toBeGreaterThan(0)
  await video.evaluate(v=>v.setAttribute('data-opening-test','original'))
  const url = page.url()
  await expect(badge.locator('a')).toHaveCount(0)
  await picker.click()
  const current = page.locator('[data-cut-choice="c3"]')
  await expect(current).toHaveAttribute('aria-current','true')
  await expect(page.getByLabel('Remove from history')).toHaveCount(0)
  await page.getByRole('button',{name:'Manage cut history'}).click()
  await expect(page.getByLabel('Remove from history')).toBeVisible()
  await page.getByRole('button',{name:'Done',exact:true}).click()
  await current.click()
  await expect(picker).toHaveAttribute('aria-expanded','false')
  await expect(page).toHaveURL(url)
  await expect(video).toHaveAttribute('data-opening-test','original')
  await picker.click()
  await page.locator('[data-cut-choice="c2"]').click()
  await expect(page).toHaveURL(/\/vfx\?[^#]*cut=c2/)
  await expect(badge).toContainText('Older cut')
  await expect(page.locator('[data-workspace-picture] [data-picture-version="v2"]')).toBeVisible()
  await page.locator('a[data-tab="cue-sheet"]').click()
  await expect(page).toHaveURL(/\/cue-sheet\?[^#]*cut=c2/)
  await page.getByTestId('back-to-review').click()
  await expect(page.locator('[data-review-media] video')).toBeAttached()
  const params = new URL(page.url()).searchParams
  expect(params.get('version')).toBe('v2')
  expect(params.get('panel')).toBe('transcript')
  expect(w.writes.filter(x=>/set-current|edit-history/.test(x))).toEqual([])
})

test('only cut is a label with no viewer link or empty menu', async ({page}) => {
  const w = makeWorld()
  w.cuts.splice(1)
  await serveApi(page,w)
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
  await page.locator('button[data-tab="sync"]').click()
  await expect(page.locator('[data-cut-row]').first()).toBeVisible()
  await expect(page.locator('.ff-cut-badge span.ff-cut-label')).toBeVisible()
  await expect(page.locator('.ff-cut-badge :is(a,button.ff-cut-label)')).toHaveCount(0)
})

test('Review changes keeps a local checklist and opens the selected change in Gang', async ({page})=>{
  await serveApi(page,makeWorld({linkedMap:true,changeRows:4}))
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
  await page.locator('button[data-tab="changes"]').click()
  const open=page.getByRole('button',{name:'Review changes',exact:true})
  await open.click()
  const dialog=page.getByRole('dialog',{name:'Review changes'})
  const search=dialog.getByRole('searchbox',{name:'Search changes'})
  await search.fill('#3')
  await expect(dialog.getByText('Shot 1',{exact:true})).toHaveCount(0)
  await expect(dialog.getByRole('button',{name:'Export 1 changes'})).toBeVisible()
  await expect(dialog.getByRole('heading',{name:'Shot 2'})).toBeVisible()
  await search.fill('')
  await dialog.getByText('Shot 2',{exact:true}).click()
  await dialog.getByRole('button',{name:'Mark reviewed'}).click()
  await expect(dialog.getByText('1 of 4 reviewed on this device')).toBeVisible()
  await dialog.getByRole('button',{name:'Compare in Gang'}).click()
  await expect(dialog).not.toBeVisible()
  await open.click()
  await expect(dialog.getByRole('button',{name:'Reopen'})).toBeVisible()
  await dialog.getByRole('button',{name:'Next unreviewed'}).click()
  await expect(dialog.getByRole('heading',{name:'Shot 3'})).toBeVisible()
  await dialog.getByRole('button',{name:'Close review'}).click()
  await page.getByRole('button',{name:'Workspace',exact:true}).click()
  await expect(page.getByRole('dialog',{name:'Workspace'}).getByRole('link',{name:'Screenplay'})).toHaveAttribute('href',/view=screenplay/)
})

test('Workspace opens the same cut in Screenplay from the music check list',async({page})=>{
  await serveApi(page,makeWorld())
  await page.goto((process.env.WORKSPACE_PREFIX??'')+review('?version=v3'))
  await page.locator('button[data-tab="cue-sheet"]').click()
  const filter=page.getByRole('button',{name:'Check music',exact:true})
  await filter.click()
  await expect(filter).toHaveAttribute('aria-pressed','true')
  await expect(page.getByText(/Repeated uses, master or rights/)).toBeVisible()
  await page.getByRole('button',{name:'Workspace',exact:true}).click()
  const chooser=page.getByRole('dialog',{name:'Workspace'})
  await expect(chooser.getByText(/Transcript · ready/)).toBeVisible()
  await chooser.getByRole('link',{name:'Screenplay'}).click()
  await expect(page.getByRole('button',{name:'Screenplay',exact:true})).toHaveAttribute('aria-pressed','true')
  await expect(page.getByLabel('Jump to scene')).toBeVisible()
})

for (const mode of [0, 3, 20, 'reset', 'double', 'missed', 'zero', 'backward', 'forward', 'latest', 'metadata'] as const) {
  const delay = typeof mode === 'number' ? mode : 20
  const action = typeof mode === 'number' ? 'accepts immediate replay'
    : mode === 'double' ? 'recovers two consecutive decoder resets before resource selection'
    : mode === 'missed' ? 'reopens a decoder when the loader misses sourceclose'
    : mode === 'reset' ? 'recovers a replaced decoder on replay'
    : `respects a ${mode} seek during decoder recovery`
  test(`Cut List ${action} after ${delay} ms while refetching a trimmed segment`, async ({ page }) => {
    const prefix = process.env.WORKSPACE_PREFIX ?? ''
    const world = makeWorld({ clip: APP + prefix + '/harness/ladder/r23976/0/playlist.m3u8' })
    const vfx = world.vfx
    world.vfx = (...args) => {
      const result = vfx(...args)
      result.import.cut_points = [0, 6, 16, 123, 174].map(frame => START + frame)
      result.import.cut_clips = ['Before', 'Short', 'Long', 'After', 'End']
      return result
    }
    if (typeof mode === 'string') await page.addInitScript(() => {
      const create = URL.createObjectURL
      URL.createObjectURL = function (obj) {
        const url = create.call(URL, obj)
        if (obj instanceof MediaSource) {
          window.addEventListener('reset-decoder', event => {
            const v = document.querySelector<HTMLVideoElement>('[data-workspace-picture] [data-stage] video')
            if (!v || v.src !== url) return
            event.preventDefault() // Confirm this event reached the current MediaSource.
            if ((event as CustomEvent).detail === 'missed') {
              // Leave the player's capture listener in place but block hls.js.
              obj.addEventListener('sourceclose', e => e.stopImmediatePropagation(), { capture: true, once: true })
            }
            // During a decoder failure the clock can already be zero when
            // hls.js reads it to resume. Keep the real reattachment path.
            const previous = Object.getOwnPropertyDescriptor(v, 'currentTime')
            Object.defineProperty(v, 'currentTime', { configurable: true, get: () => 0 })
            try { obj.dispatchEvent(new Event('sourceclose')) }
            finally {
              if (previous) Object.defineProperty(v, 'currentTime', previous)
              else Reflect.deleteProperty(v, 'currentTime')
            }
          })
        }
        return url
      }
    })
    await serveApi(page, world)
    const seen = new Set<string>()
    await page.route('**/seg_*.m4s', async route => {
      const url = route.request().url()
      // Delay only replacement data. Slowing the initial load hides the race.
      if (seen.has(url)) await new Promise(resolve => setTimeout(resolve, 30))
      seen.add(url)
      await route.continue()
    })
    await page.goto(prefix + review('?version=v3'))
    await page.locator('button[data-tab="sync"]').click()
    const video = page.locator('[data-workspace-picture] [data-stage] video')
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2)
    await page.locator('[data-cut-row="1"]').click()
    await video.evaluate((v: HTMLVideoElement) => { v.muted = true })
    // Send the second double-click from inside the page so the browser
    // automation round trip does not consume the window under test.
    const plays = await video.evaluate((v: HTMLVideoElement, ms) => new Promise<number[]>((resolve) => {
      const events = new AbortController()
      const starts: number[] = []
      const play = () => document.querySelector('[data-cut-row="1"]')!
        .dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }))
      const finish = () => {
        clearTimeout(timeout)
        events.abort()
        resolve(starts)
      }
      const timeout = setTimeout(finish, 5000)
      v.addEventListener('playing', () => starts.push(v.currentTime), { signal: events.signal })
      v.addEventListener('pause', () => {
        if (starts.length >= 2) return finish()
        v.addEventListener('seeked', () => setTimeout(play, ms), { once: true, signal: events.signal })
      }, { signal: events.signal })
      play()
    }), delay)
    expect(plays, 'Replay after ' + delay + ' ms').toHaveLength(2)
    for (const start of plays) expect(Math.floor(start * FPS)).toBe(6)
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused && !v.seeking
      ? Math.floor(v.currentTime * 24000 / 1001) : -1)).toBe(15)
    if (typeof mode === 'number') return
    const targets = {reset: [], double: [], missed: [], zero: [0], backward: [3], forward: [47], latest: [47, 0, 3], metadata: [47, 0, 3]}[mode]
    const expected = targets.at(-1) ?? 15
    const old = await video.evaluate((v: HTMLVideoElement, {times, atMetadata, mode}) => {
      const src = v.src
      const seek = () => { for (const t of times) v.currentTime = t }
      if (atMetadata) v.addEventListener('loadedmetadata', seek, { once: true })
      if (window.dispatchEvent(new CustomEvent('reset-decoder', { cancelable: true, detail: mode }))) throw new Error('No active MediaSource for decoder reset')
      if (mode === 'double') {
        if (!v.src || v.src === src) throw new Error('First reset did not replace the decoder')
        const first = v.src
        if (window.dispatchEvent(new CustomEvent('reset-decoder', { cancelable: true, detail: mode }))) throw new Error('Replacement decoder missing')
        return first
      }
      if (!atMetadata) seek()
      return src
    }, {mode, times: targets.map(frame => frame === 0 ? 0 : (frame + 0.5) / FPS), atMetadata: mode === 'metadata'})
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.src)).not.toBe(old)
    const position = () => video.evaluate((v: HTMLVideoElement, fps) => {
      if (v.readyState < 2 || !v.paused || v.seeking) return null
      const strip = document.createElement('canvas')
      strip.width = 12
      strip.height = 1
      const ctx = strip.getContext('2d')!
      ctx.drawImage(v, 0, 0, 12, 1)
      const pixels = ctx.getImageData(0, 0, 12, 1).data
      let picture = 0
      for (let i = 0; i < 12; i++) if (pixels[i * 4] > 128) picture |= 1 << i
      return { clock: Math.floor(v.currentTime * fps), picture }
    }, FPS)
    await expect.poll(position).toEqual({ clock: expected, picture: expected })
    // A later loader seek must not overwrite the selected picture.
    await page.waitForTimeout(800)
    expect(await position()).toEqual({ clock: expected, picture: expected })
    if (mode === 'double') {
      // A parked picture alone could hide a permanently detached loader.
      const start = await video.evaluate((v: HTMLVideoElement) => new Promise<number>((resolve) => {
        const timeout = setTimeout(() => resolve(-1), 5000)
        v.addEventListener('playing', () => {
          clearTimeout(timeout)
          resolve(v.currentTime)
        }, { once: true })
        document.querySelector('[data-cut-row="1"]')!
          .dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }))
      }))
      expect(Math.floor(start * FPS)).toBe(6)
      await expect.poll(position).toEqual({ clock: 15, picture: 15 })
    }
  })
}
