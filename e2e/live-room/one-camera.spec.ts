import { expect, test, type Browser, type Page, type Route } from '@playwright/test'

/**
 * One camera per person (fork): several windows of the same person may
 * watch, but only one sends their camera and microphone. The page's side
 * of it against a real MediaMTX; the server's rules (holds, MediaMTX
 * refusing other windows, stale holds running out) have their own tests
 * in apps/api/tests/test_live_publisher.py. Here a small stand-in answers
 * /harness-api/ the way the server does.
 */

const MEDIAMTX = process.env.LIVE_MEDIAMTX ?? 'http://localhost:8889'

/** The stand-in server: who holds each person's camera. */
function server() {
  const holders = new Map<string, string>()
  const since = new Map<string, number>()
  return async (route: Route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.pathname.endsWith('/poll')) {
      const who = url.searchParams.get('who')!
      const holder = holders.get(who)
      const publisher = !holder ? 'none' : holder === url.searchParams.get('device') ? 'mine' : 'elsewhere'
      return route.fulfill({ json: { publisher, ...(publisher === 'elsewhere' ? { publisher_since: since.get(who) } : {}) } })
    }
    const body = req.postDataJSON() as { who: string; device: string; take?: boolean; release?: boolean }
    if (body.release) {
      if (holders.get(body.who) === body.device) holders.delete(body.who)
      return route.fulfill({ json: { publisher: 'none' } })
    }
    const holder = holders.get(body.who)
    if (holder && holder !== body.device && !body.take) return route.fulfill({ status: 409, json: { detail: 'elsewhere' } })
    if (holders.get(body.who) !== body.device) since.set(body.who, Date.now())
    holders.set(body.who, body.device)
    return route.fulfill({ json: { publisher: 'mine', since: since.get(body.who) } })
  }
}

const opened: Page[] = []
test.afterEach(async () => {
  for (const p of opened) await p.context().close().catch(() => {})
  opened.length = 0
})

async function open(browser: Browser, query: string, api: (r: Route) => Promise<void>): Promise<Page> {
  const ctx = await browser.newContext()
  await ctx.route('**/live-media/**', async (route) => {
    const u = new URL(route.request().url())
    const response = await route.fetch({ url: new URL(u.pathname + u.search, MEDIAMTX).toString() })
    await route.fulfill({ response })
  })
  await ctx.route('**/harness-api/**', api)
  const page = await ctx.newPage()
  await page.goto(`/harness/live?${query}`)
  opened.push(page)
  return page
}

