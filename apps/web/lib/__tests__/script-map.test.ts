import { describe, expect, it } from 'vitest'
import { mappedScenes, scriptSelection, type SceneRow } from '../script-map'

describe('Script Map in the workspace', () => {
  it('moves the original first and preserves the other roles by id', () => {
    expect(scriptSelection(['pickup', 'green', 'new'], 'green', { pickup: 'pickups', new: 'revision' }))
      .toEqual({ script_asset_ids: ['green', 'pickup', 'new'], roles: ['original', 'pickups', 'revision'] })
  })

  it('reads placed headings in cut order without asserting that scripted characters appeared', () => {
    const row: SceneRow = {
      id: 'A1', n: 1, page: 1, script: 'Green', script_index: 0, heading: 'INT. DINER',
      start: 10, end: 15, status: 'in_cut', characters: ['MAY'], confidence: 0.8,
      relation: 'original', other: null, note: '',
    }
    const scenes: SceneRow[] = [row, { ...row, id: 'B1', status: 'partial', start: 2, end: 5 },
      { ...row, status: 'unknown' }, { ...row, status: 'not_in_cut' }, { ...row, end: null }]
    expect(mappedScenes({ status: 'running', scenes })).toEqual([])
    const result = mappedScenes({ status: 'ready', scenes })
    expect(result.map(r => r.number)).toEqual(['B1', 'A1'])
    expect(result[1]).toMatchObject({ location: 'INT. DINER', characters: [] })
  })
})
