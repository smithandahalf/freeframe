'use client'

/** On the full Chat and Sound effects pages (fork): the same view buttons as
 *  the pop-up and window, shrinking back to the page you were on. */
import { useRouter } from 'next/navigation'
import { dockFromPage } from '@/lib/dock-state'
import { ViewButtons } from '@/components/dock/view-buttons'

export function DockButton({ name, chat }: { name: 'chat' | 'sfx'; chat?: string | null }) {
  const router = useRouter()
  const go = (mode: 'window' | 'mini' | 'closed') => {
    dockFromPage(name, { mode, ...(name === 'chat' ? { chat: chat ?? null } : {}) })
    if (window.history.length > 1) router.back()
    else router.push('/')
  }
  return (
    <span className="hidden md:inline-flex">
      <ViewButtons view="full" onView={(v) => v !== 'full' && go(v)} onHide={() => go('closed')} />
    </span>
  )
}
