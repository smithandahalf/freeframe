/**
 * The frame a video element is showing, read from the picture of the
 * 23.976 test clip (each frame draws its number as twelve bits across the
 * top), and helpers to wait for it. The same reading as e2e/players.
 */
import type { Locator, Page } from '@playwright/test'
import { FPS } from './world'

export const mid = (frame: number) => (frame + 0.5) / FPS

/** The frame on screen in `video` once the picture has settled. */
export async function frameOf(video: Locator): Promise<number> {
  return video.evaluate(async (v: HTMLVideoElement) => {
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
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 50))
      if (v.readyState < 2) continue
      const n = read()
      if (n === prev && !v.seeking) return n
      prev = n
    }
    return prev
  })
}

/** The clip's constant offset between a frame index and the number drawn. */
export async function clipOffset(video: Locator): Promise<number> {
  await video.evaluate(
    (v: HTMLVideoElement, t: number) =>
      new Promise<void>((r) => {
        const go = () => {
          v.addEventListener('seeked', () => r(), { once: true })
          v.currentTime = t
        }
        if (v.readyState >= 1) go()
        else v.addEventListener('loadedmetadata', go, { once: true })
      }),
    mid(10),
  )
  return (await frameOf(video)) - 10
}

/** Puts the video on a frame, paused, as a scrub would (the page hears the seek). */
export async function seekVideo(video: Locator, frame: number): Promise<void> {
  await video.evaluate(
    (v: HTMLVideoElement, t: number) =>
      new Promise<void>((r) => {
        v.pause()
        v.addEventListener('seeked', () => r(), { once: true })
        v.currentTime = t
      }),
    mid(frame),
  )
}

/** The page's main video: the largest one on screen (not a thumbnail). */
export async function mainVideo(page: Page): Promise<Locator> {
  await page.locator('video').first().waitFor({ state: 'attached', timeout: 20_000 })
  // Laid out (a player still loading can be zero-sized).
  await page.waitForFunction(() => [...document.querySelectorAll('video')].some((v) => v.getBoundingClientRect().width > 0), null, { timeout: 20_000 })
  const i = await page.locator('video').evaluateAll((vs) => {
    let best = -1
    let area = 0
    vs.forEach((v, n) => {
      const r = v.getBoundingClientRect()
      if (r.width * r.height > area) {
        area = r.width * r.height
        best = n
      }
    })
    return best
  })
  if (i < 0) throw new Error('no video on the page')
  return page.locator('video').nth(i)
}

export async function isPaused(video: Locator): Promise<boolean> {
  return video.evaluate((v: HTMLVideoElement) => v.paused)
}
