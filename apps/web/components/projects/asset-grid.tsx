'use client'

import { api } from '@/lib/api'
import { assetDisplayName } from '@/lib/file-kinds'

import * as React from 'react'
import { useSWRConfig } from 'swr'
import { X, Download, MoreHorizontal, Layers, Share2, Trash2, FolderInput, FolderIcon, Check, Minus, ChevronDown } from 'lucide-react'
import { AssetTypeIcon } from '@/components/shared/file-type-icon'
import { cn, formatBytes } from '@/lib/utils'
import { isInDialogOrMenu } from '@/lib/key-target'
import { Button } from '@/components/ui/button'
import { Avatar } from '@/components/shared/avatar'
import { EmptyState } from '@/components/shared/empty-state'
import { startDragStack, type DragStackItem } from '@/lib/drag-stack'
import { useCoarsePointer } from '@/lib/touch-drag'
import { InlineName } from '@/components/projects/inline-name'
import { UploadStateBadge } from '@/components/projects/upload-state-badge'
import { FIELD_INFO, FieldsPopover } from '@/components/projects/fields-popover'
import { ListScrollbar } from '@/components/projects/list-scrollbar'
import { ColumnGrip, listColumnVars, useListColumns } from '@/lib/list-columns'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { Badge } from '@/components/shared/badge'
import { ContextMenuArea, DotsMenu } from '@/components/shared/item-menu'
import { AssetCard } from './asset-card'
import { FolderCard } from './folder-card'
import { AssetMenuItems } from './menus/asset-menu'
import { WithFolderMenu } from './menus/folder-menu'
import { SelectionMenuItems, type SelectionActions } from './menus/selection-menu'
import { QuickLook } from './quick-look'
import { originOf, type ZoomOrigin } from '@/lib/zoom-origin'
import { AppearancePopover } from './appearance-popover'
import { SortPopover } from './sort-popover'
import { MoveToDialog } from './move-to-dialog'
import { useViewStore } from '@/stores/view-store'
import { LIST_FIELDS, visibleListFields, type ListField } from '@/lib/list-fields'
import { reorderProps } from '@/lib/table-columns'
import { sortAssets } from '@/lib/sort-assets'
import { folderPathsBelow } from '@/lib/folder-paths'
import type { AssetStatus, Asset, AssetResponse, DownloadOption, User, Folder, FolderTreeNode } from '@/types'
import type { Collected } from '@/lib/upload-folder-walk'

function isCoarsePointer(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches
}

type ItemKind = 'asset' | 'folder'

/** One key space for folders and assets, whose ids could otherwise collide. */
function itemKey(kind: ItemKind, id: string): string {
  return `${kind}:${id}`
}

interface AssetGridProps {
  assets: Asset[]
  projectId: string
  isLoading?: boolean
  assignees?: Record<string, User>
  thumbnails?: Record<string, string>
  versionCounts?: Record<string, number>
  /** Length in seconds of each video or audio asset's latest version, by asset id. */
  durations?: Record<string, number>
  authorNames?: Record<string, string>
  fileSizes?: Record<string, number>
  selectedAssetId?: string | null
  onUpload?: () => void
  onAssetSelect?: (asset: Asset, e?: React.MouseEvent) => void
  onAssetOpen?: (asset: Asset) => void
  folders?: Folder[]
  currentFolderId?: string | null
  onFolderOpen?: (folder: Folder) => void
  onFolderRename?: (folderId: string, name: string) => Promise<void>
  onFolderDelete?: (folderId: string) => Promise<void>
  /** Create Share Link in a folder's menu. Absent = not offered. */
  onFolderShare?: (folderId: string, folderName: string) => void
  /** New Subfolder in a folder's menu, with that folder as the parent. */
  onFolderNewSubfolder?: (parentId: string) => void
  onDropToFolder?: (targetFolderId: string, assetIds: string[], folderIds: string[]) => void
  /** Files dropped on a folder card upload into it. Absent = uploads not allowed. */
  onDropFilesToFolder?: (targetFolderId: string, dropped: Promise<Collected>) => void
  /** See FolderCard: lets the region above shrink its marking to one folder. */
  onFileDragOverFolder?: (folderId: string | null, from?: string) => void
  /** Which folder holds the file-drag marking. See FolderCard. */
  fileDragTarget?: string | null
  /** Share selection mode */
  shareMode?: boolean
  onShareModeChange?: (active: boolean) => void
  onCreateShareLink?: (selectedAssetIds: string[], selectedFolderIds: string[]) => void
  /** Bulk actions */
  onBulkDelete?: (assetIds: string[], folderIds: string[]) => void
  onBulkMove?: (assetIds: string[], folderIds: string[], targetFolderId: string | null) => void
  onBulkDownload?: (assetIds: string[], folderIds: string[]) => void
  projectName?: string
  folderTree?: FolderTreeNode[]
  onAssetShare?: (asset: Asset) => void
  /** `rendition` is a DownloadOption id; left out, the server picks. */
  onAssetDownload?: (asset: Asset, rendition?: string) => void
  /** With this, Download opens a submenu of what the asset can be downloaded as. */
  loadAssetDownloadOptions?: (asset: Asset) => Promise<DownloadOption[] | null>
  onAssetRename?: (asset: Asset) => void
  /** Rename in place, by clicking a file's name (fork). */
  onAssetRenameInline?: (asset: Asset, name: string) => Promise<void>
  /** Editors: put assets in a hand-picked collection (the page shows the picker). */
  onAddToCollection?: (assetIds: string[]) => void
  /** Editors: change an asset's review status from the list's Status column. */
  onAssetStatusChange?: (asset: Asset, status: AssetStatus) => Promise<void>
  onAssetDelete?: (asset: Asset) => void
  /** Actions rendered on the right side of the navigator bar */
  actions?: React.ReactNode
  /** ⌘/Ctrl-A selects everything shown, shift-click selects a range,
   *  ⌘/Ctrl-click adds or removes one item, and Esc clears the selection. */
  selectionShortcuts?: boolean
  /** Esc with `selectionShortcuts`: clear what the page itself has selected
   *  (the asset in the side panel), alongside the grid's own selection. */
  onDeselectAll?: () => void
}

// ─── List view parts (Frame.io's list) ──────────────────────────────────────

const LIST_ROW =
  // A hairline between rows, none after a group's last row (LIST_ROW_LAST):
  // Frame.io's groups are set apart by space, not a rule.
  'group mx-1 flex h-10 items-center gap-3 rounded-md border-b border-[var(--list-rule)] px-2 transition-colors hover:border-transparent hover:bg-bg-hover cursor-pointer'
const LIST_ROW_LAST = 'border-transparent'
// Checkbox, picture and Name: one block that stays at the left edge while the
// fields scroll sideways. It is as wide as Name plus the 62 px before it.
const LIST_LEAD =
  'ff-list-lead sticky left-0 z-[1] -ml-2 pl-2 flex items-center gap-3 self-stretch [flex:var(--ff-lead-flex)] min-w-[var(--ff-lead-min)]'
// Its own background, so fields scroll under it; it follows the row's hover.
const LIST_LEAD_BG =
  'bg-bg-primary transition-colors group-hover:bg-bg-hover group-data-[sel=on]:!bg-[var(--list-sel)] group-data-[drop=on]:!bg-[var(--list-drop)]'
// Dropping onto a row (Frame.io): the whole row fills with the accent, Name
// included, with no outline. Solid, so the pinned Name block can match it.
const LIST_DROP =
  '[--list-drop:color-mix(in_srgb,var(--accent)_32%,var(--bg-primary))] !bg-[var(--list-drop)] !border-transparent'
// A selected row (Frame.io): a lighter fill and a thin accent outline all
// round, Name included. The outline is drawn above the pinned Name block.
const LIST_SELECTED =
  'relative [--list-sel:color-mix(in_srgb,var(--accent)_12%,var(--bg-primary))] !bg-[var(--list-sel)] !border-transparent after:pointer-events-none after:absolute after:inset-0 after:z-[2] after:rounded-md after:border after:border-accent'
