'use client'

/** The chat stream for this tab (fork): mounted once in the dashboard. Shows
 *  a desktop notification for a direct message or an @mention while the tab
 *  is in the background, if notifications are allowed. */
import * as React from 'react'
import { ensureAccessToken, getAccessToken } from '@/lib/auth'
import { emitChatEvent, keepStream, streamUrl, CHANNELS_KEY, type ChatEvent } from '@/lib/chat'
import { useAuthStore } from '@/stores/auth-store'
import { mutate } from 'swr'

export function ChatLive() {
  const { user } = useAuthStore()
  const me = user?.id ? `u:${user.id}` : null
  React.useEffect(() => {
    if (!me) return
    return keepStream(
      async () => {
        const token = getAccessToken() ?? (await ensureAccessToken())
        return token ? streamUrl('/events/chat/me', { token }) : null
      },
      (e: ChatEvent) => {
        emitChatEvent(e)
        if (e.kind === 'message' && e.message.author.who !== me && typeof document !== 'undefined' && document.hidden) {
          const id = me.slice(2)
          const forMe = e.message.mentions.includes(id) || !!e.dm
          if (forMe && 'Notification' in window && Notification.permission === 'granted') {
            try {
              new Notification(e.message.author.name, { body: e.message.body.slice(0, 140), tag: e.message.channel_id })
            } catch {
              // some browsers only allow these from a service worker
            }
          }
        }
      },
      () => void mutate((k: unknown) => typeof k === 'string' && k.startsWith('/chat/')),
    )
  }, [me])
  // Keep the counts fresh when coming back to the tab.
  React.useEffect(() => {
    const onVis = () => {
      if (!document.hidden) void mutate(CHANNELS_KEY)
    }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [])
  return null
}
