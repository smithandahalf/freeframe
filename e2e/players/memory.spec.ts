/** Only on this branch: the lab's Cold test, with a cache on disk as the Mac app has. */
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { test, webkit } from '@playwright/test'

for (const engine of [webkit])
  test(`cold, kept on disk, ${engine.name()}`, async () => {
    test.setTimeout(900_000)
    const c = await engine.launchPersistentContext(mkdtempSync(join(tmpdir(), 'cold-')), { baseURL: 'http://localhost:3000', viewport: { width: 1400, height: 860 } })
    const page = await c.newPage()
    await page.goto('/lab/twin')
    await page.getByRole('button', { name: 'Cold', exact: true }).click()
    // A real click now and then: without one, this Safari won't start sound.
    for (let k = 0; k < 800; k++) {
      if (/every one done/.test(await page.locator('main > p').first().innerText())) break
      await page.mouse.click(1300, 840)
      await page.waitForTimeout(700)
    }
    console.log(engine.name(), (await page.locator('main > div').last().innerText()).slice(0, 12_000))
    await c.close()
  })
