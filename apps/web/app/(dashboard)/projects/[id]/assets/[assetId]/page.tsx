'use client'

import { use, useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, useSyncExternalStore, type CSSProperties } from 'react'
import { CORNER_STRIP, cornerWidth, getCorner, getCornerServer, subscribeCorner } from '@/lib/dock-state'
import { useRouter, usePathname, useSearchParams } from 'next/navigation'
import useSWR, { mutate as globalMutate } from 'swr'
import { ReviewProvider, useReview } from '@/components/review/review-provider'
import { VideoPlayer } from '@/components/review/video-player'
import { AudioPlayer } from '@/components/review/audio-player'
import { MobileCommentSheet, PEEK_PX, type SheetState } from '@/components/review/mobile-comment-sheet'
import { useMediaQuery } from '@/hooks/use-media-query'
import { useLandscapeLayout } from '@/hooks/use-landscape-layout'
import { findMediaElement, useMediaTransport } from '@/hooks/use-media-transport'
import { ImageViewer } from '@/components/review/image-viewer'
import { AnnotationCanvas } from '@/components/review/annotation-canvas'
import { AnnotationOverlay } from '@/components/review/annotation-overlay'
import { CommentPanel } from '@/components/review/comment-panel'
import { CommentInput } from '@/components/review/comment-input'
import { VersionSwitcher } from '@/components/review/version-switcher'
import { CuePanel } from '@/components/editorial/cue-panel'
import { VfxPanel } from '@/components/editorial/vfx-panel'
import { TranscriptPanel, CaptionsOverlay } from '@/components/review/transcript-panel'
import { PanelNavProvider, type PanelNav } from '@/components/review/panel-nav'
import { EDITORIAL_TABS, reviewArrow } from '@/lib/review-keys'
import type { ToolContext } from '@/lib/review-tools'
import { ToolTabs } from '@/components/editorial/tool-tabs'
import { ReviewToolsProvider, ToolsMenu, useReviewToolsValue, useToolLists } from '@/components/review/tools-menu'
import { AssetFieldsEditor } from '@/components/projects/asset-fields-editor'
import { SeenBy } from '@/components/review/seen-by'
import { VerdictControls } from '@/components/review/verdict-controls'
import { ShareDialog } from '@/components/review/share-dialog'
import { SendMomentButton } from '@/components/chat/send-moment'
import { ThumbnailMenu, withThumbnailChoice } from '@/components/review/thumbnail-menu'
import { videoPoster, type PosterAfterChange } from '@/lib/video-poster'
import { ProjectVideo } from '@/components/review/compare/project-video'
import { CompareOverlay } from '@/components/review/compare/compare-overlay'
import { useReviewStore } from '@/stores/review-store'
import { useAuthStore } from '@/stores/auth-store'
import { useComments } from '@/hooks/use-comments'
import { useSSE } from '@/hooks/use-sse'
import { api } from '@/lib/api'
import { projectFolderHref } from '@/lib/project-links'
import { effectiveProjectRole } from '@/lib/project-role'
import { useUploadStore, visibleFiles } from '@/stores/upload-store'
import { useToast } from '@/components/shared/toast'
import { useBreadcrumbStore } from '@/stores/breadcrumb-store'
import { useViewStore } from '@/stores/view-store'
import { sortAssets } from '@/lib/sort-assets'
import { canCompare } from '@/lib/compare-time'
import { verdictsKey } from '@/lib/verdicts'
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Info,
  Loader2,
  Columns2,
  MoreHorizontal,
  GitCompareArrows,
} from 'lucide-react'
import Link from 'next/link'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { menuContentClass, menuItemClass } from '@/components/shared/item-menu'
import { cn, formatTimecode } from '@/lib/utils'
import { PoweredByBadge } from '@/components/shared/powered-by-badge'
import { FileViewer } from '@/components/review/file-viewer'
import { downloadAsset } from '@/lib/asset-download'
import { assetTypeLabel, assetDisplayName, nameWithExtension } from '@/lib/file-kinds'
import { usePageTitle } from '@/hooks/use-page-title'
import type { Project, AssetResponse, ProjectMember, FolderTreeNode, ProjectRole } from '@/types'

const acceptByType: Record<string, string> = {
  video: 'video/*',
  audio: 'audio/*',
  image: 'image/*',
  image_carousel: 'image/*',
  document: 'application/pdf,.pdf',
}

