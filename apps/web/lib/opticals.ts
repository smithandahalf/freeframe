/**
 * The Opticals list's VFX rows (fork), shared by the Cut list and tracker
 * links: each VFX shot with its comp and the clips seen under it, each with
 * its own effects and settings (folded from its optical, which then isn't
 * listed again).
 */
import { timecode, type Optical, type VfxPlates } from '@/lib/cue-sheet'

export const KIND_COLOR: Record<Optical['kind'], string> = {
  clip: 'bg-sky-500/15 text-sky-300',
  transition: 'bg-violet-500/15 text-violet-300',
  effect: 'bg-amber-500/15 text-amber-300',
  vfx: 'bg-fuchsia-500/15 text-fuchsia-300',
}

export function vfxRowsOf(all: Optical[], plates: VfxPlates[]): { vfxRows: Optical[]; folded: Set<Optical> } {
  const folded = new Set<Optical>()
  const vfxRows: Optical[] = plates.map((v) => ({
    track: 'VFX',
    in: v.in,
    out: v.out,
    kind: 'vfx' as const,
    clip: v.shot_id,
    fx: v.clips.map((c) => {
      // A comp warped over the picture below is an effect piece named after
      // it; a plain one, a clip.
      const own = all.find(
        (o) => (o.kind === 'clip' || (c.comp && o.kind === 'effect')) && o.track === c.track && o.clip === c.clip && o.in < c.out && o.out > c.in,
      )
      if (own) folded.add(own)
      const effects = own ? own.fx.map((f) => [f.label, f.settings].filter(Boolean).join(' ')) : c.effects.map((e) => e.replace(/_v?\d+$/, ''))
      return {
        name: c.clip,
        label: `${c.track} · ${c.clip || 'Clip'}${c.comp ? ' (comp)' : ''}`,
        settings: [
          c.src !== null && c.src_fps ? `${timecode(c.src, Math.round(c.src_fps))}–${timecode(c.src_out ?? c.src, Math.round(c.src_fps))}` : '',
          c.speed ? `${Math.round(c.speed * 100)}%` : '',
          ...effects,
        ]
          .filter(Boolean)
          .join(' · '),
        keyframed: !!own?.fx.some((f) => f.keyframed),
      }
    }),
  }))
  return { vfxRows, folded }
}

/** Effects and VFX shots in record order, each plate's optical folded in. */
export function opticalRows(all: Optical[], plates: VfxPlates[]): Optical[] {
  const { vfxRows, folded } = vfxRowsOf(all, plates)
  return [...all.filter((o) => !folded.has(o)), ...vfxRows].sort((a, b) => a.in - b.in || (a.kind === 'vfx' ? -1 : 1))
}
