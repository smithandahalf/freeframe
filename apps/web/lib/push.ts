/**
 * Push notifications on this device (fork): a browser, an installed web app
 * (on iPhone, only once it's on the Home Screen), or the Review Mac app
 * (which shows Mac notifications itself while it's open). See routers/push.py.
 */
import { api } from '@/lib/api'
import { withBasePath } from '@/lib/base-path'

export type PushTopic = 'dm' | 'mention' | 'thread' | 'comments' | 'channel'
export interface PushDevice {
  id: string
  device: string
  endpoint: string
  topics: Record<PushTopic, boolean>
  created_at: string | null
  last_sent_at: string | null
}

export const TOPIC_LABELS: { key: PushTopic; label: string }[] = [
  { key: 'dm', label: 'Direct messages' },
  { key: 'mention', label: '@mentions in chat' },
  { key: 'thread', label: 'Replies in threads you’re in' },
  { key: 'comments', label: 'Comments, replies and approvals on your work' },
  { key: 'channel', label: 'Every chat message' },
]

const FLAG = 'ff-push-on'

export function pushSupported(): boolean {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
}

export function isIOS(): boolean {
  if (typeof navigator === 'undefined') return false
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
}

/** Opened from the Home Screen (or an installed app), not a browser tab. */
export function standalone(): boolean {
  if (typeof window === 'undefined') return false
  return window.matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true
}

/** The Review Mac app's version: 3 and up show Mac notifications. 0: not the app. */
export function macAppVersion(): number {
  if (typeof window === 'undefined') return 0
  const w = window as unknown as { __reviewApp?: number; webkit?: { messageHandlers?: { freeframe?: unknown } } }
  if (!w.webkit?.messageHandlers?.freeframe) return 0
  return Number(w.__reviewApp ?? 1)
}

/** Whether this browser already gets pushes (so the page needn't notify too). */
export function pushOnHere(): boolean {
  try {
    return window.localStorage.getItem(FLAG) === '1'
  } catch {
    return false
  }
}

function setFlag(on: boolean) {
  try {
    window.localStorage.setItem(FLAG, on ? '1' : '0')
  } catch {
    // not kept
  }
}

function deviceName(): string {
  const ua = navigator.userAgent
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) || isIOS() ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Device'
  if (os === 'iPhone' || os === 'iPad') return standalone() ? `${os} (Home Screen app)` : os
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser'
  return `${browser} on ${os}${standalone() ? ' (app)' : ''}`
}

function keyBytes(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob((b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'))
  const out = new Uint8Array(new ArrayBuffer(s.length))
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const reg = await navigator.serviceWorker.register(withBasePath('/sw.js'), { scope: withBasePath('/') })
  await navigator.serviceWorker.ready
  return reg
}

export async function currentEndpoint(): Promise<string | null> {
  if (!pushSupported()) return null
  try {
    const reg = await navigator.serviceWorker.getRegistration(withBasePath('/'))
    const sub = reg ? await reg.pushManager.getSubscription() : null
    return sub?.endpoint ?? null
  } catch {
    return null
  }
}

/** Ask, subscribe and tell the server. Call straight from a tap (iPhone
 *  only asks in answer to one). */
export async function turnOn(): Promise<PushDevice> {
  const perm = await Notification.requestPermission()
  if (perm !== 'granted') {
    throw new Error(perm === 'denied' ? 'Notifications are blocked for this site. Allow them in the browser’s (or iPhone’s) settings, then try again.' : 'Notifications weren’t allowed')
  }
  const reg = await registration()
  const { key } = await api.get<{ key: string }>('/push/key')
  let sub = await reg.pushManager.getSubscription()
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) })
  const j = sub.toJSON()
  const dev = await api.post<PushDevice>('/push/devices', { endpoint: j.endpoint, keys: j.keys, device: deviceName() })
  setFlag(true)
  return dev
}

export async function turnOff(id: string): Promise<void> {
  try {
    const reg = await navigator.serviceWorker.getRegistration(withBasePath('/'))
    const sub = reg ? await reg.pushManager.getSubscription() : null
    await sub?.unsubscribe()
  } catch {
    // gone already
  }
  setFlag(false)
  await api.delete(`/push/devices/${id}`)
}

/** On each visit: keep this device's subscription linked to whoever's signed in. */
export async function refreshPush(): Promise<void> {
  if (!pushSupported() || Notification.permission !== 'granted') return
  try {
    const reg = await navigator.serviceWorker.getRegistration(withBasePath('/'))
    const sub = reg ? await reg.pushManager.getSubscription() : null
    if (!sub) {
      setFlag(false)
      return
    }
    const j = sub.toJSON()
    await api.post('/push/devices', { endpoint: j.endpoint, keys: j.keys, device: deviceName() })
    setFlag(true)
  } catch {
    // tried again next visit
  }
}

/** The Mac app: a Mac notification (app version 3 and up). */
export function macNotify(title: string, body: string, url: string) {
  const w = window as unknown as { webkit?: { messageHandlers?: { freeframe?: { postMessage: (m: unknown) => void } } } }
  w.webkit?.messageHandlers?.freeframe?.postMessage({ kind: 'notify', title, body, url })
}
