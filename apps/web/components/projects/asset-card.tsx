'use client'

import { InlineName } from '@/components/projects/inline-name'
import { assetDisplayName } from '@/lib/file-kinds'
import * as React from 'react'
import { useCoarsePointer } from '@/lib/touch-drag'
import { MoreHorizontal, Check, FolderIcon } from 'lucide-react'
import { cn, formatRelativeTime, formatBytes } from '@/lib/utils'
import type { Asset, AssetResponse, DownloadOption, User, VerdictSummary } from '@/types'
import { AssetTypeIcon } from '@/components/shared/file-type-icon'
import { ContextMenuArea, DotsMenu } from '@/components/shared/item-menu'
import { DurationBadge, VersionCountBadge } from '@/components/shared/asset-thumbnail-badges'
import { UploadStateBadge } from '@/components/projects/upload-state-badge'
import { CommentCountBadge } from '@/components/shared/comment-count-badge'
import { VerdictBadge } from '@/components/review/verdict-badge'
import { verdictTone } from '@/lib/verdicts'
import { AssetMenuItems } from './menus/asset-menu'
import type { AspectRatio, ThumbnailScale, TitleLines } from '@/stores/view-store'

const aspectMap = {
  landscape: 'aspect-[16/10]',
  square: 'aspect-square',
  portrait: 'aspect-[3/4]',
}

interface AssetCardProps {
  asset: Asset
  projectId: string
  versionCount?: number
  assignee?: User | null
  authorName?: string
  thumbnailUrl?: string | null
  commentCount?: number
  /** Verdicts on the latest version; nothing shows while there are none. */
  verdictSummary?: VerdictSummary | null
  duration?: number | null
  selected?: boolean
  /** Picked (checked, or the one open in the side panel): a click on the
   *  name renames it. */
  renameArmed?: boolean
  onSelect?: (e: React.MouseEvent) => void
  onDragStart?: (e: React.DragEvent) => void
  onDragOver?: (e: React.DragEvent) => void
  onDragLeave?: (e: React.DragEvent) => void
  onDrop?: (e: React.DragEvent) => void
  onShare?: () => void
  onManageStack?: () => void
  onAddToCollection?: () => void
  onMoveTo?: () => void
  /** `rendition` is a DownloadOption id; left out, the server picks. */
  onDownload?: (rendition?: string) => void
  /** With this, Download opens a submenu of what the asset can be downloaded as. */
  loadDownloadOptions?: () => Promise<DownloadOption[] | null>
  onRename?: () => void
  /** Rename in place by clicking the name (fork). */
  onInlineRename?: (name: string) => Promise<void>
  onDelete?: () => void
  /** Shown on right-click instead of the asset's own menu: the grid passes the
   *  selection's menu when this asset is one of several selected. */
  contextMenu?: React.ReactNode
  fileSize?: number | null
  /** The folder the asset is in, below the one on screen (Flatten Folders). */
  folderPath?: string
  // Appearance settings
  showInfo?: boolean
  showFileSize?: boolean
  showUploader?: boolean
  titleLines?: TitleLines
  aspectRatio?: AspectRatio
  thumbnailScale?: ThumbnailScale
  className?: string
}

