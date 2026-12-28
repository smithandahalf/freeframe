import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const h = vi.hoisted(() => ({ data: undefined as unknown }))
const mutate = vi.hoisted(() => vi.fn())
vi.mock('swr', () => ({ default: () => ({ data: h.data }), mutate }))
const put = vi.fn()
vi.mock('@/lib/api', () => ({ api: { put: (...a: unknown[]) => put(...a) } }))

import { LiveEncoderSection, type LiveEncoder } from '../live-encoder-section'

const base: LiveEncoder = { enabled: true, mode: 'automatic', checked: true, running: [], last: null }
const status = () => screen.getByRole('status').textContent

describe('Live Room encoder section', () => {
  beforeEach(() => {
    h.data = base
    put.mockReset().mockResolvedValue({ ...base, mode: 'software' })
  })

  it("isn't there without a Live Room", () => {
    h.data = { ...base, enabled: false }
    render(<LiveEncoderSection />)
    expect(screen.queryByText('Live Room')).toBeNull()
  })

  it('says what each copy on air is made with', () => {
    h.data = { ...base, running: [{ copy: 'lite', encoder: 'full', why: 'ok' }, { copy: 'cell', encoder: 'software', why: 'failed' }] }
    render(<LiveEncoderSection />)
    expect(status()).toBe("Running now: Data saver, Intel hardware; Cellular, software (hardware didn't start).")
  })

  it('says why it is software where there is no iGPU, and what was used last', () => {
    h.data = { ...base, last: { encoder: 'software', why: 'no-device', at: 1 } }
    render(<LiveEncoderSection />)
    expect(status()).toBe('Nothing running. Last used: software (no Intel hardware encoder found).')
  })

  it("never claims anything it couldn't check", () => {
    h.data = { ...base, checked: false, running: [{ copy: 'lite', encoder: 'full', why: 'ok' }] }
    render(<LiveEncoderSection />)
    expect(status()).toBe("Couldn't check what's running just now.")
  })

  it('saves a choice, and says so when it fails', async () => {
    render(<LiveEncoderSection />)
    const select = screen.getByLabelText('Encoding for Data saver and Cellular')
    fireEvent.change(select, { target: { value: 'software' } })
    await waitFor(() => expect(mutate).toHaveBeenCalled())
    expect(put).toHaveBeenCalledWith('/instance/live-encoder', { mode: 'software' })
    put.mockRejectedValueOnce(new Error('No luck'))
    fireEvent.change(select, { target: { value: 'hardware' } })
    await screen.findByText('No luck')
  })
})
