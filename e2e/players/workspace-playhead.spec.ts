import { test, expect } from '@playwright/test'
import { makeWorld, review, serveApi } from './workspace-world'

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
  expect(await nav.locator('[data-tab]').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-tab'))))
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
  const time = await video.evaluate((v:HTMLVideoElement) => v.currentTime)
  const initial = await width()
  const box = (await grip.boundingBox())!
  await page.mouse.move(box.x+6,box.y+40)
  await page.mouse.down()
  await page.mouse.move(box.x-74,box.y+40,{steps:5})
  await page.mouse.up()
  await expect.poll(width).toBe(initial+80)
  expect(await video.evaluate((v:HTMLVideoElement) => v.isConnected && v.paused && v.currentTime)).toBe(time)
  await page.locator('a[data-tab="transcript"]').click()
  await expect(page.locator('.ff-trans-split')).toBeVisible()
  expect(await width()).not.toBe(initial+80)
  await page.locator('a[data-tab="sync"]').click()
  await expect(page.locator('.ff-sync-split')).toBeVisible()
  await expect.poll(width).toBe(initial+80)
  await grip.dblclick()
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
    v.addEventListener('pause',()=>{v.dataset.halted='true'})
    v.addEventListener('emptied',()=>{v.dataset.halted='true'})
  })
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
    expect(await v.evaluate((v:HTMLVideoElement)=>v.muted)).toBe(true)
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
  await page.waitForFunction(() => (document.querySelector<HTMLVideoElement>('[data-review-media] video')?.readyState ?? 0) >= 2)
  await media.evaluate((v: HTMLVideoElement) => { v.pause(); v.currentTime = 4.5 })
  await expect.poll(() => media.evaluate((v: HTMLVideoElement) => !v.seeking && v.currentTime > 4.4)).toBe(true)
  await page.locator('button[data-tab="transcript"]').click()
  await expect(page.locator('[data-dialogue-gap]')).toHaveText('Next line in 2s')
  for (const i of [999,1000]) await expect(page.locator('[data-seg="' + i + '"]')).toBeInViewport()
  const video = page.locator('[data-workspace-slot] [data-stage] video')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused && Math.abs(v.currentTime - 4.5) < 0.05)).toBe(true)
  await page.keyboard.press('ArrowDown')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => Math.abs(v.currentTime - 6) < 0.08)).toBe(true)
})

test('Picture changes presets share space with the list and keep the pictures mounted', async ({page}) => {
  await page.setViewportSize({ width:1440, height:900 })
  await serveApi(page, makeWorld({changeRows:72}))
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
  await page.locator('button[data-tab="changes"]').click()
  const list = page.locator('.ff-changes-list')
  const height = () => list.evaluate(el => el.clientHeight)
  const controls = page.getByRole('group',{name:'Picture changes layout'})
  const choose = (name:string) => controls.getByRole('button',{name,exact:true}).click()
  await expect(controls).toBeVisible()
  await expect(list.locator('tbody tr')).toHaveCount(72)
  const current = page.locator('[data-twin="current"] video')
  await current.evaluate(el => el.setAttribute('data-mounted','yes'))
  const balanced = await height()
  await choose('List')
  await expect.poll(height).toBeGreaterThan(balanced)
  const tall = await height()
  await choose('Expand')
  await expect.poll(height).toBeLessThan(balanced)
  await choose('Restore')
  await expect.poll(height).toBe(tall)
  const y = await current.evaluate(el => el.getBoundingClientRect().top)
  await list.evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(list.locator('tbody tr').last()).toBeInViewport()
  await expect(list.locator('thead th').first()).toBeInViewport()
  await expect(current).toHaveAttribute('data-mounted','yes')
  expect(await current.evaluate(el => el.getBoundingClientRect().top)).toBe(y)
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
  await expect(mini).toContainText('NL104_010_010')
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
  await page.keyboard.press('ArrowDown')
  await expect(mini).toContainText('NL104_010_020')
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
