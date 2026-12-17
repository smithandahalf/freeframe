import { describe, expect, it } from 'vitest'
import { autoLinkTitle } from '../tracker-links'

describe('autoLinkTitle', () => {
  it('names what the link shares', () => {
    expect(autoLinkTitle({ include_vfx: true })).toBe('VFX')
    expect(autoLinkTitle({ include_vfx: true, include_music: true })).toBe('VFX & Music cues')
    expect(autoLinkTitle({ include_vfx: true, include_changes: true, include_cutlist: true })).toBe('VFX, Picture changes & Cut list')
  })
  it('says Trackers when nothing is on, and leads with the cut when it is one cut', () => {
    expect(autoLinkTitle({})).toBe('Trackers')
    expect(autoLinkTitle({ include_cutlist: true }, 'DDD_LP_WIP_v261216')).toBe('DDD_LP_WIP_v261216 · Cut list')
  })
})
