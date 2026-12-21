/**
 * The Tools ▾ menu on the Review viewer (fork): each editorial workspace,
 * opened for exactly the asset and version on screen, or disabled with the
 * reason. Never a different cut or version in its place.
 *
 * How the workspaces pick what they show (components/editorial/tool-tabs):
 * each shows its asset's current cut (the newest AAF) unless the address
 * names an older one with ?cut=. Cut list (and Opticals), Music, VFX and
 * ADR honour ?cut=; Transcript takes ?version=; Continuity opens an older
 * build read-only with ?history=; Picture changes shows the current cut
 * only; Conform works on the newest version only.
 *
 * Which video each plays (audited for: v3 has the newest AAF, v4 was
 * uploaded since without one, v3 on screen): Cut list, Opticals, Music and
 * VFX play the cut's own video (the import's version when a newer one has
 * no AAF); ADR now does too (it used to take the newest upload); Picture
 * changes plays each cut's own video; Transcript the version asked for;
 * Continuity the version its build was made from; Conform the newest
 * version, so it's offered only on the newest.
 *
 * The frame comes along through the Universal Playhead (lib/playhead): its
 * position is kept per asset and version, which each workspace restores, so
 * nothing else is needed for it here.
 */
import type { CutInfo } from '@/lib/edit-history'

export type ToolId =
  | 'cut-list'
  | 'opticals'
  | 'changes'
  | 'conform'
  | 'cue-sheet'
  | 'adr'
  | 'transcript'
  | 'vfx'
  | 'continuity'

export interface ToolDef {
  id: ToolId
  label: string
  /** The page under the asset, with any view it opens to. */
  path: string
  section: 'Editorial' | 'Sound & Dialogue' | 'Tracking'
  /** Built from the cut's AAF. */
  needsAaf: boolean
  /** How it can be pointed at a cut other than the current one. */
  older: 'cut' | 'version' | 'history' | 'none'
  /** Audio assets have a transcript, nothing else. */
  audio: boolean
}

export const TOOLS: readonly ToolDef[] = [
  { id: 'cut-list', label: 'Cut List', path: 'sync', section: 'Editorial', needsAaf: true, older: 'cut', audio: false },
  { id: 'opticals', label: 'Opticals', path: 'sync?view=opticals', section: 'Editorial', needsAaf: true, older: 'cut', audio: false },
  { id: 'changes', label: 'Picture Changes', path: 'changes', section: 'Editorial', needsAaf: true, older: 'none', audio: false },
  { id: 'conform', label: 'Conform', path: 'conform', section: 'Editorial', needsAaf: false, older: 'none', audio: false },
  { id: 'cue-sheet', label: 'Music Cue Sheet', path: 'cue-sheet', section: 'Sound & Dialogue', needsAaf: true, older: 'cut', audio: false },
  { id: 'adr', label: 'ADR', path: 'adr', section: 'Sound & Dialogue', needsAaf: true, older: 'cut', audio: false },
  { id: 'transcript', label: 'Transcript', path: 'transcript', section: 'Sound & Dialogue', needsAaf: false, older: 'version', audio: true },
  { id: 'vfx', label: 'VFX', path: 'vfx', section: 'Tracking', needsAaf: true, older: 'cut', audio: false },
  { id: 'continuity', label: 'Continuity', path: 'continuity', section: 'Tracking', needsAaf: false, older: 'history', audio: false },
]

/** The viewer panels that have a full workspace (their headers' expand). */
export const PANEL_TOOL: Record<'transcript' | 'cues' | 'vfx', ToolId> = {
  transcript: 'transcript',
  cues: 'cue-sheet',
  vfx: 'vfx',
}

export interface ToolContext {
  projectId: string
  assetId: string
  assetType: string
  /** The version on screen, and its number for the reasons. */
  versionId: string
  versionNumber: number
  /** The asset's newest version. */
  latestVersionId: string | null
  latestVersionNumber?: number | null
  /** The project's cut history (`/projects/{id}/edit-history`); undefined
   *  while it loads. */
  cuts: readonly CutInfo[] | undefined
  /** Continuity's builds: the current one's version (null: none built) and
   *  the older ones, by version number (`/assets/{id}/continuity/history`).
   *  undefined while loading. */
  continuity?: { current: string | null; history: readonly { id: string; version_number: number | null }[] } | undefined
}

