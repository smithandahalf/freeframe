'use client'

/**
 * Titles and credits (fork): the list's shape, drawing a title card or the
 * end crawl on a canvas (the same drawing for the preview and the PNG
 * exports), fonts, and a small ZIP writer for "all cards". See
 * routers/titles.py on the API.
 */
import { api } from '@/lib/api'

export type SectionKind = 'opening' | 'main' | 'end_cards' | 'end_crawl' | 'other'

export interface TitleItem {
  id: string
  role: string
  names: string[]
  note?: string
  /** A look id; empty: the section's look. */
  look?: string | null
  /** The still to judge it over. */
  still?: { asset_id: string; version_id: string | null; t: number } | null
}

export interface TitleSection {
  id: string
  kind: SectionKind
  name: string
  /** Default look for the section's cards. */
  look?: string | null
  items: TitleItem[]
}

export interface Look {
  id: string
  name: string
  font: string
  weight: number
  /** Name height in px on a 1080-line frame. */
  size: number
  upper: boolean
  /** Letter spacing, em. */
  tracking: number
  color: string
  align: 'left' | 'center' | 'right'
  /** Anchor of the block, % of the frame. */
  x: number
  y: number
  role_font: string
  role_size: number
  role_color: string
  role_upper: boolean
  stack: 'role_above' | 'inline'
  shadow: boolean
  /** Turn of the whole block about its anchor, degrees clockwise. */
  rotate?: number
  /** Inspiration looks: what was matched to what, and the page. */
  note?: string
  source?: string
  /** The reference picture it recreates (from the inspiration page). */
  reference?: string
}

export interface TitlesDoc {
  sections: TitleSection[]
  looks: Look[]
  crawl: { seconds: number; look?: string | null }
}

export interface TitlesState {
  doc: TitlesDoc
  rev: number
  updated_at: string | null
}

export interface TitleVersion {
  id: string
  label: string
  cut_id: string | null
  cut_file: string | null
  created_at: string | null
}

export const SECTION_KINDS: { value: SectionKind; label: string }[] = [
  { value: 'opening', label: 'Opening titles' },
  { value: 'main', label: 'Main title' },
  { value: 'end_cards', label: 'End cards' },
  { value: 'end_crawl', label: 'End crawl' },
  { value: 'other', label: 'Other' },
]

export const FONTS = [
  // Clean sans
  'Inter', 'DM Sans', 'Montserrat', 'Raleway', 'Josefin Sans', 'Jost', 'Space Grotesk', 'Work Sans', 'Karla',
  'Lato', 'Open Sans', 'Poppins', 'Rubik', 'Nunito Sans', 'Libre Franklin', 'IBM Plex Sans', 'Manrope',
  'Outfit', 'Sora', 'Syne', 'Unbounded', 'Tenor Sans', 'Questrial', 'Red Hat Display', 'Figtree',
  // Condensed and display
  'Oswald', 'Bebas Neue', 'Archivo Narrow', 'Anton', 'League Gothic', 'Barlow Condensed', 'Roboto Condensed',
  'Big Shoulders Display', 'Teko', 'Fjalla One', 'Antonio', 'Pathway Gothic One', 'Six Caps', 'Archivo Black',
  'Saira Condensed', 'Sofia Sans Extra Condensed',
  // Serif
  'Playfair Display', 'Cormorant Garamond', 'Cormorant', 'EB Garamond', 'Libre Baskerville', 'Cinzel',
  'Bodoni Moda', 'DM Serif Display', 'Fraunces', 'Lora', 'Merriweather', 'Crimson Pro', 'Spectral',
  'Source Serif 4', 'Noto Serif Display', 'IBM Plex Serif', 'Marcellus', 'Forum', 'Italiana',
  'Instrument Serif', 'Gloock', 'Abril Fatface', 'Prata', 'Cormorant SC', 'Cinzel Decorative',
  // Typewriter and mono
  'Courier Prime', 'Special Elite', 'IBM Plex Mono', 'Space Mono', 'JetBrains Mono',
  // Script and hand
  'Great Vibes', 'Pinyon Script', 'Allura', 'Caveat', 'Permanent Marker', 'Rock Salt',
]

export function newId() {
  return Math.random().toString(36).slice(2, 12)
}

