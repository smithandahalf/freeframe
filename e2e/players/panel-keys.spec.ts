import { expect, test, type Page } from '@playwright/test'

/**
 * ↑ / ↓ through a review panel (fork): the cue the keys land on is the frame
 * on screen (read from the picture: each frame of the 23.976 test clip shows
 * its number), playing stays playing and paused stays paused, Option/Alt
 * goes to files, and typing keeps its arrows.
 */
const FPS = 24000 / 1001
const mid = (frame: number) => (frame + 0.5) / FPS

async function ready(page: Page) {
  await page.goto('/harness/panels')
  const video = page.getByTestId('video')
  await expect(video).toBeAttached()
  await video.evaluate((v: HTMLVideoElement) => new Promise((r) => (v.readyState >= 2 ? r(null) : v.addEventListener('loadeddata', () => r(null), { once: true }))))
  return video
}

/** The frame on screen once the picture has settled. */
function shown(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const v = document.querySelector<HTMLVideoElement>('[data-testid="video"]')!
    const c = document.createElement('canvas')
    c.width = 384
    c.height = 64
    const g = c.getContext('2d')!
    const read = () => {
      g.drawImage(v, 0, 0, 384, 64)
      let n = 0
      for (let b = 0; b < 12; b++) {
        const px = g.getImageData(Math.floor(((b + 0.5) * 384) / 12), 24, 1, 1).data
        if (px[0] > 128) n |= 1 << b
      }
      return n
    }
    let prev = -1
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 50))
      const n = read()
      if (n === prev && !v.seeking) return n
      prev = n
    }
    return prev
  })
}

/** The clip's constant offset between a frame's index and the number it shows. */
async function offset(page: Page) {
  await page.evaluate(
    (t) =>
      new Promise<void>((r) => {
        const v = document.querySelector<HTMLVideoElement>('[data-testid="video"]')!
        v.addEventListener('seeked', () => r(), { once: true })
        v.currentTime = t
      }),
    mid(10),
  )
  return (await shown(page)) - 10
}

const lit = (page: Page) => page.locator('[data-testid="cues"] [data-on="1"]')

test('down and up land on each cue’s first frame, in time order, paused stays paused', async ({ page }) => {
  const video = await ready(page)
  const off = await offset(page)
  await page.evaluate(() => {
    const v = document.querySelector<HTMLVideoElement>('[data-testid="video"]')!
    v.currentTime = 0
  })
  await video.focus()
  // c1 24, c2 96, c3 96 (same start), c5 160, c6 180 (inside c5), then three
  // four-frame shots; the hidden cue (130) never.
  const down = [['c1', 24], ['c2', 96], ['c3', 96], ['c5', 160], ['c6', 180], ['s1', 200], ['s2', 204], ['s3', 208]] as const
  for (const [id, f] of down) {
    await page.keyboard.press('ArrowDown')
    await expect(lit(page)).toHaveText(id)
    await expect.poll(() => shown(page)).toBe(f + off)
  }
  // The end: nowhere further, and never another file.
  await page.keyboard.press('ArrowDown')
  await expect(lit(page)).toHaveText('s3')
  await expect(page.getByTestId('files')).toHaveText('0')
  const up = [['s2', 204], ['s1', 200], ['c6', 180], ['c5', 160], ['c3', 96], ['c2', 96], ['c1', 24]] as const
  for (const [id, f] of up) {
    await page.keyboard.press('ArrowUp')
    await expect(lit(page)).toHaveText(id)
    await expect.poll(() => shown(page)).toBe(f + off)
  }
  await page.keyboard.press('ArrowUp')
  await expect(lit(page)).toHaveText('c1')
  expect(await video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true)
  await expect(page.getByTestId('files')).toHaveText('0')
})

test('playing stays playing, from the cue it landed on', async ({ page }) => {
  const video = await ready(page)
  await video.evaluate((v: HTMLVideoElement) => v.play())
  await video.focus()
  await page.keyboard.press('ArrowDown')
  await expect(lit(page)).toHaveText('c1')
  await page.waitForTimeout(400)
  const t = await video.evaluate((v: HTMLVideoElement) => ({ t: v.currentTime, paused: v.paused }))
  expect(t.paused).toBe(false)
  expect(t.t).toBeGreaterThan(24 / FPS)
  expect(t.t).toBeLessThan(72 / FPS)
  await video.evaluate((v: HTMLVideoElement) => v.pause())
})

