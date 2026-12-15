import { create } from 'zustand'

interface Crumb {
  label: string
  href?: string
}

interface BreadcrumbStore {
  /** Map of path segments (e.g. UUID) → display label */
  labels: Record<string, string>
  /** Extra crumbs injected after the URL-based crumbs (e.g. folder path) */
  extraCrumbs: Crumb[]
  /** The page (path) that set them (fork): the top bar shows them only
   *  there, so a page that doesn't clear its crumbs can't leave them behind. */
  extraFor: string | null
  setLabel: (segment: string, label: string) => void
  setExtraCrumbs: (crumbs: Crumb[]) => void
  clearLabels: () => void
}

export const useBreadcrumbStore = create<BreadcrumbStore>((set) => ({
  labels: {},
  extraCrumbs: [],
  extraFor: null,
  setLabel: (segment, label) =>
    set((s) => ({ labels: { ...s.labels, [segment]: label } })),
  setExtraCrumbs: (extraCrumbs) =>
    set({ extraCrumbs, extraFor: typeof window === 'undefined' ? null : window.location.pathname }),
  clearLabels: () => set({ labels: {}, extraCrumbs: [], extraFor: null }),
}))