export function defaultLook(): Look {
  return {
    id: newId(), name: 'Clean centred', font: 'Montserrat', weight: 500, size: 56, upper: true, tracking: 0.12,
    color: '#ffffff', align: 'center', x: 50, y: 50, role_font: 'Montserrat', role_size: 24, role_color: '#d4d4d8',
    role_upper: true, stack: 'role_above', shadow: true,
  }
}

// ── Shuffle ───────────────────────────────────────────────────────────────

/** Name / role pairings that work, and moods to colour them. */
const PAIRS: [string, string, number, boolean][] = [
  // name font, role font, weight, caps
  ['Montserrat', 'Montserrat', 500, true],
  ['Jost', 'Jost', 400, true],
  ['Cinzel', 'EB Garamond', 500, true],
  ['Playfair Display', 'Inter', 600, false],
  ['Cormorant Garamond', 'Cormorant Garamond', 500, false],
  ['EB Garamond', 'Raleway', 500, false],
  ['Libre Baskerville', 'Libre Baskerville', 400, false],
  ['Bebas Neue', 'Oswald', 400, true],
  ['Oswald', 'Archivo Narrow', 500, true],
  ['Archivo Narrow', 'Archivo Narrow', 600, true],
  ['Space Grotesk', 'Space Grotesk', 500, false],
  ['Josefin Sans', 'Josefin Sans', 300, true],
  ['DM Sans', 'Inter', 500, false],
  ['Raleway', 'Raleway', 300, true],
  ['Anton', 'Barlow Condensed', 400, true],
  ['League Gothic', 'Roboto Condensed', 400, true],
  ['Big Shoulders Display', 'Big Shoulders Display', 600, true],
  ['Six Caps', 'Oswald', 400, true],
  ['Bodoni Moda', 'Tenor Sans', 500, false],
  ['DM Serif Display', 'DM Sans', 400, false],
  ['Fraunces', 'Work Sans', 400, false],
  ['Italiana', 'Tenor Sans', 400, true],
  ['Marcellus', 'Marcellus', 400, true],
  ['Instrument Serif', 'Inter', 400, false],
  ['Gloock', 'Karla', 400, false],
  ['Cormorant SC', 'Cormorant Garamond', 500, true],
  ['Syne', 'Syne', 700, true],
  ['Unbounded', 'Manrope', 500, true],
  ['Sora', 'Sora', 300, true],
  ['Courier Prime', 'Courier Prime', 400, true],
  ['Special Elite', 'Courier Prime', 400, false],
  ['Great Vibes', 'Cormorant Garamond', 400, false],
  ['Permanent Marker', 'Karla', 400, false],
]
const PALETTES: [string, string][] = [
  ['#ffffff', '#d4d4d8'],
  ['#f5efe0', '#c9b98f'],
  ['#ffffff', '#ffd166'],
  ['#e9e4d8', '#9aa5a0'],
  ['#fafafa', '#8ec5ff'],
  ['#fff5f0', '#f4a3a3'],
  ['#111111', '#555555'],
]
const PLACES: [number, number, Look['align']][] = [
  [50, 50, 'center'], [50, 82, 'center'], [8, 80, 'left'], [92, 80, 'right'], [8, 18, 'left'], [50, 22, 'center'], [8, 50, 'left'],
]
const pick = <T,>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)]

/** A random but well-matched look. */
export function randomLook(): Look {
  const [font, roleFont, weight, upper] = pick(PAIRS)
  const [color, roleColor] = pick(PALETTES)
  const [x, y, align] = pick(PLACES)
  const display = /Bebas|Oswald|Archivo|Cinzel|Anton|League|Shoulders|Six Caps|Teko|Fjalla|Antonio|Pathway|Barlow|Condensed/.test(font)
  const script = /Vibes|Pinyon|Allura|Caveat|Marker|Salt/.test(font)
  // Scale, from understated to a statement; corners stay a bit smaller.
  const scale = pick([0.8, 1, 1, 1.3, 1.6, 2])
  const corner = align !== 'center'
  const base = (display ? 78 : script ? 84 : 64) * scale * (corner ? 0.75 : 1)
  const size = Math.round(Math.min(220, base * (0.9 + Math.random() * 0.25)))
  return {
    id: newId(),
    name: `${font} ${align === 'center' ? 'centred' : align}`,
    font,
    weight,
    size,
    upper,
    tracking: Math.round((upper ? 0.08 + Math.random() * 0.18 : Math.random() * 0.04) * 100) / 100,
    color,
    align,
    x,
    y,
    role_font: roleFont,
    role_size: Math.round(Math.min(90, Math.max(16, size * (0.32 + Math.random() * 0.12)))),
    role_color: roleColor,
    role_upper: Math.random() < 0.75,
    stack: Math.random() < 0.8 ? 'role_above' : 'inline',
    shadow: color !== '#111111',
  }
}

