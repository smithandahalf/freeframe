/** Only on this branch: the lab's Cold test in Safari's engine. */
import { expect, test } from '@playwright/test'

test('cold', async ({ page }) => {
  test.setTimeout(900_000)
  await page.goto('/lab/twin')
  await page.getByRole('button', { name: 'Cold', exact: true }).click()
  await expect(page.locator('main > p').first()).toHaveText('every one done', { timeout: 800_000 })
  console.log(await page.locator('main').innerText())
})
