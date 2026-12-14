'use client'

/** My workspace (fork): your own place for scripts and titles that aren't
 *  in a project yet. Private to you; copy things into a project when ready. */
import * as React from 'react'
import Link from 'next/link'
import useSWR from 'swr'
import { AudioLines, Clapperboard, FileText, Library, Lock, PenLine } from 'lucide-react'
import { api } from '@/lib/api'
import { useWorkspace } from '@/lib/workspace'
import type { ScreenplaySummary } from '@/lib/screenplay'

export default function WorkspacePage() {
  const { workspace, error } = useWorkspace()
  const base = workspace ? `/projects/${workspace.id}` : null
  const { data: plays } = useSWR<ScreenplaySummary[]>(base ? `${base}/screenplays` : null, (k: string) => api.get<ScreenplaySummary[]>(k))
  const tools = [
    {
      href: base && `${base}/scripts`,
      icon: FileText,
      title: 'Scripts',
      text: plays?.length ? `${plays.length} script${plays.length === 1 ? '' : 's'}` : 'Write a screenplay, alone or with co-writers.',
    },
    { href: base && `${base}/titles`, icon: Clapperboard, title: 'Titles & credits', text: 'Design titles and credits over black or a still.' },
    { href: '/workspace/music', icon: Library, title: 'Music library', text: 'Music details you keep once and fill into any cue sheet.' },
    { href: '/sfx', icon: AudioLines, title: 'Sound effects', text: 'Search and preview the sound library; drag sounds out.' },
  ]
  return (
    <div className="absolute inset-0 overflow-y-auto bg-bg-primary">
      <div className="mx-auto max-w-4xl px-4 py-6 sm:px-6">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-500/15 text-violet-300">
            <PenLine className="h-5 w-5" />
          </span>
          <div>
            <h1 className="text-xl font-semibold text-text-primary">My workspace</h1>
            <p className="flex items-center gap-1 text-xs text-text-tertiary">
              <Lock className="h-3 w-3" /> Private to you, outside any project
            </p>
          </div>
        </div>
        <p className="mt-4 max-w-2xl text-sm text-text-secondary">
          For work that doesn&apos;t belong to a film yet. A script&apos;s <span className="text-text-primary">Breakdown</span> (scene
          summaries, story days, notes) is its continuity before there&apos;s footage. When it does, use <span className="text-text-primary">Copy to project…</span> on a
          script or on the titles: the copy goes to the project and this one stays here.
        </p>
        {error && <p className="mt-6 text-sm text-status-error">Couldn&apos;t open your workspace.</p>}
        <div className="mt-6 grid gap-3 sm:grid-cols-2">
          {tools.map((t) =>
            t.href ? (
              <Link
                key={t.title}
                href={t.href}
                className="flex items-start gap-3 rounded-xl border border-border bg-bg-secondary/40 p-4 transition-colors hover:border-violet-400/40 hover:bg-bg-secondary"
              >
                <t.icon className="mt-0.5 h-5 w-5 shrink-0 text-violet-300" />
                <span>
                  <span className="block text-sm font-medium text-text-primary">{t.title}</span>
                  <span className="mt-0.5 block text-xs text-text-tertiary">{t.text}</span>
                </span>
              </Link>
            ) : (
              <div key={t.title} className="h-[74px] animate-pulse rounded-xl border border-border bg-bg-secondary/40" />
            ),
          )}
        </div>
      </div>
    </div>
  )
}