/** What Back to Review and the workspace tabs need of the context, kept
 *  for the tab (lib/review-return): everything but the fetched lists. */
export type ReturnContext = Omit<ToolContext, 'cuts' | 'continuity'>

export function returnContext(c: ToolContext): ReturnContext {
  const { cuts: _cuts, continuity: _cont, ...rest } = c
  void _cuts
  void _cont
  return rest
}

export type ToolTarget = { href: string } | { disabled: string }

/** The param on a workspace address that says it was opened from Review. */
export const FROM_REVIEW = 'review'

function withParams(path: string, params: Record<string, string>): string {
  const [base, query] = path.split('?')
  const q = new URLSearchParams(query)
  for (const [k, v] of Object.entries(params)) q.set(k, v)
  return `${base}?${q.toString()}`
}

/** Where a tool opens for the version on screen, or why it can't. */
export function toolTarget(tool: ToolDef, ctx: ToolContext): ToolTarget {
  const isVideo = ctx.assetType === 'video'
  if (!isVideo && !(tool.audio && ctx.assetType === 'audio')) {
    return { disabled: tool.audio ? 'Only for video and audio' : 'Only for video' }
  }
  const base = `/projects/${ctx.projectId}/assets/${ctx.assetId}/`
  const mine = (ctx.cuts ?? []).filter((c) => c.asset_id === ctx.assetId)
  const current = mine.find((c) => c.current) ?? mine[0] ?? null
  const ofVersion = mine.find((c) => c.version_id === ctx.versionId) ?? null

  if (tool.older === 'version') return { href: base + withParams(tool.path, { version: ctx.versionId, [FROM_REVIEW]: '1' }) }
  if (tool.id === 'conform') {
    // Conform works on the newest version.
    if (ctx.versionId !== ctx.latestVersionId) {
      return { disabled: `Works on the newest version${ctx.latestVersionNumber ? ` (v${ctx.latestVersionNumber})` : ''} only` }
    }
    return { href: base + withParams(tool.path, { [FROM_REVIEW]: '1' }) }
  }
  if (tool.older === 'history') {
    const c = ctx.continuity
    if (c === undefined) return { disabled: 'Checking for Continuity…' }
    if (c.current === ctx.versionId) return { href: base + withParams(tool.path, { [FROM_REVIEW]: '1' }) }
    const old = c.history.find((h) => h.version_number === ctx.versionNumber)
    if (old) return { href: base + withParams(tool.path, { history: old.id, [FROM_REVIEW]: '1' }) }
    // Nothing built yet: the newest version is where it's built.
    if (c.current === null && ctx.versionId === ctx.latestVersionId) return { href: base + withParams(tool.path, { [FROM_REVIEW]: '1' }) }
    return { disabled: `No Continuity built for v${ctx.versionNumber}` }
  }

  if (ctx.cuts === undefined) return { disabled: 'Checking for an AAF…' }
  if (mine.length === 0) return { disabled: 'Needs an imported AAF' }
  if (!ofVersion) return { disabled: `No AAF imported for v${ctx.versionNumber}` }
  if (current && ofVersion.id === current.id) return { href: base + withParams(tool.path, { [FROM_REVIEW]: '1' }) }
  // An older cut: only where the workspace can show one.
  if (tool.older === 'cut') return { href: base + withParams(tool.path, { cut: ofVersion.id, [FROM_REVIEW]: '1' }) }
  return { disabled: `Shows the current cut only (not v${ctx.versionNumber})` }
}

/** Back to Review: the asset and version it came from, its panel. */
export function reviewHref(projectId: string, assetId: string, versionId: string | null, panel: string | null): string {
  const q = new URLSearchParams()
  if (versionId) q.set('version', versionId)
  if (panel && panel !== 'comments') q.set('panel', panel)
  const s = q.toString()
  return `/projects/${projectId}/assets/${assetId}${s ? `?${s}` : ''}`
}
