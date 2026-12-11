import { afterEach, describe, expect, it } from 'vitest'
import { act, render, fireEvent } from '@testing-library/react'
import { ColumnGrip, LIST_COLUMN_DEFAULTS, clampWidth, listColumnVars, setListColumnWidth, useListColumns } from '@/lib/list-columns'

function Probe() {
  const w = useListColumns()
  return <span data-testid="w">{JSON.stringify(w)}</span>
}

afterEach(() => window.localStorage.clear())

describe('list columns', () => {
  it('fills the row with Name until it is given a width', () => {
    expect(listColumnVars({})).toMatchObject({ '--ff-lead-flex': '1 1 0%', '--ff-date': `${LIST_COLUMN_DEFAULTS.date}px` })
    // Name 420 plus the checkbox, picture and gaps before it (82 px).
    expect(listColumnVars({ name: 420, date: 200 })).toMatchObject({ '--ff-lead-flex': '0 0 502px', '--ff-lead-min': '502px', '--ff-date': '200px' })
    // Only the fields shown count toward the row's width.
    const all = parseInt(String(listColumnVars({})['--ff-row-min' as keyof object]))
    const few = parseInt(String(listColumnVars({}, ['date'])['--ff-row-min' as keyof object]))
    expect(all - few).toBe(128 + 160 + 96 + 96 + 48 + 12 * 5)
  })

  it('keeps widths sensible', () => {
    expect(clampWidth(5)).toBe(40)
    expect(clampWidth(5000)).toBe(900)
    expect(clampWidth(5000, 'date')).toBe(480)
  })

  it('remembers a width, and a double-click forgets it', () => {
    const { getByTestId, getByRole } = render(
      <div>
        <Probe />
        <div style={{ position: 'relative' }}>
          Date <ColumnGrip col="date" label="Date" />
        </div>
      </div>,
    )
    act(() => setListColumnWidth('date', 250))
    expect(JSON.parse(getByTestId('w').textContent!)).toEqual({ date: 250 })
    expect(JSON.parse(window.localStorage.getItem('ff:list-columns')!)).toEqual({ date: 250 })
    act(() => {
      fireEvent.doubleClick(getByRole('separator'))
    })
    expect(JSON.parse(getByTestId('w').textContent!)).toEqual({})
  })
})
