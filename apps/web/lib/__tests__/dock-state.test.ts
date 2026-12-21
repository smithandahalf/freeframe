import { describe, expect, it, vi } from 'vitest'
import { openDock, tabsHiddenOn } from '../dock-state'

describe('where the corner tabs stay out of the way', () => {
  it('not on the asset viewer, whose corner holds the comment composer', () => {
    expect(tabsHiddenOn('/projects/p1/assets/a1')).toBe(true)
    expect(tabsHiddenOn('/projects/p1/assets/a1/')).toBe(true)
  })

  it('everywhere else as before, the editorial workspaces included', () => {
    for (const p of ['/projects', '/projects/p1', '/projects/p1/assets/a1/vfx', '/chat', '/search']) expect(tabsHiddenOn(p)).toBe(false)
  })

  it('a menu opens Chat or Sounds the way their tab would', () => {
    const heard = vi.fn()
    window.addEventListener('ff-dock-open', (e) => heard((e as CustomEvent).detail))
    openDock('chat')
    openDock('sfx')
    expect(heard.mock.calls).toEqual([['chat'], ['sfx']])
  })
})