/** Used where a list has no looks yet (one object, so it is stable). */
export const DEFAULT_LOOK: Look = { ...defaultLook(), id: 'default' }

export function lookFor(doc: TitlesDoc, section: TitleSection | undefined, item?: TitleItem): Look {
  const id = item?.look || section?.look
  return doc.looks.find((l) => l.id === id) ?? doc.looks[0] ?? DEFAULT_LOOK
}

// ── Fonts ─────────────────────────────────────────────────────────────────

let fontsLinked = false
/** Loads the title fonts from Google Fonts, once. */
export function linkTitleFonts() {
  if (fontsLinked || typeof document === 'undefined') return
  fontsLinked = true
  // One stylesheet per family: Google refuses a request naming a weight a
  // family doesn't have, so each tries all weights, then fewer, then its own.
  const tries = (f: string) => {
    const fam = f.replace(/ /g, '+')
    return [`${fam}:wght@300;400;500;600;700;800`, `${fam}:wght@400;700`, fam]
  }
  const add = (list: string[]) => {
    const [first, ...rest] = list
    if (!first) return
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = `https://fonts.googleapis.com/css2?family=${first}&display=swap`
    link.onerror = () => {
      link.remove()
      add(rest)
    }
    document.head.appendChild(link)
  }
  FONTS.forEach((f) => add(tries(f)))
}

/** Waits until the look's fonts can be drawn on a canvas (or gives up). */
export async function fontsReady(looks: Look[]) {
  if (typeof document === 'undefined' || !document.fonts) return
  const loads = looks.flatMap((l) => [
    document.fonts.load(`${l.weight} 40px "${l.font}"`),
    document.fonts.load(`400 20px "${l.role_font}"`),
  ])
  await Promise.race([Promise.allSettled(loads), new Promise((r) => setTimeout(r, 2500))])
}

// ── Drawing ───────────────────────────────────────────────────────────────

type Ctx = CanvasRenderingContext2D & { letterSpacing?: string }

function setFont(ctx: Ctx, weight: number, px: number, family: string, tracking: number) {
  ctx.font = `${weight} ${px}px "${family}", sans-serif`
  ctx.letterSpacing = `${tracking * px}px`
}

/** One title card on a transparent canvas of `w` x `h`. */
/** The block's extent before turning, in px from its anchor (for the on-frame handles). */
export type CardBox = { left: number; right: number; top: number; bottom: number }

/**
 * How much a card's text shrinks to fit the frame (fork): role and name
 * together, so their sizes keep their ratio, inside a 5% margin from where
 * the block is anchored. 1 when it fits as set.
 */
export function fitScale(ctx: Ctx, w: number, h: number, look: Look, item: Pick<TitleItem, 'role' | 'names'>): number {
  const k = h / 1080
  const role = look.role_upper ? item.role.toUpperCase() : item.role
  const names = item.names.map((n) => (look.upper ? n.toUpperCase() : n))
  const roleTracking = Math.max(0.04, look.tracking)
  const width = (text: string, size: number, font: string, weight: number, tracking: number) => {
    setFont(ctx, weight, size, font, tracking)
    return ctx.measureText(text).width
  }
  const nameSize = look.size * k
  const roleSize = look.role_size * k
  const space = nameSize * 0.6
  const lines: { w: number; h: number }[] = []
  if (look.stack === 'inline' && role && names.length) {
    names.forEach((n, i) => {
      const nw = width(n, nameSize, look.font, look.weight, look.tracking)
      lines.push(i === 0 ? { w: width(role, roleSize, look.role_font, 400, roleTracking) + space + nw, h: Math.max(nameSize, roleSize) } : { w: nw, h: nameSize })
    })
  } else {
    if (role) lines.push({ w: width(role, roleSize, look.role_font, 400, roleTracking), h: roleSize })
    names.forEach((n) => lines.push({ w: width(n, nameSize, look.font, look.weight, look.tracking), h: nameSize }))
  }
  if (!lines.length) return 1
  const widest = Math.max(...lines.map((l) => l.w))
  const total = lines.reduce((a, l, i) => a + l.h + (i ? l.h * 0.45 : 0), 0)
  const x = (look.x / 100) * w
  const y = (look.y / 100) * h
  const m = 0.05
  const room = look.align === 'left' ? w * (1 - m) - x : look.align === 'right' ? x - w * m : 2 * Math.min(x - w * m, w * (1 - m) - x)
  const tall = 2 * Math.min(y - h * m, h * (1 - m) - y)
  const s = Math.min(1, room > 0 ? room / widest : 1, tall > 0 ? tall / total : 1)
  return Math.max(0.2, s)
}

