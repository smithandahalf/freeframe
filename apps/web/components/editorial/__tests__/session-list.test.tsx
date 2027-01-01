import { expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { SessionList } from '../session-list'
import { useAuthStore } from '@/stores/auth-store'
import { hrefFor } from '@/components/layout/search-everywhere'
import type { User } from '@/types'

vi.mock('@/stores/review-store',()=>({
  useReviewStore:{getState:()=>({
    currentAsset:{id:'a',project_id:'p',name:'Test picture'},
    currentVersion:{asset_id:'a',version_number:3},playheadTime:12.375
  })}
}))

it('pins a cut, queues a sound privately and clears the session on logout',()=>{
  const user={id:'test-editor'} as User
  useAuthStore.setState({user})
  const path=location.pathname
  history.replaceState(null,'','/projects/p/assets/a')
  const click=(name:RegExp)=>fireEvent.click(screen.getByRole('button',{name}))
  const ui=render(<SessionList project="p"/>)
  click(/Session list/)
  click(/Pin for spotting/)
  click(/^Close$/)
  ui.rerender(<SessionList label="Spot sound" items={[{source:'SFX',title:'Door',detail:'0–2 s'}]}/>)
  click(/Spot sound/)
  fireEvent.click(screen.getByRole('checkbox',{name:/Add to project at Test picture/}))
  click(/Add 1/)
  expect(screen.getByText(/SFX · Test picture · v3 · 12.375 s/)).toBeTruthy()
  click(/Undo/)
  expect(screen.queryByText('Door')).toBeNull()
  click(/Redo/)
  click(/^Close$/)
  ui.rerender(<SessionList project="other"/>)
  click(/Session list/)
  expect(screen.queryByText('Door')).toBeNull()
  expect(screen.queryByText(/Test picture/)).toBeNull()
  click(/^Close$/)
  ui.rerender(<SessionList project="p"/>)
  click(/Session list/)
  expect(screen.getByText('Door')).toBeTruthy()
  click(/^Close$/)
  act(()=>useAuthStore.setState({user:null}))
  act(()=>useAuthStore.setState({user}))
  click(/Session list/)
  expect(screen.queryByText('Door')).toBeNull()
  history.replaceState(null,'',path)
})

it('opens the version where a search result was actually found',()=>{
  const hit={asset_id:'cut',asset_name:'cut',version_id:'v 1',t:0,title:'Line',detail:''}
  expect(hrefFor('p',{...hit,kind:'said'})).toBe('/projects/p/assets/cut?t=0&version=v%201')
  expect(hrefFor('p',{...hit,kind:'comment',comment_id:'c'})).toBe('/projects/p/assets/cut?commentId=c&version=v%201')
})

it('edits, prioritizes and clears completed session notes with undo',()=>{
  useAuthStore.setState({user:{id:'note-editor'} as User})
  render(<SessionList project="p"/>)
  const click=(name:string)=>fireEvent.click(screen.getByRole('button',{name}))
  click('Session list')
  for(const value of ['Sound','Picture']){
    fireEvent.change(screen.getByLabelText('Session note'),{target:{value}})
    click('Add note')
  }
  click('Move to top Sound')
  expect(screen.getAllByRole('listitem')[0].textContent).toContain('Sound')
  click('Edit Sound')
  fireEvent.change(screen.getByLabelText('Edit session item'),{target:{value:'Music'}})
  click('Save')
  fireEvent.click(screen.getByText('Music'))
  click('Done')
  expect(screen.queryByText('Picture')).toBeNull()
  click('Clear done')
  expect(screen.queryByText('Music')).toBeNull()
  click('Undo')
  expect(screen.getByText('Music')).toBeTruthy()
  click('Close')
  act(()=>useAuthStore.setState({user:null}))
})
