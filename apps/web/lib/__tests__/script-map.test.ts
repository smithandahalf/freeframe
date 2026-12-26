import { describe, expect, it } from 'vitest'
import { mappedScenes, roleFromName, scriptSelection, stepText, type SceneRow } from '../script-map'

describe('Script Map in the workspace', () => {
  it('moves the original first and preserves the other roles by id', () => {
    expect(scriptSelection(['pickup', 'draft', 'new'], 'draft', { pickup: 'pickups', new: 'revision' }))
      .toEqual({ script_asset_ids: ['draft', 'pickup', 'new'], roles: ['original', 'pickups', 'revision'] })
  })

  it('reads placed headings in cut order without asserting that scripted characters appeared', () => {
    const row: SceneRow = {
      id: 'A1', n: 1, page: 1, script: 'Draft', script_index: 0, heading: 'INT. DINER',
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

  it('reads what a script is from its name, when it says', () => {
    expect(['Film - Pickups 0507', 'FILM_PICK-UPS_v2', 'Reshoots', "Add'l scenes", 'Film - Script - Blue', 'The Pickup Artist'].map(roleFromName))
      .toEqual(['pickups', 'pickups', 'reshoots', 'reshoots', null, null])
  })

  it('says what is being asked about', () => {
    const step = { first: 'A41', last: 'A80', count: 40, again: false, waiting: false }
    expect(stepText(step)).toBe('reading A41 to A80')
    expect(stepText({ ...step, again: true, count: 3 })).toBe('asking again for 3 scenes')
    expect(stepText({ ...step, waiting: true })).toMatch(/busy/)
    expect(stepText(null)).toBe('')
  })
})
