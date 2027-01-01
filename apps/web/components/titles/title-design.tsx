'use client'

/**
 * The title designer's pieces (fork), shared by the project's Titles page and
 * a tracker link's titles tab: a card drawn over black or a frame of the cut,
 * exporting it as a still, and the editor for a look.
 */
import * as React from 'react'
import useSWR from 'swr'
import * as Popover from '@radix-ui/react-popover'
import { Check, ImageDown, Loader2, Move } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { DEFAULT_LOOK, FONTS, canvasBlob, downloadBlob, drawCard, fontsReady, safeName, type CardBox, type Look, type TitleItem } from '@/lib/titles'
import { useVideoPlayer } from '@/hooks/use-video-player'
import { snapPercent } from '@/lib/workspace-tools'
import { titleBounds } from '@/lib/title-layout'
import { cn } from '@/lib/utils'

/** A frame of the cut behind a card. */
export type Still = { asset_id: string; version_id: string | null; t: number }

export function IconBtn({ label, disabled, onClick, children }: { label: string; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-tertiary hover:bg-white/10 hover:text-text-primary disabled:opacity-30"
    >
      {children}
    </button>
  )
}


/** A card drawn over a still, as it will look. */
export function CardPreview({
  look,
  item,
  still,
  onDuration,
  src: givenSrc,
  onLook,
}: {
  look: Look
  item: Pick<TitleItem, 'role' | 'names'>
  still: Still | null
  onDuration?: (seconds: number) => void
  /** Play this stream behind the card instead of fetching the cut's (links). */
  src?: string | null
  /** Given: the card can be moved, sized and turned by hand on the frame. */
  onLook?: (patch: Partial<Look>) => void
}) {
  const ref = React.useRef<HTMLCanvasElement>(null)
  const [guides, setGuides] = React.useState(false)
  const [handles, setHandles] = React.useState(false)
  const [box, setBox] = React.useState<CardBox | null>(null)
  // Only legacy pins without a version should follow the current cut.
  const request = givenSrc === undefined && still
    ? '/assets/' + still.asset_id + '/stream' + (still.version_id ? '?version_id=' + still.version_id : '')
    : null
  const { data: stream, error: streamError, mutate: retry } = useSWR<{ url: string }>(
    request, (k: string) => api.get<{ url: string }>(k),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  )
  const raw = givenSrc !== undefined ? givenSrc : stream?.url ?? null
  const src = raw ? (raw.startsWith('/') ? `${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'}${raw}` : raw) : null
  const player = useVideoPlayer(src, { detached: true })
  const { videoRef } = player
  const [ready, setReady] = React.useState(false)
  const [seenSrc, setSeenSrc] = React.useState(src)
  if (src !== seenSrc) {
    setSeenSrc(src)
    setReady(false)
  }
  const t = still?.t ?? 0
  React.useEffect(() => {
    const v = videoRef.current
    if (!v || !src) return
    const go = () => {
      if (v.duration && Number.isFinite(v.duration)) onDuration?.(v.duration)
      v.currentTime = Math.min(t, Math.max(0, (v.duration || t) - 0.1))
    }
    const shown = () => setReady(true)
    v.addEventListener('seeked', shown)
    if (v.readyState >= 1) go()
    else v.addEventListener('loadedmetadata', go, { once: true })
    return () => {
      v.removeEventListener('loadedmetadata', go)
      v.removeEventListener('seeked', shown)
    }
  }, [videoRef, src, t, onDuration])
  const stillError =
    still && streamError
      ? streamError instanceof ApiError
        ? streamError.detail
        : "Couldn't load that video"
      : null

  // Fonts are waited for when they change, not on every slider step.
  const [fontTick, setFontTick] = React.useState(0)
  const fontKey = `${look.weight}|${look.font}|${look.role_font}`
  React.useEffect(() => {
    let alive = true
    const [weight, font, roleFont] = fontKey.split('|')
    void fontsReady([{ ...DEFAULT_LOOK, weight: Number(weight), font, role_font: roleFont }]).then(() => alive && setFontTick((n) => n + 1))
    return () => {
      alive = false
    }
  }, [fontKey])
  // Drawn once per screen refresh at most, however fast a slider moves.
  React.useEffect(() => {
    const c = ref.current
    if (!c) return
    const raf = requestAnimationFrame(() => {
      const b = drawCard(c.getContext('2d')!, c.width, c.height, look, item)
      if (handles || guides) setBox(b)
    })
    return () => cancelAnimationFrame(raf)
  }, [look, item, fontTick, handles, guides])
  return (
    <div className="group relative aspect-video w-full bg-black">
      {src && (
        <video
          ref={videoRef}
          muted
          playsInline
          preload="auto"
          className={cn('absolute inset-0 h-full w-full object-cover transition-opacity', ready ? 'opacity-100' : 'opacity-0')}
        />
      )}
      {still && !ready && !stillError && (
        <span className="absolute left-2 top-2 rounded bg-black/60 px-2 py-0.5 text-[11px] text-white/70">Loading the picture…</span>
      )}
      {stillError && (
        <span className="absolute left-2 top-2 z-10 rounded bg-black/70 px-2 py-0.5 text-[11px] text-amber-300">
          {stillError} <button type="button" className="underline" onClick={() => void retry()}>Retry</button>
        </span>
      )}
      <canvas ref={ref} width={1280} height={720} className="absolute inset-0 h-full w-full" />
      {guides && <div aria-hidden className="pointer-events-none absolute inset-[10%] border border-dashed border-white/60">
        <div className="absolute inset-y-0 left-1/2 border-l border-white/25" />
        <div className="absolute inset-x-0 top-1/2 border-t border-white/25" />
      </div>}
      <button type="button" aria-pressed={guides} aria-label="Title safe guides" onClick={() => setGuides(v => !v)}
        title="Show a 10% inset and centre guides on the preview only"
        className="absolute bottom-2 left-2 z-10 rounded bg-black/75 px-2 py-1 text-[11px] text-white hover:bg-black">
        {guides && box ? titleBounds(look, box, 1280, 720) : 'Safe guides'}
      </button>
      {onLook && (
        <>
          <button
            type="button"
            onClick={() => setHandles((v) => !v)}
            aria-pressed={handles}
            title="Move, size and turn the title by hand on the frame"
            className={cn(
              'absolute right-2 top-2 z-10 inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium shadow',
              handles ? 'bg-accent text-text-inverse' : 'bg-black/70 text-white hover:bg-black',
            )}
          >
            <Move className="h-3 w-3" /> {handles ? 'Done' : 'Adjust on frame'}
          </button>
          {handles && box && <FrameHandles look={look} box={box} onLook={onLook} />}
        </>
      )}
      <StillExport
        withPicture={!!still && ready}
        overBlack={!still}
        render={async (background) => {
          const c = document.createElement('canvas')
          c.width = 1920
          c.height = 1080
          const ctx = c.getContext('2d')!
          if (background === 'black') {
            ctx.fillStyle = '#000'
            ctx.fillRect(0, 0, c.width, c.height)
          } else if (background === 'picture') {
            const shown = videoRef.current
            if (!shown || !shown.videoWidth || !src) throw new Error('The picture is still loading')
            // HLS plays from memory and can be drawn as is; a direct file
            // is fetched again with CORS so the canvas can be saved.
            const v = src.includes('.m3u8') ? shown : await corsFrame(src, shown.currentTime)
            // Cover the frame, as the preview does.
            const scale = Math.max(c.width / v.videoWidth, c.height / v.videoHeight)
            const dw = v.videoWidth * scale
            const dh = v.videoHeight * scale
            ctx.fillStyle = '#000'
            ctx.fillRect(0, 0, c.width, c.height)
            ctx.drawImage(v, (c.width - dw) / 2, (c.height - dh) / 2, dw, dh)
          }
          await fontsReady([look])
          // drawCard clears first: draw the card on its own layer, then on top.
          const card = document.createElement('canvas')
          card.width = c.width
          card.height = c.height
          drawCard(card.getContext('2d')!, card.width, card.height, look, item)
          ctx.drawImage(card, 0, 0)
          try {
            return await canvasBlob(c)
          } catch {
            throw new Error("The browser won't export this picture (the video is from another site without permission)")
          }
        }}
        name={[item.role, item.names[0]].filter(Boolean).join(' - ') || 'Title'}
      />
    </div>
  )
}


