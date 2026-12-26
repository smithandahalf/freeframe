/** Only on this branch: the lab's Cold test, with a cache on disk as the Mac app has. */
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { chromium, test, webkit } from '@playwright/test'

for (const engine of [webkit, chromium])
  test(`cold, kept on disk, ${engine.name()}`, async () => {
    test.setTimeout(900_000)
    const c = await engine.launchPersistentContext(mkdtempSync(join(tmpdir(), 'cold-')), { baseURL: 'http://localhost:3000', viewport: { width: 1400, height: 860 } })
    const page = await c.newPage()
    await page.goto('/lab/twin')
    await page.getByRole('button', { name: 'Cold', exact: true }).click()
    await page.waitForFunction(() => /every one done/.test(document.querySelector('main > p')?.textContent ?? ''), undefined, { timeout: 800_000 })
    console.log(engine.name(), (await page.locator('main > div').last().innerText()).slice(0, 12_000))
    await c.close()
  })
