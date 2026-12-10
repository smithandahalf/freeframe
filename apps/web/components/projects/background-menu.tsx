'use client'

/**
 * Right-click on the empty part of a project view opens FreeFrame's own menu,
 * as Frame.io does, instead of the browser's: Upload Asset, Upload Folder,
 * New Folder. Right-clicks on a card or row still open that item's menu
 * (ContextMenuArea stops the event there).
 *
 * The file inputs sit outside the menu, as in UploadMenu: the menu's content
 * unmounts as an item is picked, and the input must still be there when the
 * system's file dialog reports back.
 */
import * as React from 'react'
import { FolderPlus, Upload } from 'lucide-react'
import { ContextMenuArea, MenuAction, MenuSeparator } from '@/components/shared/item-menu'
import { collectInputFiles, type Collected } from '@/lib/upload-folder-walk'

const FOLDER_PICKER = { webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>

export function BackgroundMenu({
  children,
  onPick,
  onNewFolder,
  disabled,
}: {
  children: React.ReactElement
  /** Upload choices appear only with this (a role that may upload). */
  onPick?: (picked: Collected) => void
  /** New Folder appears only with this. */
  onNewFolder?: () => void
  disabled?: boolean
}) {
  const filesInput = React.useRef<HTMLInputElement>(null)
  const folderInput = React.useRef<HTMLInputElement>(null)

  const picked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.currentTarget
    if (input.files && input.files.length > 0) onPick?.(collectInputFiles(input.files))
    input.value = ''
  }

  const items =
    !disabled && (onPick || onNewFolder) ? (
      <>
        {onPick && (
          <>
            {/* immediate: a file dialog only opens from inside the click itself. */}
            <MenuAction icon={Upload} onSelect={() => filesInput.current?.click()} immediate>
              Upload Asset
            </MenuAction>
            <MenuAction icon={Upload} onSelect={() => folderInput.current?.click()} immediate>
              Upload Folder
            </MenuAction>
          </>
        )}
        {onPick && onNewFolder && <MenuSeparator />}
        {onNewFolder && (
          <MenuAction icon={FolderPlus} onSelect={onNewFolder}>
            New Folder
          </MenuAction>
        )}
      </>
    ) : null

  return (
    <>
      <ContextMenuArea items={items}>{children}</ContextMenuArea>
      {onPick && (
        <>
          <input
            ref={filesInput}
            type="file"
            multiple
            accept="video/*,audio/*,image/*,application/pdf,.pdf"
            className="hidden"
            tabIndex={-1}
            aria-hidden="true"
            onChange={picked}
          />
          <input
            ref={folderInput}
            type="file"
            {...FOLDER_PICKER}
            className="hidden"
            tabIndex={-1}
            aria-hidden="true"
            onChange={picked}
          />
        </>
      )}
    </>
  )
}