function counts(page: Page) {
  return page.evaluate(async () => {
    const pcs = (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? []
    const tracks = (window as unknown as { __tracks?: MediaStreamTrack[] }).__tracks ?? []
    let out = 0
    let inVideo = 0
    let publishing = 0
    for (const pc of pcs) {
      if (pc.connectionState === 'closed') continue
      if (pc.getTransceivers().some((t) => t.direction === 'sendonly')) publishing++
      ;(await pc.getStats()).forEach((s) => {
        if (s.type === 'outbound-rtp') out += s.bytesSent ?? 0
        if (s.type === 'inbound-rtp' && s.kind === 'video') inVideo += s.bytesReceived ?? 0
      })
    }
    return {
      made: pcs.length,
      publishing,
      out,
      inVideo,
      liveCamera: tracks.filter((t) => t.readyState === 'live').length,
    }
  })
}

const grows = async (page: Page, key: 'out' | 'inVideo') => {
  const a = (await counts(page))[key]
  await page.waitForTimeout(2000)
  return (await counts(page))[key] - a
}

test('a second window of mine is asked, and can watch only', async ({ browser }) => {
  const api = server()
  const first = await open(browser, 'as=a&claims=1', api)
  await first.getByRole('button', { name: 'Join with camera' }).click()
  await expect.poll(() => grows(first, 'out')).toBeGreaterThan(0)

  const second = await open(browser, 'as=a&claims=1', api)
  await second.getByRole('button', { name: 'Join with camera' }).click()
  await expect(second.getByText('Your camera and microphone are on in another window or device.')).toBeVisible()
  await second.getByRole('button', { name: 'Watch only' }).click()
  await expect(second.getByRole('button', { name: 'Move camera and microphone here' })).toBeVisible()
  const s = await counts(second)
  expect(s.publishing).toBe(0)
  expect(s.liveCamera).toBe(0) // never asked for the camera
  expect(await grows(first, 'out')).toBeGreaterThan(0) // the first carries on
})

test('moving the camera here stops the other window, with no tug of war', async ({ browser }) => {
  const api = server()
  const first = await open(browser, 'as=a&claims=1', api)
  await first.getByRole('button', { name: 'Join with camera' }).click()
  await expect.poll(() => grows(first, 'out')).toBeGreaterThan(0)
  const viewer = await open(browser, 'as=b&see=a', api)
  await expect.poll(() => grows(viewer, 'inVideo')).toBeGreaterThan(0)

  const second = await open(browser, 'as=a&claims=1', api)
  await second.getByRole('button', { name: 'Join with camera' }).click()
  await second.getByRole('button', { name: 'Move camera and microphone here' }).click()
  await expect.poll(() => grows(second, 'out')).toBeGreaterThan(0)

  // The first window lets go: nothing sent, camera light off, and it says so.
  await expect(first.getByText(/moved to another window or device/)).toBeVisible({ timeout: 20_000 })
  await expect.poll(async () => (await counts(first)).publishing).toBe(0)
  await expect.poll(async () => (await counts(first)).liveCamera).toBe(0)

  // Settled: neither window keeps reconnecting, and the viewer keeps seeing.
  const before = { first: (await counts(first)).made, second: (await counts(second)).made }
  await first.waitForTimeout(10_000)
  expect((await counts(first)).made).toBe(before.first)
  expect((await counts(second)).made).toBe(before.second)
  await expect.poll(() => grows(viewer, 'inVideo')).toBeGreaterThan(0)

  // And back again from the first window.
  await first.getByRole('button', { name: 'Move camera and microphone here' }).click()
  await expect.poll(() => grows(first, 'out')).toBeGreaterThan(0)
  await expect(second.getByText(/moved to another window or device/)).toBeVisible({ timeout: 20_000 })
})

test('leaving lets go, so another window joins without being asked', async ({ browser }) => {
  const api = server()
  const first = await open(browser, 'as=a&claims=1', api)
  await first.getByRole('button', { name: 'Join with camera' }).click()
  await expect.poll(() => grows(first, 'out')).toBeGreaterThan(0)
  await first.getByRole('button', { name: 'Leave' }).click()
  const second = await open(browser, 'as=a&claims=1', api)
  await second.getByRole('button', { name: 'Join with camera' }).click()
  await expect.poll(() => grows(second, 'out')).toBeGreaterThan(0)
  await expect(second.getByText('Your camera and microphone are on in another window or device.')).toHaveCount(0)
})

test('taken over while still asking for the camera: the late camera is stopped, nothing is sent', async ({ browser }) => {
  const api = server()
  // The first window's camera takes 6 s to arrive (a slow permission prompt).
  const first = await open(browser, 'as=a&claims=1&slowjoin=6000', api)
  await first.getByRole('button', { name: 'Join with camera' }).click()
  // Meanwhile the camera is moved to a second window.
  const second = await open(browser, 'as=a&claims=1', api)
  await second.getByRole('button', { name: 'Join with camera' }).click()
  await second.getByRole('button', { name: 'Move camera and microphone here' }).click()
  await expect.poll(() => grows(second, 'out')).toBeGreaterThan(0)
  await expect(first.getByText(/moved to another window or device/)).toBeVisible({ timeout: 20_000 })
  // After the first window's camera has arrived, it's stopped at once and never sent.
  await first.waitForTimeout(7000)
  const c = await counts(first)
  expect(c.liveCamera).toBe(0)
  expect(c.publishing).toBe(0)
  expect(await grows(first, 'out')).toBe(0)
  // The second window carries on undisturbed.
  const made = (await counts(second)).made
  expect(await grows(second, 'out')).toBeGreaterThan(0)
  expect((await counts(second)).made).toBe(made)
})