// Selected rows next to each other read as one block (Frame.io): no outline
// or rounding where they meet.
const LIST_SELECTED_JOIN_UP = 'rounded-t-none after:rounded-t-none after:border-t-0'
const LIST_SELECTED_JOIN_DOWN = 'rounded-b-none after:rounded-b-none after:border-b-0'
// What is being carried fades, as Frame.io does.
const LIST_CARRIED = 'opacity-40'
const LIST_FIELD_LABEL: Record<ListField, string> = {
  status: 'Status',
  date: 'Date Uploaded',
  uploader: 'Uploader',
  comments: 'Comments',
  size: 'File Size',
  version: 'Version',
}
// Each field's cell, header and rows alike (full class names, for Tailwind).
const LIST_FIELD_CELL: Record<ListField, string> = {
  status: 'hidden sm:block w-[var(--ff-status)] shrink-0 whitespace-nowrap',
  date: 'hidden sm:block w-[var(--ff-date)] shrink-0 whitespace-nowrap',
  uploader: 'hidden sm:block w-[var(--ff-uploader)] shrink-0 whitespace-nowrap',
  comments: 'hidden sm:block w-[var(--ff-comments)] shrink-0 whitespace-nowrap',
  size: 'hidden sm:block w-[var(--ff-size)] shrink-0 whitespace-nowrap',
  version: 'hidden sm:block w-[var(--ff-version)] shrink-0 whitespace-nowrap',
}

function ListDash() {
  return <span className="text-text-tertiary/60">—</span>
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?'
}

const STATUS_CHOICES: AssetStatus[] = ['draft', 'in_review', 'approved', 'rejected', 'archived']

/** The Status cell: the review status as a pill, and for editors a menu to
 *  change it on the spot, as in Frame.io's list. */
function ListStatus({
  status,
  onChange,
}: {
  status: AssetStatus
  onChange?: (status: AssetStatus) => void
}) {
  const pill = <Badge status={status} className="text-[11px]" />
  return (
    <div
      className="hidden sm:flex w-[var(--ff-status)] shrink-0 items-center"
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {onChange ? (
        <DropdownMenu.Root>
          <DropdownMenu.Trigger
            className="rounded-full outline-none transition-opacity hover:opacity-80 focus-visible:ring-2 focus-visible:ring-accent"
            aria-label="Change status"
          >
            {pill}
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="start"
              sideOffset={4}
              className="z-50 min-w-[160px] rounded-lg border border-border bg-bg-elevated p-1 shadow-xl"
              onClick={(e) => e.stopPropagation()}
            >
              {STATUS_CHOICES.map((s) => (
                <DropdownMenu.Item
                  key={s}
                  onSelect={() => s !== status && onChange(s)}
                  className="flex cursor-pointer items-center justify-between gap-3 rounded-md px-2 py-1.5 outline-none data-[highlighted]:bg-bg-hover"
                >
                  <Badge status={s} className="text-[11px]" />
                  {s === status && <Check className="h-3.5 w-3.5 text-accent" />}
                </DropdownMenu.Item>
              ))}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      ) : (
        pill
      )}
    </div>
  )
}

/** "08/13/2026 at 9:38 AM", with "at" quieter, as Frame.io writes it. */
function ListDate({ iso }: { iso: string }) {
  const d = new Date(iso)
  const ok = !Number.isNaN(d.getTime())
  return (
    <div className="hidden sm:block w-[var(--ff-date)] shrink-0 overflow-hidden text-ellipsis text-[13px] text-text-secondary tabular-nums whitespace-nowrap">
      {ok ? (
        <>
          {d.toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' })}
          <span className="text-text-tertiary"> at </span>
          {d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
        </>
      ) : (
        <ListDash />
      )}
    </div>
  )
}

function ListCheckbox({ checked, mixed = false, onClick, label }: { checked: boolean; mixed?: boolean; onClick: (e: React.MouseEvent) => void; label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={mixed && !checked ? 'mixed' : checked}
      onClick={(e) => {
        e.stopPropagation()
        onClick(e)
      }}
      className={cn(
        'flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors',
        checked || mixed
          ? 'border-accent bg-accent text-accent-foreground'
          : 'border-text-tertiary/50 text-transparent hover:border-text-secondary',
      )}
    >
      {mixed && !checked ? <Minus className="h-2.5 w-2.5" strokeWidth={3} /> : <Check className="h-2.5 w-2.5" strokeWidth={3} />}
    </button>
  )
}

/** "5 Folders • 568 GB": select all of a kind, or fold it away. */
function ListGroupHeader({
  label,
  detail,
  collapsed,
  onToggle,
  checked,
  mixed = false,
  onCheck,
}: {
  label: string
  detail?: string
  collapsed: boolean
  onToggle: () => void
  checked: boolean
  /** Some of the group selected, not all: a dash, as Frame.io. */
  mixed?: boolean
  onCheck: () => void
}) {
  return (
    // The group line stays put while the fields scroll sideways (Frame.io).
    <div className="mx-1 mt-2 flex h-9 items-center text-[13px] text-text-tertiary">
      <div className="sticky left-0 flex items-center gap-3 px-2">
      <ListCheckbox checked={checked} mixed={mixed} onClick={onCheck} label={`Select all ${label.toLowerCase()}`} />
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          onToggle()
        }}
        aria-expanded={!collapsed}
        className="flex items-center gap-2 rounded px-1 py-0.5 hover:text-text-secondary"
      >
        <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', collapsed && '-rotate-90')} />
        <span>
          {label}
          {detail && <span> &bull; {detail}</span>}
        </span>
      </button>
      </div>
    </div>
  )
}

// Grid column classes based on card size
const gridColsMap = {
  S: 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5',
  M: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3',
  L: 'grid-cols-1 sm:grid-cols-1 lg:grid-cols-2',
}

// Aspect ratio classes
const aspectMap = {
  landscape: 'aspect-[16/10]',
  square: 'aspect-square',
  portrait: 'aspect-[3/4]',
}

