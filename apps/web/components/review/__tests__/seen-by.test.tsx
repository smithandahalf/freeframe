import { describe, it, expect, vi } from 'vitest'
import * as React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { SWRConfig } from 'swr'

const rows = vi.hoisted(() => [
  { version_id: 'v2', version_number: 2, user_id: 'u1', name: 'Dana Director', email: 'dana@x.com', avatar_url: null, avatar_color: null, via_share: false, furthest_seconds: 50, duration_seconds: 100, watched: 0.5, sessions: 1, last_seen_at: new Date().toISOString() },
  { version_id: 'v2', version_number: 2, user_id: null, name: null, email: null, avatar_url: null, avatar_color: null, via_share: true, furthest_seconds: 100, duration_seconds: 100, watched: 1, sessions: 1, last_seen_at: new Date().toISOString() },
  { version_id: 'v1', version_number: 1, user_id: 'u2', name: 'Pat Producer', email: 'pat@x.com', avatar_url: null, avatar_color: null, via_share: false, furthest_seconds: 10, duration_seconds: null, watched: null, sessions: 1, last_seen_at: new Date().toISOString() },
])
vi.mock('@/lib/api', () => ({ api: { get: vi.fn(async () => rows) } }))

import { SeenBy } from '../seen-by'

const renderIt = () =>
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <SeenBy assetId="a1" versionId="v2" />
    </SWRConfig>,
  )

describe('SeenBy', () => {
  it('lists who watched the version on screen and how far they got', async () => {
    renderIt()
    expect(await screen.findByText('Dana Director')).toBeInTheDocument()
    expect(screen.getByText(/^50%/)).toBeInTheDocument()
    // Someone on a share link who never gave a name.
    expect(screen.getByText('Someone with the link')).toBeInTheDocument()
    expect(screen.getByText(/^Watched all/)).toBeInTheDocument()
    expect(screen.queryByText('Pat Producer')).not.toBeInTheDocument()
  })

  it('keeps other versions behind a toggle', async () => {
    renderIt()
    fireEvent.click(await screen.findByText('Other versions (1)'))
    expect(screen.getByText('Pat Producer')).toBeInTheDocument()
    expect(screen.getByText('v1')).toBeInTheDocument()
    expect(screen.getByText(/^Opened/)).toBeInTheDocument()
  })
})