test('held down: every press counts, the last one wins', async ({ page }) => {
  const video = await ready(page)
  const off = await offset(page)
  await page.evaluate(() => {
    document.querySelector<HTMLVideoElement>('[data-testid="video"]')!.currentTime = 0
  })
  await video.focus()
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowDown', { delay: 0 })
  await expect(lit(page)).toHaveText('c5')
  await expect.poll(() => shown(page)).toBe(160 + off)
})

test('Option/Alt goes to files; typing keeps its arrows; other panels go to files', async ({ page }) => {
  const video = await ready(page)
  await video.focus()
  await page.keyboard.press('Alt+ArrowDown')
  await expect(page.getByTestId('files')).toHaveText('1')
  await expect(lit(page)).toHaveCount(0)
  await page.getByTestId('search').focus()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Alt+ArrowDown')
  await expect(page.getByTestId('files')).toHaveText('1')
  await expect(lit(page)).toHaveCount(0)
  await page.getByTestId('tab-comments').click()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByTestId('files')).toHaveText('2')
})

test('short shots: scrubbed by hand from one into the next, the keys go from where it is', async ({ page }) => {
  const video = await ready(page)
  const off = await offset(page)
  const scrub = (frame: number) =>
    page.evaluate((t) => (window as unknown as { __scrub: (t: number) => void }).__scrub(t), mid(frame))
  await scrub(199)
  await video.focus()
  await page.keyboard.press('ArrowDown')
  await expect(lit(page)).toHaveText('s1')
  await expect.poll(() => shown(page)).toBe(200 + off)
  // Into s2 by hand, then down: s3, not s2 again.
  await scrub(205)
  await expect.poll(() => shown(page)).toBe(205 + off)
  await page.keyboard.press('ArrowDown')
  await expect(lit(page)).toHaveText('s3')
  await expect.poll(() => shown(page)).toBe(208 + off)
  // Into s2 by hand again, then up: s1, not nothing.
  await scrub(206)
  await expect.poll(() => shown(page)).toBe(206 + off)
  await page.keyboard.press('ArrowUp')
  await expect(lit(page)).toHaveText('s1')
  await expect.poll(() => shown(page)).toBe(200 + off)
  // Quick presses from there visit each shot once.
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await expect(lit(page)).toHaveText('s3')
  await expect.poll(() => shown(page)).toBe(208 + off)
  expect(await video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true)
})

test('scrubbed from a long cue into a shorter one inside it: the keys go from the shorter one', async ({ page }) => {
  const video = await ready(page)
  const off = await offset(page)
  const scrub = (frame: number) =>
    page.evaluate((t) => (window as unknown as { __scrub: (t: number) => void }).__scrub(t), mid(frame))
  await scrub(150)
  await video.focus()
  await page.keyboard.press('ArrowDown')
  await expect(lit(page)).toHaveText('c5')
  await expect.poll(() => shown(page)).toBe(160 + off)
  // Into c6 (180–190, inside c5) by hand, paused: down is what follows c6.
  await scrub(182)
  await expect.poll(() => shown(page)).toBe(182 + off)
  await page.keyboard.press('ArrowDown')
  await expect(lit(page)).toHaveText('s1')
  await expect.poll(() => shown(page)).toBe(200 + off)
  // Back into c6 by hand: up is c5, the one before c6.
  await scrub(183)
  await expect.poll(() => shown(page)).toBe(183 + off)
  await page.keyboard.press('ArrowUp')
  await expect(lit(page)).toHaveText('c5')
  await expect.poll(() => shown(page)).toBe(160 + off)
})

