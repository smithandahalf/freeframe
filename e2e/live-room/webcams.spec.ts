import { expect, test, type Browser, type Page } from '@playwright/test'

/**
 * Webcam profiles, camera off and on, joining with the microphone only and
 * watching without cameras, against a real MediaMTX (fork). Every check
 * reads the real connections' byte counters: what was actually sent and
 * received, not what the page thinks it asked for.
 */

const MEDIAMTX = process.env.LIVE_MEDIAMTX ?? 'http://localhost:8889'

interface Bytes {
  outVideo: number
  outAudio: number
  inVideo: number
  inAudio: number
  open: number
  made: number
  frameHeight: number
  videoSenders: number
  maxBitrate: number | null
  senderTrack: 'video' | 'none' | 'absent'
}

async function open(browser: Browser, query: string): Promise<Page> {
  const ctx = await browser.newContext()
  // WHIP and WHEP go to MediaMTX, as Traefik sends /live-media/ in production.
  await ctx.route('**/live-media/**', async (route) => {
    const u = new URL(route.request().url())
    const target = new URL(u.pathname + u.search, MEDIAMTX)
    const response = await route.fetch({ url: target.toString() })
    await route.fulfill({ response })
  })
  const page = await ctx.newPage()
  await page.goto(`/harness/live?${query}`)
  return page
}

function bytes(page: Page): Promise<Bytes> {
  return page.evaluate(async () => {
    const out = {
      outVideo: 0,
      outAudio: 0,
      inVideo: 0,
      inAudio: 0,
      open: 0,
      made: 0,
      frameHeight: 0,
      videoSenders: 0,
      maxBitrate: null as number | null,
      senderTrack: 'absent' as 'video' | 'none' | 'absent',
    }
    const pcs = (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? []
    out.made = pcs.length
    for (const pc of pcs) {
      if (pc.connectionState === 'closed') continue
      out.open++
      for (const t of pc.getTransceivers()) {
        if (t.direction === 'sendonly' && t.receiver.track?.kind === 'video') {
          out.videoSenders++
          out.senderTrack = t.sender.track ? 'video' : 'none'
          out.maxBitrate = t.sender.getParameters().encodings?.[0]?.maxBitrate ?? null
        }
      }
      const r = await pc.getStats()
      r.forEach((s) => {
        if (s.type === 'outbound-rtp') {
          if (s.kind === 'video') out.outVideo += s.bytesSent ?? 0
          else out.outAudio += s.bytesSent ?? 0
        } else if (s.type === 'inbound-rtp') {
          if (s.kind === 'video') {
            out.inVideo += s.bytesReceived ?? 0
            out.frameHeight = Math.max(out.frameHeight, s.frameHeight ?? 0)
          } else out.inAudio += s.bytesReceived ?? 0
        }
      })
    }
    return out
  })
}

/** How much each counter grew over a couple of seconds. */
async function growth(page: Page, ms = 2500) {
  const a = await bytes(page)
  await page.waitForTimeout(ms)
  const b = await bytes(page)
  return {
    outVideo: b.outVideo - a.outVideo,
    outAudio: b.outAudio - a.outAudio,
    inVideo: b.inVideo - a.inVideo,
    inAudio: b.inAudio - a.inAudio,
    made: b.made - a.made,
  }
}

async function joinWithCamera(page: Page) {
  await page.getByRole('button', { name: 'Join with camera' }).click()
  await expect.poll(async () => (await bytes(page)).outVideo, { message: 'camera sending' }).toBeGreaterThan(0)
}

test('profiles change the same connection; camera off stops the picture and keeps the voice', async ({ browser }) => {
  const a = await open(browser, 'as=a')
  await joinWithCamera(a)
  // Auto starts at Standard: 0.4 Mbps.
  await expect.poll(async () => (await bytes(a)).maxBitrate).toBe(400_000)

  const b = await open(browser, 'as=b&see=a')
  await expect.poll(async () => (await growth(b)).inVideo, { message: 'b sees a' }).toBeGreaterThan(0)
  await expect.poll(async () => (await bytes(b)).frameHeight).toBeGreaterThan(0)
  expect((await bytes(b)).frameHeight).toBeLessThanOrEqual(360)

  const before = await bytes(a)
  await a.getByLabel('What my camera sends').selectOption('high')
  await expect.poll(async () => (await bytes(a)).maxBitrate).toBe(1_500_000)
  await a.getByLabel('What my camera sends').selectOption('economy')
  await expect.poll(async () => (await bytes(a)).maxBitrate).toBe(150_000)
  // No new connection for any of it.
  expect((await bytes(a)).made).toBe(before.made)

  // Camera off: the picture leaves the connection, the voice stays on it.
  await a.getByRole('button', { name: 'Turn camera off' }).click()
  await expect.poll(async () => (await bytes(a)).senderTrack).toBe('none')
  await expect.poll(async () => (await growth(a)).outVideo, { message: 'no picture sent' }).toBe(0)
  const off = await growth(a)
  expect(off.outAudio).toBeGreaterThan(0)
  expect(off.made).toBe(0)
  expect((await bytes(a)).made).toBe(before.made)
  await expect.poll(async () => (await growth(b)).inVideo, { message: 'b gets no picture' }).toBe(0)
  expect((await growth(b)).inAudio).toBeGreaterThan(0)

  // And on again: same connection, the picture comes back.
  await a.getByRole('button', { name: 'Turn camera on' }).click()
  await expect.poll(async () => (await growth(a)).outVideo).toBeGreaterThan(0)
  expect((await bytes(a)).made).toBe(before.made)
  await expect.poll(async () => (await growth(b)).inVideo, { message: 'b sees a again' }).toBeGreaterThan(0)
})

test("others' cameras off pulls their sound and no picture", async ({ browser }) => {
  const a = await open(browser, 'as=a')
  await joinWithCamera(a)
  const b = await open(browser, 'as=b&see=a')
  await expect.poll(async () => (await growth(b)).inVideo).toBeGreaterThan(0)

  await b.getByRole('button', { name: 'Cameras', exact: true }).click()
  // A new connection asking for sound only; the old one is closed.
  await expect.poll(async () => (await bytes(b)).open).toBe(1)
  await expect.poll(async () => (await growth(b)).inAudio, { message: 'sound arrives' }).toBeGreaterThan(0)
  const now = await bytes(b)
  expect(now.inVideo).toBe(0)
  await expect(b.getByText('Sound only')).toBeVisible()
})

test('joining with the microphone only, then turning the camera on', async ({ browser }) => {
  const c = await open(browser, 'as=c')
  await c.getByRole('button', { name: 'Join with microphone only' }).click()
  await expect.poll(async () => (await growth(c)).outAudio).toBeGreaterThan(0)
  expect((await bytes(c)).outVideo).toBe(0)
  expect((await bytes(c)).videoSenders).toBe(0)

  const b = await open(browser, 'as=b&see=c')
  await expect.poll(async () => (await growth(b)).inAudio).toBeGreaterThan(0)
  expect((await bytes(b)).inVideo).toBe(0)

  // Started without a picture: sent again, once, with one.
  await c.getByRole('button', { name: 'Turn camera on' }).click()
  await expect.poll(async () => (await growth(c)).outVideo).toBeGreaterThan(0)
  await expect.poll(async () => (await growth(b)).inVideo, { message: 'b now sees c' }).toBeGreaterThan(0)
})
