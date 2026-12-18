'use client'

/**
 * Turnover exports in the Cut list's Share & export menu (fork): the cut's
 * picture collapsed the way it's sent out (V1 where one shot fills the
 * frame, layers kept where they make the picture, VFX comps on a track of
 * their own above the plates), as one CMX3600 EDL per track, or as an AAF
 * made from the AAF the cut was imported from, for Avid.
 */
import * as React from 'react'
import { FileDown, Layers, Loader2 } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { downloadAuthed } from '@/lib/tracker-export'

type AafStatus = {
  state?: 'queued' | 'running' | 'done' | 'error'
  url?: string
  file?: string
  error?: string
  stale?: boolean
  events?: number
  tracks?: number
  dissolves?: number
  dissolves_cut?: number
}

const REELS = [
  ['tape', 'Tape / camera roll'],
  ['clip', 'Clip name'],
  ['file', 'Source file'],
] as const

export function TurnoverExport({ assetId }: { assetId: string }) {
  const [reel, setReel] = React.useState<'tape' | 'clip' | 'file'>('tape')
  const [short, setShort] = React.useState(false)
  const [aaf, setAaf] = React.useState<AafStatus>({})
  const [error, setError] = React.useState<string | null>(null)

  // What the AAF is doing: asked on open, and every few seconds while it's made.
  const ask = React.useCallback(async () => {
    try {
      setAaf(await api.get<AafStatus>(`/assets/${assetId}/turnover/aaf`))
    } catch {
      /* not made yet */
    }
  }, [assetId])
  React.useEffect(() => {
    void ask()
  }, [ask])
  const working = aaf.state === 'queued' || aaf.state === 'running'
  React.useEffect(() => {
    if (!working) return
    const t = setInterval(() => void ask(), 4000)
    return () => clearInterval(t)
  }, [working, ask])

  const makeAaf = async () => {
    setError(null)
    try {
      setAaf(await api.post<AafStatus>(`/assets/${assetId}/turnover/aaf`))
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't start the AAF")
    }
  }

  return (
    <div className="border-t border-border pt-2">
      <p className="flex items-center gap-1.5 px-2 pb-1 text-[11px] uppercase tracking-wider text-text-tertiary">
        <Layers className="h-3.5 w-3.5" /> Turnover, picture only
      </p>
      <div className="space-y-1.5 px-2 pb-2">
        <label className="flex items-center gap-2 text-xs text-text-secondary">
          Reel names
          <select
            value={reel}
            onChange={(e) => setReel(e.target.value as typeof reel)}
            className="rounded border border-border bg-bg-tertiary px-1.5 py-0.5 text-xs text-text-primary"
          >
            {REELS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-xs text-text-secondary" title="Strict CMX3600 reel names: 8 characters">
          <input type="checkbox" checked={short} onChange={(e) => setShort(e.target.checked)} className="accent-[var(--accent)]" />
          Cut reel names to 8 characters
        </label>
        <button
          type="button"
          onClick={() => void downloadAuthed(`/assets/${assetId}/turnover/edl?reel=${reel}${short ? '&short=true' : ''}`, 'turnover EDLs.zip')}
          className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm text-text-secondary hover:bg-bg-hover hover:text-text-primary"
        >
          <FileDown className="h-4 w-4" /> Multitrack EDL (one per track, zipped)
        </button>
        {aaf.state === 'done' && aaf.url && !aaf.stale ? (
          <a
            href={aaf.url}
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm text-text-secondary hover:bg-bg-hover hover:text-text-primary"
          >
            <FileDown className="h-4 w-4" /> Collapsed AAF for Avid
            <span className="ml-auto text-[11px] text-text-tertiary">{aaf.tracks} tracks</span>
          </a>
        ) : (
          <button
            type="button"
            onClick={() => void makeAaf()}
            disabled={working}
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm text-text-secondary hover:bg-bg-hover hover:text-text-primary disabled:opacity-70"
          >
            {working ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileDown className="h-4 w-4" />}
            {working ? 'Making the collapsed AAF… (a few minutes)' : aaf.stale ? 'Make the collapsed AAF again (new import)' : 'Make the collapsed AAF for Avid'}
          </button>
        )}
        {aaf.state === 'done' && aaf.url && !aaf.stale && (
          <button type="button" onClick={() => void makeAaf()} className="px-2 text-[11px] text-accent hover:underline">
            Make it again
          </button>
        )}
        {aaf.state === 'done' && !aaf.stale && !!aaf.dissolves_cut && (
          <p className="px-2 text-[11px] text-amber-300">
            {aaf.dissolves_cut} {aaf.dissolves_cut === 1 ? 'dissolve became a cut' : 'dissolves became cuts'}: collapsing put the two clips on different tracks.
          </p>
        )}
        {(error || (aaf.state === 'error' && aaf.error)) && <p className="px-2 text-[11px] text-status-error">{error || aaf.error}</p>}
        <p className="px-2 text-[11px] leading-snug text-text-tertiary">
          V1 is the picture wherever one shot fills the frame. Keys, AniMattes, split screens and effects over the tracks below keep their tracks
          as cut. VFX comps go on the top track, with their plates underneath. Dissolves, Fluid Morphs and fades are kept.
        </p>
      </div>
    </div>
  )
}
