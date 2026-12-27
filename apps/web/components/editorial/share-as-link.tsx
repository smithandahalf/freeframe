'use client'

/**
 * "Share as a link" in a tool's Share & export menu (fork): a tracker link
 * with just this tool, for this cut, made (or found again) and copied.
 * Tracker links & history is where its passwords, editing and other tabs are
 * set.
 */
import * as React from 'react'
import { Check, Link2, Loader2, SlidersHorizontal } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { autoLinkTitle, createTrackerLink, trackerLinkUrl, type TrackerLink, type TrackerLinkChange } from '@/lib/tracker-links'
import { MenuAction, MenuLink } from '@/components/editorial/tracker-toolbar'

export type LinkTab =
  | 'include_vfx'
  | 'include_music'
  | 'include_continuity'
  | 'include_adr'
  | 'include_changes'
  | 'include_cutlist'
  | 'include_transcript'

const TABS: LinkTab[] = ['include_vfx', 'include_music', 'include_continuity', 'include_adr', 'include_changes', 'include_cutlist', 'include_transcript']

export function ShareAsLink({ projectId, assetId, cutName, tab, extra }: {
  projectId: string
  assetId: string
  cutName?: string | null
  tab: LinkTab
  /** More to turn on with it, e.g. playing the cut. */
  extra?: TrackerLinkChange
}) {
  const [state, setState] = React.useState<'idle' | 'busy' | 'copied'>('idle')
  const [error, setError] = React.useState<string | null>(null)
  const share = async () => {
    setState('busy')
    setError(null)
    try {
      // The same link again if this cut already has one with just this tool.
      const links = await api.get<TrackerLink[]>(`/projects/${projectId}/tracker-links`)
      let link = links.find(
        (l) => l.enabled && l.asset_id === assetId && !!l[tab] && TABS.every((t) => t === tab || !l[t]) && !l.include_titles,
      )
      if (!link) {
        const flags = Object.fromEntries(TABS.map((t) => [t, t === tab])) as TrackerLinkChange
        link = await createTrackerLink(projectId, {
          ...flags,
          include_titles: false,
          asset_id: assetId,
          title: autoLinkTitle({ [tab]: true }, cutName),
          ...extra,
        })
      }
      await navigator.clipboard.writeText(trackerLinkUrl(link.token)).catch(() => {})
      setState('copied')
      setTimeout(() => setState('idle'), 2500)
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Couldn't make the link")
      setState('idle')
    }
  }
  return (
    <>
      <MenuAction
        icon={state === 'busy' ? <Loader2 className="h-4 w-4 animate-spin" /> : state === 'copied' ? <Check className="h-4 w-4 text-accent" /> : <Link2 className="h-4 w-4" />}
        onClick={() => void share()}
        disabled={state === 'busy'}
        hint={error ?? (state === 'copied' ? 'Copied: paste it to whoever needs it' : 'A read-only link with just this, for this cut, copied for you')}
      >
        {state === 'copied' ? 'Link copied' : 'Share as a link'}
      </MenuAction>
      <MenuLink href={`/projects/${projectId}/tracker-links`} icon={<SlidersHorizontal className="h-4 w-4" />} hint="Passwords, editing, more tabs">
        Tracker links
      </MenuLink>
    </>
  )
}