function ReviewScreenInner({ projectId }: { projectId: string }) {
  const uploadFiles = useUploadStore((s) => s.files)
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const { asset, versions, isLoading, refetchComments, refetchVersions, togglePlayback } = useReview()
  const { currentVersion, isDrawingMode, focusedCommentId, playheadTime, seekTo, setFocusedCommentId, setActiveAnnotation, setCurrentVersion } = useReviewStore()
  // The thumbnail the menu last set or reset, by version: see videoPoster.
  const [posterAfterChange, setPosterAfterChange] = useState<PosterAfterChange | null>(null)
  const { user, isSuperAdmin } = useAuthStore()
  const startVersionUpload = useUploadStore((s) => s.startVersionUpload)
  const toast = useToast()
  const versionFileInputRef = useRef<HTMLInputElement>(null)
  const setExtraCrumbs = useBreadcrumbStore((s) => s.setExtraCrumbs)
  const setLabel = useBreadcrumbStore((s) => s.setLabel)
  usePageTitle(asset?.name ?? null)
  const [selectedWorker, setSelectedWorker] = useState<'transcoding' | 'transcoding_b'>('transcoding_b')
  const [workerBusy, setWorkerBusy] = useState(false)
  const [activeWorker, setActiveWorker] = useState<'transcoding' | 'transcoding_b' | null>(null)
  // Why the Mac fallback moved this version to the NAS, if it did.
  const [fellBack, setFellBack] = useState<string | null>(null)
  useEffect(() => {
    if (!asset?.id || !currentVersion?.id) return
    api
      .get<{ queue: 'transcoding' | 'transcoding_b'; fell_back?: string | null }>(
        `/assets/${asset.id}/versions/${currentVersion.id}/worker`
      )
      .then((res) => {
        if (res?.queue) {
          setSelectedWorker(res.queue)
          setActiveWorker(res.queue)
        }
        setFellBack(res?.fell_back ?? null)
      })
      .catch(() => {})
  }, [asset?.id, currentVersion?.id, currentVersion?.processing_status])
  // Whether each worker answers right now, for the dots beside their names.
  const { data: workerStatus } = useSWR<Record<'transcoding' | 'transcoding_b', { online: boolean }>>(
    currentVersion ? '/workers/status' : null,
    (url: string) => api.get(url),
    { refreshInterval: 30_000 },
  )
  const workerOnline = (q: 'transcoding' | 'transcoding_b') => workerStatus?.[q]?.online
  const [annotationData, setAnnotationData] = useState<Record<string, unknown> | null>(null)
  // Back from an editorial workspace (fork): the panel it was opened from.
  const [activeTab, setActiveTab] = useState<'comments' | 'fields' | 'transcript' | 'cues' | 'vfx'>(() => {
    const p = searchParams.get('panel')
    return p === 'fields' || p === 'transcript' || p === 'cues' || p === 'vfx' ? p : 'comments'
  })
  // Persist explicit choices only. Mobile sheet gestures and comment links
  // must not overwrite the user's desktop layout.
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [listFocus, setListFocus] = useState(false)
  const showSidebar = sidebarOpen || listFocus
  const sidebarKey = 'ff.workspace.review.sidebar'
  useLayoutEffect(() => {
    let saved: string | null = null
    try { saved = localStorage.getItem(sidebarKey) } catch { /* private browsing */ }
    setSidebarOpen(saved === 'open' || (saved !== 'closed' && window.matchMedia('(min-width: 768px)').matches))
  }, [])
  const toggleSidebar = () => {
    if (listFocus) return
    setSidebarOpen(!sidebarOpen)
    try { localStorage.setItem(sidebarKey, sidebarOpen ? 'closed' : 'open') } catch { /* session only */ }
  }

  // Below `md` the comment panel becomes a bottom sheet so the video stays in
  // view while reading or writing. A landscape phone keeps the side-by-side
  // column instead (#338): there the room is horizontal, and a sheet would eat
  // the little height there is.
  const isWide = useMediaQuery('(min-width: 768px)')
  const isLandscape = useLandscapeLayout()
  const useSheet = !isWide && !isLandscape
  // Where the verdict controls go. The top bar is the first thing to run out of
  // room (see the credit's comment below): at 744px it was already full, and
  // the indicator with three icon buttons is about 150px more. So from `lg` up
  // they join the version switcher there, and below it they get a bar of their
  // own under it, which takes its height from the review area.
  const [sheetState, setSheetState] = useState<SheetState>('peek')
  const [sheetHeight, setSheetHeight] = useState(PEEK_PX)
  const { isPlaying, togglePlay, mediaRootRef } = useMediaTransport({ toggleVideo: togglePlayback })
  const reviewRootRef = useRef<HTMLDivElement>(null)

  // MUST be stable: MobileCommentSheet lists it as an effect dependency, so an
  // unstable reference would re-fire it on every render.
  const handleSheetHeight = useCallback((px: number) => setSheetHeight(px), [])

  // Drawing collapses the sheet to `compose`, which drops the comment list and
  // leaves only the composer and the drawing toolbar. Someone marking up a
  // frame is not reading older comments, and on a wide source the media is
  // short enough that the list was taking room the drawing surface needed.
  // Restored to `peek` on the way out rather than to whatever it was, so the
  // media is never left half covered by a sheet the user did not reopen.
  useEffect(() => {
    if (!useSheet) return
    setSheetState(isDrawingMode ? 'compose' : 'peek')
  }, [isDrawingMode, useSheet])

  // The sheet OVERLAYS the media, so the media has to fit in what is left above
  // it or the picture gets cropped: the stage is sized from the media's own
  // ratio (#344) and therefore has no slack to slide within, which is what made
  // the earlier translate-based version clip the top of the frame while the
  // sheet covered the bottom.
  //
  // Capping instead of shifting means the whole frame stays visible at every
  // sheet state and the picture scales rather than moves. 60px is the control
  // stack below it (12px progress wrapper + 48px transport row).
  useEffect(() => {
    const root = reviewRootRef.current
    if (!root) return
    if (!useSheet) {
      root.style.removeProperty('--ff-stage-max')
      return
    }
    const available = root.clientHeight - sheetHeight - 60
    root.style.setProperty('--ff-stage-max', `${Math.max(80, available)}px`)
  }, [useSheet, sheetHeight])


  const deepLinkApplied = useRef(false)

  // Fetch folder tree to build the folder path for the breadcrumb
  const { data: folderTree } = useSWR<FolderTreeNode[]>(
    asset ? `/projects/${projectId}/folder-tree` : null,
    () => api.get<FolderTreeNode[]>(`/projects/${projectId}/folder-tree`),
  )

  // Set extra crumbs = [folder path..., asset name]
  // Don't register asset UUID as a label — use extraCrumbs for correct ordering
  useEffect(() => {
    if (!asset?.name) return

    function findPath(
      nodes: FolderTreeNode[],
      targetId: string,
      trail: { id: string; name: string }[],
    ): { id: string; name: string }[] | null {
      for (const node of nodes) {
        const next = [...trail, { id: node.id, name: node.name }]
        if (node.id === targetId) return next
        const found = findPath(node.children, targetId, next)
        if (found) return found
      }
      return null
    }

    const folderPath = asset.folder_id && folderTree
      ? (findPath(folderTree, asset.folder_id, []) ?? [])
      : []

    setExtraCrumbs([
      ...folderPath.map((f) => ({ label: f.name, href: projectFolderHref(projectId, f.id) })),
      { label: assetDisplayName(asset) }, // asset name — no href (current page)
    ])
  }, [asset, projectId, folderTree, setExtraCrumbs])

  // Fetch project info for breadcrumb + register project name as label
  const { data: project } = useSWR<Project>(
    `/projects/${projectId}`,
    () => api.get<Project>(`/projects/${projectId}`),
  )
  useEffect(() => {
    if (project?.name) setLabel(projectId, project.name)
  }, [project?.name, projectId, setLabel])

  // Role-based permissions
  const { data: members } = useSWR<ProjectMember[]>(
    `/projects/${projectId}/members`,
    () => api.get<ProjectMember[]>(`/projects/${projectId}/members`),
  )
  const currentMember = members?.find((m) => m.user_id === user?.id)
  const currentRole = effectiveProjectRole(currentMember?.role, isSuperAdmin) ?? 'viewer'
  const canComment = currentRole !== 'viewer'
  // delete_comment lets a project owner remove anyone's comment.
  const canModerate = currentRole === 'owner'
  // Deleting a version needs the role deleting the asset does.
  const canDeleteVersion = currentRole === 'owner' || currentRole === 'editor'

  // Prev/next walks the asset's own folder in the order the project view shows
  // it, not the whole project. Same key as the project page, so the list is
  // usually already cached.
  const { data: folderAssets } = useSWR<AssetResponse[]>(
    asset ? `/projects/${projectId}/assets?folder_id=${asset.folder_id ?? 'root'}` : null,
    (key: string) => api.get<AssetResponse[]>(key),
  )
  const sortKey = useViewStore((s) => s.sortKey)
  const sortDirection = useViewStore((s) => s.sortDirection)
  const navAssets = useMemo(
    () => (folderAssets ? sortAssets(folderAssets, sortKey, sortDirection) : undefined),
    [folderAssets, sortKey, sortDirection],
  )

  const {
    comments,
    createComment,
    resolveComment,
    deleteComment,
    addReaction,
    removeReaction,
  } = useComments(asset?.id || '', currentVersion?.id || '')

  // Keep the version list live: when a new version transcodes, revalidate so it
  // appears/updates in the switcher without a hard refresh (#118). The review
  // provider's versions are plain state, not SWR, so nothing else refetches them.
  const refetchIfThisAsset = (eventAssetId: string) => {
    if (eventAssetId === asset?.id) refetchVersions()
  }
  // How far the worker has got with this asset's version, from its progress
  // events, shown with the Processing spinner.
  const [transcode, setTranscode] = useState<{ versionId?: string; percent: number; finalizing: boolean } | null>(null)
  const { isConnected } = useSSE(asset?.project_id, {
    onTranscodeProgress: (d) => {
      if (d.asset_id !== asset?.id) return
      const finalizing = typeof d.finalize_percent === 'number'
      setTranscode({
        versionId: d.version_id,
        percent: Math.max(0, Math.min(100, finalizing ? d.finalize_percent! : d.percent)),
        finalizing,
      })
      // The version list only needs to learn it's processing once, not on
      // every percent.
      if (!transcode) refetchVersions()
    },
    onTranscodeComplete: (d) => refetchIfThisAsset(d.asset_id),
    onTranscodeFailed: (d) => refetchIfThisAsset(d.asset_id),
    // The event is project-wide, and only this asset's verdicts are on screen.
    onApprovalUpdated: (d) => {
      if (d.asset_id === asset?.id) void globalMutate(verdictsKey(d.asset_id, d.version_id))
    },
  })

  // Events sent while the stream was down are not sent again, so a transcode that
  // finished in between is only found by asking. The first connect asks too, for
  // what happened between loading the page and listening.
  useEffect(() => {
    if (isConnected) refetchVersions()
  }, [isConnected, refetchVersions])

  // Transcode events are not the only thing that changes this list. Discarding
  // an upload deletes its version and produces no event at all, so the switcher
  // went on offering a version that was gone -- still labelled "Uploading",
  // which was the one thing it certainly was not.
  //
  // The store says when it has changed versions behind the panel -- a discard,
  // or a cancel, which is sent as one -- and says it after the server has
  // answered, since refetching earlier would race the request that does the
  // deleting and fetch the version back.
  const versionsRevision = useUploadStore((s) => s.versionsRevision)
  const lastVersionsRevision = useRef(versionsRevision)
  // Not gated on `asset` having loaded. The ref moves either way, so a bump
  // arriving while `GET /assets/{id}` was in flight used to be dropped for good,
  // and `refetchVersions` needs only the route's `assetId`.
  useEffect(() => {
    if (lastVersionsRevision.current === versionsRevision) return
    lastVersionsRevision.current = versionsRevision
    refetchVersions()
  }, [versionsRevision, refetchVersions])

  // A New Version file waits for its turn behind the other uploads. Until its
  // initiate has answered there is no version to show, so the page says what
  // is going on instead of looking as if nothing was picked. The same counter
  // as above is bumped when the version exists, which is when the list is
  // refetched: no guess at how long the wait is.
  //
  // Only this asset's own version rows: a queued new asset has no `assetId`.
  //
  // The row the queue is holding on (the probe) says why instead, as it does in
  // the panel: "waiting for other uploads" is not true of it. A string, so the
  // selector is stable between renders.
  const assetIdForQueue = asset?.id
  const versionQueueLine = useUploadStore((s) => {
    if (assetIdForQueue === undefined) return ''
    const queued = visibleFiles(s).filter((f) => f.status === 'queued' && f.assetId === assetIdForQueue)
    if (queued.length === 0) return ''
    const reason = queued.find((f) => f.holdReason)?.holdReason
    if (reason === 'connection') return 'Waiting for connection'
    if (reason === 'storage') return 'Waiting for storage'
    return 'New version queued, waiting for other uploads'
  })

  // Deep-link to a specific comment from notification (?commentId=...)
  // Runs once after comments are loaded — seeks to timecode, focuses comment, shows annotation
  useEffect(() => {
    const commentId = searchParams.get('commentId')
    if (!commentId || deepLinkApplied.current || comments.length === 0) return
    const target = comments.find((c: any) => c.id === commentId)
    if (!target) return
    deepLinkApplied.current = true
    setSidebarOpen(true)
    setFocusedCommentId(commentId)
    setActiveTab('comments')
    if ((target as any).timecode_start !== null && (target as any).timecode_start !== undefined) {
      seekTo((target as any).timecode_start, true)
    }
    if ((target as any).annotation?.drawing_data) {
      setActiveAnnotation((target as any).annotation.drawing_data)
    }
  }, [comments, searchParams, seekTo, setFocusedCommentId, setActiveAnnotation])

  // Deep-link to a moment (?t=seconds), e.g. from the cue sheet page.
  const timeLinkApplied = useRef(false)
  useEffect(() => {
    const t = Number(searchParams.get('t'))
    if (timeLinkApplied.current || !currentVersion || !Number.isFinite(t) || t <= 0) return
    timeLinkApplied.current = true
    seekTo(t, true)
  }, [searchParams, currentVersion, seekTo])

  // Version-compare overlay: driven entirely by the ?compare= URL param so it
  // survives refresh/deep-link (?right= names the right pane, see ReviewPage).
  // closeCompare strips all the compare params.
  // Opened from a tracker (fork): the back arrow goes back there. Only a
  // page of this app (a path), never another site.
  const fromParam = searchParams.get('from')
  const backFrom = fromParam && fromParam.startsWith('/') && !fromParam.startsWith('//') ? fromParam : null
  const [shotInfo, setShotInfo] = useState(false)
  useLayoutEffect(() => {
    try { setShotInfo(localStorage.getItem('ff.workspace.shotInfo') === 'on') } catch { /* optional */ }
  }, [])
  const toggleShotInfo = () => {
    setShotInfo(!shotInfo)
    try { localStorage.setItem('ff.workspace.shotInfo', shotInfo ? 'off' : 'on') } catch { /* session only */ }
  }
  const [choosing, setChoosing] = useState(false)
  const peer = searchParams.get('peer')
  const canPick = asset?.asset_type === 'video' && currentVersion?.processing_status === 'ready'
  const compareOpen = Boolean(searchParams.get('compare'))
  // Opened from this page, Compare is a page of its own in the history (fork),
  // so Back (a two-finger swipe in the Mac app) closes it. It used to take the
  // review page's place, and Back left for whatever came before.
  const openedCompare = useRef(false)
  const closeCompare = useCallback(() => {
    if (openedCompare.current) {
      openedCompare.current = false
      router.back()
      return
    }
    const p = new URLSearchParams(searchParams.toString())
    p.delete('peer'); p.delete('compare'); p.delete('right'); p.delete('mode'); p.delete('offA'); p.delete('offB'); p.delete('offFor')
    router.replace(`${pathname}?${p.toString()}`, { scroll: false })
  }, [router, pathname, searchParams])

  // Asset navigation
  const currentIndex = navAssets?.findIndex((a) => a.id === asset?.id) ?? -1
  const totalAssets = navAssets?.length ?? 0
  const prevAsset = currentIndex > 0 ? navAssets?.[currentIndex - 1] : null
  const nextAsset = currentIndex < totalAssets - 1 ? navAssets?.[currentIndex + 1] : null

  const navigateAsset = useCallback((assetId: string) => {
    router.push(`/projects/${projectId}/assets/${assetId}`)
  }, [router, projectId])

  // Up / Down (fork), one listener for the page (lib/review-keys says what
  // they mean): the previous / next file, or with Transcript, Cues or VFX
  // showing, the previous / next line, cue or shot there (that panel steps
  // through its own items, registered in panelNav). Option/Alt + Up / Down:
  // the file, from any panel. Left / Right step frames in the player.
  // Nothing in comparison mode, and typing, lists, menus and dialogs keep
  // their arrows (the version switcher's ⋯ opens and closes on them).
  const panelNav = useRef<PanelNav | null>(null)
  const registerPanelNav = useCallback((nav: PanelNav | null) => {
    panelNav.current = nav
  }, [])
  // The viewer's media element, for the panels' ↑ / ↓ (play state, rate, seeks).
  const panelMedia = useCallback(
    () => {
      const root = reviewRootRef.current?.querySelector<HTMLElement>('[data-review-media]')
      return root ? findMediaElement(root) : null
    },
    [],
  )
  // The tab whose panel is showing: a closed sidebar, or a tab whose panel
  // this file hasn't got (it shows Fields), counts as files.
  const kind = asset?.asset_type
  const tabShown =
    activeTab === 'vfx' ? kind === 'video' : activeTab === 'transcript' || activeTab === 'cues' ? kind === 'video' || kind === 'audio' : true
  const keyTab = (!showSidebar && !useSheet) || !tabShown ? 'comments' : activeTab
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const act = reviewArrow(e, { tab: keyTab, compare: Boolean(searchParams.get('compare')) })
      if (!act) return
      if (act.kind === 'panel') {
        // Never another file from these panels, even with nothing to step to.
        e.preventDefault()
        panelNav.current?.step(act.dir)
        return
      }
      const to = act.dir === 1 ? nextAsset : prevAsset
      if (!to) return
      e.preventDefault()
      navigateAsset(to.id)
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [prevAsset, nextAsset, searchParams, keyTab, navigateAsset])

  // Chat and Sound effects stay in the window's bottom-right corner (the
  // dock); this page makes room for them rather than covering them.
  const corner = useSyncExternalStore(subscribeCorner, getCorner, getCornerServer)
  // Tools ▾ and the panels' "Open full workspace" (fork): the workspaces for
  // the asset and version on screen (lib/review-tools), at this frame.
  const timed = asset?.asset_type === 'video' || asset?.asset_type === 'audio'
  const { cuts: cutHistory, continuity } = useToolLists(projectId, asset?.id, asset?.asset_type === 'video')
  const toolCtx = useMemo<ToolContext | null>(
    () =>
      asset && currentVersion && timed
        ? {
            projectId,
            assetId: asset.id,
            assetType: asset.asset_type,
            versionId: currentVersion.id,
            versionNumber: currentVersion.version_number,
            latestVersionId: asset.latest_version?.id ?? null,
            latestVersionNumber: asset.latest_version?.version_number ?? null,
            cuts: asset.asset_type === 'video' ? cutHistory : [],
            continuity: asset.asset_type === 'video' ? (continuity ?? undefined) : { current: null, history: [] },
          }
        : null,
    [asset, currentVersion, timed, projectId, cutHistory, continuity],
  )
  const reviewTools = useReviewToolsValue(toolCtx, activeTab)

  if (isLoading || !asset) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-accent border-t-transparent" />
          <span className="text-xs text-text-tertiary">Loading asset...</span>
        </div>
      </div>
    )
  }

  // Compare, from the bar or from More (fork): the version before the one
  // shown, against it.
  const openCompare = () => {
    if (compareOpen && canPick) { setChoosing(true); return }
    const readyVersions = versions
      .filter((v) => v.processing_status === 'ready')
      .sort((a, b) => a.version_number - b.version_number)
    const cur = currentVersion ?? readyVersions[readyVersions.length - 1]
    if (!cur) return
    const prev = [...readyVersions].reverse().find((v) => v.version_number < cur.version_number)
      ?? readyVersions.find((v) => v.id !== cur.id)
    if (!prev) {
      if (canPick) setChoosing(true)
      return
    }
    const p = new URLSearchParams(searchParams.toString())
    p.delete('peer')
    p.set('compare', prev.id)
    p.set('right', cur.id)
    openedCompare.current = true
    router.push(`${pathname}?${p.toString()}`, { scroll: false })
  }

  // The team's verdicts on the version shown: one Review ▾ in the top bar
  // (fork), the words folding to an icon on a narrow window, so it never needs
  // a row of its own.
  const verdictControls = currentVersion ? (
    <VerdictControls
      assetId={asset.id}
      versionId={currentVersion.id}
      // effectiveProjectRole types its answer as a plain string; it is always
      // 'owner' or the member's own ProjectRole.
      role={currentRole as ProjectRole}
      // Review ▾ at every width (fork): compact on a narrow window, never
      // the three buttons in a row of their own.
      variant="menu"
    />
  ) : null

  const handleSubmitComment = async (
    body: string,
    timecodeStart?: number,
    timecodeEnd?: number,
    annotation?: Record<string, unknown>,
    parentId?: string,
    visibility?: string,
    mentionUserIds?: string[],
  ) => {
    await createComment(
      body,
      timecodeStart,
      timecodeEnd,
      annotation || annotationData || undefined,
      parentId,
      visibility,
      mentionUserIds,
    )
    setAnnotationData(null)
    refetchComments()
  }

  const handleSubmitReply = async (parentId: string, body: string) => {
    await createComment(body, undefined, undefined, undefined, parentId)
    refetchComments()
  }

  const versionReady = currentVersion?.processing_status === 'ready'
  const versionProcessing =
    currentVersion?.processing_status === 'processing' ||
    currentVersion?.processing_status === 'uploading'

  // The percent for the version on screen (an event from a worker too old to
  // name its version counts for whichever is processing).
  const transcodePct =
    transcode && (!transcode.versionId || transcode.versionId === currentVersion?.id) ? transcode.percent : null
  // What stage the file is at, for the waiting screen (fork): sending it from
  // this browser, the server making it playable, then finishing off.
  const myUpload = uploadFiles.find(
    (f) => (f.versionId && f.versionId === currentVersion?.id) || (!f.versionId && !!asset?.id && f.assetId === asset.id),
  )
  const stage: { label: string; pct: number | null; note?: string } =
    currentVersion?.processing_status === 'uploading' || myUpload?.status === 'uploading' || myUpload?.status === 'starting'
      ? myUpload && (myUpload.status === 'uploading' || myUpload.status === 'starting')
        ? { label: 'Uploading asset', pct: Math.round(myUpload.progress) }
        : { label: 'Uploading asset', pct: null, note: 'It’s being sent from another window or computer.' }
      : transcode?.finalizing && transcodePct !== null
        ? { label: 'Finalizing asset', pct: transcodePct }
        : transcodePct !== null
          ? { label: 'Processing asset', pct: transcodePct }
          : { label: 'Processing asset', pct: null, note: 'This may take a few minutes depending on file size.' }

  const renderMediaViewer = () => {
    if (!currentVersion || !versionReady) {
      return (
        <div className="flex-1 flex items-center justify-center">
          <div className="flex flex-col items-center gap-4 text-center px-6">
            {versionProcessing ? (
              <>
                <div className="h-12 w-12 rounded-full bg-accent/10 flex items-center justify-center">
                  <Loader2 className="h-6 w-6 animate-spin text-accent" />
                </div>
                <div>
                  <p className="text-sm font-medium text-text-primary">
                    {stage.label}
                    {stage.pct !== null && <span className="ml-1.5 tabular-nums text-text-secondary">{stage.pct}%</span>}
                  </p>
                  {stage.pct !== null ? (
                    <div className="mx-auto mt-3 h-1.5 w-56 overflow-hidden rounded-full bg-white/10">
                      <div
                        className="h-full rounded-full bg-accent transition-[width] duration-500"
                        style={{ width: `${stage.pct}%` }}
                      />
                    </div>
                  ) : (
                    <p className="text-xs text-text-tertiary mt-1">{stage.note}</p>
                  )}
                </div>
              </>
            ) : currentVersion?.processing_status === 'failed' ? (
              <>
                <div className="h-12 w-12 rounded-full bg-status-error/10 flex items-center justify-center">
                  <Info className="h-6 w-6 text-status-error" />
                </div>
                <div>
                  <p className="text-sm font-medium text-text-primary">Processing failed</p>
                  <p className="text-xs text-text-tertiary mt-1">
                    Try uploading a new version of this asset.
                  </p>
                </div>
              </>
            ) : (
              <>
                <div className="h-12 w-12 rounded-full bg-bg-tertiary flex items-center justify-center">
                  <Info className="h-6 w-6 text-text-tertiary" />
                </div>
                <div>
                  <p className="text-sm font-medium text-text-primary">Version not ready</p>
                  <p className="text-xs text-text-tertiary mt-1">
                    This version is still being prepared.
                  </p>
                </div>
              </>
            )}
          </div>
        </div>
      )
    }

    switch (asset.asset_type) {
      case 'video':
        return (
          <VideoPlayer
            compactTransport={listFocus}
            assetId={asset.id}
            rememberPlace
            shotTools={shotInfo ? reviewTools : null}
            restorePlace={!searchParams.get('t') && !searchParams.get('commentId')}
            comments={comments}
            className="flex-1 min-h-0"
            poster={videoPoster(currentVersion, asset.thumbnail_url, posterAfterChange, asset.latest_version?.id ?? null)}
            transportExtra={
              // A chosen thumbnail (#703), in the transport bar beside the
              // playhead "Use current frame" reads. Editors and owners, the
              // people who can rename the asset, on a version that is ready.
              canDeleteVersion && currentVersion && versionReady
                ? ({ compact }) => (
                    <ThumbnailMenu
                      compact={compact}
                      assetId={asset.id}
                      versionId={currentVersion.id}
                      currentTime={playheadTime}
                      hasCustom={currentVersion.files?.[0]?.has_custom_thumbnail === true}
                      onChanged={(result) => {
                        // refetchVersions() refreshes the list but not the
                        // version on screen, which the reset entry reads.
                        const shown = useReviewStore.getState().currentVersion
                        if (shown?.id === currentVersion.id) {
                          setCurrentVersion(withThumbnailChoice(shown, result.custom))
                        }
                        setPosterAfterChange({ versionId: currentVersion.id, url: result.thumbnail_url })
                        refetchVersions()
                        // The grid's thumbnails come from the folder listing.
                        void globalMutate(
                          (key) => typeof key === 'string' && key.startsWith(`/projects/${projectId}/assets`),
                        )
                      }}
                    />
                  )
                : undefined
            }
            overlay={
              <>
                <AnnotationOverlay key={focusedCommentId ?? 'none'} />
                {currentVersion && <CaptionsOverlay assetId={asset.id} versionId={currentVersion.id} />}
                {isDrawingMode && (
                  <AnnotationCanvas
                    onSave={(data) => setAnnotationData(data)}
                  />
                )}
              </>
            }
          />
        )
      case 'audio':
        return (
          <AudioPlayer
            asset={asset}
            version={currentVersion}
            comments={comments}
            className="flex-1"
          />
        )
      case 'image':
      case 'image_carousel':
      case 'document':
        return (
          <div className="relative flex-1 flex items-center justify-center p-4 overflow-hidden">
            <ImageViewer
              asset={asset}
              version={currentVersion as any}
              annotationCanvas={
                <>
                  <AnnotationOverlay key={focusedCommentId ?? 'none'} />
                  {isDrawingMode && (
                    <AnnotationCanvas
                      onSave={(data) => setAnnotationData(data)}
                    />
                  )}
                </>
              }
            />
          </div>
        )
      case 'file': {
        // Nothing to play or draw on: the file is shown by its kind and name,
        // and downloaded. The version on screen is the one downloaded.
        const file = (currentVersion as { files?: Array<{ original_filename?: string; mime_type?: string; file_size_bytes?: number }> }).files?.[0]
        return (
          <FileViewer
            name={nameWithExtension(asset.name, file?.original_filename)}
            fileName={file?.original_filename}
            mimeType={file?.mime_type}
            sizeBytes={file?.file_size_bytes}
            onDownload={() =>
              downloadAsset(asset.id, undefined, false, currentVersion.id).catch(() => {
                toast.error('Download failed')
              })
            }
          />
        )
      }
      default:
        return null
    }
  }

  // The comment panel's pieces are defined once and rendered by either the
  // desktop sidebar or the mobile sheet, so the two surfaces cannot drift.
  const hasTimeline = asset?.asset_type === 'video' || asset?.asset_type === 'audio'

  const panelTabs = (
    <>
      {/* Tabs (Frame.io pill style) */}
      <div className="px-4 pt-3 pb-2 shrink-0">
        <div className="flex items-center overflow-x-auto rounded-lg bg-bg-tertiary p-0.5">
          <button
            onClick={() => setActiveTab('comments')}
            aria-pressed={activeTab === 'comments'}
            className={cn(
              'flex-auto whitespace-nowrap px-1 py-1.5 text-[13px] font-medium rounded-md transition-colors',
              activeTab === 'comments'
                ? 'bg-bg-hover text-text-primary shadow-sm'
                : 'text-text-tertiary hover:text-text-secondary',
            )}
          >
            Comments
          </button>
          <button
            onClick={() => setActiveTab('fields')}
            aria-pressed={activeTab === 'fields'}
            className={cn(
              'flex-auto whitespace-nowrap px-1 py-1.5 text-[13px] font-medium rounded-md transition-colors',
              activeTab === 'fields'
                ? 'bg-bg-hover text-text-primary shadow-sm'
                : 'text-text-tertiary hover:text-text-secondary',
            )}
          >
            Fields
          </button>
          {hasTimeline && (
            <button
              onClick={() => setActiveTab('transcript')}
              aria-pressed={activeTab === 'transcript'}
              title="↑ ↓ previous / next line · ⌥↑ ↓ previous / next file"
              className={cn(
                'flex-auto whitespace-nowrap px-1 py-1.5 text-[13px] font-medium rounded-md transition-colors',
                activeTab === 'transcript'
                  ? 'bg-bg-hover text-text-primary shadow-sm'
                  : 'text-text-tertiary hover:text-text-secondary',
              )}
            >
              Transcript
            </button>
          )}
          {hasTimeline && (
            <button
              onClick={() => setActiveTab('cues')}
              aria-pressed={activeTab === 'cues'}
              title="↑ ↓ previous / next cue · ⌥↑ ↓ previous / next file"
              className={cn(
                'flex-auto whitespace-nowrap px-1 py-1.5 text-[13px] font-medium rounded-md transition-colors',
                activeTab === 'cues'
                  ? 'bg-bg-hover text-text-primary shadow-sm'
                  : 'text-text-tertiary hover:text-text-secondary',
              )}
            >
              Cues
            </button>
          )}
          {asset?.asset_type === 'video' && (
            <button
              onClick={() => setActiveTab('vfx')}
              aria-pressed={activeTab === 'vfx'}
              title="↑ ↓ previous / next shot · ⌥↑ ↓ previous / next file"
              className={cn(
                'flex-auto whitespace-nowrap px-1 py-1.5 text-[13px] font-medium rounded-md transition-colors',
                activeTab === 'vfx'
                  ? 'bg-bg-hover text-text-primary shadow-sm'
                  : 'text-text-tertiary hover:text-text-secondary',
              )}
            >
              VFX
            </button>
          )}
        </div>
      </div>
    </>
  )

  const commentPanelNode = (
    <CommentPanel
      comments={comments as any}
      currentUserId={user?.id}
      canModerate={canModerate}
      onResolve={resolveComment}
      onDelete={deleteComment}
      onAddReaction={addReaction}
      onRemoveReaction={removeReaction}
      onReply={() => {}}
      onSubmitReply={handleSubmitReply}
    />
  )

  const commentInputNode = canComment ? (
    <CommentInput
      assetId={asset.id}
      projectId={asset.project_id}
      assetType={asset.asset_type}
      onSubmit={handleSubmitComment}
      annotationData={annotationData}
    />
  ) : null

