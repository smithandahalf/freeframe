'use client'

/** Chat (fork): the full page. The same panel floats in a corner from any
 *  page (components/dock). */
import * as React from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { ChatPanel } from '@/components/chat/chat-panel'
import { openThreadSoon } from '@/lib/chat'

export default function ChatPage() {
  return (
    <React.Suspense fallback={null}>
      <Chat />
    </React.Suspense>
  )
}

function Chat() {
  const router = useRouter()
  const search = useSearchParams()
  const current = search.get('c')
  const message = search.get('m')
  // From an emailed @mention: open the message's thread.
  React.useEffect(() => {
    if (current && message) openThreadSoon(current, message)
  }, [current, message])
  const onOpen = React.useCallback((id: string | null) => router.replace(id ? `/chat?c=${id}` : '/chat'), [router])
  return <ChatPanel current={current} onOpen={onOpen} />
}
