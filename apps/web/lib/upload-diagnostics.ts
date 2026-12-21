/**
 * A short timeline of each upload (fork), to tell afterwards what happened to
 * one left running: when it was queued and started, how fast it went, when it
 * stopped moving, whether the window went to the background, whether the Mac
 * app was keeping the computer awake, what the network did, retries, and when
 * the server acknowledged it and processed it.
 *
 * Only what is needed for that: no addresses, no presigned URLs, no tokens,
 * no file paths (a file's name, size and the version id). Kept in this
 * browser (the last 20 uploads, 300 events each) and read with
 * `window.__ffUploadDiagnostics()`, or in the Mac app with Help › Copy Upload
 * Diagnostics.
 */

export type DiagEvent =
  | 'queued' | 'started' | 'resumed' | 'auto-resume' | 'speed' | 'stalled' | 'moving-again' | 'retry'
  | 'all-sent' | 'finalizing' | 'acknowledged' | 'processing' | 'processed' | 'interrupted' | 'failed'
  | 'cancelled' | 'hidden' | 'visible' | 'offline' | 'online' | 'sleep' | 'wake' | 'focus'
  | 'awake-on' | 'awake-off' | 'recovery'

export interface DiagEntry {
  /** Milliseconds since the epoch. */
  t: number
  e: DiagEvent
  /** Small details: bytes, bytes/s, a reason, an attempt number. Never a URL. */
  d?: Record<string, string | number | boolean | null>
}

export interface DiagUpload {
  id: string
  name: string
  size: number
  versionId?: string
  events: DiagEntry[]
}

const KEY = 'ff-upload-diagnostics'
const MAX_UPLOADS = 20
const MAX_EVENTS = 300

let uploads: DiagUpload[] = load()
/** Events not about one upload (the window, the network, the Mac). */
let tab: DiagEntry[] = []
let saveTimer: ReturnType<typeof setTimeout> | null = null

function load(): DiagUpload[] {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(KEY)
    const parsed = raw ? (JSON.parse(raw) as { uploads?: DiagUpload[] }) : null
    return Array.isArray(parsed?.uploads) ? parsed!.uploads.slice(-MAX_UPLOADS) : []
  } catch {
    return []
  }
}

function save() {
  if (saveTimer !== null) return
  // At most every few seconds: a progress tick must not write storage.
  saveTimer = setTimeout(() => {
    saveTimer = null
    try {
      localStorage.setItem(KEY, JSON.stringify({ uploads, tab: tab.slice(-MAX_EVENTS) }))
    } catch {
      // Storage full or blocked: kept in memory only.
    }
  }, 3000)
}

/** Strip anything that looks like an address or a credential from a detail. */
function clean(d?: DiagEntry['d']): DiagEntry['d'] | undefined {
  if (!d) return undefined
  const out: NonNullable<DiagEntry['d']> = {}
  for (const [k, v] of Object.entries(d)) {
    if (typeof v === 'string') {
      if (/https?:\/\/|X-Amz-|token|signature|bearer/i.test(v)) continue
      out[k] = v.slice(0, 160)
    } else out[k] = v
  }
  return out
}

/** Record an event about one upload (created on first mention). */
export function diag(id: string, e: DiagEvent, d?: DiagEntry['d'], about?: { name?: string; size?: number; versionId?: string }): void {
  let u = uploads.find((x) => x.id === id)
  if (!u) {
    u = { id, name: about?.name ?? '', size: about?.size ?? 0, events: [] }
    uploads.push(u)
    if (uploads.length > MAX_UPLOADS) uploads = uploads.slice(-MAX_UPLOADS)
  }
  if (about?.versionId) u.versionId = about.versionId
  if (about?.name) u.name = about.name
  if (about?.size) u.size = about.size
  u.events.push({ t: Date.now(), e, d: clean(d) })
  if (u.events.length > MAX_EVENTS) u.events.splice(0, u.events.length - MAX_EVENTS)
  save()
}

/** Record an event about the tab (window, network, sleep). */
export function diagTab(e: DiagEvent, d?: DiagEntry['d']): void {
  tab.push({ t: Date.now(), e, d: clean(d) })
  if (tab.length > MAX_EVENTS) tab = tab.slice(-MAX_EVENTS)
  save()
}

/** Everything recorded, as text a person can read and paste into a report. */
export function diagnosticsText(): string {
  const at = (t: number) => new Date(t).toISOString().replace('T', ' ').slice(0, 19)
  const fmt = (x: DiagEntry) => `${at(x.t)}  ${x.e}${x.d ? '  ' + Object.entries(x.d).map(([k, v]) => `${k}=${v}`).join(' ') : ''}`
  const lines = ['FreeFrame upload diagnostics', `made ${at(Date.now())}`, '', '— this window —', ...tab.map(fmt)]
  for (const u of uploads) {
    lines.push('', `— ${u.name || 'upload'} (${u.size} bytes${u.versionId ? `, version ${u.versionId}` : ''}) —`, ...u.events.map(fmt))
  }
  return lines.join('\n')
}

/** For tests. */
export function __resetDiagnostics(): void {
  uploads = []
  tab = []
  if (saveTimer !== null) clearTimeout(saveTimer)
  saveTimer = null
}

export function __diagnosticsState() {
  return { uploads, tab }
}

if (typeof window !== 'undefined') {
  ;(window as unknown as { __ffUploadDiagnostics?: () => string }).__ffUploadDiagnostics = diagnosticsText
}