/** One frame of a video file, loaded with CORS so a canvas holding it can
 *  still be saved (the storage allows the app's own address). */
export function corsFrame(src: string, t: number): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video')
    v.crossOrigin = 'anonymous'
    v.muted = true
    v.preload = 'auto'
    const fail = () => reject(new Error("Couldn't load the picture for export (open FreeFrame at its usual address and try again)"))
    const timer = setTimeout(fail, 20000)
    v.addEventListener('error', () => {
      clearTimeout(timer)
      fail()
    }, { once: true })
    v.addEventListener('loadedmetadata', () => {
      v.currentTime = Math.min(t, Math.max(0, v.duration - 0.05))
    }, { once: true })
    v.addEventListener('seeked', () => {
      clearTimeout(timer)
      resolve(v)
    }, { once: true })
    v.src = src
  })
}


/** Save the card as it looks in the preview: on a transparent background
 *  (to lay over picture in the edit), over black, or over the picture. */
/** The title's box on the frame (fork): drag inside to move it, the corner to
 *  size it, the knob above to turn it (snaps level near 0°; Shift: 15° steps). */
function FrameHandles({ look, box, onLook }: { look: Look; box: CardBox; onLook: (p: Partial<Look>) => void }) {
  const root = React.useRef<HTMLDivElement>(null)
  const drag = React.useRef<
    | { kind: 'move'; x: number; y: number; lx: number; ly: number }
    | { kind: 'size'; d0: number; size: number; role: number }
    | { kind: 'turn' }
    | null
  >(null)
  // Canvas px (1280x720) to % of the frame.
  const W = 1280
  const H = 720
  const pad = 8
  // The box is measured from the title's anchor (look.x / look.y, in % of
  // the frame): place it there.
  const left = look.x + ((box.left - pad) / W) * 100
  const top = look.y + ((box.top - pad) / H) * 100
  const width = ((box.right - box.left + pad * 2) / W) * 100
  const height = ((box.bottom - box.top + pad * 2) / H) * 100
  const anchor = () => {
    const r = root.current!.getBoundingClientRect()
    return { ax: r.left + (look.x / 100) * r.width, ay: r.top + (look.y / 100) * r.height, r }
  }
  const start = (kind: 'move' | 'size' | 'turn', e: React.PointerEvent) => {
    e.stopPropagation()
    e.preventDefault()
    ;(e.target as Element).setPointerCapture(e.pointerId)
    const { ax, ay } = anchor()
    if (kind === 'move') drag.current = { kind, x: e.clientX, y: e.clientY, lx: look.x, ly: look.y }
    else if (kind === 'size') drag.current = { kind, d0: Math.max(4, Math.hypot(e.clientX - ax, e.clientY - ay)), size: look.size, role: look.role_size }
    else drag.current = { kind }
  }
  const move = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    if (e.buttons === 0) {
      drag.current = null
      return
    }
    const { ax, ay, r } = anchor()
    if (d.kind === 'move') {
      const nx = Math.min(100, Math.max(0, d.lx + ((e.clientX - d.x) / r.width) * 100))
      const ny = Math.min(100, Math.max(0, d.ly + ((e.clientY - d.y) / r.height) * 100))
      onLook({ x: snapPercent(nx,r.width,e.altKey), y: snapPercent(ny,r.height,e.altKey) })
    } else if (d.kind === 'size') {
      const k = Math.hypot(e.clientX - ax, e.clientY - ay) / d.d0
      onLook({ size: Math.round(Math.min(400, Math.max(8, d.size * k))), role_size: Math.round(Math.min(200, Math.max(6, d.role * k))) })
    } else {
      let deg = (Math.atan2(e.clientY - ay, e.clientX - ax) * 180) / Math.PI + 90
      if (deg > 180) deg -= 360
      deg = e.shiftKey ? Math.round(deg / 15) * 15 : Math.abs(deg) < 2 ? 0 : Math.round(deg * 10) / 10
      onLook({ rotate: deg })
    }
  }
  const end = () => {
    drag.current = null
  }
  const ox = look.x - left
  const oy = look.y - top
  return (
    <div ref={root} className="absolute inset-0" onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
      <div
        onPointerDown={(e) => start('move', e)}
        onDoubleClick={() => onLook({ rotate: 0 })}
        tabIndex={0} role="group" aria-label="Position title with arrows. Shift for larger steps."
        onKeyDown={e=>{
          const shift=e.shiftKey?1:0.1
          const dx=e.key==='ArrowLeft'?-shift:e.key==='ArrowRight'?shift:0
          const dy=e.key==='ArrowUp'?-shift:e.key==='ArrowDown'?shift:0
          if(!(dx||dy)||e.altKey||e.ctrlKey||e.metaKey)return
          e.preventDefault()
          e.stopPropagation()
          const position=(v:number)=>Math.round(Math.min(100,Math.max(0,v))*10)/10
          onLook({x:position(look.x+dx),y:position(look.y+dy)})
        }}
        title="Drag to move · Arrow keys to nudge · Double-click to level"
        className="absolute touch-none cursor-move rounded-sm border border-dashed border-white/80 bg-white/[0.03] shadow-[0_0_0_1px_rgba(0,0,0,0.5)]"
        style={{
          left: `${left}%`, top: `${top}%`, width: `${width}%`, height: `${height}%`,
          transform: `rotate(${look.rotate ?? 0}deg)`,
          transformOrigin: `${(ox / width) * 100}% ${(oy / height) * 100}%`,
        }}
      >
        <span
          onPointerDown={(e) => start('size', e)}
          title="Drag to size"
          className="absolute -bottom-1.5 -right-1.5 h-3 w-3 cursor-nwse-resize rounded-sm border border-black/50 bg-white"
        />
        <span className="absolute -top-6 left-1/2 h-5 w-px -translate-x-1/2 bg-white/70" />
        <span
          onPointerDown={(e) => start('turn', e)}
          title="Drag to turn (Shift: 15° steps) · double-click the box to level"
          className="absolute -top-8 left-1/2 h-3.5 w-3.5 -translate-x-1/2 cursor-grab rounded-full border border-black/50 bg-white"
        />
      </div>
      {!!look.rotate && (
        <span className="absolute bottom-2 left-1/2 rounded bg-black/60 px-1.5 py-0.5 font-mono text-[10px] text-white/80">{look.rotate}°</span>
      )}
    </div>
  )
}

