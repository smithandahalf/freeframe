import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import * as React from 'react'
import { SWRConfig } from 'swr'
import { useVfx } from '@/lib/vfx'
import { useCueSheet } from '@/lib/cue-sheet'
import { WorkspaceLoading } from '@/components/editorial/workspace-loading'

const get = vi.hoisted(() => vi.fn(async () => ({ import: null, shots: [], cues: [] })))
vi.mock('@/lib/api', () => ({ api: { get }, ApiError: class extends Error {} }))

function Ask({ asset }: { asset: string | undefined }) {
  useVfx(asset)
  useCueSheet(asset)
  return null
}

describe('editorial pages', () => {
  beforeEach(() => get.mockClear())

  it("asks for nothing of the current cut when there's an older one to show", async () => {
    const wrap = (asset?: string) => (
      <SWRConfig value={{ provider: () => new Map() }}>
        <Ask asset={asset} />
      </SWRConfig>
    )
    render(wrap(undefined))
    await Promise.resolve()
    expect(get).not.toHaveBeenCalled()
    render(wrap('a1'))
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
  })

  it.each(['vfx/page.tsx', 'sync/page.tsx', 'cue-sheet/page.tsx'])('%s leaves the current cut out for an older one', (page) => {
    const file = join(process.cwd(), 'app/(dashboard)/projects/[id]/assets/[assetId]', page)
    expect(readFileSync(file, 'utf8')).toMatch(/use(Vfx|CueSheet)\(cutId \? undefined : assetId\)/)
  })

  it('shows the shape of the page while it loads', () => {
    render(<WorkspaceLoading layout="player" />)
    expect(screen.getByRole('status', { name: 'Loading' })).toBeTruthy()
  })
})