/** The rendered look of the rows: one lit row, a full fill, nothing else. */
async function rowLook(page: Page, id: string) {
  return page.getByTestId(`row-${id}`).evaluate((el) => {
    const probe = document.createElement('div')
    probe.style.background = 'var(--accent-muted)'
    document.body.appendChild(probe)
    const want = getComputedStyle(probe).backgroundColor
    probe.remove()
    const cs = getComputedStyle(el)
    return {
      bg: cs.backgroundColor,
      want,
      outline: cs.outlineStyle === 'none' || cs.outlineWidth === '0px',
      shadow: cs.boxShadow,
      borderLeft: cs.borderLeftWidth,
      before: getComputedStyle(el, '::before').content,
    }
  })
}
const litRows = (page: Page) => page.locator('[data-testid^="row-"][data-selected]')

test('the row picked is lit edge to edge, alone, with no outline, bar or shadow; a click looks the same', async ({ page }) => {
  const video = await ready(page)
  await page.evaluate(() => {
    document.querySelector<HTMLVideoElement>('[data-testid="video"]')!.currentTime = 0
  })
  await video.focus()
  await page.keyboard.press('ArrowDown')
  await expect(litRows(page)).toHaveCount(1)
  await expect(page.getByTestId('row-c1')).toHaveAttribute('data-selected', '')
  await page.mouse.move(0, 0)
  const keyed = await rowLook(page, 'c1')
  expect(keyed.bg).toBe(keyed.want)
  expect(keyed.outline).toBe(true)
  expect(keyed.shadow).toBe('none')
  expect(keyed.borderLeft).toBe('0px')
  expect(keyed.before === 'none' || keyed.before === 'normal').toBe(true)
  // The next press moves the light: the old row goes dark at once.
  await page.keyboard.press('ArrowDown')
  await expect(litRows(page)).toHaveCount(1)
  await expect(page.getByTestId('row-c2')).toHaveAttribute('data-selected', '')
  expect((await rowLook(page, 'c1')).bg).not.toBe(keyed.want)
  // A click gives exactly the same look, and focus on the row draws no outline.
  await page.getByTestId('row-c5').click()
  await page.mouse.move(0, 0)
  await expect(litRows(page)).toHaveCount(1)
  const clicked = await rowLook(page, 'c5')
  expect(clicked.bg).toBe(keyed.want)
  expect(clicked.outline).toBe(true)
  expect(clicked.shadow).toBe('none')
  // Arrow keys from the clicked (focused) row: same treatment, still one row.
  await page.keyboard.press('ArrowDown')
  await expect(page.getByTestId('row-c6')).toHaveAttribute('data-selected', '')
  await expect(litRows(page)).toHaveCount(1)
  expect((await rowLook(page, 'c6')).outline).toBe(true)
})

test('overlapping and identical starts: one row lit, never two; held keys keep it to one', async ({ page }) => {
  const video = await ready(page)
  const offset0 = offset(page)
  await offset0
  const scrub = (frame: number) =>
    page.evaluate((t) => (window as unknown as { __scrub: (t: number) => void }).__scrub(t), mid(frame))
  // Nothing picked, playhead inside c6 (inside c5): only c6, the more specific.
  await scrub(184)
  await expect(page.getByTestId('row-c6')).toHaveAttribute('data-selected', '')
  await expect(litRows(page)).toHaveCount(1)
  // Identical starts (c2, c3 at 96): the pick holds, playback doesn't take it back.
  await scrub(90)
  await video.focus()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await expect(page.getByTestId('row-c3')).toHaveAttribute('data-selected', '')
  await page.waitForTimeout(500)
  await expect(page.getByTestId('row-c3')).toHaveAttribute('data-selected', '')
  await expect(litRows(page)).toHaveCount(1)
  // Held: quick presses, one row lit after each.
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('ArrowDown', { delay: 0 })
    expect(await litRows(page).count()).toBeLessThanOrEqual(1)
  }
  await expect(page.getByTestId('row-s2')).toHaveAttribute('data-selected', '')
  await expect(litRows(page)).toHaveCount(1)
  // (The picture has got there: the last press's seek is done.)
  await expect.poll(async () => (await shown(page)) - (await offset0)).toBe(204)
  // Moved by hand elsewhere: the light follows the new position, not the pick.
  await scrub(30)
  await expect(page.getByTestId('row-c1')).toHaveAttribute('data-selected', '')
  await expect(litRows(page)).toHaveCount(1)
})
