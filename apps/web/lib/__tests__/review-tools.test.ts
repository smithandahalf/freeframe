import { describe, expect, it } from 'vitest'
import { reviewHref, TOOLS, toolTarget, type ToolContext, type ToolId } from '../review-tools'
import { backIsHistory } from '../review-return'
import type { CutInfo } from '../edit-history'

const cut = (id: string, version_id: string | null, current = false, asset_id = 'a1'): CutInfo => ({
  id, asset_id, asset_name: 'Ep 1', version_id, file_name: `${id}.aaf`, sequence_name: 'Ep 1', created_at: null, current,
})
// v1 and v2 have their own AAFs (v2 is the current cut); v3 is newer, no AAF yet.
const cuts = [cut('c2', 'v2', true), cut('c1', 'v1'), cut('other', 'x9', true, 'a9')]
const ctx = (over: Partial<ToolContext> = {}): ToolContext => ({
  projectId: 'p1', assetId: 'a1', assetType: 'video', versionId: 'v2', versionNumber: 2, latestVersionId: 'v3', cuts, ...over,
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
    expect(t('conform', v1)).toEqual({ disabled: 'Shows the current cut only (not v1)' })
    expect(t('continuity', v1)).toEqual({ disabled: 'Shows the current cut only (not v1)' })
  })

  it('a version with no AAF of its own (even the newest): AAF workspaces say so, none substitutes', () => {
    const v3 = ctx({ versionId: 'v3', versionNumber: 3 })
    for (const id of ['cut-list', 'opticals', 'changes', 'conform', 'cue-sheet', 'adr', 'vfx'] as const) {
      expect(t(id, v3)).toEqual({ disabled: 'No AAF imported for v3' })
    }
    // The transcript belongs to the version itself.
    expect(t('transcript', v3)).toEqual({ href: '/projects/p1/assets/a1/transcript?version=v3&review=1' })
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
      for (const k of keys) expect(['cut', 'version', 'view', 'review']).toContain(k)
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
    const r = { assetId: 'a1', href: '/x', at: 0, len: 7 }
    expect(backIsHistory(r, 8)).toBe(true) // opened, tabs switched by replacing
    expect(backIsHistory(r, 9)).toBe(false) // pages pushed since: go to the address
    expect(backIsHistory(r, 1)).toBe(false) // a new tab
  })
})
