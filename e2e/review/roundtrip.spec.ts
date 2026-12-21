/**
 * Review → editorial workspaces → back (fork): the real app, fixture API,
 * every version playing the frame-numbered clip. The frame is read from the
 * picture each time, never from the app's own numbers.
 */
import { expect, test, type Page } from '@playwright/test'
import { A, P, makeWorld, review, serveApi, type World, type WorldOptions } from './world'
import { clipOffset, frameOf, isPaused, mainVideo, seekVideo } from './frames'

async function open(page: Page, q: string, opts: WorldOptions = {}) {
  const w = makeWorld(opts)
  current = w
  await serveApi(page, w)
  await page.goto(review(q))
  const video = page.locator('[data-review-media] video')
  await expect(video).toBeAttached()
  await video.evaluate((v: HTMLVideoElement) => new Promise((r) => (v.readyState >= 2 ? r(null) : v.addEventListener('loadeddata', () => r(null), { once: true }))))
  return { w, video }
}

async function tools(page: Page) {
  await page.getByRole('button', { name: 'Tools' }).click()
  return page.getByRole('menu')
}

async function openTool(page: Page, name: string) {
  await tools(page)
  await page.getByRole('menuitem', { name: new RegExp(`^${name}`) }).click()
}

/** No write may change which cut or version the project shows. */
function noDefaultChanged(w: World) {
  const bad = w.writes.filter((x) => /edit-history|current|set-current|\/versions\/[^/]+$/.test(x))
  expect(bad, `writes: ${w.writes.join(', ')}`).toEqual([])
}

const streamFor = (w: World, v: string) => w.requests.some((r) => r.startsWith(`GET /assets/${A}/stream?version_id=${v}`))

let current: World | null = null
test.afterEach(async ({}, info) => {
  // What the app asked for that the fixtures don't answer: worth adding.
  if (current?.unhandled.length) console.log(`[${info.title}] unanswered: ${[...new Set(current.unhandled)].join(', ')}`)
  current = null
})

test('current cut: Cut List at an exact 23.976 frame, moved there, Back to Review restores asset, version, panel and the new frame, paused', async ({ page }) => {
  const { w, video } = await open(page, '?version=v3')
  const off = await clipOffset(video)
  await page.getByRole('button', { name: 'VFX', exact: true }).click()
  await seekVideo(video, 101)
  expect(await frameOf(video)).toBe(101 + off)

  // Cut List: the workspace with a standing player (VFX's opens per shot).
  await openTool(page, 'Cut List')
  await expect(page).toHaveURL(new RegExp(`/assets/${A}/sync\\?review=1`))
  await expect(page.getByTestId('back-to-review')).toBeVisible()
  await expect.poll(() => streamFor(w, 'v3')).toBe(true)
  const ws = await mainVideo(page)
  await expect.poll(() => frameOf(ws), { timeout: 20_000 }).toBe(101 + off)

  // Moved in the workspace.
  await seekVideo(ws, 163)
  expect(await frameOf(ws)).toBe(163 + off)

  await page.getByTestId('back-to-review').click()
  await expect(page).toHaveURL(new RegExp(`/assets/${A}\\?version=v3&panel=vfx$`))
  const back = page.locator('[data-review-media] video')
  await expect.poll(() => frameOf(back), { timeout: 20_000 }).toBe(163 + off)
  expect(await isPaused(back)).toBe(true)
  await expect(page.getByRole('button', { name: 'VFX', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('button', { name: /^v3/ })).toBeVisible()
  noDefaultChanged(w)
})

test('older version with its own AAF opens that cut; tools that only show the current cut are greyed out with the reason', async ({ page }) => {
  const { w } = await open(page, '?version=v2')
  await tools(page)
  await expect(page.getByRole('menuitem', { name: /Picture Changes/ })).toHaveAttribute('data-disabled', '')
  await expect(page.getByRole('menuitem', { name: /Picture Changes/ })).toContainText('Shows the current cut only (not v2)')
  await expect(page.getByRole('menuitem', { name: /Conform/ })).toContainText('Works on the newest version (v4) only')
  await page.getByRole('menuitem', { name: /^VFX/ }).click()
  await expect(page).toHaveURL(/\/vfx\?cut=c2&review=1/)
  await expect.poll(() => streamFor(w, 'v2')).toBe(true)
  // Historical Continuity: v2's own build, read-only.
  await page.locator('[data-tab="continuity"]').click()
  await expect(page).toHaveURL(/\/continuity\?history=h2&review=1/)
  // Changes can't show v2: greyed out in the tabs too, and its shortcut does nothing.
  await expect(page.locator('[data-tab="changes"]')).toHaveAttribute('aria-disabled', 'true')
  const before = page.url()
  await page.keyboard.press('Alt+5')
  await page.waitForTimeout(500)
  expect(page.url()).toBe(before)
  noDefaultChanged(w)
})

test('newest upload without an AAF: AAF tools say so; its transcript opens for that version', async ({ page }) => {
  const { w } = await open(page, '?version=v4')
  await tools(page)
  for (const name of ['Cut List', 'VFX', 'Music Cue Sheet', 'ADR']) {
    await expect(page.getByRole('menuitem', { name: new RegExp(`^${name}`) })).toContainText('No AAF imported for v4')
  }
  await page.getByRole('menuitem', { name: /^Transcript/ }).click()
  await expect(page).toHaveURL(/\/transcript\?version=v4&review=1/)
  await expect.poll(() => w.requests.some((r) => r.includes('/versions/v4/transcript'))).toBe(true)
  await expect.poll(() => streamFor(w, 'v4')).toBe(true)
  await page.getByTestId('back-to-review').click()
  await expect(page).toHaveURL(/\?version=v4/)
})

test('switching workspaces (tabs, ⌥ shortcuts, Cut List ↔ Opticals) keeps the version and Back to Review; browser Back returns to Review', async ({ page }) => {
  const { w, video } = await open(page, '?version=v3')
  const off = await clipOffset(video)
  await page.getByRole('button', { name: 'Cues', exact: true }).click()
  await seekVideo(video, 88)
  await openTool(page, 'Music Cue Sheet')
  await expect(page).toHaveURL(/\/cue-sheet\?review=1/)
  // ⌥6: Cut list.
  await page.keyboard.press('Alt+6')
  await expect(page).toHaveURL(/\/sync\?review=1/)
  await expect(page.getByTestId('back-to-review')).toBeVisible()
  // Cut List ↔ Opticals keep it.
  await page.getByRole('tab', { name: 'Opticals' }).click()
  await expect(page).toHaveURL(/\/sync\?view=opticals&review=1/)
  await page.getByRole('tab', { name: 'Cut list' }).click()
  await expect(page).toHaveURL(/\/sync\?review=1/)
  // Tab clicks: VFX, Transcript (that version's own).
  await page.locator('[data-tab="vfx"]').click()
  await expect(page).toHaveURL(/\/vfx\?review=1/)
  await page.locator('[data-tab="transcript"]').click()
  await expect(page).toHaveURL(/\/transcript\?version=v3&review=1/)
  await expect(page.getByTestId('back-to-review')).toBeVisible()
  // One step back, however many workspaces: Review, its panel and the frame.
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`/assets/${A}\\?version=v3&panel=cues$`))
  const back = page.locator('[data-review-media] video')
  await expect.poll(() => frameOf(back), { timeout: 20_000 }).toBe(88 + off)
  expect(await isPaused(back)).toBe(true)
  noDefaultChanged(w)
})

