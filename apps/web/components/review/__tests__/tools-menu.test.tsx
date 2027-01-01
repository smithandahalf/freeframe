import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { OpenWorkspaceButton, ReviewToolsProvider, ToolsMenu, type ReviewTools } from '../tools-menu'
import type { ToolId } from '@/lib/review-tools'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }) }))

function tools(disabled: Partial<Record<ToolId, string>> = {}): ReviewTools {
  return {
    target: (id) => (disabled[id] ? { disabled: disabled[id]! } : { href: `/x/${id}` }),
    open: vi.fn(),
  }
}
const user = () => userEvent.setup({ pointerEventsCheck: 0 })

describe('Tools ▾', () => {
  it('lists the workspaces under Editorial, Sound & Dialogue and Tracking', async () => {
    render(<ToolsMenu tools={tools()} />)
    await user().click(screen.getByRole('button', { name: 'Tools' }))
    for (const s of ['Editorial', 'Sound & Dialogue', 'Tracking']) expect(await screen.findByText(s)).toBeInTheDocument()
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual([
      'Cut List', 'Opticals', 'Picture Changes', 'Conform', 'Music Cue Sheet', 'ADR', 'Transcript', 'VFX', 'Continuity',
    ])
  })

  it('opens the one picked', async () => {
    const t = tools()
    render(<ToolsMenu tools={t} />)
    await user().click(screen.getByRole('button', { name: 'Tools' }))
    await user().click(await screen.findByRole('menuitem', { name: 'VFX' }))
    expect(t.open).toHaveBeenCalledWith('vfx')
  })

  it('greys out one it cannot open for this version, saying why, and never opens it', async () => {
    const t = tools({ changes: 'Shows the current cut only (not v1)', vfx: 'No AAF imported for v1' })
    render(<ToolsMenu tools={t} />)
    await user().click(screen.getByRole('button', { name: 'Tools' }))
    const item = await screen.findByRole('menuitem', { name: /Picture Changes/ })
    expect(item).toHaveAttribute('data-disabled')
    expect(item).toHaveTextContent('Shows the current cut only (not v1)')
    expect(screen.getByRole('menuitem', { name: /VFX/ })).toHaveTextContent('No AAF imported for v1')
    await user().click(item)
    expect(t.open).not.toHaveBeenCalled()
  })
})

describe('a panel\'s "Open full workspace"', () => {
  it('opens that panel\'s workspace', async () => {
    const t = tools()
    render(<ReviewToolsProvider value={t}><OpenWorkspaceButton tool="cue-sheet" /></ReviewToolsProvider>)
    const b = screen.getByRole('button', { name: 'Open full workspace' })
    expect(b).toHaveAttribute('title', 'Open full workspace')
    await user().click(b)
    expect(t.open).toHaveBeenCalledWith('cue-sheet')
  })

  it('says why when it cannot, and does nothing', async () => {
    const t = tools({ vfx: 'No AAF imported for v3' })
    render(<ReviewToolsProvider value={t}><OpenWorkspaceButton tool="vfx" /></ReviewToolsProvider>)
    const b = screen.getByRole('button', { name: 'Open full workspace' })
    expect(b).toHaveAttribute('aria-disabled', 'true')
    expect(b.getAttribute('title')).toContain('No AAF imported for v3')
    await user().click(b)
    expect(t.open).not.toHaveBeenCalled()
  })

  it('is not there outside the viewer (no tools)', () => {
    render(<OpenWorkspaceButton tool="vfx" />)
    expect(screen.queryByRole('button', { name: 'Open full workspace' })).toBeNull()
  })
})

it.each(['transcript','cue-sheet','vfx'] as const)('opens the same %s tool from the panel expand button', async tool=>{
  const t=tools()
  render(<ReviewToolsProvider value={t}><OpenWorkspaceButton tool={tool} /></ReviewToolsProvider>)
  await user().click(screen.getByRole('button',{name:'Open full workspace'}))
  expect(t.open).toHaveBeenCalledExactlyOnceWith(tool)
})