export function AssetCard({
  asset,
  projectId,
  versionCount = 1,
  assignee,
  authorName,
  folderPath,
  thumbnailUrl,
  commentCount,
  verdictSummary,
  duration,
  selected = false,
  renameArmed,
  onSelect,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
  onShare,
  onManageStack,
  onAddToCollection,
  onMoveTo,
  onDownload,
  loadDownloadOptions,
  onRename,
  onInlineRename,
  onDelete,
  contextMenu,
  fileSize,
  showInfo = true,
  showFileSize = true,
  showUploader = true,
  titleLines = '1',
  aspectRatio = 'landscape',
  thumbnailScale = 'fit',
  className,
}: AssetCardProps) {
  // Phones and tablets: not draggable; a long press opens the menu (Move to…).
  const coarse = useCoarsePointer()
  const lineClamp = titleLines === '1' ? 'line-clamp-1' : titleLines === '2' ? 'line-clamp-2' : 'line-clamp-3'
  const [imgError, setImgError] = React.useState(false)

  const menuItems = (
    <AssetMenuItems
      asset={asset}
      onShare={onShare}
      onManageStack={(versionCount ?? 1) > 1 ? onManageStack : undefined}
      onAddToCollection={onAddToCollection}
      onMoveTo={onMoveTo}
      onDownload={onDownload}
      loadDownloadOptions={loadDownloadOptions}
      onRename={onRename}
      onDelete={onDelete}
    />
  )

  return (
    // Right-click works with or without the info row, which is where ⋯ lives.
    <ContextMenuArea items={contextMenu ?? menuItems}>
    <div
      draggable={!coarse}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={cn(
        'group flex flex-col rounded-lg overflow-hidden transition-all duration-150 cursor-pointer',
        'border-2',
        selected
          ? 'border-accent bg-accent/5 shadow-lg shadow-accent/10'
          : 'border-transparent [@media(hover:hover)]:hover:border-border-focus',
        className,
      )}
    >
      {/* Thumbnail area */}
      <div className={cn(
        'relative w-full bg-bg-tertiary overflow-hidden flex items-center justify-center',
        aspectMap[aspectRatio],
      )}>
        {thumbnailUrl && !imgError ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={thumbnailUrl}
            alt={asset.name}
            onError={() => setImgError(true)}
            className={cn(
              'h-full w-full transition-transform duration-200 [@media(hover:hover)]:group-hover:scale-[1.02]',
              thumbnailScale === 'fill' ? 'object-cover' : 'object-contain',
            )}
          />
        ) : (
          <div className="flex items-center justify-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-bg-hover text-text-secondary">
              <AssetTypeIcon asset={asset} className="h-7 w-7" />
            </div>
          </div>
        )}

        {/* Selection checkbox — top-left */}
        {onSelect && (
          <button
            onClick={(e) => { e.stopPropagation(); onSelect(e) }}
            className={cn(
              'absolute top-2 left-2 h-5 w-5 rounded flex items-center justify-center transition-all',
              selected
                ? 'bg-accent text-accent-foreground'
                : 'bg-black/40 text-white/60 [@media(hover:hover)]:text-transparent [@media(hover:hover)]:group-hover:text-white/60 backdrop-blur-sm',
            )}
          >
            <Check className="h-3.5 w-3.5" />
          </button>
        )}

        {/* Version chip: the latest version's number, top-left from v2 on, shifted
            right of the selection checkbox, which owns the corner. */}
        <VersionCountBadge
          count={versionCount}
          title={`Version ${versionCount}`}
          className={onSelect ? 'left-9' : undefined}
        />

        {/* Still uploading or processing: shown in its folder anyway (fork). */}
        <UploadStateBadge
          assetId={asset.id}
          status={(asset as AssetResponse).latest_version?.processing_status ?? null}
        />

        {/* Duration badge — bottom-right (for video/audio), as in a share link's grid */}
        <DurationBadge seconds={duration} />

        {/* Comment count badge — bottom-left, as in a share link's grid */}
        <CommentCountBadge count={commentCount} />

        {/* Verdict badge — top-right, the one free corner. Its own pill, because
            coloured text needs a backing on a thumbnail, and only when there is
            a verdict: the API sends zeros, not null, so an unguarded pill would
            be an empty blur on most cards. */}
        {verdictSummary && verdictTone(verdictSummary) && (
          <div
            data-testid="card-verdict"
            className="absolute top-2 right-2 flex items-center bg-bg-primary/80 backdrop-blur-sm rounded-md px-1.5 py-0.5"
          >
            <VerdictBadge summary={verdictSummary} />
          </div>
        )}
      </div>

      {/* Info section */}
      {showInfo && (
        <div className="flex flex-col gap-1 px-2 pt-2 pb-1.5">
          {/* Title + context menu */}
          <div className="flex items-start justify-between gap-1">
            <InlineName
              armed={renameArmed ?? !!selected}
              name={asset.name}
              display={assetDisplayName(asset)}
              className={cn('text-sm font-medium text-text-primary leading-tight', lineClamp)}
              onRename={onInlineRename}
            />
            <DotsMenu items={menuItems}>
              <button
                aria-label={`${asset.name} menu`}
                onClick={(e) => e.stopPropagation()}
                className="shrink-0 h-5 w-5 flex items-center justify-center rounded text-text-tertiary opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 data-[state=open]:opacity-100 [@media(hover:hover)]:hover:bg-bg-hover [@media(hover:hover)]:hover:text-text-primary transition-all outline-none"
              >
                <MoreHorizontal className="h-3.5 w-3.5" />
              </button>
            </DotsMenu>
          </div>

          {folderPath && (
            <p className="flex items-center gap-1 text-2xs text-text-tertiary" title={folderPath}>
              <FolderIcon className="h-3 w-3 shrink-0" />
              <span className="line-clamp-1">{folderPath}</span>
            </p>
          )}

          {/* Author + date + file size row */}
          <p className="text-2xs text-text-tertiary line-clamp-1">
            {showUploader && authorName && <span>{authorName} &bull; </span>}
            {formatRelativeTime(asset.created_at)}
            {showFileSize && fileSize ? <span> &bull; {formatBytes(fileSize)}</span> : null}
          </p>
        </div>
      )}
    </div>
    </ContextMenuArea>
  )
}
