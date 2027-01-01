import {fireEvent,render,screen} from '@testing-library/react'
import {expect,it,vi} from 'vitest'
import {SharedCast} from '../project-characters'

it('browses shared moments and plays only the saved voice interval without pairing',()=>{
  const seek=vi.fn(),audition=vi.fn()
  render(<SharedCast cut={{labels:{F1:'Guide',V2:'Guide',F3:'Reader'},moments:{F1:[[1,1]],V2:[[5,6]],F3:[[8,8]]}}}
    tc={String} seek={seek} audition={audition}/>)
  fireEvent.change(screen.getByLabelText('Search shared cast'),{target:{value:'gui'}})
  expect(screen.queryByText(/Reader/)).toBeNull()
  fireEvent.click(screen.getByText('Guide · 2 samples'))
  fireEvent.click(screen.getByText('Face 2 · 1'))
  expect(seek).toHaveBeenCalledWith(1)
  fireEvent.change(screen.getByLabelText('Shared sample type'),{target:{value:'Voices'}})
  expect(screen.queryByText('Face 2 · 1')).toBeNull()
  fireEvent.click(screen.getByText('Play voice 3 · 5'))
  expect(audition).toHaveBeenCalledWith(5,6)
})
