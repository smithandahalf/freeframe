/** Only on this branch (a copy of #405's commit): how many media streams its
 *  persistent player makes, going from tool to tool. */
import { expect, test, type Page } from '@playwright/test'
import { makeWorld, review, serveApi } from './workspace-world'

const made = (page: Page) => page.evaluate(() => (window as unknown as { __made: number }).__made)
const settle = async (page: Page) => {
  await expect(page.locator('[data-picture-handoff]')).toHaveCount(0, { timeout: 12_000 })
  await page.waitForFunction(() => [...document.querySelectorAll('video')].filter((v) => v.getBoundingClientRect().width > 40).every((v) => v.readyState >= 2 && !v.seeking), undefined, { timeout: 12_000 })
  await page.waitForTimeout(400)
}

test('streams made, tool by tool', async ({ page, browserName }) => {
  test.setTimeout(400_000)
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown> & { __made: number }
    w.__made = 0
    for (const name of ['MediaSource', 'ManagedMediaSource']) {
      const Base = w[name] as typeof MediaSource | undefined
      if (!Base) continue
      w[name] = class extends Base {
        constructor() {
          super()
          w.__made++
        }
      }
    }
  })
  const w = makeWorld()
  w.cuts.push({ ...w.cuts[1], id: 'c1', version_id: 'v1', version_number: 1 } as (typeof w.cuts)[number])
  await serveApi(page, w)
  await page.route(/\/cut-diff(\?|$)/, async (route) => {
    const q = new URL(route.request().url()).searchParams
    const of = (id: string | null, or: number) => w.cuts.find((c) => c.id === id) ?? w.cuts[or]
    const more = { fps: 24000 / 1001, start_frame: 86400, frame_offset: 0 }
    await route.fulfill({
      headers: { 'access-control-allow-origin': '*', 'access-control-allow-credentials': 'true' },
      json: { from: { ...of(q.get('against'), 1), ...more }, to: { ...of(q.get('to'), 0), ...more }, counts: { unchanged: 1, added: 0 }, missing: [], changes: [], sync: [[86400, 86640, 86400]] },
    })
  })
  const rows: string[] = []
  let was = 0
  const note = async (what: string, visits = 1) => {
    const n = await made(page)
    rows.push(`${what}: ${n - was} made${visits > 1 ? ` in ${visits} (${((n - was) / visits).toFixed(2)} each)` : ''}`)
    was = n
  }
  const tab = async (name: string) => {
    await page.locator(name === 'opticals' ? 'a[data-cut-view="opticals"]' : `[data-tab="${name}"]`).first().click()
    await settle(page)
  }
  await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
  await settle(page)
  await note('Review opened')
  try {
    await tab('vfx')
    await note('Review to the first tool')
    for (let k = 0; k < 3; k++) for (const t of ['cue-sheet', 'sync', 'opticals', 'adr', 'continuity', 'transcript', 'vfx']) await tab(t)
    await note('between editorial tools', 21)
    for (let k = 0; k < 8; k++) {
      await tab('review')
      await tab('vfx')
    }
    await note('Review and a tool, there and back', 8)
    for (let k = 0; k < 8; k++) {
      await tab('changes')
      await tab('vfx')
    }
    await note('Picture Changes and a tool, there and back', 8)
    await tab('review')
    for (let k = 0; k < 8; k++) {
      await tab('changes')
      await tab('review')
    }
    await note('Picture Changes and Review, there and back (and one more tool)', 8)
    await tab('changes')
    await note('into Picture Changes')
    for (let k = 0; k < 6; k++) {
      await page.getByLabel('Earlier cut').first().selectOption(k % 2 ? 'c2' : 'c1')
      await page.waitForTimeout(500)
      await settle(page)
    }
    await note('Earlier cut changed', 6)
    const bars = page.locator('[data-twin] ~ div')
    for (let k = 0; k < (await bars.count()); k++) await bars.nth(k).hover({ timeout: 2000 }).catch(() => {})
    await page.waitForTimeout(800)
    await note('the pointer over the two bars')
    await tab('review')
    await note('back to Review')
    for (let k = 0; k < 4; k++) {
      await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review(`?version=v${k % 2 ? 3 : 2}`))
      was = 0
      await settle(page)
    }
    await note('Review reloaded on another version')
    await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
    await settle(page)
    was = await made(page)
    await tab('vfx')
    await tab('conform')
    await page.waitForTimeout(9000)
    await note('to Conform, and nine seconds there')
    await tab('vfx')
    await note('and back to a tool')
  } catch (e) {
    rows.push(`stopped: ${String(e).split('\n')[0]}`)
  }
  console.log(`STREAMS ${browserName}\n  ${rows.join('\n  ')}`)
  expect(rows.some((r) => r.startsWith('stopped'))).toBe(false)
})
