'use client'

/** "Dock" on the full Chat and Sound effects pages (fork): back to the page
 *  you were on, with this one as a pop-up in the corner. */
import { useRouter } from 'next/navigation'
import { PictureInPicture2 } from 'lucide-react'
import { dockFromPage } from '@/lib/dock-state'

export function DockButton({ name, chat }: { name: 'chat' | 'sfx'; chat?: string | null }) {
  const router = useRouter()
  return (
    <button
      type="button"
      title="Dock to the corner: keep it open while you work"
      onClick={() => {
        dockFromPage(name, name === 'chat' ? { chat: chat ?? null } : {})
        if (window.history.length > 1) router.back()
        else router.push('/')
      }}
      className="hidden items-center gap-1 rounded-md px-2 py-1 text-xs text-text-secondary hover:bg-bg-hover hover:text-text-primary md:inline-flex"
    >
      <PictureInPicture2 className="h-3.5 w-3.5" /> Dock
    </button>
  )
}
