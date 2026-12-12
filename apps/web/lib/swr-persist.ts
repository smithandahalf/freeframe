'use client'

/**
 * Lists shown at once after a reload (fork). SWR keeps what it fetched in
 * memory only, so a reload, or reopening the phone app, showed an empty grid
 * or skeleton until the lists came back. The project, folder and asset lists
 * are saved in this browser when the page is hidden and seeded back into
 * SWR's cache on load; SWR still fetches them fresh straight away.
 *
 * Saved copies are dropped after 50 minutes: the thumbnail links in them are
 * signed for an hour. Signing out forgets them (clearPersistedSwr).
 */

const STORAGE_KEY = 'ff:swr-cache'
const MAX_AGE_MS = 50 * 60 * 1000
const MAX_CHARS = 1_500_000
const KEEP = [
  /^\/projects(\?scope=all)?$/,
  /^\/projects\/[^/?]+$/,
  /^\/projects\/[^/?]+\/assets\?folder_id=[^&]+$/,
  /^\/projects\/[^/?]+\/folders\?parent_id=[^&]+$/,
  /^\/projects\/[^/?]+\/folders\/tree$/,
  /^\/projects\/[^/?]+\/members$/,
]

type Saved = { at: number; entries: [string, unknown][] }
type AnyCache = { get: (k: string) => unknown; set: (k: string, v: unknown) => void; keys: () => IterableIterator<string> }

let seeded = false

/** Put the saved lists into SWR's cache, once, before the pages read it. */
export function seedSwrCache(cache: AnyCache) {
  if (seeded || typeof window === 'undefined') return
  seeded = true
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const saved = JSON.parse(raw) as Saved
      if (saved && Date.now() - saved.at <= MAX_AGE_MS) {
        for (const [k, data] of saved.entries) {
          if (typeof k === 'string' && KEEP.some((re) => re.test(k)) && cache.get(k) === undefined) cache.set(k, { data })
        }
      }
    }
  } catch {
    // unreadable: start empty
  }
  const flush = () => save(cache)
  window.addEventListener('pagehide', flush)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush()
  })
}

function save(cache: AnyCache) {
  try {
    const entries: [string, unknown][] = []
    for (const k of Array.from(cache.keys())) {
      if (!KEEP.some((re) => re.test(k))) continue
      const v = cache.get(k) as { data?: unknown; error?: unknown } | undefined
      if (v && v.data !== undefined && !v.error) entries.push([k, v.data])
    }
    let text = JSON.stringify({ at: Date.now(), entries } satisfies Saved)
    // Too big: keep the project lists and drop the rest rather than nothing.
    if (text.length > MAX_CHARS) {
      text = JSON.stringify({ at: Date.now(), entries: entries.filter(([k]) => !k.includes('/assets?')) } satisfies Saved)
    }
    if (text.length <= MAX_CHARS) localStorage.setItem(STORAGE_KEY, text)
  } catch {
    // storage full or blocked: nothing saved, nothing broken
  }
}

/** Sign-out: forget the saved lists. */
export function clearPersistedSwr() {
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // ignore
  }
}