test('from a comment link: the comment\'s frame goes to the workspace and comes back', async ({ page }) => {
  const { w, video } = await open(page, '?version=v3')
  const off = await clipOffset(video)
  await seekVideo(video, 0)
  // The comment's link, as a notification opens it, on its version.
  await page.goto(review('?version=v3&commentId=k3'))
  const v = page.locator('[data-review-media] video')
  // k3 is at 7.5 s: frame 179 at 23.976.
  await expect.poll(() => frameOf(v), { timeout: 20_000 }).toBe(179 + off)
  await openTool(page, 'Cut List')
  await expect.poll(async () => frameOf(await mainVideo(page)), { timeout: 20_000 }).toBe(179 + off)
  await page.getByTestId('back-to-review').click()
  await expect.poll(() => frameOf(page.locator('[data-review-media] video')), { timeout: 20_000 }).toBe(179 + off)
  noDefaultChanged(w)
})

test('from an explicit timecode link (?t=)', async ({ page }) => {
  const { w, video } = await open(page, '?version=v3')
  const off = await clipOffset(video)
  await page.goto(review(`?version=v3&t=${(140.5 / (24000 / 1001)).toFixed(4)}`))
  const v = page.locator('[data-review-media] video')
  await expect.poll(() => frameOf(v), { timeout: 20_000 }).toBe(140 + off)
  await openTool(page, 'Cut List')
  await expect.poll(async () => frameOf(await mainVideo(page)), { timeout: 20_000 }).toBe(140 + off)
  await page.goBack()
  await expect.poll(() => frameOf(page.locator('[data-review-media] video')), { timeout: 20_000 }).toBe(140 + off)
})

test('the project set an earlier version as current: Review opens it, and Tools work for it', async ({ page }) => {
  const { w } = await open(page, '', { pinned: 'v3' })
  await expect(page.getByRole('button', { name: /^v3/ })).toBeVisible()
  await tools(page)
  await expect(page.getByRole('menuitem', { name: /^VFX/ })).not.toHaveAttribute('data-disabled', '')
  await expect(page.getByRole('menuitem', { name: /Conform/ })).toContainText('Works on the newest version (v4) only')
  noDefaultChanged(w)
})

test('the newest upload still processing: Review shows the ready current version; Tools for it', async ({ page }) => {
  const { w } = await open(page, '', { v4Processing: true })
  await expect(page.getByRole('button', { name: /^v3/ })).toBeVisible()
  await tools(page)
  await expect(page.getByRole('menuitem', { name: /^VFX/ })).not.toHaveAttribute('data-disabled', '')
  await page.getByRole('menuitem', { name: /^VFX/ }).click()
  await expect(page).toHaveURL(/\/vfx\?review=1/)
  await expect.poll(() => streamFor(w, 'v3')).toBe(true)
  expect(streamFor(w, 'v4')).toBe(false)
  noDefaultChanged(w)
  void P
})
