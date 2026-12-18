'use client'

import * as React from 'react'
import { Download, FolderHeart, FolderInput, Layers, Link as LinkIcon, Pencil, Share2, Trash2 } from 'lucide-react'
import { copyToClipboard } from '@/lib/utils'
import { withBasePath } from '@/lib/base-path'
import { DownloadSubmenu } from '@/components/shared/download-menu'
import { MenuAction, MenuSeparator } from '@/components/shared/item-menu'
import type { Asset, DownloadOption } from '@/types'
import { publicOrigin } from '@/lib/public-url'

export interface AssetMenuHandlers {
  onShare?: () => void
  /** `rendition` is a DownloadOption id; left out, the server picks. */
  onDownload?: (rendition?: string) => void
  /** With this, Download opens a submenu of what the asset can be downloaded as. */
  loadDownloadOptions?: () => Promise<DownloadOption[] | null>
  onManageStack?: () => void
  /** Fork: put the asset in a hand-picked collection. */
  onAddToCollection?: () => void
  /** Move to another folder (a folder picker). */
  onMoveTo?: () => void
  onRename?: () => void
  onDelete?: () => void
}

/**
 * An asset's menu, for its ⋯ button and its right-click alike. As with the
 * folder menu, an entry is shown only when its action is: Copy Asset URL
 * always, the rest when the page passes a handler.
 */
export function AssetMenuItems({
  asset,
  onShare,
  onDownload,
  loadDownloadOptions,
  onManageStack,
  onAddToCollection,
  onMoveTo,
  onRename,
  onDelete,
}: AssetMenuHandlers & { asset: Pick<Asset, 'id' | 'project_id'> }) {
  return (
    <>
      {onShare && (
        <>
          <MenuAction icon={Share2} onSelect={onShare}>
            Create Share Link
          </MenuAction>
          <MenuSeparator />
        </>
      )}
      {onDownload &&
        (loadDownloadOptions ? (
          <DownloadSubmenu load={loadDownloadOptions} onPick={onDownload} />
        ) : (
          <MenuAction icon={Download} onSelect={() => onDownload()} immediate>
            Download
          </MenuAction>
        ))}
      {onManageStack && (
        <MenuAction icon={Layers} onSelect={onManageStack}>
          Manage Stack...
        </MenuAction>
      )}
      {onMoveTo && (
        <MenuAction icon={FolderInput} onSelect={onMoveTo}>
          Move to…
        </MenuAction>
      )}
      {onAddToCollection && (
        <MenuAction icon={FolderHeart} onSelect={onAddToCollection}>
          Add to Collection…
        </MenuAction>
      )}
      <MenuAction
        icon={LinkIcon}
        immediate
        onSelect={() => {
          void copyToClipboard(
            `${publicOrigin()}${withBasePath(`/projects/${asset.project_id}/assets/${asset.id}`)}`,
          )
        }}
      >
        Copy Asset URL
      </MenuAction>
      {(onRename || onDelete) && <MenuSeparator />}
      {onRename && (
        <MenuAction icon={Pencil} onSelect={onRename}>
          Rename
        </MenuAction>
      )}
      {onDelete && (
        <MenuAction icon={Trash2} onSelect={onDelete} danger>
          Delete
        </MenuAction>
      )}
    </>
  )
}
