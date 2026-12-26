import { describe, expect, it, vi } from 'vitest'
import { returnContext, reviewHref, TOOLS, toolTarget, type ToolContext, type ToolId } from '../review-tools'
import { backIsHistory, readReturn, rememberReturn, clearReturn } from '../review-return'
import type { CutInfo } from '../edit-history'

const cut = (id: string, version_id: string | null, current = false, asset_id = 'a1'): CutInfo => ({
  id, asset_id, asset_name: 'Ep 1', version_id, file_name: `${id}.aaf`, sequence_name: 'Ep 1', created_at: null, current,
})
// v1 and v2 have their own AAFs (v2 is the current cut); v3 is newer, no AAF yet.
const cuts = [cut('c2', 'v2', true), cut('c1', 'v1'), cut('other', 'x9', true, 'a9')]
const ctx = (over: Partial<ToolContext> = {}): ToolContext => ({
  projectId: 'p1', assetId: 'a1', assetType: 'video', versionId: 'v2', versionNumber: 2, latestVersionId: 'v3', latestVersionNumber: 3, cuts,
  // Continuity built for v2 now; an older build of v1.
  continuity: { current: 'v2', history: [{ id: 'h1', version_number: 1 }] },
  ...over,
})
const t = (id: ToolId, c: ToolContext) => toolTarget(TOOLS.find((x) => x.id === id)!, c)

describe('where Tools opens a workspace', () => {
  it('the current cut on screen: each workspace as it is, marked as from Review', () => {
    expect(t('vfx', ctx())).toEqual({ href: '/projects/p1/assets/a1/vfx?review=1' })
    expect(t('changes', ctx())).toEqual({ href: '/projects/p1/assets/a1/changes?review=1' })
    expect(t('opticals', ctx())).toEqual({ href: '/projects/p1/assets/a1/sync?view=opticals&review=1' })
  })

  it('an older version with its own AAF: that cut where the workspace can show one, never the current cut', () => {
    const v1 = ctx({ versionId: 'v1', versionNumber: 1 })
    expect(t('vfx', v1)).toEqual({ href: '/projects/p1/assets/a1/vfx?cut=c1&review=1' })
    expect(t('cue-sheet', v1)).toEqual({ href: '/projects/p1/assets/a1/cue-sheet?cut=c1&review=1' })
    expect(t('adr', v1)).toEqual({ href: '/projects/p1/assets/a1/adr?cut=c1&review=1' })
    expect(t('changes', v1)).toEqual({ disabled: 'Shows the current cut only (not v1)' })
    expect(t('conform', v1)).toEqual({ disabled: 'Works on the newest version (v3) only' })
    // Continuity's older build of v1, read-only.
    expect(t('continuity', v1)).toEqual({ href: '/projects/p1/assets/a1/continuity?history=h1&review=1' })
  })

  it('a version with no AAF of its own (even the newest): AAF workspaces say so, none substitutes', () => {
    const v3 = ctx({ versionId: 'v3', versionNumber: 3 })
    for (const id of ['cut-list', 'opticals', 'changes', 'cue-sheet', 'adr', 'vfx'] as const) {
      expect(t(id, v3)).toEqual({ disabled: 'No AAF imported for v3' })
    }
    // A scene sheet is available even before a script-order build.
    expect(t('conform', v3)).toEqual({ href: '/projects/p1/assets/a1/conform?review=1' })
    expect(t('continuity', v3)).toEqual({ href: '/projects/p1/assets/a1/continuity?sheetVersion=v3&number=3&review=1' })
    // The transcript belongs to the version itself.
    expect(t('transcript', v3)).toEqual({ href: '/projects/p1/assets/a1/transcript?version=v3&review=1' })
  })

  it("Codex's case: v3 has the newest AAF, v4 came after without one, v3 on screen", () => {
    const c = ctx({
      versionId: 'v3', versionNumber: 3, latestVersionId: 'v4', latestVersionNumber: 4,
      cuts: [cut('c3', 'v3', true), cut('c2', 'v2')],
      continuity: { current: 'v3', history: [] },
    })
    // Each opens the current cut, which is v3's (and plays v3: see ADR's page).
    for (const id of ['cut-list', 'opticals', 'changes', 'cue-sheet', 'adr', 'vfx', 'continuity'] as const) {
      expect(t(id, c)).toHaveProperty('href')
    }
    expect(t('transcript', c)).toEqual({ href: '/projects/p1/assets/a1/transcript?version=v3&review=1' })
    // Conform would open v4: not offered.
    expect(t('conform', c)).toEqual({ disabled: 'Works on the newest version (v4) only' })
  })

  it('Continuity: pin the sheet to the viewed version before, during and after history loads', () => {
    expect(t('continuity', ctx())).toEqual({ href: '/projects/p1/assets/a1/continuity?sheetVersion=v2&number=2&review=1' })
    expect(t('continuity', ctx({ versionId: 'v3', versionNumber: 3, continuity: { current: null, history: [] } }))).toEqual({
      href: '/projects/p1/assets/a1/continuity?sheetVersion=v3&number=3&review=1',
    })
    expect(t('continuity', ctx({ continuity: undefined }))).toEqual({ href: '/projects/p1/assets/a1/continuity?sheetVersion=v2&number=2&review=1' })
  })

  it('no AAF at all, or still checking', () => {
    expect(t('vfx', ctx({ cuts: [] }))).toEqual({ disabled: 'Needs an imported AAF' })
    expect(t('vfx', ctx({ cuts: undefined }))).toEqual({ disabled: 'Checking for an AAF…' })
  })

  it('audio has a transcript and nothing else; a still has none', () => {
    const audio = ctx({ assetType: 'audio', cuts: [] })
    expect(t('transcript', audio)).toEqual({ href: '/projects/p1/assets/a1/transcript?version=v2&review=1' })
    expect(t('vfx', audio)).toEqual({ disabled: 'Only for video' })
    expect(t('transcript', ctx({ assetType: 'image' }))).toEqual({ disabled: 'Only for video and audio' })
  })

  it('opening never changes which cut the project shows: no address asks for that', () => {
    for (const tool of TOOLS) {
      const target = toolTarget(tool, ctx({ versionId: 'v1', versionNumber: 1 }))
      if (!('href' in target)) continue
      const keys = [...new URL(target.href, 'http://x').searchParams.keys()]
      for (const k of keys) expect(['cut', 'version', 'view', 'review', 'history']).toContain(k)
    }
  })

  it('the three sections, in the order asked for', () => {
    expect(TOOLS.map((x) => x.label)).toEqual([
      'Cut List', 'Opticals', 'Picture Changes', 'Conform', 'Music Cue Sheet', 'ADR', 'Transcript', 'VFX', 'Continuity',
    ])
  })
})