export function AssetGrid({
  assets,
  projectId,
  isLoading = false,
  assignees = {},
  thumbnails = {},
  versionCounts = {},
  durations = {},
  authorNames = {},
  fileSizes = {},
  selectedAssetId,
  onUpload,
  onAssetSelect,
  onAssetOpen,
  folders,
  currentFolderId,
  onFolderOpen,
  onFolderRename,
  onFolderDelete,
  onFolderShare,
  onFolderNewSubfolder,
  onDropToFolder,
  onDropFilesToFolder,
  onFileDragOverFolder,
  fileDragTarget,
  shareMode = false,
  onShareModeChange,
  onCreateShareLink,
  onBulkDelete,
  onBulkMove,
  onBulkDownload,
  projectName = 'Project',
  folderTree = [],
  onAssetShare,
  onAssetDownload,
  loadAssetDownloadOptions,
  onAssetRename,
  onAssetRenameInline,
  onAddToCollection,
  onAssetStatusChange,
  onAssetDelete,
  actions,
  selectionShortcuts = false,
  onDeselectAll,
}: AssetGridProps) {
  const { mutate } = useSWRConfig()
  const [stackModalAsset, setStackModalAsset] = React.useState<Asset | null>(null)
  const [stackVersions, setStackVersions] = React.useState<any[]>([])
  const [stackLoading, setStackLoading] = React.useState(false)
  const [unstackingId, setUnstackingId] = React.useState<string | null>(null)
  const [dragOverTargetId, setDragOverTargetId] = React.useState<string | null>(null)
  // The list rows being dragged (asset and folder ids), to fade them.
  const [carried, setCarried] = React.useState<Set<string>>(() => new Set())
  // List view: each kind's group can fold away under its header line.
  // List view column widths, dragged at the header dividers.
  const listColumns = useListColumns()
  const listScrollRef = React.useRef<HTMLDivElement>(null)
  // Status picked in the list, shown at once while the change is saved.
  const [statusNow, setStatusNow] = React.useState<Record<string, AssetStatus>>({})
  const changeStatus = onAssetStatusChange
    ? (asset: Asset, status: AssetStatus) => {
        setStatusNow((m) => ({ ...m, [asset.id]: status }))
        onAssetStatusChange(asset, status)
          .catch(() => {})
          .finally(() =>
            setStatusNow((m) => {
              const next = { ...m }
              delete next[asset.id]
              return next
            }),
          )
      }
    : undefined
  const [foldersCollapsed, setFoldersCollapsed] = React.useState(false)
  const [assetsCollapsed, setAssetsCollapsed] = React.useState(false)

  const openStackModal = React.useCallback(async (asset: Asset) => {
    setStackModalAsset(asset)
    setStackLoading(true)
    try {
      const res = await api.get<any[]>(`/assets/${asset.id}/versions`)
      setStackVersions(res ?? [])
    } catch {
      setStackVersions([])
    } finally {
      setStackLoading(false)
    }
  }, [])

  const handleUnstack = React.useCallback(async (versionId: string) => {
    if (!stackModalAsset) return
    setUnstackingId(versionId)
    try {
      await api.post(`/assets/${stackModalAsset.id}/versions/${versionId}/unstack`, {})
      const remaining = stackVersions.filter((v) => v.id !== versionId)
      setStackVersions(remaining)
      await mutate(() => true)
      if (remaining.length <= 1) {
        setStackModalAsset(null)
      }
    } catch (err) {
      console.error("Unstack failed:", err)
    } finally {
      setUnstackingId(null)
    }
  }, [stackModalAsset, stackVersions, mutate])
  const [selectedAssetIds, setSelectedAssetIds] = React.useState<Set<string>>(new Set())
  const [selectedFolderIds, setSelectedFolderIds] = React.useState<Set<string>>(new Set())
  const [moveDialogOpen, setMoveDialogOpen] = React.useState(false)
  // What Move to… moves: one item from its own menu, or (null) the selection.
  const [moveItems, setMoveItems] = React.useState<{ assetIds: string[]; folderIds: string[] } | null>(null)
  const moveOne = (kind: 'asset' | 'folder', id: string) => {
    setMoveItems(kind === 'asset' ? { assetIds: [id], folderIds: [] } : { assetIds: [], folderIds: [id] })
    setMoveDialogOpen(true)
  }

  // Legacy alias
  const selectedIds = selectedAssetIds

  // The floating stack that follows the cursor while dragging (lib/drag-stack):
  // what was grabbed first, then the rest of the selection.
  const dragStack = (e: React.DragEvent, grabbed: { kind: 'asset' | 'folder'; id: string }, assetIds: string[], folderIds: string[]) => {
    const asItem = (kind: 'asset' | 'folder', id: string): DragStackItem =>
      kind === 'asset'
        ? { kind, thumb: thumbnails[id], name: assets.find((a) => a.id === id)?.name ?? '' }
        : { kind, name: folders?.find((f) => f.id === id)?.name ?? 'Folder' }
    const rest = [
      ...folderIds.filter((id) => !(grabbed.kind === 'folder' && id === grabbed.id)).map((id) => asItem('folder', id)),
      ...assetIds.filter((id) => !(grabbed.kind === 'asset' && id === grabbed.id)).map((id) => asItem('asset', id)),
    ]
    startDragStack(e, [asItem(grabbed.kind, grabbed.id), ...rest])
    setCarried(new Set([...assetIds, ...folderIds, grabbed.id]))
  }
  const endCarry = () => {
    setCarried((cur) => (cur.size ? new Set() : cur))
    setDragOverTargetId(null)
  }
  // Grid cards and drops elsewhere end a drag too.
  React.useEffect(() => {
    const end = () => setCarried((cur) => (cur.size ? new Set() : cur))
    window.addEventListener('dragend', end)
    window.addEventListener('drop', end)
    return () => {
      window.removeEventListener('dragend', end)
      window.removeEventListener('drop', end)
    }
  }, [])

  // Clear selection when share mode changes
  React.useEffect(() => {
    if (!shareMode) return
    setSelectedAssetIds(new Set())
    setSelectedFolderIds(new Set())
  }, [shareMode])

  const {
    layout,
    cardSize,
    aspectRatio,
    thumbnailScale,
    showCardInfo,
    titleLines,
    flattenFolders,
    showFileSize,
    showUploader,
    sortKey,
    sortDirection,
    listFieldOrder,
    listFieldsHidden,
  } = useViewStore()
  // The list's columns after Name, as the Fields menu orders and shows them.
  const fields = visibleListFields(listFieldOrder, listFieldsHidden, showUploader, showFileSize)
  const setListFieldOrder = useViewStore((st) => st.setListFieldOrder)
  const moveField = (from: string, to: string, side: 'before' | 'after') => {
    const known = (listFieldOrder ?? []).filter((f) => LIST_FIELDS.includes(f))
    const order = [...known, ...LIST_FIELDS.filter((f) => !known.includes(f))]
    if (from === to || !order.includes(from as ListField) || !order.includes(to as ListField)) return
    const next = order.filter((f) => f !== from)
    const at = next.indexOf(to as ListField)
    next.splice(side === 'after' ? at + 1 : at, 0, from as ListField)
    setListFieldOrder(next)
  }

  // Where a shift-click range starts: the last item clicked or toggled, as an
  // `itemKey`, since folders and assets share one range.
  const rangeAnchorRef = React.useRef<string | null>(null)

  const toggleAssetSelect = (assetId: string) => {
    rangeAnchorRef.current = itemKey('asset', assetId)
    setSelectedAssetIds((prev) => {
      const next = new Set(prev)
      if (next.has(assetId)) next.delete(assetId)
      else next.add(assetId)
      return next
    })
  }

  const toggleFolderSelect = (folderId: string) => {
    rangeAnchorRef.current = itemKey('folder', folderId)
    setSelectedFolderIds((prev) => {
      const next = new Set(prev)
      if (next.has(folderId)) next.delete(folderId)
      else next.add(folderId)
      return next
    })
  }

  /** One click on a folder (fork): select just it, as Finder does; a
   *  double-click opens it. A tap on a touch screen still opens it. */
  const clickFolder = (folder: Folder, e: React.MouseEvent) => {
    if (handleModifierClick('folder', folder.id, e)) return
    rangeAnchorRef.current = itemKey('folder', folder.id)
    if (isCoarsePointer()) {
      onFolderOpen?.(folder)
      return
    }
    e.stopPropagation()
    setSelectedAssetIds(new Set())
    setSelectedFolderIds(new Set([folder.id]))
  }

  const clearSelection = () => {
    setSelectedAssetIds(new Set())
    setSelectedFolderIds(new Set())
  }

  // Drop from the selection whatever is no longer here. A bulk delete is
  // confirmed in the page's dialog and only lands when the lists refetch, so
  // without this the bar went on counting items that were gone. Cancelling
  // the delete removes nothing, and the selection stays.
  React.useEffect(() => {
    const assetIds = new Set(assets.map((a) => a.id))
    const folderIds = new Set((folders ?? []).map((f) => f.id))
    const prune = (prev: Set<string>, present: Set<string>) =>
      Array.from(prev).every((id) => present.has(id))
        ? prev
        : new Set(Array.from(prev).filter((id) => present.has(id)))
    setSelectedAssetIds((prev) => prune(prev, assetIds))
    setSelectedFolderIds((prev) => prune(prev, folderIds))
  }, [assets, folders])

  const totalSelected = selectedAssetIds.size + selectedFolderIds.size

  // What the selection bar offers, shared with right-click on a selected item.
  const selectionActions: SelectionActions = {
    onShare: onCreateShareLink
      ? () => {
          onCreateShareLink(Array.from(selectedAssetIds), Array.from(selectedFolderIds))
          clearSelection()
        }
      : undefined,
    onDownload: onBulkDownload
      ? () => onBulkDownload(Array.from(selectedAssetIds), Array.from(selectedFolderIds))
      : undefined,
    onMove: onBulkMove
      ? () => {
          setMoveItems(null)
          setMoveDialogOpen(true)
        }
      : undefined,
    onAddToCollection:
      onAddToCollection && selectedAssetIds.size > 0
        ? () => onAddToCollection(Array.from(selectedAssetIds))
        : undefined,
    onDelete: onBulkDelete
      ? () => onBulkDelete(Array.from(selectedAssetIds), Array.from(selectedFolderIds))
      : undefined,
  }

  /** Right-click on an item that is one of several selected acts on all of
   *  them; on anything else it is that item's own menu (undefined here). */
  const selectionMenuFor = (kind: ItemKind, id: string): React.ReactNode | undefined => {
    if (shareMode || totalSelected < 2) return undefined
    const isSelected = kind === 'asset' ? selectedAssetIds.has(id) : selectedFolderIds.has(id)
    return isSelected ? <SelectionMenuItems count={totalSelected} {...selectionActions} /> : undefined
  }
  const selectedTotalSize = Array.from(selectedAssetIds).reduce((sum, id) => sum + (fileSizes[id] ?? 0), 0)

  const filtered = React.useMemo(
    () => sortAssets(assets, sortKey, sortDirection),
    [assets, sortKey, sortDirection],
  )

  const showFolders = !flattenFolders && folders && folders.length > 0
  const assetsTotalSize = React.useMemo(
    () => filtered.reduce((sum, a) => sum + (fileSizes[a.id] ?? 0), 0),
    [filtered, fileSizes],
  )
  // Phones and tablets: items aren't draggable there (a long press opens the
  // menu, which has Move to…).
  const coarse = useCoarsePointer()
  // Flattened, the assets of the folders below come in too: each says which.
  const folderPaths = React.useMemo(
    () => (flattenFolders ? folderPathsBelow(folderTree, currentFolderId ?? null) : {}),
    [flattenFolders, folderTree, currentFolderId],
  )

  /** Add every folder and asset between the anchor and this item, in the
   *  order shown: folders first, then assets. */
  const selectRange = (kind: ItemKind, id: string) => {
    const keys = [
      ...(showFolders ? folders!.map((f) => itemKey('folder', f.id)) : []),
      ...filtered.map((a) => itemKey('asset', a.id)),
    ]
    const target = itemKey(kind, id)
    const to = keys.indexOf(target)
    const anchor = rangeAnchorRef.current ?? (selectedAssetId ? itemKey('asset', selectedAssetId) : '')
    const from = keys.indexOf(anchor)
    const range = from === -1 ? [target] : keys.slice(Math.min(from, to), Math.max(from, to) + 1)
    const pick = (k: ItemKind) => range.filter((key) => key.startsWith(`${k}:`)).map((key) => key.slice(k.length + 1))
    setSelectedAssetIds((prev) => new Set([...Array.from(prev), ...pick('asset')]))
    setSelectedFolderIds((prev) => new Set([...Array.from(prev), ...pick('folder')]))
  }

  /** Shift- or ⌘/Ctrl-click with `selectionShortcuts`: change the selection
   *  and report true, so the caller skips what a plain click would do. */
  const handleModifierClick = (kind: ItemKind, id: string, e: React.MouseEvent): boolean => {
    // Ctrl as well as ⌘ for Windows and Linux. On a Mac, Ctrl-click opens the
    // context menu and never arrives here as a click.
    if (!selectionShortcuts || !(e.shiftKey || e.metaKey || e.ctrlKey)) return false
    // Not a click on the item itself: the side panel keeps what it shows, a
    // folder stays closed, and the page behind doesn't treat it as a click on
    // empty space.
    e.preventDefault()
    e.stopPropagation()
    if (e.shiftKey) selectRange(kind, id)
    else if (kind === 'asset') toggleAssetSelect(id)
    else toggleFolderSelect(id)
    return true
  }

  const handleAssetClick = (asset: Asset, e: React.MouseEvent) => {
    if (isCoarsePointer()) return onAssetOpen?.(asset)
    if (handleModifierClick('asset', asset.id, e)) return
    rangeAnchorRef.current = itemKey('asset', asset.id)
    onAssetSelect?.(asset, e)
  }

  const handleAssetCheckbox = (assetId: string, e: React.MouseEvent) => {
    if (selectionShortcuts && e.shiftKey) selectRange('asset', assetId)
    else toggleAssetSelect(assetId)
  }

  const handleFolderCheckbox = (folderId: string, e: React.MouseEvent) => {
    e.stopPropagation()
    if (selectionShortcuts && e.shiftKey) selectRange('folder', folderId)
    else toggleFolderSelect(folderId)
  }

  // Shift-click would otherwise also select the page's text between clicks.
  const suppressShiftTextSelection = (e: React.MouseEvent) => {
    if (selectionShortcuts && e.shiftKey) e.preventDefault()
  }

  const hasSelection = selectedAssetIds.size > 0 || selectedFolderIds.size > 0 || !!selectedAssetId

  React.useEffect(() => {
    if (!selectionShortcuts) return
    function handleKeyDown(e: KeyboardEvent) {
      const isSelectAll =
        (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a'
      const isDeselect = e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey
      if (!isSelectAll && !isDeselect) return
      const target = e.target as HTMLElement
      // Leave these keys to text fields (select this text / cancel the edit)
      // and to dialogs and menus, which sit over the grid and close on Esc.
      if (
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable ||
        isInDialogOrMenu(target)
      ) return
      if (isSelectAll) {
        e.preventDefault()
        setSelectedAssetIds(new Set(filtered.map((a) => a.id)))
        setSelectedFolderIds(new Set(showFolders ? folders!.map((f) => f.id) : []))
        return
      }
      if (!hasSelection) return
      setSelectedAssetIds(new Set())
      setSelectedFolderIds(new Set())
      rangeAnchorRef.current = null
      onDeselectAll?.()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [selectionShortcuts, filtered, folders, showFolders, hasSelection, onDeselectAll])

  // Quick look (fork): Space on the selected file previews it over the grid.
  const [quickLook, setQuickLook] = React.useState<string | null>(null)
  const [quickLookOrigin, setQuickLookOrigin] = React.useState<ZoomOrigin>(null)
  React.useEffect(() => {
    if (!selectionShortcuts) return
    function onSpace(e: KeyboardEvent) {
      if (e.key !== ' ' || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return
      const target = e.target as HTMLElement
      if (
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable ||
        target.closest('[role="dialog"], [role="menu"], video, audio')
      ) return
      const anchor = rangeAnchorRef.current
      const anchored = anchor?.startsWith('asset:') ? anchor.slice('asset:'.length) : null
      const id =
        (anchored && selectedAssetIds.has(anchored) ? anchored : null) ??
        (selectedAssetIds.size ? filtered.find((a) => selectedAssetIds.has(a.id))?.id : null) ??
        selectedAssetId ??
        null
      if (!id || !filtered.some((a) => a.id === id)) return
      e.preventDefault()
      setQuickLookOrigin(originOf(document.querySelector(`[data-ff-asset="${id}"]`)))
      setQuickLook(id)
    }
    document.addEventListener('keydown', onSpace)
    return () => document.removeEventListener('keydown', onSpace)
  }, [selectionShortcuts, selectedAssetIds, selectedAssetId, filtered])
  const quickLookView = quickLook ? (
    <QuickLook
      assets={filtered as AssetResponse[]}
      startId={quickLook}
      origin={quickLookOrigin}
      onClose={() => setQuickLook(null)}
      onOpen={(a) => {
        setQuickLook(null)
        onAssetOpen?.(a)
      }}
    />
  ) : null

  if (isLoading && layout === 'list') {
    return (
      <div className="flex flex-col">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="flex items-center gap-3 border-b border-border/60 px-2 py-2.5">
            <div className="h-9 w-14 shrink-0 animate-pulse rounded bg-bg-tertiary" />
            <div className="h-3 w-1/3 animate-pulse rounded bg-bg-tertiary" />
          </div>
        ))}
      </div>
    )
  }
  if (isLoading) {
    return (
      <div className={cn('grid gap-4', gridColsMap[cardSize])}>
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="flex flex-col gap-2">
            <div className={cn('animate-pulse rounded-lg bg-bg-tertiary', aspectMap[aspectRatio])} />
            <div className="h-4 w-3/4 animate-pulse rounded bg-bg-tertiary" />
            <div className="h-3 w-1/2 animate-pulse rounded bg-bg-tertiary" />
          </div>
        ))}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3 relative">
      {quickLookView}
      {/* ─── Share Selection Mode Bar ──────────────────────────────────── */}
      {shareMode && (
        <div className="flex items-center justify-between rounded-lg border border-accent/30 bg-accent/5 px-4 py-2.5">
          <span className="text-sm font-medium text-text-primary">
            Select items to share
          </span>
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                clearSelection()
                onShareModeChange?.(false)
              }}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={totalSelected === 0}
              onClick={() => {
                onCreateShareLink?.(Array.from(selectedAssetIds), Array.from(selectedFolderIds))
                clearSelection()
                onShareModeChange?.(false)
              }}
            >
              Create Share Link
            </Button>
          </div>
        </div>
      )}

      {/* ─── Navigator Bar (Frame.io style) ─────────────────────────────── */}
      {!shareMode && (
        // On a phone the actions can still outrun the screen: the bar scrolls
        // sideways rather than clipping the last button.
        <div className="flex items-center gap-1 border-b border-border pb-2.5 max-sm:overflow-x-auto max-sm:[scrollbar-width:none]">
          {/* Left group: Appearance + Fields + Sort */}
          <AppearancePopover />

          {layout === 'list' && <FieldsPopover />}

          <div className="h-4 w-px bg-border mx-0.5" />

          <SortPopover />

          <div className="flex-1" />

          {/* Right group: action buttons passed from parent */}
          {actions && (
            <div className="flex shrink-0 items-center gap-2">
              {actions}
            </div>
          )}
        </div>
      )}

      {/* ─── Grid view: folders section ──────────────────────────────── */}
      {showFolders && layout === 'grid' && (
        <>
          <div className="flex items-center gap-2">
            <span className="text-xs text-text-tertiary font-medium uppercase tracking-wider">
              {folders!.length} {folders!.length === 1 ? 'Folder' : 'Folders'}
            </span>
          </div>
          <div className={cn('grid gap-3', gridColsMap[cardSize])}>
            {folders!.map((folder) => {
              const isFolderSelected = selectedFolderIds.has(folder.id)
              return (
                <div
                  key={folder.id}
                  data-drop-folder={folder.id}
                  className={cn(
                    'group/folder relative',
                  )}
                  onMouseDown={suppressShiftTextSelection}
                >
                  <button
                    className={cn(
                      'absolute top-2 left-2 z-10 h-5 w-5 rounded border flex items-center justify-center transition-all',
                      isFolderSelected
                        ? 'bg-accent border-accent text-accent-foreground opacity-100'
                        : 'bg-black/40 border-white/30 text-transparent [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/folder:opacity-100',
                    )}
                    onClick={(e) => handleFolderCheckbox(folder.id, e)}
                  >
                    {isFolderSelected && <Check className="h-3 w-3" />}
                  </button>
                  <FolderCard
                    folder={folder}
                    selected={isFolderSelected}
                    onOpen={shareMode ? () => {} : onFolderOpen!}
                    // One tap opens on touch, as for an asset. On the card, not
                    // the wrapper: the rename dialog's clicks bubble to that.
                    onSelect={(e) => {
                      if (shareMode) {
                        e.stopPropagation()
                        toggleFolderSelect(folder.id)
                      } else {
                        clickFolder(folder, e)
                      }
                    }}
                    onRename={shareMode ? undefined : onFolderRename}
                    onDelete={shareMode ? undefined : onFolderDelete}
                    onShare={shareMode ? undefined : onFolderShare}
                    onNewSubfolder={shareMode ? undefined : onFolderNewSubfolder}
                    onMoveTo={shareMode || !onBulkMove ? undefined : (id) => moveOne('folder', id)}
                    contextMenu={selectionMenuFor('folder', folder.id)}
                    onDropItems={shareMode ? undefined : onDropToFolder}
                    onDropFiles={shareMode ? undefined : onDropFilesToFolder}
                    onFileDragOverFolder={shareMode ? undefined : onFileDragOverFolder}
                    fileDragActive={!shareMode && fileDragTarget === folder.id}
                  />
                </div>
              )
            })}
          </div>
          {filtered.length > 0 && (
            <div className="flex items-center gap-2 mt-2">
              <span className="text-xs text-text-tertiary font-medium uppercase tracking-wider">
                {filtered.length} {filtered.length === 1 ? 'Asset' : 'Assets'}
              </span>
            </div>
          )}
        </>
      )}

      {/* ─── Assets (grid) ───────────────────────────────────────────── */}
      {filtered.length === 0 && !showFolders ? (
        <div className="rounded-lg border border-border bg-bg-secondary">
          <EmptyState
            icon={Layers}
            title="No assets"
            description="Upload your first asset to get started."
            action={onUpload ? { label: 'Upload', onClick: onUpload } : undefined}
          />
        </div>
      ) : layout === 'grid' && filtered.length > 0 ? (
        <div className={cn('grid gap-3', gridColsMap[cardSize])}>
          {filtered.map((asset) => (
            <div
              key={asset.id}
              data-ff-asset={asset.id}
              className={cn(
                'rounded-lg transition-all cursor-pointer',
                selectedAssetId === asset.id && 'ring-2 ring-accent ring-offset-1 ring-offset-bg-primary',
              )}
              onClick={(e) => handleAssetClick(asset, e)}
              onMouseDown={suppressShiftTextSelection}
              onDoubleClick={() => onAssetOpen?.(asset)}
            >
              <AssetCard
                asset={asset}
                projectId={projectId}
                versionCount={versionCounts[asset.id]}
                commentCount={asset.comment_count}
                duration={durations[asset.id]}
                verdictSummary={asset.verdict_summary}
                assignee={asset.assignee_id ? assignees[asset.assignee_id] : null}
                authorName={authorNames[asset.created_by]}
                folderPath={asset.folder_id ? folderPaths[asset.folder_id] : undefined}
                thumbnailUrl={thumbnails[asset.id]}
                fileSize={fileSizes[asset.id] ?? null}
                selected={selectedAssetIds.has(asset.id)}
                renameArmed={selectedAssetIds.has(asset.id) || selectedAssetId === asset.id}
                onSelect={(e) => handleAssetCheckbox(asset.id, e)}
                showInfo={showCardInfo}
                showFileSize={showFileSize}
                showUploader={showUploader}
                titleLines={titleLines}
                aspectRatio={aspectRatio}
                thumbnailScale={thumbnailScale}
                onShare={onAssetShare ? () => onAssetShare(asset) : undefined}
                onManageStack={() => openStackModal(asset)}
                onAddToCollection={onAddToCollection ? () => onAddToCollection([asset.id]) : undefined}
                onMoveTo={onBulkMove && !shareMode ? () => moveOne('asset', asset.id) : undefined}
                onDownload={onAssetDownload ? (rendition) => onAssetDownload(asset, rendition) : undefined}
                loadDownloadOptions={loadAssetDownloadOptions ? () => loadAssetDownloadOptions(asset) : undefined}
                onRename={onAssetRename ? () => onAssetRename(asset) : undefined}
                onInlineRename={onAssetRenameInline && !shareMode ? (name: string) => onAssetRenameInline(asset, name) : undefined}
                onDelete={onAssetDelete ? () => onAssetDelete(asset) : undefined}
                contextMenu={selectionMenuFor('asset', asset.id)}
                onDragStart={(e: React.DragEvent) => {
                  const ids = selectedAssetIds.has(asset.id)
                    ? Array.from(selectedIds)
                    : [asset.id]
                  e.dataTransfer.setData(
                    'application/json',
                    JSON.stringify({ assetIds: ids, folderIds: [] }),
                  )
                  e.dataTransfer.effectAllowed = 'move'
                  dragStack(e, { kind: 'asset', id: asset.id }, ids, [])
                }}
                className={dragOverTargetId === asset.id ? '!border-accent ring-2 ring-accent/40 bg-accent/10' : undefined}
                onDragOver={(e: React.DragEvent) => {
                  if (shareMode) return
                  if (e.dataTransfer.types.includes('application/json')) {
                    e.preventDefault()
                    e.dataTransfer.dropEffect = 'move'
                    setDragOverTargetId(asset.id)
                  }
                }}
                onDragLeave={() => setDragOverTargetId((cur) => (cur === asset.id ? null : cur))}
                onDrop={async (e: React.DragEvent) => {
                  setDragOverTargetId(null)
                  if (shareMode) return
                  e.preventDefault()
                  e.stopPropagation()
                  const raw = e.dataTransfer.getData('application/json')
                  if (!raw) return
                  try {
                    const data = JSON.parse(raw)
                    const sourceIds: string[] = (data.assetIds ?? []).filter((id: string) => id !== asset.id)
                    if (sourceIds.length === 0 || (data.folderIds ?? []).length > 0) return
                    await api.post(`/assets/${asset.id}/stack`, { source_asset_ids: sourceIds })
                    await mutate(() => true)
                  } catch (err) {
                    console.error('Stack drop failed:', err)
                  }
                }}
              />
            </div>
          ))}
        </div>
      ) : layout === 'list' && (showFolders || filtered.length > 0) ? (
        /* ─── Unified list view (folders + assets) ─────────────────── */
        /* Frame.io's list: no box, a quiet header in plain words, a group
           line per kind with its count, tall rows with a 16:9 picture, a
           divider after the name, and the date written out. */
        <>
        <div
          ref={listScrollRef}
          className="-mx-2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          data-list-columns
          data-list-fields={fields.join(',')}
          style={listColumnVars(listColumns, fields)}
        >
        {/* As wide as the columns need: past the window, the list scrolls
            sideways rather than squeezing a column (lib/list-columns). */}
        <div style={{ minWidth: "var(--ff-row-min)" }}>
          {/* Column headers */}
          <div className="mx-1 flex h-10 items-center gap-3 border-b border-[var(--list-rule)] px-2 text-[13px] text-text-tertiary">
            {/* Checkbox, picture and Name stay put while the fields scroll
                sideways, as in Frame.io. Drag a divider to resize. */}
            <div className={cn(LIST_LEAD, 'bg-bg-primary')}>
              <div className="w-4 shrink-0" />
              <div className="w-[34px] shrink-0" />
              <div className="relative min-w-0 flex-1 self-stretch flex items-center border-r border-[var(--list-rule)]">
                Name
                <ColumnGrip col="name" label="Name" />
              </div>
            </div>
            {fields.map((f) => {
              const Icon = FIELD_INFO[f].icon
              return (
                <div
                  key={f}
                  // Drag a header onto another to move the column (fork).
                  {...reorderProps(f, moveField)}
                  title="Drag to move this column"
                  className={cn(
                    'cursor-grab active:cursor-grabbing',
                    // Where it lands: on the divider before this column (the
                    // previous one's right edge, across the 12 px gap) or on
                    // this column's own divider.
                    'after:pointer-events-none after:absolute after:inset-y-1 after:z-20 after:hidden after:w-0.5 after:rounded-full after:bg-accent',
                    'data-[col-over=before]:after:block data-[col-over=before]:after:-left-[13px] data-[col-over=after]:after:block data-[col-over=after]:after:-right-px',
                    LIST_FIELD_CELL[f],
                    // Frame.io's header: an icon, the name, a lift on hover,
                    // and a divider at the right edge to drag.
                    // The lift is drawn a little wider than the cell, so the
                    // labels stay in line with the values below.
                    'relative sm:flex self-stretch items-center gap-1.5 transition-colors hover:text-text-secondary',
                    "before:pointer-events-none before:absolute before:inset-y-0 before:-left-1.5 before:-right-1.5 before:transition-colors hover:before:bg-white/[0.04]",
                  )}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0 opacity-70" />
                  <span className="truncate">{LIST_FIELD_LABEL[f]}</span>
                  <ColumnGrip col={f} label={LIST_FIELD_LABEL[f]} />
                </div>
              )
            })}
            <div className="w-8 shrink-0" />
            <div className="w-8 shrink-0" />
          </div>

          {/* Folder rows */}
          {showFolders && (
            <ListGroupHeader
              label={`${folders!.length} ${folders!.length === 1 ? 'Folder' : 'Folders'}`}
              collapsed={foldersCollapsed}
              onToggle={() => setFoldersCollapsed((v) => !v)}
              checked={folders!.length > 0 && folders!.every((f) => selectedFolderIds.has(f.id))}
              mixed={folders!.some((f) => selectedFolderIds.has(f.id))}
              onCheck={() =>
                setSelectedFolderIds((prev) =>
                  folders!.every((f) => prev.has(f.id)) ? new Set() : new Set(folders!.map((f) => f.id)),
                )
              }
            />
          )}
          {showFolders && !foldersCollapsed && folders!.map((folder, folderIndex) => {
            const isFolderSelected = selectedFolderIds.has(folder.id)
            const joinUp = isFolderSelected && folderIndex > 0 && selectedFolderIds.has(folders![folderIndex - 1].id)
            const joinDown = isFolderSelected && folderIndex < folders!.length - 1 && selectedFolderIds.has(folders![folderIndex + 1].id)
            return (
              <WithFolderMenu
                key={folder.id}
                folder={folder}
                actions={{
                  onShare: onFolderShare,
                  onNewSubfolder: onFolderNewSubfolder,
                  onMoveTo: onBulkMove && !shareMode ? (id) => moveOne('folder', id) : undefined,
                  onRename: onFolderRename,
                  onDelete: onFolderDelete,
                }}
              >
                {(folderMenu) => (
              <ContextMenuArea items={selectionMenuFor('folder', folder.id) ?? folderMenu}>
              <div
                data-drop-folder={folder.id}
                className={cn(
                  LIST_ROW,
                  folderIndex === folders!.length - 1 && LIST_ROW_LAST,
                  isFolderSelected && LIST_SELECTED,
                  joinUp && LIST_SELECTED_JOIN_UP,
                  joinDown && LIST_SELECTED_JOIN_DOWN,
                  dragOverTargetId === folder.id && LIST_DROP,
                  carried.has(folder.id) && LIST_CARRIED,
                )}
                data-drop={dragOverTargetId === folder.id ? 'on' : undefined}
                data-sel={isFolderSelected ? 'on' : undefined}
                data-join={[joinUp && 'up', joinDown && 'down'].filter(Boolean).join(' ') || undefined}
                onDragEnd={endCarry}
                onClick={(e) => clickFolder(folder, e)}
                onMouseDown={suppressShiftTextSelection}
                onDoubleClick={() => onFolderOpen?.(folder)}
                draggable={!shareMode && !coarse}
                onDragStart={(e: React.DragEvent) => {
                  const ids = selectedFolderIds.has(folder.id)
                    ? Array.from(selectedFolderIds)
                    : [folder.id]
                  e.dataTransfer.setData(
                    "application/json",
                    JSON.stringify({ assetIds: [], folderIds: ids }),
                  )
                  e.dataTransfer.effectAllowed = "move"
                  dragStack(e, { kind: 'folder', id: folder.id }, [], ids)
                }}
                onDragOver={(e: React.DragEvent) => {
                  if (shareMode || !onDropToFolder) return
                  if (e.dataTransfer.types.includes("application/json")) {
                    e.preventDefault()
                    e.dataTransfer.dropEffect = "move"
                    setDragOverTargetId(folder.id)
                  }
                }}
                onDragLeave={() => setDragOverTargetId((cur) => (cur === folder.id ? null : cur))}
                onDrop={(e: React.DragEvent) => {
                  setDragOverTargetId(null)
                  if (shareMode || !onDropToFolder) return
                  const raw = e.dataTransfer.getData("application/json")
                  if (!raw) return
                  e.preventDefault()
                  e.stopPropagation()
                  try {
                    const data = JSON.parse(raw)
                    onDropToFolder(folder.id, data.assetIds ?? [], data.folderIds ?? [])
                  } catch {}
                }}
              >
                <div className={cn(LIST_LEAD, LIST_LEAD_BG)}>
                  <ListCheckbox checked={isFolderSelected} onClick={(e) => handleFolderCheckbox(folder.id, e)} label={`Select ${folder.name}`} />
                  <div className="h-6 w-[34px] shrink-0 rounded-[3px] bg-bg-tertiary flex items-center justify-center">
                    <FolderIcon className="h-3.5 w-3.5 text-text-tertiary/70" />
                  </div>
                  {/* Name, then the divider Frame.io draws after it */}
                  <div className="min-w-0 flex-1 self-stretch flex items-center pr-4 border-r border-[var(--list-rule)]">
                    <span
                      className="min-w-0"
                      title={`${folder.name} · ${folder.item_count ?? 0} item${(folder.item_count ?? 0) !== 1 ? 's' : ''}`}
                    >
                      <InlineName
                        armed={isFolderSelected}
                        name={folder.name}
                        className="text-[13px] text-text-primary truncate"
                        onRename={shareMode || !onFolderRename ? undefined : (n) => onFolderRename(folder.id, n)}
                      />
                    </span>
                  </div>
                </div>

                {fields.map((f) =>
                  f === 'date' ? (
                    <ListDate key={f} iso={folder.created_at} />
                  ) : (
                    <div key={f} className={LIST_FIELD_CELL[f]}>
                      <ListDash />
                    </div>
                  ),
                )}

                {/* Assignee placeholder — keeps column alignment */}
                <div className="w-8 shrink-0" />

                {/* Menu */}
                <div className="w-8 shrink-0 flex justify-center opacity-0 group-hover:opacity-100 has-[[data-state=open]]:opacity-100 transition-opacity">
                  {folderMenu && (
                    <DotsMenu items={folderMenu}>
                      <button
                        aria-label={`${folder.name} menu`}
                        onClick={(e) => e.stopPropagation()}
                        className="flex h-6 w-6 items-center justify-center rounded hover:bg-bg-hover text-text-tertiary hover:text-text-primary transition-colors outline-none"
                      >
                        <MoreHorizontal className="h-3.5 w-3.5" />
                      </button>
                    </DotsMenu>
                  )}
                </div>
              </div>
              </ContextMenuArea>
                )}
              </WithFolderMenu>
            )
          })}
          {filtered.length > 0 && (
            <ListGroupHeader
              label={`${filtered.length} ${filtered.length === 1 ? 'Asset' : 'Assets'}`}
              detail={assetsTotalSize > 0 ? formatBytes(assetsTotalSize) : undefined}
              collapsed={assetsCollapsed}
              onToggle={() => setAssetsCollapsed((v) => !v)}
              checked={filtered.every((a) => selectedAssetIds.has(a.id))}
              mixed={filtered.some((a) => selectedAssetIds.has(a.id))}
              onCheck={() =>
                setSelectedAssetIds((prev) =>
                  filtered.every((a) => prev.has(a.id)) ? new Set() : new Set(filtered.map((a) => a.id)),
                )
              }
            />
          )}
          {!assetsCollapsed && filtered.map((asset, assetIndex) => {
            const isSel = (a?: { id: string }) => !!a && (selectedAssetId === a.id || selectedAssetIds.has(a.id))
            const assetSelected = isSel(asset)
            const joinUp = assetSelected && isSel(filtered[assetIndex - 1])
            const joinDown = assetSelected && isSel(filtered[assetIndex + 1])
            const thumb = thumbnails[asset.id]
            const assignee = asset.assignee_id ? assignees[asset.assignee_id] : null
            const fileSize = fileSizes[asset.id]
            const versionCount = versionCounts[asset.id]
            const author = authorNames[asset.created_by]
            const assetMenu = (
              <AssetMenuItems
                asset={asset}
                onShare={onAssetShare ? () => onAssetShare(asset) : undefined}
                onManageStack={(versionCount ?? 1) > 1 ? () => openStackModal(asset) : undefined}
                onAddToCollection={onAddToCollection ? () => onAddToCollection([asset.id]) : undefined}
                onMoveTo={onBulkMove && !shareMode ? () => moveOne('asset', asset.id) : undefined}
                onDownload={onAssetDownload ? (rendition) => onAssetDownload(asset, rendition) : undefined}
                loadDownloadOptions={loadAssetDownloadOptions ? () => loadAssetDownloadOptions(asset) : undefined}
                onRename={onAssetRename ? () => onAssetRename(asset) : undefined}
                onDelete={onAssetDelete ? () => onAssetDelete(asset) : undefined}
              />
            )
            return (
              <ContextMenuArea key={asset.id} items={selectionMenuFor('asset', asset.id) ?? assetMenu}>
              <div
                data-ff-asset={asset.id}
                onClick={(e) => handleAssetClick(asset, e)}
                onMouseDown={suppressShiftTextSelection}
                onDoubleClick={() => onAssetOpen?.(asset)}
                draggable={!shareMode && !coarse}
                onDragStart={(e: React.DragEvent) => {
                  const ids = selectedAssetIds.has(asset.id)
                    ? Array.from(selectedIds)
                    : [asset.id]
                  e.dataTransfer.setData(
                    "application/json",
                    JSON.stringify({ assetIds: ids, folderIds: [] }),
                  )
                  e.dataTransfer.effectAllowed = "move"
                  dragStack(e, { kind: 'asset', id: asset.id }, ids, [])
                }}
                onDragOver={(e: React.DragEvent) => {
                  if (shareMode) return
                  if (e.dataTransfer.types.includes("application/json")) {
                    e.preventDefault()
                    e.dataTransfer.dropEffect = "move"
                    setDragOverTargetId(asset.id)
                  }
                }}
                onDragLeave={() => setDragOverTargetId((cur) => (cur === asset.id ? null : cur))}
                onDrop={async (e: React.DragEvent) => {
                  setDragOverTargetId(null)
                  if (shareMode) return
                  e.preventDefault()
                  e.stopPropagation()
                  const raw = e.dataTransfer.getData("application/json")
                  if (!raw) return
                  try {
                    const data = JSON.parse(raw)
                    const sourceIds: string[] = (data.assetIds ?? []).filter((id: string) => id !== asset.id)
                    if (sourceIds.length === 0 || (data.folderIds ?? []).length > 0) return
                    await api.post(`/assets/${asset.id}/stack`, { source_asset_ids: sourceIds })
                    await mutate(() => true)
                  } catch (err) {
                    console.error("Stack drop failed:", err)
                  }
                }}
                className={cn(
                  LIST_ROW,
                  assetIndex === filtered.length - 1 && LIST_ROW_LAST,
                  assetSelected && LIST_SELECTED,
                  joinUp && LIST_SELECTED_JOIN_UP,
                  joinDown && LIST_SELECTED_JOIN_DOWN,
                  dragOverTargetId === asset.id && LIST_DROP,
                  carried.has(asset.id) && LIST_CARRIED,
                )}
                data-drop={dragOverTargetId === asset.id ? 'on' : undefined}
                data-sel={selectedAssetId === asset.id || selectedAssetIds.has(asset.id) ? 'on' : undefined}
                data-join={[joinUp && 'up', joinDown && 'down'].filter(Boolean).join(' ') || undefined}
                onDragEnd={endCarry}
              >
                <div className={cn(LIST_LEAD, LIST_LEAD_BG)}>
                  <ListCheckbox
                    checked={selectedAssetIds.has(asset.id)}
                    onClick={(e) => { e.stopPropagation(); handleAssetCheckbox(asset.id, e) }}
                    label={`Select ${asset.name}`}
                  />
                  <div className="h-6 w-[34px] shrink-0 rounded-[3px] bg-bg-tertiary overflow-hidden flex items-center justify-center">
                    {thumb ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={thumb} alt="" className="h-full w-full object-cover" loading="lazy" />
                    ) : (
                      <AssetTypeIcon asset={asset} className="h-3.5 w-3.5 text-text-tertiary/70" />
                    )}
                  </div>
                  {/* Name, then the divider */}
                  <div className="min-w-0 flex-1 self-stretch flex items-center pr-4 border-r border-[var(--list-rule)]">
                    <span className="min-w-0" title={assetDisplayName(asset)}>
                      <InlineName
                        armed={selectedAssetIds.has(asset.id) || selectedAssetId === asset.id}
                        name={asset.name}
                        display={assetDisplayName(asset)}
                        className="text-[13px] text-text-primary truncate"
                        onRename={onAssetRenameInline && !shareMode ? (name: string) => onAssetRenameInline(asset, name) : undefined}
                      />
                    </span>
                    {asset.folder_id && folderPaths[asset.folder_id] && (
                      <span className="ml-2 flex min-w-0 max-w-[40%] shrink-0 items-center gap-1 text-2xs text-text-tertiary" title={folderPaths[asset.folder_id]}>
                        <FolderIcon className="h-3 w-3 shrink-0" />
                        <span className="truncate">{folderPaths[asset.folder_id]}</span>
                      </span>
                    )}
                    <UploadStateBadge
                      variant="inline"
                      className="ml-2"
                      assetId={asset.id}
                      status={(asset as AssetResponse).latest_version?.processing_status ?? null}
                    />
                  </div>
                </div>
                {fields.map((f) => {
                  switch (f) {
                    case 'status':
                      return (
                        <ListStatus
                          key={f}
                          status={statusNow[asset.id] ?? asset.status}
                          onChange={changeStatus && !shareMode ? (st) => changeStatus(asset, st) : undefined}
                        />
                      )
                    case 'date':
                      return <ListDate key={f} iso={asset.created_at} />
                    case 'uploader':
                      return (
                        <div key={f} className={LIST_FIELD_CELL[f]}>
                          {author ? (
                            <span className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-bg-tertiary py-px pl-px pr-2 text-[12px] text-text-secondary">
                              <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-accent/80 text-[8px] font-semibold text-white">
                                {initials(author)}
                              </span>
                              <span className="truncate">{author}</span>
                            </span>
                          ) : (
                            <ListDash />
                          )}
                        </div>
                      )
                    case 'comments':
                      return (
                        <div key={f} className={cn(LIST_FIELD_CELL[f], 'text-[13px] text-text-secondary tabular-nums')}>
                          {asset.comment_count ? asset.comment_count : <ListDash />}
                        </div>
                      )
                    case 'size':
                      return (
                        <div key={f} className={cn(LIST_FIELD_CELL[f], 'text-[13px] text-text-secondary tabular-nums')}>
                          {fileSize ? formatBytes(fileSize) : <ListDash />}
                        </div>
                      )
                    case 'version':
                      return (
                        <div key={f} className={cn(LIST_FIELD_CELL[f], 'text-[13px] text-text-secondary tabular-nums')}>
                          {versionCount ? `v${versionCount}` : 'v1'}
                        </div>
                      )
                  }
                })}
                {/* Assignee */}
                <div className="w-8 shrink-0 flex justify-center">
                  {assignee && <Avatar src={assignee.avatar_url} name={assignee.name} color={assignee.avatar_color} size="sm" />}
                </div>
                {/* Menu — hidden until hover */}
                <div className="w-8 shrink-0 flex justify-center opacity-0 group-hover:opacity-100 has-[[data-state=open]]:opacity-100 transition-opacity">
                  <DotsMenu items={assetMenu}>
                    <button
                      aria-label={`${asset.name} menu`}
                      onClick={(e) => e.stopPropagation()}
                      className="flex h-6 w-6 items-center justify-center rounded hover:bg-bg-hover text-text-tertiary hover:text-text-primary transition-colors outline-none"
                    >
                      <MoreHorizontal className="h-3.5 w-3.5" />
                    </button>
                  </DotsMenu>
                </div>
              </div>
              </ContextMenuArea>
            )
          })}
        </div>
        </div>
        {/* Floats at the bottom of the window while scrolling sideways. */}
        <ListScrollbar target={listScrollRef} />
        </>
      ) : null}

      {/* Bottom selection action bar (Frame.io style) */}
      {!shareMode && totalSelected > 0 && (
        <div className="sticky bottom-0 z-20 flex items-center gap-3 rounded-lg border border-border bg-bg-elevated px-4 py-2.5 shadow-xl">
          <button onClick={clearSelection} className="text-text-tertiary hover:text-text-primary transition-colors">
            <X className="h-4 w-4" />
          </button>
          <span className="text-sm text-text-primary font-medium">
            {totalSelected} Item{totalSelected !== 1 ? 's' : ''} selected
          </span>
          {selectedTotalSize > 0 && (
            <span className="text-xs text-text-tertiary">
              &middot; {formatBytes(selectedTotalSize)}
            </span>
          )}
          <div className="flex-1" />
          {selectionActions.onDelete && (
            <Button variant="ghost" size="sm" className="gap-1.5" onClick={selectionActions.onDelete}>
              <Trash2 className="h-4 w-4" /> Delete
            </Button>
          )}
          {selectionActions.onMove && (
            <Button variant="ghost" size="sm" className="gap-1.5" onClick={selectionActions.onMove}>
              <FolderInput className="h-4 w-4" /> Move to
            </Button>
          )}
          {selectionActions.onShare && (
            <Button variant="ghost" size="sm" className="gap-1.5" onClick={selectionActions.onShare}>
              <Share2 className="h-4 w-4" /> Share
            </Button>
          )}
          {selectionActions.onDownload && (
            <Button variant="ghost" size="sm" className="gap-1.5" onClick={selectionActions.onDownload}>
              <Download className="h-4 w-4" /> Download
            </Button>
          )}
        </div>
      )}

      <MoveToDialog
        open={moveDialogOpen}
        onOpenChange={setMoveDialogOpen}
        projectName={projectName}
        tree={folderTree}
        currentFolderId={currentFolderId ?? null}
        movingFolderIds={moveItems ? moveItems.folderIds : Array.from(selectedFolderIds)}
        onMove={(targetFolderId) => {
          if (moveItems) onBulkMove?.(moveItems.assetIds, moveItems.folderIds, targetFolderId)
          else onBulkMove?.(Array.from(selectedAssetIds), Array.from(selectedFolderIds), targetFolderId)
          setMoveItems(null)
          clearSelection()
        }}
      />

      {stackModalAsset && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          onClick={() => setStackModalAsset(null)}
        >
          <div
            className="w-full max-w-md rounded-xl border border-border bg-bg-secondary p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2 min-w-0">
                <Layers className="h-4 w-4 text-accent shrink-0" />
                <h3 className="text-sm font-semibold text-text-primary truncate">
                  Manage Stack — {stackModalAsset.name}
                </h3>
              </div>
              <button
                onClick={() => setStackModalAsset(null)}
                className="rounded p-1 text-text-tertiary hover:bg-bg-hover hover:text-text-primary"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {stackLoading ? (
              <p className="py-6 text-center text-xs text-text-tertiary">Loading versions...</p>
            ) : stackVersions.length === 0 ? (
              <p className="py-6 text-center text-xs text-text-tertiary">No versions found.</p>
            ) : (
              <div className="space-y-2 max-h-72 overflow-y-auto">
                {stackVersions.map((v) => (
                  <div
                    key={v.id}
                    className="flex items-center justify-between rounded-lg border border-border bg-bg-tertiary px-3 py-2"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-text-primary">
                        Version {v.version_number}
                      </p>
                      {/* Each version's own file, as it was uploaded (fork). */}
                      <p className="text-[11px] text-text-secondary truncate" title={v.files?.[0]?.original_filename}>
                        {v.files?.[0]?.original_filename ?? ""}
                      </p>
                      <p className="text-[11px] text-text-tertiary truncate">
                        {v.processing_status ?? "ready"}
                      </p>
                    </div>
                    <button
                      disabled={stackVersions.length <= 1 || unstackingId === v.id}
                      onClick={() => handleUnstack(v.id)}
                      className="rounded-md border border-border bg-bg-secondary px-2.5 py-1 text-xs font-medium text-text-primary hover:bg-bg-hover disabled:opacity-40"
                    >
                      {unstackingId === v.id ? "Unstacking..." : "Unstack"}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
