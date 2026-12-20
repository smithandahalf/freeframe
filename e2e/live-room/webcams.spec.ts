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

// Every page a test opened, so a failure can print what each one saw.
const opened: { query: string; page: Page }[] = []
test.beforeEach(() => {
  opened.length = 0
})
test.afterEach(async ({}, info) => {
  // Every page closes when its test ends. Pages left open from earlier
  // tests kept publishing to the same camera paths, and two publishers of
  // one path take it from each other over and over.
  const done = async () => {
    for (const { page } of opened) await page.context().close().catch(() => {})
  }
  if (info.status === info.expectedStatus) return done()
  for (const { query, page } of opened) {
    const state = await page
      .evaluate(() => {
        const pcs = (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? []
        return {
          pcs: pcs.map((p) => `${p.connectionState}/${p.getTransceivers().map((t) => `${t.direction}:${t.receiver.track?.kind}`).join(',')}`),
          text: document.body.innerText.replace(/\s+/g, ' ').slice(0, 400),
        }
      })
      .catch((e) => ({ error: String(e) }))
    console.log(`[diag] ${new Date().toISOString()} ${query}: ${JSON.stringify(state)} bytes=${JSON.stringify(await bytes(page).catch(() => null))}`)
  }
  await done()
})

async function open(browser: Browser, query: string, storage: Record<string, string> = {}): Promise<Page> {
  const ctx = await browser.newContext()
  if (Object.keys(storage).length) {
    await ctx.addInitScript((items) => {
      for (const [k, v] of Object.entries(items)) localStorage.setItem(k, v)
    }, storage)
  }
  // WHIP and WHEP go to MediaMTX, as Traefik sends /live-media/ in production.
  await ctx.route('**/live-media/**', async (route) => {
    const u = new URL(route.request().url())
    const target = new URL(u.pathname + u.search, MEDIAMTX)
    const response = await route.fetch({ url: target.toString() })
    await route.fulfill({ response })
  })
  const page = await ctx.newPage()
  page.on('console', (m) => console.log(`[${query}] ${m.text()}`))
  await page.goto(`/harness/live?${query}`)
  opened.push({ query, page })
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

/** Every camera and microphone track the page started, and their states. */
function devices(page: Page) {
  return page.evaluate(() => {
    const t = (window as unknown as { __tracks?: MediaStreamTrack[] }).__tracks ?? []
    return {
      liveVideo: t.filter((x) => x.kind === 'video' && x.readyState === 'live').length,
      videoStarted: t.filter((x) => x.kind === 'video').length,
      liveAudio: t.filter((x) => x.kind === 'audio' && x.readyState === 'live').length,
    }
  })
}

const settle = (page: Page) => page.waitForTimeout(3000)

test('camera on then straight off before the camera arrives: it ends up off', async ({ browser }) => {
  const c = await open(browser, 'as=c&slowcam=1500')
  await c.getByRole('button', { name: 'Join with microphone only' }).click()
  await expect.poll(async () => (await growth(c)).outAudio).toBeGreaterThan(0)
  const made = (await bytes(c)).made
  await c.getByRole('button', { name: 'Turn camera on' }).click()
  await c.getByRole('button', { name: 'Turn camera off' }).click()
  await settle(c)
  expect((await devices(c)).liveVideo).toBe(0) // its light is off
  expect((await bytes(c)).made).toBe(made) // never sent: no new connection
  expect((await growth(c)).outVideo).toBe(0)
  expect((await growth(c)).outAudio).toBeGreaterThan(0)
})

test('on, off, on quickly: one camera, sent', async ({ browser }) => {
  const a = await open(browser, 'as=a&slowcam=1000')
  await joinWithCamera(a)
  await a.getByRole('button', { name: 'Turn camera off' }).click()
  await a.getByRole('button', { name: 'Turn camera on' }).click()
  await a.getByRole('button', { name: 'Turn camera off' }).click()
  await a.getByRole('button', { name: 'Turn camera on' }).click()
  await settle(a)
  await expect.poll(async () => (await devices(a)).liveVideo).toBe(1)
  await expect.poll(async () => (await growth(a)).outVideo).toBeGreaterThan(0)
  const b = await open(browser, 'as=b&see=a')
  await expect.poll(async () => (await growth(b)).inVideo).toBeGreaterThan(0)
})

test('choosing a quality while the camera is off keeps it off', async ({ browser }) => {
  const a = await open(browser, 'as=a')
  await joinWithCamera(a)
  await a.getByRole('button', { name: 'Turn camera off' }).click()
  await expect.poll(async () => (await devices(a)).liveVideo).toBe(0)
  for (const q of ['high', 'economy', 'auto']) await a.getByLabel('What my camera sends').selectOption(q)
  await settle(a)
  expect((await devices(a)).liveVideo).toBe(0)
  expect((await growth(a)).outVideo).toBe(0)
  await expect(a.getByRole('button', { name: 'Turn camera on' })).toBeVisible()
  // Turned on, it uses the quality chosen meanwhile.
  await a.getByLabel('What my camera sends').selectOption('economy')
  await a.getByRole('button', { name: 'Turn camera on' }).click()
  await expect.poll(async () => (await bytes(a)).maxBitrate).toBe(150_000)
})

test('leaving while the camera is starting leaves nothing running', async ({ browser }) => {
  const c = await open(browser, 'as=c&slowcam=1500')
  await c.getByRole('button', { name: 'Join with microphone only' }).click()
  await expect.poll(async () => (await growth(c)).outAudio).toBeGreaterThan(0)
  await c.getByRole('button', { name: 'Turn camera on' }).click()
  await c.getByRole('button', { name: 'Leave' }).click()
  await settle(c)
  const d = await devices(c)
  expect(d.liveVideo).toBe(0)
  expect(d.liveAudio).toBe(0)
  expect((await bytes(c)).open).toBe(0)
})

test('Join with camera works after audio only was remembered by an older version', async ({ browser }) => {
  const a = await open(browser, 'as=a', { 'ff:live-camera-profile': 'audio' })
  await joinWithCamera(a)
  await expect.poll(async () => (await bytes(a)).maxBitrate).toBe(400_000)
})

test('a replaced microphone stays muted, on the same connection', async ({ browser }) => {
  const a = await open(browser, 'as=a')
  await joinWithCamera(a)
  await a.getByRole('button', { name: 'Mute microphone' }).click()
  const made = (await bytes(a)).made
  // The microphone goes away (as when a headset is unplugged).
  await a.evaluate(() => {
    const t = (window as unknown as { __tracks: MediaStreamTrack[] }).__tracks.find((x) => x.kind === 'audio' && x.readyState === 'live')!
    t.stop()
    t.dispatchEvent(new Event('ended'))
  })
  await expect.poll(() =>
    a.evaluate(() => {
      const pcs = (window as unknown as { __pcs: RTCPeerConnection[] }).__pcs.filter((p) => p.connectionState !== 'closed')
      const s = pcs.flatMap((p) => p.getSenders()).find((x) => x.track?.kind === 'audio')
      return s?.track ? { live: s.track.readyState === 'live', enabled: s.track.enabled } : null
    }),
  ).toEqual({ live: true, enabled: false })
  expect((await bytes(a)).made).toBe(made)
  await expect(a.getByRole('button', { name: 'Unmute microphone' })).toBeVisible()
})

test('a reconnect while the camera is off brings no picture back; turning it on does', async ({ browser }) => {
  const a = await open(browser, 'as=a')
  await joinWithCamera(a)
  const b = await open(browser, 'as=b&see=a')
  await expect.poll(async () => (await growth(b)).inVideo).toBeGreaterThan(0)
  await a.getByRole('button', { name: 'Turn camera off' }).click()
  await expect.poll(async () => (await devices(a)).liveVideo).toBe(0)
  const made = (await bytes(a)).made

  // The publishing connection reports failure, as it would after a
  // network outage: the room sends again by itself.
  await a.evaluate(() => {
    const pcs = (window as unknown as { __pcs: RTCPeerConnection[] }).__pcs
    const pc = pcs.find((p) => p.connectionState !== 'closed' && p.getSenders().some((s) => s.track?.kind === 'audio'))!
    Object.defineProperty(pc, 'connectionState', { get: () => 'failed', configurable: true })
    pc.dispatchEvent(new Event('connectionstatechange'))
  })
  await expect.poll(async () => (await bytes(a)).made, { message: 'sent again' }).toBeGreaterThan(made)
  await expect.poll(async () => (await growth(a)).outAudio, { message: 'voice back' }).toBeGreaterThan(0)
  const after = await bytes(a)
  expect(after.videoSenders).toBe(0) // reconnected without a picture
  expect((await growth(a)).outVideo).toBe(0)
  expect((await devices(a)).liveVideo).toBe(0) // camera light stays off
  await expect(a.getByRole('button', { name: 'Turn camera on' })).toBeVisible()
  await expect.poll(async () => (await growth(b)).inAudio, { message: 'b hears a again' }).toBeGreaterThan(0)

  // Turned on afterwards: sent again with a picture, which b sees.
  await a.getByRole('button', { name: 'Turn camera on' }).click()
  await expect.poll(async () => (await growth(a)).outVideo).toBeGreaterThan(0)
  await expect.poll(async () => (await growth(b)).inVideo, { message: 'b sees a again' }).toBeGreaterThan(0)
})

test('fresh credentials in a long session restart nothing', async ({ browser }) => {
  const a = await open(browser, 'as=a')
  await joinWithCamera(a)
  const b = await open(browser, 'as=b&see=a')
  await expect.poll(async () => (await growth(b)).inVideo).toBeGreaterThan(0)
  const madeA = (await bytes(a)).made
  const madeB = (await bytes(b)).made
  await a.evaluate(() => (window as unknown as { __renew: () => void }).__renew())
  await b.evaluate(() => (window as unknown as { __renew: () => void }).__renew())
  await settle(a)
  expect((await bytes(a)).made).toBe(madeA)
  expect((await bytes(b)).made).toBe(madeB)
  // Still flowing (polled: a shared CI runner can pause a stream for a
  // moment, which isn't what this checks).
  await expect.poll(async () => (await growth(a)).outVideo).toBeGreaterThan(0)
  await expect.poll(async () => (await growth(b)).inVideo).toBeGreaterThan(0)
  expect((await bytes(a)).made).toBe(madeA)
  expect((await bytes(b)).made).toBe(madeB)
})

test('a camera that goes silent while "connected" is set up again', async ({ browser }) => {
  const a = await open(browser, 'as=a')
  await joinWithCamera(a)
  const b = await open(browser, 'as=b&see=a')
  await expect.poll(async () => (await growth(b)).inVideo).toBeGreaterThan(0)
  const made = (await bytes(b)).made
  // a's connection stays up but sends nothing at all (a stalled route).
  await a.evaluate(async () => {
    const pcs = (window as unknown as { __pcs: RTCPeerConnection[] }).__pcs.filter((p) => p.connectionState !== 'closed')
    for (const pc of pcs) for (const s of pc.getSenders()) await s.replaceTrack(null)
  })
  // b's watchdog notices within about 12 s and sets up again.
  await expect.poll(async () => (await bytes(b)).made, { timeout: 30_000, message: 'b reconnects' }).toBeGreaterThan(made)
})