export function drawCard(ctx: Ctx, w: number, h: number, look: Look, item: Pick<TitleItem, 'role' | 'names'>): CardBox {
  // Shrunk to fit the frame when it wouldn't (fork), role and name alike.
  const fit = fitScale(ctx, w, h, look, item)
  ctx.clearRect(0, 0, w, h)
  const k = (h / 1080) * fit
  const nameSize = look.size * k
  const roleSize = look.role_size * k
  const role = look.role_upper ? item.role.toUpperCase() : item.role
  const names = item.names.map((n) => (look.upper ? n.toUpperCase() : n))
  const roleTracking = Math.max(0.04, look.tracking)
  type Part = { text: string; size: number; font: string; weight: number; color: string; tracking: number }
  const rolePart = (text: string): Part => ({ text, size: roleSize, font: look.role_font, weight: 400, color: look.role_color, tracking: roleTracking })
  const namePart = (text: string): Part => ({ text, size: nameSize, font: look.font, weight: look.weight, color: look.color, tracking: look.tracking })
  // Each line is one or more parts on a shared baseline (role, then name, on
  // an inline card; each in its own font, size and colour).
  const lines: Part[][] = []
  if (look.stack === 'inline' && role && names.length) {
    names.forEach((n, i) => lines.push(i === 0 ? [rolePart(role), namePart(n)] : [namePart(n)]))
  } else {
    if (role) lines.push([rolePart(role)])
    names.forEach((n) => lines.push([namePart(n)]))
  }
  const height = (line: Part[]) => Math.max(...line.map((p) => p.size))
  const gap = (line: Part[]) => height(line) * 0.45
  const total = lines.reduce((a, l, i) => a + height(l) + (i ? gap(l) : 0), 0)
  let top = (look.y / 100) * h - total / 2
  const x = (look.x / 100) * w
  const ay = (look.y / 100) * h
  const box: CardBox = { left: Infinity, right: -Infinity, top: top - ay, bottom: top + total - ay }
  ctx.save()
  if (look.rotate) {
    ctx.translate(x, ay)
    ctx.rotate((look.rotate * Math.PI) / 180)
    ctx.translate(-x, -ay)
  }
  ctx.textBaseline = 'alphabetic'
  ctx.shadowColor = look.shadow ? 'rgba(0,0,0,0.65)' : 'transparent'
  ctx.shadowBlur = look.shadow ? 10 * k : 0
  ctx.shadowOffsetY = look.shadow ? 2 * k : 0
  const space = nameSize * 0.6
  lines.forEach((line, i) => {
    if (i) top += gap(line)
    const lh = height(line)
    const baseline = top + lh * 0.8
    const widths = line.map((p) => {
      setFont(ctx, p.weight, p.size, p.font, p.tracking)
      return ctx.measureText(p.text).width
    })
    const full = widths.reduce((a, b) => a + b, 0) + space * (line.length - 1)
    let cx = look.align === 'left' ? x : look.align === 'right' ? x - full : x - full / 2
    box.left = Math.min(box.left, cx - x)
    box.right = Math.max(box.right, cx + full - x)
    ctx.textAlign = 'left'
    line.forEach((p, j) => {
      setFont(ctx, p.weight, p.size, p.font, p.tracking)
      ctx.fillStyle = p.color
      ctx.fillText(p.text, cx, baseline)
      cx += widths[j] + space
    })
    top += lh
  })
  ctx.restore()
  if (!Number.isFinite(box.left)) Object.assign(box, { left: -20 * k, right: 20 * k })
  return box
}

/** The end crawl's layout: the height it needs at width `w`. */
export function crawlHeight(sections: TitleSection[], w: number, look: Look) {
  return drawCrawl(null, w, look, sections)
}

/**
 * The end crawl, two columns (role right of centre-left, names left of
 * centre-right), section names centred. Draws when `ctx` is given; returns
 * the height used either way (one screen of black above and below).
 */
