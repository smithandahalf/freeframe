import { describe, it, expect, beforeEach } from 'vitest'
import { useViewStore } from '../view-store'

const s = () => useViewStore.getState()

describe('per-project view', () => {
  beforeEach(() => {
    useViewStore.setState({ activeProject: null, byProject: {}, layout: 'grid', sortKey: 'date', sortDirection: 'desc', rightPanelOpen: true })
  })

  it('each project keeps the view it was left in', () => {
    s().setActiveProject('a')
    s().setLayout('list')
    s().setSortKey('name')
    s().setActiveProject('b')
    // A project never set up opens the way the last one was left...
    expect(s().layout).toBe('list')
    s().setLayout('grid')
    s().setActiveProject('a')
    // ...and each comes back as it was.
    expect(s().layout).toBe('list')
    expect(s().sortKey).toBe('name')
    s().setActiveProject('b')
    expect(s().layout).toBe('grid')
  })

  it('the right panel stays a screen setting', () => {
    s().setActiveProject('a')
    s().toggleRightPanel()
    s().setActiveProject('b')
    expect(s().rightPanelOpen).toBe(false)
    expect(s().byProject.a).toBeUndefined()
  })
})