function formatDuration(sec?: number | null): string | null {
  if (!sec || sec <= 0) return null
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = Math.floor(sec % 60)
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  return `${m}:${String(s).padStart(2, '0')}`
}

function formatBytes(bytes?: number | null): string | null {
  if (!bytes || bytes <= 0) return null
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  let val = bytes
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024
    i++
  }
  return `${val.toFixed(i >= 2 ? 2 : 0)} ${units[i]}`
}

function formatBitrate(bytes?: number | null, sec?: number | null): string | null {
  if (!bytes || !sec || sec <= 0) return null
  const bps = (bytes * 8) / sec
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(2)} Mbps`
  return `${Math.round(bps / 1_000)} kbps`
}


  const handleKillProcessing = async () => {
    if (!currentVersion || workerBusy) return
    setWorkerBusy(true)
    try {
      await api.post(`/assets/${asset.id}/versions/${currentVersion.id}/kill`)
      window.location.reload()
    } finally {
      setWorkerBusy(false)
    }
  }

  const handleRequeueProcessing = async () => {
    if (!currentVersion || workerBusy) return
    setWorkerBusy(true)
    try {
      await api.post(`/assets/${asset.id}/versions/${currentVersion.id}/requeue`, {
        queue: selectedWorker,
      })
      // Stay on this version (fork): a reload chose the default version again,
      // so re-running one version and then another hit the wrong one.
      setCurrentVersion({ ...currentVersion, processing_status: 'processing' })
      void refetchVersions()
    } finally {
      setWorkerBusy(false)
    }
  }

  // The file at a glance, as Frame.io's details card: name and upload date,
  // then the three numbers people look for first.
  const summaryFile = currentVersion?.files?.[0]
  const summaryStats = summaryFile
    ? [
        { label: 'Resolution', value: summaryFile.width && summaryFile.height ? `${summaryFile.width} × ${summaryFile.height}` : null },
        { label: 'Frame rate', value: summaryFile.fps ? `${Number(summaryFile.fps.toFixed(2))} fps` : null },
        { label: 'Bit rate', value: formatBitrate(summaryFile.file_size_bytes, summaryFile.duration_seconds) },
      ].filter((st): st is { label: string; value: string } => Boolean(st.value))
    : []

  const fieldsBody = (
    <div className="flex-1 overflow-y-auto p-4 space-y-4">
      <div className="rounded-lg border border-border bg-bg-secondary p-3">
        <p className="truncate text-sm font-medium text-text-primary" title={assetDisplayName(asset)}>{assetDisplayName(asset)}</p>
        {asset.created_at && (
          <p className="mt-0.5 text-[11px] text-text-tertiary">
            Uploaded {new Date(asset.created_at).toLocaleString()}
          </p>
        )}
        {summaryStats.length > 0 && (
          <div className="mt-3 grid grid-cols-3 gap-2">
            {summaryStats.map((st) => (
              <div key={st.label} className="min-w-0">
                <p className="text-[10px] uppercase tracking-wide text-text-tertiary">{st.label}</p>
                <p className="truncate font-mono text-xs text-text-primary">{st.value}</p>
              </div>
            ))}
          </div>
        )}
      </div>
      <SeenBy assetId={asset.id} versionId={currentVersion?.id} />
      <div className="space-y-3 border-t border-border pt-4">
        <div className="flex items-center justify-between">
          <span className="text-xs text-text-tertiary">Type</span>
          <span className="text-xs text-text-primary">{assetTypeLabel(asset)}</span>
        </div>
        {currentVersion && (
          <div className="flex items-center justify-between">
            <span className="text-xs text-text-tertiary">Version</span>
            <span className="text-xs text-text-primary">v{currentVersion.version_number}</span>
          </div>
        )}
        {currentVersion && (() => {
          // This version's own upload (fork): any upload of the asset matched
          // before, so an earlier version's finished one read "100%".
          const uploadRow = myUpload
          const st = currentVersion.processing_status
          let label: string = st
          let pct: number | undefined

          if (st === 'uploading') {
            if (uploadRow?.finalizing) {
              label = 'Finalizing'
            } else {
              label = 'Uploading'
              pct = uploadRow?.progress
            }
          } else if (st === 'processing') {
            if (uploadRow?.finalizeProgress !== undefined) {
              label = 'Finalizing'
              pct = uploadRow.finalizeProgress
            } else {
              label = transcode?.finalizing && transcodePct !== null ? 'Finalizing' : 'Processing'
              // The worker's live percent, as the picture shows it (fork).
              if (transcodePct !== null) {
                pct = transcodePct
              } else if (uploadRow && uploadRow.processingProgress > 0 && uploadRow.processingProgress < 100) {
                pct = uploadRow.processingProgress
              }
            }
          }

          return (
            <div className="flex items-center justify-between">
              <span className="text-xs text-text-tertiary">Status</span>
              <span className={cn(
                'text-xs capitalize',
                st === 'ready' && 'text-status-success',
                st === 'processing' && 'text-status-warning',
                st === 'failed' && 'text-status-error',
                st === 'uploading' && 'text-text-tertiary',
              )}>
                {label}
                {st !== 'ready' && st !== 'failed' && typeof pct === 'number'
                  ? ` ${Math.round(pct)}%`
                  : ''}
              </span>
            </div>
          )
        })()}
        {currentVersion && (
          <div className="pt-2 border-t border-border space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex flex-col">
                <span className="text-xs text-text-tertiary">Worker</span>
                {activeWorker && (
                  <span className="flex items-center gap-1 text-[10px] text-text-secondary">
                    {workerOnline(activeWorker) !== undefined && (
                      <span
                        className={cn(
                          'inline-block h-1.5 w-1.5 rounded-full',
                          workerOnline(activeWorker) ? 'bg-status-success' : 'bg-status-error',
                        )}
                        title={workerOnline(activeWorker) ? 'Online' : 'Not answering'}
                      />
                    )}
                    {currentVersion.processing_status === 'processing' ? 'Running on ' : 'Last: '}
                    {activeWorker === 'transcoding_b' ? 'Mac Studio' : 'Synology NAS'}
                    {workerOnline(activeWorker) === false ? ' (offline)' : ''}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <select
                  value={selectedWorker}
                  onChange={(e) => setSelectedWorker(e.target.value as 'transcoding' | 'transcoding_b')}
                  disabled={workerBusy}
                  className="h-7 rounded border border-border bg-bg-secondary px-2 text-xs text-text-primary focus:outline-none"
                >
                  <option value="transcoding_b">Mac Studio{workerOnline('transcoding_b') === false ? ' (offline)' : ''}</option>
                  <option value="transcoding">Synology NAS{workerOnline('transcoding') === false ? ' (offline)' : ''}</option>
                </select>
                <button
                  type="button"
                  onClick={handleRequeueProcessing}
                  disabled={workerBusy}
                  className="h-7 rounded bg-bg-tertiary px-2.5 text-xs font-medium text-text-primary hover:bg-bg-hover disabled:opacity-50"
                >
                  {currentVersion.processing_status === 'processing' ? 'Switch' : 'Re-run'}
                </button>
              </div>
            </div>
            {fellBack && activeWorker === 'transcoding' && (
              <p className="text-[10px] text-text-tertiary">Moved to the NAS automatically: {fellBack}</p>
            )}
            {currentVersion.processing_status === 'processing' && (
              <button
                type="button"
                onClick={handleKillProcessing}
                disabled={workerBusy}
                className="w-full h-7 rounded bg-red-500/15 border border-red-500/30 text-xs font-medium text-red-400 hover:bg-red-500/25 disabled:opacity-50"
              >
                Force Stop (Kill)
              </button>
            )}
          </div>
        )}
        {(() => {
          const mf = currentVersion?.files?.[0]
          if (!mf) return null
          const duration = formatDuration(mf.duration_seconds)
          const fileSize = formatBytes(mf.file_size_bytes)
          return (
            <>
              {duration && (
                <div className="flex items-center justify-between">
                  <span className="text-xs text-text-tertiary">Duration</span>
                  <span className="text-xs text-text-primary font-mono">{duration}</span>
                </div>
              )}
              {fileSize && (
                <div className="flex items-center justify-between">
                  <span className="text-xs text-text-tertiary">File Size</span>
                  <span className="text-xs text-text-primary font-mono">{fileSize}</span>
                </div>
              )}
            </>
          )
        })()}
      </div>
      <AssetFieldsEditor assetId={asset.id} projectId={asset.project_id} canEdit={canDeleteVersion} />
    </div>
  )

  const transcriptBody = currentVersion && hasTimeline ? (
    <TranscriptPanel
      key={currentVersion.id}
      assetId={asset.id}
      versionId={currentVersion.id}
      canRequest={canDeleteVersion}
    />
  ) : null
  // Go to current, from a panel showing an older video's cut (fork).
  const showVersion = (id: string) => {
    const v = versions.find((x) => x.id === id)
    if (v) setCurrentVersion(v)
  }
  const cuesBody = hasTimeline ? (
    <CuePanel
      assetId={asset.id}
      projectId={asset.project_id}
      canEdit={canDeleteVersion}
      versionId={currentVersion?.id}
      versionNumber={currentVersion?.version_number}
      onShowVersion={showVersion}
    />
  ) : null
  const vfxBody =
    asset.asset_type === 'video' ? (
      <VfxPanel
        assetId={asset.id}
        projectId={asset.project_id}
        versionId={currentVersion?.id}
        versionNumber={currentVersion?.version_number}
        canEdit={canDeleteVersion}
        onShowVersion={showVersion}
      />
    ) : null
  const sidePanelBody =
    activeTab === 'vfx' && vfxBody
      ? vfxBody
      : activeTab === 'transcript' && transcriptBody
      ? transcriptBody
      : activeTab === 'cues' && cuesBody
        ? cuesBody
        : fieldsBody
  // Panels register how ↑ / ↓ step through them (fork).
  const sidePanel = (
    <ReviewToolsProvider value={reviewTools}>
      <PanelNavProvider register={registerPanelNav} media={panelMedia}>{sidePanelBody}</PanelNavProvider>
    </ReviewToolsProvider>
  )


  // With the sidebar beside the media, the corner is the sidebar's: it ends
  // in a strip the buttons sit in, under the composer or a panel's last row.
  // Without it (closed, or Compare), the media's bottom rows stop short of
  // them: --ff-corner-w, read by the players' transport rows.
  const sidebarBeside = showSidebar && !useSheet && !compareOpen
  // (No dock below md.)
  const cornerClear = isWide && !sidebarBeside ? cornerWidth(corner) : 0

  return (
    <div
      className="absolute inset-0 flex flex-col overflow-hidden"
      style={cornerClear ? ({ '--ff-corner-w': `${cornerClear}px` } as CSSProperties) : undefined}
    >
      {choosing && canPick && currentVersion && (
        <ProjectVideo asset={asset} right={currentVersion} tree={folderTree} onClose={() => setChoosing(false)}
          choose={(other, version) => {
            const p = new URLSearchParams(searchParams.toString())
            if (other === asset.id) p.delete('peer')
            else p.set('peer', other)
            for (const key of ['offA','offB','offFor']) p.delete(key)
            p.set('compare', version)
            p.set('right', currentVersion.id)
            setChoosing(false)
            const href = pathname + '?' + p.toString()
            if (compareOpen) router.replace(href, {scroll:false})
            else {
              openedCompare.current = true
              router.push(href, {scroll:false})
            }
          }} />
      )}
      {reviewTools && toolCtx?.assetType === 'video' && !compareOpen && (
        <ToolTabs onListFocus={setListFocus} projectId={projectId} assetId={asset.id} review={reviewTools} info={shotInfo} toggleInfo={toggleShotInfo} />
      )}
      {/* ─── Top bar (Frame.io style) ──────────────────────────────────── */}
      <div className="flex items-center justify-between border-b border-border px-3 h-12 bg-bg-secondary shrink-0">
        {/* Left: back, name, version. The name is the first thing the bar
            gives up; the minimum width keeps the back arrow and the version
            chip (fork), which at zero width spilled out into the centre group
            and had the navigator drawn over them. */}
        <div className="flex items-center gap-1 min-w-[5.5rem] flex-1">
          {/* Back to the folder the asset is in, as a share link's back arrow
              does; it used to go to the project root from anywhere. */}
          <Link
            href={backFrom ?? projectFolderHref(asset.project_id, asset.folder_id)}
            aria-label={backFrom ? 'Back' : asset.folder_id ? 'Back to folder' : 'Back to project'}
            title={backFrom ? 'Back to where you came from' : asset.folder_id ? 'Back to folder' : 'Back to project'}
            className="flex items-center justify-center h-7 w-7 rounded-md text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors shrink-0"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>

          {/* Asset name only. Truncated, so it needs a title: this is the only
              place the full name is shown, and it is the first thing the bar
              gives up when the window is narrow. */}
          <span
            className="text-[13px] text-text-primary font-medium truncate min-w-0 px-1"
            title={assetDisplayName(asset)}
          >
            {assetDisplayName(asset)}
          </span>
          {/* The version right beside the name (fork), no "Version:" label. */}
          <VersionSwitcher
            versions={versions}
            className="shrink-0"
            // New Version lives in the version menu now (fork).
            onNewVersion={() => versionFileInputRef.current?.click()}
            canDelete={canDeleteVersion}
            // Every role, as Download on the project page: whoever can open the
            // asset may download it, and the server decides about originals.
            canDownload
            onVersionsChanged={() => {
              // Deleting, restoring or setting the current version produces no
              // event, so nothing else refetches.
              refetchVersions()
              refetchComments()
            }}
            onCurrentVersionSet={(version) => {
              toast.info(`v${version.version_number} is now the current version`)
            }}
            onShownVersionDeleted={(deleted, now) => {
              toast.info(now
                ? `v${deleted.version_number} deleted — now showing v${now.version_number}`
                : `v${deleted.version_number} deleted`)
            }}
          />
        </div>

        {/* Center: asset navigation, then the credit.

            One group, not two things each centred on its own. The credit used
            to be absolutely positioned at the middle of the bar, and the
            navigator lands there too -- the blocks either side of it are both
            flex-1 -- so on any asset with a neighbour "Powered by FreeFrame"
            was drawn straight across "5 of 7", and won the hit test on the
            chevron. What is centred now is the group: with a neighbour the
            navigator therefore sits a little left of the bar's centre line,
            which is the cost of the two not overlapping. With no neighbour the
            navigator is not rendered and the credit is centred alone, exactly
            as before.

            The block on the right does not shrink, and anything that leaves
            the bar past its right edge is clipped by the page root's
            `overflow-hidden`, where no scroll reaches it -- the sidebar toggle
            first. So once the asset name is down to nothing, the credit is
            what gives way: this group can shrink (`min-w-0`, no `shrink-0`),
            the navigator inside it cannot, and the credit truncates its text.
            Gating the credit on viewport width alone did not cover it: the bar
            is also 168px narrower with the rail expanded, and a raised browser
            text size grows every rem while the `lg` media query stays put. At
            1024px, rail expanded, Compare and the navigator showing, 57px of
            name was all that was left, and at a 20px text size the toggle was
            off-screen.

            The credit is still `hidden` below `lg`, where the room it would
            take is room the controls need at every width. Out of flow there,
            the thresholds are the ones this page had before the credit joined
            the bar at all. */}
        <div className="flex items-center gap-3 min-w-0">
          {totalAssets > 1 && (
            <div className="flex items-center gap-1 shrink-0">
              <button
                onClick={() => prevAsset && navigateAsset(prevAsset.id)}
                disabled={!prevAsset}
                className="flex items-center justify-center h-7 w-7 rounded-md text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                title={EDITORIAL_TABS.includes(keyTab) ? 'Previous asset (⌥↑)' : 'Previous asset (↑ or ⌥↑)'}
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="text-xs text-text-secondary tabular-nums px-1">
                {currentIndex + 1} of {totalAssets}
              </span>
              <button
                onClick={() => nextAsset && navigateAsset(nextAsset.id)}
                disabled={!nextAsset}
                className="flex items-center justify-center h-7 w-7 rounded-md text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                title={EDITORIAL_TABS.includes(keyTab) ? 'Next asset (⌥↓)' : 'Next asset (↓ or ⌥↓)'}
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          )}
          <PoweredByBadge showIcon className="hidden lg:inline-flex min-w-0 [&>span]:truncate" />
        </div>

        {/* Right (fork): Review ▾, Compare, Send to Chat, More, Share, sidebar toggle */}
        {/* min-w-max (fork): at least as wide as what's in it, so on a narrow
            window it takes room from the breadcrumb (which truncates) instead
            of spilling left over "2 of 3". */}
        <div className="flex items-center gap-2 shrink-0 flex-1 justify-end min-w-max">
          {/* Hidden file input for new version upload */}
          <input
            ref={versionFileInputRef}
            type="file"
            className="hidden"
            accept={acceptByType[asset.asset_type] ?? '*/*'}
            onChange={async (e) => {
              const file = e.target.files?.[0]
              if (!file || !asset) return
              // No row without a session: the upload would belong to nobody.
              if (startVersionUpload(file, asset.id, asset.name, asset.project_id, project?.name) === null) {
                toast.error('Sign in to upload')
              }
              e.target.value = ''
              // The new version (it starts as "uploading") is fetched when the
              // upload store says it exists, through `versionsRevision`; SSE
              // transcode events then drive it through processing → ready (#118).
            }}
          />
          {verdictControls}
          {reviewTools && (toolCtx?.assetType !== 'video' || compareOpen) && <ToolsMenu tools={reviewTools} />}
          {asset && (canPick || canCompare(asset.asset_type, versions)) && (
            // Quiet, no outline (fork); into More when the bar is narrow.
            <button
              onClick={openCompare}
              className="hidden min-[1200px]:inline-flex items-center gap-1.5 rounded-md px-2.5 h-8 text-xs font-medium text-text-secondary outline-none hover:text-text-primary hover:bg-bg-hover focus-visible:ring-2 focus-visible:ring-accent transition-colors"
              title="Compare versions"
            >
              <GitCompareArrows className="h-3.5 w-3.5" />
              Compare
            </button>
          )}
          {(asset.asset_type === 'video' || asset.asset_type === 'audio') && <SendMomentButton assetId={asset.id} projectId={projectId} />}
          {/* More (fork): what the bar has no room for. Only when there is
              something to put in it: today, Compare on a narrow window. */}
          {asset && (canPick || canCompare(asset.asset_type, versions)) && (
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button
                  aria-label="More"
                  title="More"
                  className="min-[1200px]:hidden flex items-center justify-center h-8 w-8 rounded-md text-text-secondary outline-none hover:text-text-primary hover:bg-bg-hover focus-visible:ring-2 focus-visible:ring-accent data-[state=open]:bg-bg-hover"
                >
                  <MoreHorizontal className="h-4 w-4" />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content align="end" sideOffset={6} collisionPadding={8} className={menuContentClass}>
                  <DropdownMenu.Item className={menuItemClass} onSelect={openCompare}>
                    <GitCompareArrows className="h-3.5 w-3.5" />
                    Compare versions
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          )}
          <ShareDialog assetId={asset.id} assetName={asset.name} projectId={projectId} asset={asset} />
          <button
            // When the sheet is the comment surface, this button drives the
            // sheet. Toggling `sidebarOpen` there would do nothing visible,
            // since the sidebar is suppressed and the sheet never reads it.
            onClick={() =>
              useSheet ? setSheetState((st) => (st === 'peek' ? 'half' : 'peek')) : toggleSidebar()
            }
            className={cn(
              'flex items-center justify-center h-8 w-8 rounded-md transition-colors',
              showSidebar
                ? 'bg-bg-hover text-text-primary'
                : 'text-text-tertiary hover:text-text-primary hover:bg-bg-hover',
            )}
            data-exit-list=""
            aria-expanded={useSheet ? sheetState !== 'peek' : showSidebar}
            title="Toggle sidebar"
          >
            <Columns2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* ─── Main content: viewer + sidebar ────────────────────────────── */}
      {compareOpen && asset && currentVersion && ((canPick && peer) || canCompare(asset.asset_type, versions)) ? (
        <CompareOverlay peerId={peer} chooseVideo={() => setChoosing(true)} asset={asset} versions={versions} rightVersion={currentVersion} onClose={closeCompare} canComment={canComment} canModerate={canModerate} />
      ) : (
      <>
      {/* pb-14 (3.5rem = PEEK_PX) reserves the sheet's peek band so the
          player's transport row stays on screen and tappable underneath it.
          Without it the media column runs to the bottom and the sheet, which
          is opaque and present in every state, sits on those controls. */}
      <div
        ref={reviewRootRef}
        className={cn("relative flex flex-1 overflow-hidden min-h-0", useSheet && "pb-14")}
      >
        {/* Left: viewer column */}
        <div
          ref={mediaRootRef}
          data-review-media=""
          data-picture-version={currentVersion?.id}
          className="flex-1 flex flex-col bg-bg-primary overflow-hidden min-w-0"
        >
          {/* What a New Version is waiting for, over the media and not over the
              comments beside it. A zero-height anchor rather than a row or a
              `relative` column: a line that took room would change the stage's
              size cap (`--ff-stage-max`, measured once per layout, not when
              something appears), and positioning the column would move the
              containing block of everything absolute inside the viewer.

              The region is always mounted and only its text changes. One
              created together with its text is not reliably announced. */}
          <div className="relative z-10 h-0 shrink-0">
            <div
              role="status"
              className="pointer-events-none absolute inset-x-0 top-2 flex justify-center px-3"
            >
              {versionQueueLine ? (
                <span className="rounded-md border border-border bg-bg-secondary/95 px-3 py-1.5 text-xs text-text-secondary shadow-lg">
                  {versionQueueLine}
                </span>
              ) : null}
            </div>
          </div>
          {/* Media viewer */}
          {renderMediaViewer()}
        </div>

        {/* Right: comments sidebar. Above `md`, and on a landscape phone where
            the spare room is horizontal, this stays a column beside the media.
            Below that the same nodes go into MobileCommentSheet instead, so the
            panel keeps the video in view rather than covering it. */}
        {showSidebar && !useSheet && (
          <div data-review-list="" className="w-full md:w-[360px] absolute inset-y-0 right-0 z-20 md:static md:inset-auto max-md:landscape:static max-md:landscape:inset-auto max-md:landscape:w-[45%] max-md:landscape:max-w-[360px] flex flex-col border-l-0 md:border-l max-md:landscape:border-l border-border bg-bg-secondary shrink-0 animate-in slide-in-from-right-2 duration-150">
            <div data-list-grip="" role="separator" aria-label="Review panel divider" aria-orientation="vertical"
              title="Double-click to toggle List Focus (Shift+L)" className="ff-review-divider" />
            {panelTabs}
            <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
              {activeTab === 'comments' ? (
                <>
                  {commentPanelNode}
                  {commentInputNode}
                </>
              ) : (
                sidePanel
              )}
            </div>
            {(corner.tabs > 0 || corner.mini) && (
              <div
                aria-hidden
                data-testid="dock-space"
                className="hidden md:block shrink-0 border-t border-border"
                style={{ height: CORNER_STRIP }}
              />
            )}
          </div>
        )}
      </div>

      {useSheet && (
        <MobileCommentSheet
          state={sheetState}
          onStateChange={setSheetState}
          onHeightChange={handleSheetHeight}
          commentCount={comments.length}
          isPlaying={isPlaying}
          onTogglePlay={togglePlay}
          // Empty string for anything without a timeline: it suppresses the
          // sheet's mini transport rather than leaving a dead play button.
          currentTime={
            asset.asset_type === 'video' || asset.asset_type === 'audio'
              ? formatTimecode(playheadTime ?? 0)
              : ''
          }
          lockedToCompose={isDrawingMode}
          composer={activeTab === 'comments' ? commentInputNode : undefined}
        >
          {panelTabs}
          {activeTab === 'comments' ? commentPanelNode : sidePanel}
        </MobileCommentSheet>
      )}
      </>
      )}
    </div>
  )
}

export default function ReviewPage({
  params,
}: {
  params: Promise<{ id: string; assetId: string }>
}) {
  const { id: projectId, assetId } = use(params)
  // The right compare pane is the store's current version, which a reload does
  // not keep, so a compare URL names it and the provider opens on it (#299).
  const searchParams = useSearchParams()
  // `?version=` (fork): open on that version, as a tracker's older cut asks.
  const initialVersionId = searchParams.get('compare') ? searchParams.get('right') : searchParams.get('version')

  return (
    <ReviewProvider assetId={assetId} initialVersionId={initialVersionId}>
      <ReviewScreenInner projectId={projectId} />
    </ReviewProvider>
  )
}
