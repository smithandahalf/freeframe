import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export type ViewLayout = 'grid' | 'list'
export type CardSize = 'S' | 'M' | 'L'
export type AspectRatio = 'landscape' | 'square' | 'portrait'
export type ThumbnailScale = 'fit' | 'fill'
export type TitleLines = '1' | '2' | '3'
export type SortKey = 'custom' | 'date' | 'name' | 'status' | 'type'
export type SortDirection = 'asc' | 'desc'

/** The direction a sort starts in when picked: newest first for dates,
 *  A-Z for everything else. */
export function naturalSortDirection(key: SortKey): SortDirection {
  return key === 'date' ? 'desc' : 'asc'
}

interface ViewSettings {
  layout: ViewLayout
  cardSize: CardSize
  aspectRatio: AspectRatio
  thumbnailScale: ThumbnailScale
  showCardInfo: boolean
  titleLines: TitleLines
  flattenFolders: boolean
  showFileSize: boolean
  showUploader: boolean
  sortKey: SortKey
  sortDirection: SortDirection
  rightPanelOpen: boolean
}

/** What each project remembers for itself (fork): everything but the right
 *  panel, which is about the screen rather than the project. */
type ProjectView = Omit<ViewSettings, 'rightPanelOpen'>
const PROJECT_KEYS: (keyof ProjectView)[] = [
  'layout', 'cardSize', 'aspectRatio', 'thumbnailScale', 'showCardInfo', 'titleLines',
  'flattenFolders', 'showFileSize', 'showUploader', 'sortKey', 'sortDirection',
]

interface ViewStore extends ViewSettings {
  /** The project on screen, whose view the setters below also save. */
  activeProject: string | null
  /** Each project's own view, in this browser. A project with none opens the
   *  way the last project was left. */
  byProject: Record<string, Partial<ProjectView>>
  setActiveProject: (projectId: string | null) => void
  setLayout: (layout: ViewLayout) => void
  setCardSize: (size: CardSize) => void
  setAspectRatio: (ratio: AspectRatio) => void
  setThumbnailScale: (scale: ThumbnailScale) => void
  setShowCardInfo: (show: boolean) => void
  setTitleLines: (lines: TitleLines) => void
  setFlattenFolders: (flatten: boolean) => void
  setShowFileSize: (show: boolean) => void
  setShowUploader: (show: boolean) => void
  setSortKey: (key: SortKey) => void
  setSortDirection: (dir: SortDirection) => void
  toggleSortDirection: () => void
  toggleRightPanel: () => void
}

export const useViewStore = create<ViewStore>()(
  persist(
    (rawSet, get) => {
      // Every change to a project setting is also saved for the project on
      // screen.
      const set = (
        patch: Partial<ViewStore> | ((s: ViewStore) => Partial<ViewStore>),
      ) => {
        const next = typeof patch === 'function' ? patch(get()) : patch
        const id = get().activeProject
        const own: Partial<ProjectView> = {}
        for (const k of PROJECT_KEYS) {
          if (k in next) (own as Record<string, unknown>)[k] = next[k]
        }
        if (id && Object.keys(own).length) {
          const byProject = get().byProject
          rawSet({ ...next, byProject: { ...byProject, [id]: { ...byProject[id], ...own } } })
        } else {
          rawSet(next)
        }
      }
      return {
      layout: 'grid',
      cardSize: 'M',
      aspectRatio: 'landscape',
      thumbnailScale: 'fit',
      showCardInfo: true,
      titleLines: '1',
      flattenFolders: false,
      showFileSize: true,
      showUploader: true,
      sortKey: 'date',
      sortDirection: 'desc',
      rightPanelOpen: true,
      activeProject: null,
      byProject: {},

      setActiveProject: (projectId) => {
        if (projectId === get().activeProject) return
        const saved = projectId ? get().byProject[projectId] : undefined
        rawSet({ activeProject: projectId, ...(saved ?? {}) })
      },

      setLayout: (layout) => set({ layout }),
      setCardSize: (size) => set({ cardSize: size }),
      setAspectRatio: (ratio) => set({ aspectRatio: ratio }),
      setThumbnailScale: (scale) => set({ thumbnailScale: scale }),
      setShowCardInfo: (show) => set({ showCardInfo: show }),
      setTitleLines: (lines) => set({ titleLines: lines }),
      setFlattenFolders: (flatten) => set({ flattenFolders: flatten }),
      setShowFileSize: (show) => set({ showFileSize: show }),
      setShowUploader: (show) => set({ showUploader: show }),
      setSortKey: (key) => set({ sortKey: key, sortDirection: naturalSortDirection(key) }),
      setSortDirection: (dir) => set({ sortDirection: dir }),
      toggleSortDirection: () =>
        set((s) => ({ sortDirection: s.sortDirection === 'asc' ? 'desc' : 'asc' })),
      toggleRightPanel: () =>
        set((s) => ({ rightPanelOpen: !s.rightPanelOpen })),
      }
    },
    {
      name: 'freeframe-view-settings',
      // The project on screen is not remembered: each page load says which.
      partialize: (s) => {
        const { activeProject, ...rest } = s
        void activeProject
        return rest
      },
    },
  ),
)