describe('the way back to Review', () => {
  it('names the asset, version and panel (comments is the default, left out)', () => {
    expect(reviewHref('p1', 'a1', 'v1', 'cues')).toBe('/projects/p1/assets/a1?version=v1&panel=cues')
    expect(reviewHref('p1', 'a1', 'v1', 'comments')).toBe('/projects/p1/assets/a1?version=v1')
  })

  it("is the browser's Back only when Review is the entry just before", () => {
    const r = { ...returnContext(ctx()), href: '/x', at: 0, len: 7 }
    expect(backIsHistory(r, 8)).toBe(true) // opened, tabs switched by replacing
    expect(backIsHistory(r, 9)).toBe(false) // pages pushed since: go to the address
    expect(backIsHistory(r, 1)).toBe(false) // a new tab
  })
})

it('isolates preview returns from production even when the history length matches', () => {
  try {
    vi.stubEnv('NEXT_PUBLIC_BASE_PATH','/workspace-preview')
    const href=reviewHref('p1','a1','v1','transcript')
    rememberReturn({...returnContext(ctx()),href})
    const saved=readReturn('a1')!
    expect(saved.href).toBe(href)
    expect(backIsHistory(saved,saved.len+1)).toBe(false)
    vi.stubEnv('NEXT_PUBLIC_BASE_PATH','')
    expect(readReturn('a1')).toBeNull()
  } finally {
    vi.stubEnv('NEXT_PUBLIC_BASE_PATH','/workspace-preview')
    clearReturn()
    vi.unstubAllEnvs()
  }
})