export function StillExport({
  withPicture,
  overBlack,
  render,
  name,
}: {
  withPicture: boolean
  overBlack: boolean
  render: (background: 'transparent' | 'black' | 'picture') => Promise<Blob>
  name: string
}) {
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [open, setOpen] = React.useState(false)
  const go = async (background: 'transparent' | 'black' | 'picture') => {
    setBusy(true)
    setError(null)
    try {
      const blob = await render(background)
      const suffix = background === 'transparent' ? ' (transparent)' : background === 'black' ? ' (over black)' : ' (over picture)'
      downloadBlob(blob, `${safeName(name)}${suffix}.png`)
      setOpen(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't export that")
    } finally {
      setBusy(false)
    }
  }
  const item = 'flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-text-primary hover:bg-white/5 disabled:opacity-50'
  return (
    <Popover.Root open={open} onOpenChange={(o) => !busy && setOpen(o)}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-md bg-black/60 px-2 py-1 text-[11px] text-white/85 opacity-80 backdrop-blur hover:bg-black/80 hover:opacity-100 group-hover:opacity-100"
          title="Save this card as an image"
        >
          <ImageDown className="h-3.5 w-3.5" /> Export still
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className="z-50 w-64 rounded-xl border border-white/10 bg-[#1a1a1f] p-1.5 shadow-2xl">
          <button type="button" className={item} disabled={busy} onClick={() => go('transparent')}>
            <span>
              Transparent PNG
              <span className="block text-[11px] text-text-tertiary">Just the title, 1920×1080, to lay over picture</span>
            </span>
          </button>
          <button
            type="button"
            className={item}
            disabled={busy || (!withPicture && !overBlack)}
            onClick={() => go(overBlack ? 'black' : 'picture')}
          >
            <span>
              {overBlack ? 'Over black' : 'With the picture'}
              <span className="block text-[11px] text-text-tertiary">
                {overBlack ? 'Pick a cut below to export over its picture' : withPicture ? 'The frame shown, as it looks here' : 'Waiting for the picture to load'}
              </span>
            </span>
          </button>
          {busy && <p className="px-2.5 py-1 text-[11px] text-text-tertiary"><Loader2 className="mr-1 inline h-3 w-3 animate-spin" />Saving…</p>}
          {error && <p className="px-2.5 py-1 text-[11px] text-status-error">{error}</p>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

export function LookEditor({
  look,
  onChange,
  onUseForCrawl,
  isCrawl,
}: {
  look: Look
  onChange: (p: Partial<Look>) => void
  onUseForCrawl: () => void
  isCrawl: boolean
}) {
  const row = 'flex items-center gap-2 text-xs text-text-secondary'
  const sel = 'min-w-0 flex-1 rounded-md border border-border bg-bg-tertiary px-1.5 py-1 text-xs text-text-primary'

  return (
    <div className="mt-3 space-y-2 border-t border-white/10 pt-3">
      <div className={row}>
        <input aria-label="Look name" value={look.name} onChange={(e) => onChange({ name: e.target.value })} className={cn(sel, 'font-medium')} />
        <button
          type="button"
          onClick={onUseForCrawl}
          disabled={isCrawl}
          title={isCrawl ? 'The end crawl (the scrolling credits at the end) uses this look' : 'Make the end crawl (the scrolling credits at the end) use this look'}
          className="inline-flex items-center gap-1 whitespace-nowrap text-accent enabled:hover:underline disabled:text-text-tertiary"
        >
          {isCrawl ? <><Check className="h-3 w-3" /> End crawl uses this</> : 'Use for end crawl'}
        </button>
      </div>
      <p className="pt-1 text-[11px] uppercase tracking-wider text-text-tertiary">Names</p>
      <div className={row}>
        <select aria-label="Name font" value={look.font} onChange={(e) => onChange({ font: e.target.value })} className={sel} style={{ fontFamily: `"${look.font}"` }}>
          {FONTS.map((f) => <option key={f} value={f}>{f}</option>)}
        </select>
        <select aria-label="Name weight" value={look.weight} onChange={(e) => onChange({ weight: Number(e.target.value) })} className="rounded-md border border-border bg-bg-tertiary px-1 py-1">
          {[300, 400, 500, 600, 700, 800].map((w) => <option key={w} value={w}>{w}</option>)}
        </select>
        <input aria-label="Name colour" type="color" value={look.color} onChange={(e) => onChange({ color: e.target.value })} className="h-7 w-9 rounded border border-border bg-transparent" />
      </div>
      <div className={row}>
        <Measure name="Name size" value={look.size} min={16} max={240} unit="px" set={size => onChange({size})} />
      </div>
      <div className={row}>
        <Measure name="Spacing" value={Math.round(look.tracking * 100)} min={-5} max={40} unit="%" set={v => onChange({tracking:v/100})} />
        <label className="flex items-center gap-1"><input type="checkbox" checked={look.upper} onChange={(e) => onChange({ upper: e.target.checked })} className="accent-[var(--accent)]" /> CAPS</label>
      </div>
      <p className="pt-1 text-[11px] uppercase tracking-wider text-text-tertiary">Role</p>
      <div className={row}>
        <select aria-label="Role font" value={look.role_font} onChange={(e) => onChange({ role_font: e.target.value })} className={sel} style={{ fontFamily: `"${look.role_font}"` }}>
          {FONTS.map((f) => <option key={f} value={f}>{f}</option>)}
        </select>
        <input aria-label="Role colour" type="color" value={look.role_color} onChange={(e) => onChange({ role_color: e.target.value })} className="h-7 w-9 rounded border border-border bg-transparent" />
        <label className="flex items-center gap-1"><input type="checkbox" checked={look.role_upper} onChange={(e) => onChange({ role_upper: e.target.checked })} className="accent-[var(--accent)]" /> CAPS</label>
      </div>
      <div className={row}>
        <Measure name="Role size" value={look.role_size} min={10} max={100} unit="px" set={role_size => onChange({role_size})} />
      </div>
      <div className={row}>
        <select aria-label="Role layout" value={look.stack} onChange={(e) => onChange({ stack: e.target.value as Look['stack'] })} className="rounded-md border border-border bg-bg-tertiary px-1 py-1">
          <option value="role_above">Role above names</option>
          <option value="inline">Role and name on one line</option>
        </select>
      </div>
      <p className="pt-1 text-[11px] uppercase tracking-wider text-text-tertiary">Placement</p>
      <div className={row}>
        {(['left', 'center', 'right'] as const).map((a) => (
          <button key={a} type="button" onClick={() => onChange({ align: a })} className={cn('rounded px-2 py-1', look.align === a ? 'bg-accent text-text-inverse' : 'bg-bg-tertiary hover:bg-bg-hover')}>
            {a}
          </button>
        ))}
        <label className="ml-auto flex items-center gap-1"><input type="checkbox" checked={look.shadow} onChange={(e) => onChange({ shadow: e.target.checked })} className="accent-[var(--accent)]" /> Shadow</label>
      </div>
      <div className={row}>
        <div role="group" aria-label="Position on frame" className="grid shrink-0 grid-cols-3 gap-1 rounded-md bg-bg-primary p-1.5">
          {[18,50,82].map((y,j) => (['left','center','right'] as const).map((align,i) => {
            const x = [10,50,90][i]
            const label = ['Upper','Middle','Lower'][j] + ' ' + align
            return <button key={label} type="button" aria-label={label} title={label}
              aria-pressed={look.x===x && look.y===y && look.align===align}
              onClick={() => onChange({x,y,align})}
              className="h-5 w-6 rounded-sm bg-bg-tertiary hover:bg-bg-hover aria-pressed:bg-accent">·</button>
          }))}
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <Measure name="X" value={look.x} min={0} max={100} unit="%" set={x => onChange({x})} />
          <Measure name="Y" value={look.y} min={0} max={100} unit="%" set={y => onChange({y})} />
        </div>
      </div>
      <div className={row}>
        <Measure name="Turn" value={look.rotate ?? 0} min={-180} max={180} step={0.5} unit="°" set={rotate => onChange({rotate})} />
        <button type="button" onClick={() => onChange({rotate:0})} className="text-accent">Level</button>
      </div>
    </div>
  )
}

function Measure({name,value,min,max,unit,step=1,set}:{
  name:string; value:number; min:number; max:number; unit:string; step?:number; set:(v:number)=>void
}) {
  const [draft,setDraft] = React.useState<string | null>(null)
  return <div className="flex min-w-0 flex-1 items-center gap-2 text-xs text-text-secondary">
    <span>{name}</span>
    <input aria-label={name} type="range" min={min} max={max} step={step} value={value}
      onChange={e=>set(e.target.valueAsNumber)} className="min-w-0 flex-1 accent-[var(--accent)]" />
    <input type="number" aria-label={name+' value'} min={min} max={max} step={step}
      className="w-16 rounded border border-border bg-bg-tertiary px-1 py-1 text-right tabular-nums text-text-primary"
      value={draft ?? Number(value.toFixed(2))} onChange={e=>setDraft(e.target.value)}
      onBlur={()=>{
        if(draft && Number.isFinite(Number(draft))) set(Math.max(min,Math.min(max,Math.round(Number(draft)/step)*step)))
        setDraft(null)
      }} onKeyDown={e=>{
        if(e.key==='Enter') e.currentTarget.blur()
        if(e.key==='Escape'){e.stopPropagation();setDraft(null)}
      }}/>
    <span className="w-4">{unit}</span>
  </div>
}