export function drawCrawl(ctx: Ctx | null, w: number, look: Look, sections: TitleSection[]): number {
  const k = w / 1920
  const roleSize = Math.max(18, look.role_size) * k
  const nameSize = Math.max(22, Math.round(look.size * 0.6)) * k
  const head = nameSize * 1.3
  const screen = (w * 9) / 16
  let y = screen
  const mid = w / 2
  const gutter = 24 * k
  if (ctx) {
    ctx.textBaseline = 'top'
    ctx.shadowColor = 'transparent'
  }
  for (const s of sections) {
    if (s.name) {
      if (ctx) {
        setFont(ctx, look.weight, head, look.font, look.tracking)
        ctx.fillStyle = look.color
        ctx.textAlign = 'center'
        ctx.fillText(look.upper ? s.name.toUpperCase() : s.name, mid, y)
      }
      y += head * 2
    }
    for (const it of s.items) {
      const names = it.names.length ? it.names : ['']
      if (ctx && it.role) {
        setFont(ctx, 400, roleSize, look.role_font, Math.max(0.04, look.tracking))
        ctx.fillStyle = look.role_color
        ctx.textAlign = 'right'
        ctx.fillText(look.role_upper ? it.role.toUpperCase() : it.role, mid - gutter, y + (nameSize - roleSize) / 2)
      }
      for (const n of names) {
        if (ctx) {
          setFont(ctx, look.weight, nameSize, look.font, look.tracking)
          ctx.fillStyle = look.color
          ctx.textAlign = it.role ? 'left' : 'center'
          ctx.fillText(look.upper ? n.toUpperCase() : n, it.role ? mid + gutter : mid, y)
        }
        y += nameSize * 1.45
      }
      y += nameSize * 0.6
    }
    y += head * 1.5
  }
  return Math.ceil(y + screen)
}

export function canvasBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('png'))), 'image/png'))
}

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  setTimeout(() => {
    a.remove()
    URL.revokeObjectURL(url)
  }, 0)
}

export function safeName(s: string) {
  return (s || 'title').replace(/[^\p{L}\p{N} ._-]+/gu, '').trim().slice(0, 80) || 'title'
}

// ── ZIP (stored, no compression: PNGs are compressed already) ──────────────

const CRC = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(data: Uint8Array) {
  let c = 0xffffffff
  for (let i = 0; i < data.length; i++) c = CRC[(c ^ data[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

export async function zip(files: { name: string; blob: Blob }[]): Promise<Blob> {
  const enc = new TextEncoder()
  const parts: BlobPart[] = []
  const central: Uint8Array[] = []
  let offset = 0
  for (const f of files) {
    const data = new Uint8Array(await f.blob.arrayBuffer())
    const name = enc.encode(f.name)
    const crc = crc32(data)
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true)
    local.setUint16(4, 20, true)
    local.setUint16(6, 0x0800, true) // UTF-8 names
    local.setUint32(14, crc, true)
    local.setUint32(18, data.length, true)
    local.setUint32(22, data.length, true)
    local.setUint16(26, name.length, true)
    parts.push(local.buffer, name as unknown as BlobPart, data as unknown as BlobPart)
    const cen = new DataView(new ArrayBuffer(46))
    cen.setUint32(0, 0x02014b50, true)
    cen.setUint16(4, 20, true)
    cen.setUint16(6, 20, true)
    cen.setUint16(8, 0x0800, true)
    cen.setUint32(16, crc, true)
    cen.setUint32(20, data.length, true)
    cen.setUint32(24, data.length, true)
    cen.setUint16(28, name.length, true)
    cen.setUint32(42, offset, true)
    const entry = new Uint8Array(46 + name.length)
    entry.set(new Uint8Array(cen.buffer), 0)
    entry.set(name, 46)
    central.push(entry)
    offset += 30 + name.length + data.length
  }
  const size = central.reduce((a, c) => a + c.length, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, files.length, true)
  end.setUint16(10, files.length, true)
  end.setUint32(12, size, true)
  end.setUint32(16, offset, true)
  return new Blob([...parts, ...central, end.buffer] as unknown as BlobPart[], { type: 'application/zip' })
}

// ── API ───────────────────────────────────────────────────────────────────

export const titlesKey = (projectId: string) => `/projects/${projectId}/titles`

export function saveTitles(projectId: string, doc: TitlesDoc, rev: number) {
  return api.put<{ rev: number }>(titlesKey(projectId), { doc, rev })
}
