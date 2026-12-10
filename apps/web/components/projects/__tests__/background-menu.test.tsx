import { describe, it, expect, vi } from 'vitest'
import * as React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { BackgroundMenu } from '../background-menu'
import { ContextMenuArea, MenuAction } from '@/components/shared/item-menu'
import { Trash2 } from 'lucide-react'

describe('BackgroundMenu', () => {
  it("opens FreeFrame's menu on empty space", () => {
    const onNewFolder = vi.fn()
    render(
      <BackgroundMenu onPick={vi.fn()} onNewFolder={onNewFolder}>
        <div data-testid="area">empty</div>
      </BackgroundMenu>,
    )
    fireEvent.contextMenu(screen.getByTestId('area'))
    expect(screen.getByText('Upload Asset')).toBeInTheDocument()
    expect(screen.getByText('Upload Folder')).toBeInTheDocument()
    expect(screen.getByText('New Folder')).toBeInTheDocument()
  })

  it('leaves out what the role may not do', () => {
    render(
      <BackgroundMenu onNewFolder={vi.fn()}>
        <div data-testid="area">empty</div>
      </BackgroundMenu>,
    )
    fireEvent.contextMenu(screen.getByTestId('area'))
    expect(screen.queryByText('Upload Asset')).toBeNull()
    expect(screen.getByText('New Folder')).toBeInTheDocument()
  })

  it("a card's own menu wins over the background's", () => {
    render(
      <BackgroundMenu onPick={vi.fn()} onNewFolder={vi.fn()}>
        <div>
          <ContextMenuArea items={<MenuAction icon={Trash2} onSelect={() => {}}>Delete card</MenuAction>}>
            <div data-testid="card">card</div>
          </ContextMenuArea>
        </div>
      </BackgroundMenu>,
    )
    fireEvent.contextMenu(screen.getByTestId('card'))
    expect(screen.getByText('Delete card')).toBeInTheDocument()
    expect(screen.queryByText('Upload Asset')).toBeNull()
  })
})
