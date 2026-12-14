'use client'

/** The same view buttons, in the same order, wherever Chat and Sound effects
 *  are shown (fork): corner pop-up, window, full page, then hide. The one in
 *  use is lit. */
import { AppWindow, Maximize2, PictureInPicture2, X } from 'lucide-react'
import { cn } from '@/lib/utils'

export type View = 'mini' | 'window' | 'full'

export function ViewButtons({ view, onView, onHide }: { view: View; onView: (v: View) => void; onHide?: () => void }) {
  const btn = (v: View, label: string, icon: React.ReactNode) => (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={view === v}
      onClick={() => view !== v && onView(v)}
      className={cn(
        'rounded p-1',
        view === v ? 'bg-accent/15 text-accent' : 'text-text-tertiary hover:bg-bg-hover hover:text-text-primary',
      )}
    >
      {icon}
    </button>
  )
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5">
      {btn('mini', 'Corner pop-up', <PictureInPicture2 className="h-3.5 w-3.5" />)}
      {btn('window', 'Window you can move and resize', <AppWindow className="h-3.5 w-3.5" />)}
      {btn('full', 'Full page', <Maximize2 className="h-3.5 w-3.5" />)}
      {onHide && (
        <button
          type="button"
          title="Hide (it stays in the corner tab)"
          aria-label="Hide"
          onClick={onHide}
          className="ml-0.5 rounded p-1 text-text-tertiary hover:bg-bg-hover hover:text-text-primary"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </span>
  )
}
