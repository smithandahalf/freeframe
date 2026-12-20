import { describe, it, expect } from 'vitest'
import { byShot, headOf, previousOf, shownOrder, splitDeliveryFiles, versionLabel, type Delivery } from '../vfx-deliveries'

const d = (id: string, shot: string, version: number | null): Delivery => ({
  id, shot_id: shot, version, status: 'review', note: '', asset_id: id, name: id, version_id: null,
  thumbnail_url: null, processing: 'ready', frames: null, fps: null, width: null, height: null,
  in_cut: true, record_in: null, record_out: null, handles: null, checks: [], created_at: null, folder: '',
})

describe('vfx deliveries (fork)', () => {
  it('groups by shot, newest version first, and leaves unmatched out', () => {
    const m = byShot([d('a', 'S1', 1), d('b', 'S1', 3), d('c', 'S2', 1), d('u', '', 2)])
    expect([...m.keys()].sort()).toEqual(['S1', 'S2'])
    expect(m.get('S1')!.map((x) => x.version)).toEqual([3, 1])
  })

  it('compares against the version just before', () => {
    const all = [d('a', 'S1', 1), d('b', 'S1', 2), d('c', 'S1', 4), d('x', 'S2', 3)]
    expect(previousOf(all[2], all)?.id).toBe('b')
    expect(previousOf(all[0], all)).toBeNull()
  })

  it('takes video files only', () => {
    const files = [
      new File(['x'], 'DDD_023_010_v003.mov'),
      new File(['x'], 'DDD_023_010_v003.mp4', { type: 'video/mp4' }),
      new File(['x'], 'DDD_023_010.0001.exr'),
      new File(['x'], 'DDD_023_010.0001.dpx'),
      new File(['x'], 'DDD_023_010_v003.mxf'),
    ]
    const { ok, skipped } = splitDeliveryFiles(files)
    expect(ok.map((x) => x.mime)).toEqual(['video/quicktime', 'video/mp4'])
    expect(skipped).toHaveLength(3)
  })

  it('labels versions like the vendor does', () => {
    expect(versionLabel(3)).toBe('v003')
    expect(versionLabel(null)).toBe('—')
  })
})

describe('review order and alignment (fork)', () => {
  const at = (id: string, shot: string, version: number, folder: string) => ({ ...d(id, shot, version), folder })
  const list = [at('a', 'S2', 1, 'Vendor/1220'), at('b', 'S1', 1, 'Vendor/1219'), at('c', 'S1', 2, 'Vendor/1220'), at('u', '', 1, 'Vendor/1219')]

  it('walks the list as it is shown, by shot', () => {
    expect(shownOrder(list, 'shot').map((x) => x.id)).toEqual(['u', 'c', 'b', 'a'])
  })

  it('walks the list as it is shown, by folder', () => {
    expect(shownOrder(list, 'folder').map((x) => x.id)).toEqual(['b', 'u', 'c', 'a'])
  })

  it('takes a known head, else the guess, never silently', () => {
    expect(headOf({ handles: 8, alignment: { head: 0, how: 'no_handles', guess: 0 } })).toEqual({ head: 0, known: true })
    expect(headOf({ handles: 8, alignment: { head: null, how: 'ambiguous', guess: 4 } })).toEqual({ head: 4, known: false })
  })
})
