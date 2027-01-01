import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { DEFAULT_LOOK } from '@/lib/titles'
import { LookEditor } from '../title-design'

it('places and sizes a look without changing its typeface or role', () => {
  const change = vi.fn()
  render(<LookEditor look={DEFAULT_LOOK} onChange={change} isCrawl={false} onUseForCrawl={vi.fn()}/>)
  fireEvent.click(screen.getByRole('button',{name:'Lower right'}))
  expect(change).toHaveBeenCalledWith({x:90,y:82,align:'right'})
  const input = screen.getByLabelText('Name size value')
  fireEvent.change(input,{target:{value:'76'}})
  fireEvent.blur(input)
  expect(change).toHaveBeenLastCalledWith({size:76})
  fireEvent.change(input,{target:{value:'900'}})
  fireEvent.blur(input)
  expect(change).toHaveBeenLastCalledWith({size:240})
})
