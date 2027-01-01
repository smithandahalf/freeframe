import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { Turnover } from '../turnover'
import { downloadSheet } from '@/lib/workspace-tools'

vi.mock('../session-list', () => ({ SessionList: () => null }))
vi.mock('@/lib/workspace-tools', () => ({ downloadSheet: vi.fn() }))

it('builds on demand, selects across pages and clears hidden selections on filter changes', () => {
  const locate = vi.fn()
  const rows = Array.from({length:51}, (_,i) => ({
    id: String(i), title: 'Shot '+i, group: i ? 'Blue' : 'Red',
    flags: i ? [] : ['Review'], detail: '', status: '', locate,
  }))
  const build = vi.fn(() => rows)
  render(<Turnover project="a" area="VFX" column="Vendor" cut="Edit" build={build}/>)
  expect(build).not.toHaveBeenCalled()
  const click = (text: string) => fireEvent.click(screen.getByText(text))
  click('Turnover')
  click('Shot 0')
  click('Next')
  click('Shot 50')
  click('Export TSV')
  expect(vi.mocked(downloadSheet).mock.calls[0][1].slice(1).map(r => r[2])).toEqual(['Shot 0','Shot 50'])
  fireEvent.change(screen.getByLabelText('Vendor'), {target:{value:'Red'}})
  expect(screen.getByText('Select all 1')).toBeTruthy()
  click('Export TSV')
  expect(vi.mocked(downloadSheet).mock.calls[1][1]).toHaveLength(2)
  click('Locate')
  expect(locate).toHaveBeenCalledOnce()
})
