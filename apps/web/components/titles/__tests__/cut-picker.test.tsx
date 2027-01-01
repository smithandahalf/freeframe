import { fireEvent, render, screen } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import type { CutInfo } from '@/lib/edit-history'
import { CutPicker } from '../cut-picker'

vi.mock('@/lib/api', () => ({ api: { get: vi.fn() } }))

it('chooses an exact ready version, even with incomplete or absent AAF history', async () => {
  const show = HTMLDialogElement.prototype.showModal
  const close = HTMLDialogElement.prototype.close
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", "") }
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open") }
  try {
    const video = { id: 'a', name: 'Stack', asset_type: 'video', project_id: 'p' }
    const v = { id: 'old', asset_id: 'a', processing_status: 'ready', version_number: 1 }
    vi.mocked(api.get).mockImplementation(async key => {
      if (key === '/projects/p/assets?recursive=true&include_failed=true') return [
        video, { ...video, id: 'b', name: 'No import' }, { ...video, id: 'c', name: 'Other', project_id: 'q' },
      ]
      if (key === '/assets/b/versions') return [{ ...v, id: 'plain', asset_id: 'b' }]
      if (key === '/assets/a/versions') return [
        v, { ...v, id: 'now', is_current: true, version_number: 2 },
        { ...v, id: 'wait', processing_status: 'processing', version_number: 3 },
        { ...v, id: 'gone', deleted_at: 'yesterday', version_number: 4 },
      ]
      throw new Error(key)
    })
    const change = vi.fn()
    const cuts = [null, 'old'].map(version_id => ({ asset_id: 'a', version_id, file_name: 'Edit.aaf' })) as CutInfo[]
    render(<SWRConfig value={{ provider: () => new Map() }}>
      <CutPicker projectId="p" cuts={cuts} still={null} onChange={change} />
    </SWRConfig>)
    fireEvent.click(screen.getByText('Choose cut'))
    fireEvent.click(await screen.findByText('Stack'))
    expect(screen.queryByText('Other')).toBeNull()
    const current = (await screen.findByText('v2')).closest('button')!
    expect(current.textContent).toContain('Current')
    expect(current.textContent).not.toContain('AAF')
    expect(screen.queryByText(/v[34]/)).toBeNull()
    expect(change).not.toHaveBeenCalled()
    const old = screen.getByText('v1').closest('button')!
    expect(old.textContent).toContain('AAF')
    fireEvent.click(old)
    expect(change).toHaveBeenCalledWith({ asset_id: 'a', version_id: 'old', t: 0 })
    fireEvent.click(screen.getByText('Choose cut'))
    fireEvent.click(screen.getByText('No import'))
    const plain = (await screen.findByText('v1')).closest('button')!
    expect(plain.textContent).toContain('No import')
    fireEvent.click(plain)
    expect(change).toHaveBeenLastCalledWith({ asset_id: 'b', version_id: 'plain', t: 0 })
  } finally {
    HTMLDialogElement.prototype.showModal = show
    HTMLDialogElement.prototype.close = close
  }
})
