'use client'

import { Turnover } from '@/components/editorial/turnover'
import { timecode } from '@/lib/cue-sheet'
import { useToolKeys } from '@/hooks/use-tool-keys'
import { TrackerPicture } from '@/components/editorial/workspace-player'
import type { MarkPlayerHandle } from '@/components/editorial/mark-player'

/**
 * Continuity (fork): the editor's scene-by-scene list for this cut, in cut
 * order: number, heading, day/night, a one-line summary, story day, page
 * count in eighths, reel, where it plays, how long, and its status.
 * Omitted scenes sit struck through where the script had them (or hidden);
 * reshoots and new scenes are marked. Built from the scripts picked in the
 * cut's Transcript tab, placed by matching the transcript to their
 * dialogue; Claude writes the summaries if AI is on. What people type is
 * kept through rebuilds; earlier versions' continuities stay in History.
 */
import { InfoTip } from '@/components/ui/info-tip'
import { ShareAsLink } from '@/components/editorial/share-as-link'
import * as React from 'react'
import { CutBadge } from '@/components/editorial/cut-badge'
import { cutLabel, useEditHistory, type CutInfo } from '@/lib/edit-history'
import Link from 'next/link'
import { useTrackerCrumbs } from '@/components/editorial/use-tracker-crumbs'
import { useSearchParams } from 'next/navigation'
import { useKeepReview } from '@/components/editorial/keep-review'
import useSWR from 'swr'
import * as Popover from '@radix-ui/react-popover'
import { ChevronDown, Check, Loader2, Printer, Share2, Sparkles, ListTree } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { effectiveProjectRole } from '@/lib/project-role'
import { useAuthStore } from '@/stores/auth-store'
import { Button } from '@/components/ui/button'
import { adjacentRow, edgeTime } from '@/lib/tracker-navigation'
import { ContinuitySummary, ContinuityTable, continuityTotals, type Doc, type Row } from '@/components/editorial/continuity-table'
import { ContinuitySheet } from '@/components/editorial/continuity-sheet'
import { useWorkspacePref } from '@/hooks/use-workspace-pref'
import { MenuAction, ToolbarMenu } from '@/components/editorial/tracker-toolbar'
import { VfxThumb } from '@/components/editorial/vfx-thumb'
import { ShotPreview } from '@/components/editorial/shot-preview'
import { ExportMenu } from '@/components/editorial/export-menu'
import { PresenceBar } from '@/components/shared/presence-bar'
import { useCollab } from '@/lib/collab'
import { exportAsset } from '@/lib/tracker-export'
import { cn } from '@/lib/utils'

type Member = { user_id: string; role: string }

export default function ContinuityPage({ params }: { params: Promise<{ id: string; assetId: string }> }) {
  const { id: projectId, assetId } = React.use(params)
  useTrackerCrumbs(projectId)
  const search = useSearchParams()
  const historyId = search.get('history')
  const { keep: keepRev, replace: revReplace } = useKeepReview()
  // The scene sheet (fork) is the continuity; the script-order list is only
  // for an earlier version's continuity, from History.
  const scriptView = !!historyId
  const { user, isSuperAdmin } = useAuthStore()
  const { data: members } = useSWR<Member[]>(`/projects/${projectId}/members`, (k: string) => api.get<Member[]>(k))
  const { data: asset } = useSWR<{ name: string }>(`/assets/${assetId}`, (k: string) => api.get<{ name: string }>(k))
  const role = effectiveProjectRole(members?.find((m) => m.user_id === user?.id)?.role, isSuperAdmin) ?? 'viewer'
  const canEdit = (role === 'owner' || role === 'editor') && !historyId
  const key = historyId ? `/continuity-history/${historyId}` : `/assets/${assetId}/continuity`
  const { data: doc, mutate } = useSWR<Doc>(key, (k: string) => api.get<Doc>(k))
  // Live: who else is here, and fetch again when anyone saves.
  const { people } = useCollab({ kind: 'continuity', projectId, assetId, enabled: !historyId, onChanged: () => void mutate() })
  const { data: history } = useSWR<{ id: string; version_number: number | null; built_at: string | null; scenes: number }[]>(
    `/assets/${assetId}/continuity/history`,
    (k: string) => api.get<{ id: string; version_number: number | null; built_at: string | null; scenes: number }[]>(k),
  )
  // The other videos' cuts (fork), each its newest, for Cut history.
  const allCuts = useEditHistory(projectId)
  const otherCuts = React.useMemo(() => {
    const seen = new Set<string>([assetId])
    const out: CutInfo[] = []
    for (const c of [...(allCuts ?? [])].sort((a, b) => Number(!!b.current) - Number(!!a.current))) {
      if (seen.has(c.asset_id)) continue
      seen.add(c.asset_id)
      out.push(c)
    }
    return out
  }, [allCuts, assetId])
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [hideOmitted, setHideOmitted] = useWorkspacePref<boolean>('continuity:omitted', false)
  const [withAi, setWithAi] = React.useState(true)
  const viewer = `/projects/${projectId}/assets/${assetId}`

  const [placedBy, setPlacedBy] = React.useState<string | null>(null)
  const build = async (rewrite = false) => {
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<Doc & { placed_by?: { clip_naming?: string | null; clip_share?: number } }>(`/assets/${assetId}/continuity/build`, { summaries: withAi || rewrite, rewrite })
      const pb = res.placed_by
      setPlacedBy(
        pb?.clip_naming
          ? `Scenes placed from the cut's clip names (named like ${pb.clip_naming}, ${Math.round((pb.clip_share ?? 0) * 100)}% of the picture), the rest from the transcript.`
          : pb && (pb.clip_share ?? 0) > 0
            ? `The clip names only told the scene for ${Math.round((pb.clip_share ?? 0) * 100)}% of the picture, so scenes were placed from the transcript.`
            : 'Scenes placed from the transcript (import the cut’s AAF to place them by clip name).',
      )
      await mutate(res, { revalidate: false })
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Couldn't build the continuity")
    } finally {
      setBusy(false)
    }
  }
  const [look, setLook] = React.useState<Row | null>(null)
  const monitor = React.useRef<MarkPlayerHandle>(null)
  const rate = doc?.import?.fps || 24
  const playable = React.useMemo(() => scriptView && doc
    ? continuityTotals(doc, hideOmitted).shown.map(o => o.row).filter(r => r.start !== null)
    : [], [doc, hideOmitted, scriptView])
  const locate = (row: Row, last = false) => {
    if (row.start == null) return
    monitor.current?.video()?.pause()
    monitor.current?.seek(edgeTime(row.start, row.end ?? row.start, rate, last))
    document.querySelector('[data-collab-row="' + CSS.escape(row.key) + '"]')?.scrollIntoView({ block: 'nearest' })
  }
  const changeScene = (dir: 1 | -1) => {
    const i = adjacentRow(playable, r => [r.start!, r.end ?? r.start! + 1/rate], -1, monitor.current?.time() ?? 0, dir)
    if (playable[i]) locate(playable[i])
  }
  const sceneEdge = (last: boolean) => {
    const t = monitor.current?.time() ?? 0
    const row = playable.find(r => r.start! <= t && t < (r.end ?? r.start! + 1/rate))
    if (row) locate(row, last)
  }
  useToolKeys({
    zoomIn: () => monitor.current?.zoomBar(1),
    zoomOut: () => monitor.current?.zoomBar(-1),
    zoomWhole: () => monitor.current?.zoomBar(0),
    enabled: scriptView && !!doc?.version_id && !look,
    toggle: () => monitor.current?.toggle(),
    videos: () => [monitor.current?.video()],
    step: frames => monitor.current?.step(frames),
    prev: () => changeScene(-1), next: () => changeScene(1), edge: sceneEdge,
    home: () => monitor.current?.seek(0),
    end: () => monitor.current?.seek(Math.max(0, (monitor.current?.duration() ?? 0) - 0.5 / rate)),
  })
  const edit = async (row: Row, change: Partial<Row['edit']> & { number?: string; heading?: string; scene_ref?: string }) => {
    // A scene of the cut's own keeps its words on the group (fork).
    if (row.group) {
      try {
        await api.patch(`/assets/${assetId}/continuity/groups/${row.group}`, change)
      } catch (err) {
        setError(err instanceof ApiError ? err.detail : "Couldn't save that")
      }
      void mutate()
      return
    }
    void mutate(
      (cur) => cur && { ...cur, rows: cur.rows.map((r) => (r.key === row.key ? { ...r, edit: { ...r.edit, ...change } } : r)) },
      { revalidate: false },
    )
    try {
      await api.patch(`/assets/${assetId}/continuity/rows`, { key: row.key, ...change })
      // Matched to a scene on the scene list (fork): show what the list has.
      if (change.scene_ref !== undefined || change.this_cut_only !== undefined) void mutate()
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Couldn't save that")
      void mutate()
    }
  }


  const [historyOpen, setHistoryOpen] = React.useState(false)
  const sheetVersion = search.get('sheetVersion')
  const { data: sheetMeta } = useSWR<{version_id?:string}>(!historyId ? '/assets/'+assetId+'/continuity/sheet' : null, null)
  const otherSheet = !!sheetVersion && !!sheetMeta && sheetVersion !== sheetMeta.version_id
  const shownVersion = historyId ? doc?.version_id : sheetVersion ?? sheetMeta?.version_id
  const shownName = allCuts?.find(c=>c.asset_id === assetId && !!shownVersion && c.version_id === shownVersion)?.version_name

  // Cut history (fork), as in every tool: this video's continuity for each
  // of its cuts, then the other cuts' own continuity.
  const cutHistory = (history?.length ?? 0) > 0 || otherCuts.length > 0 || !!historyId || otherSheet ? (label: React.ReactNode) => (
            <Popover.Root open={historyOpen} onOpenChange={setHistoryOpen}>
              <Popover.Trigger asChild>
                <button type="button" className="ff-cut-label" aria-label="Continuity history" title="Continuity history">
                  {label}
                  {historyId && <span className="text-xs text-text-secondary">v{doc?.version_number ?? '?'}</span>}
                  <ChevronDown className="h-3 w-3 shrink-0 opacity-70 print:hidden" />
                </button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content align="start" collisionPadding={10} sideOffset={6} aria-label="Continuity history" onKeyDown={e=>e.stopPropagation()}
                  className="z-[90] max-h-[60dvh] w-80 max-w-[94vw] overflow-y-auto rounded-xl border border-border bg-bg-secondary p-1.5 shadow-xl"
                  onClick={e=>{
                    const link = (e.target as Element).closest('a')
                    if (!link || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
                    setHistoryOpen(false)
                  }}>
                  <p className="px-2 pb-1 pt-1 text-[11px] uppercase tracking-wider text-text-tertiary">This video</p>
                  <Link href={keepRev(`/projects/${projectId}/assets/${assetId}/continuity`)} replace={revReplace} prefetch={false} onClick={e=>{if (!historyId && !otherSheet && !e.metaKey && !e.ctrlKey) e.preventDefault()}} aria-current={!historyId && !otherSheet ? 'true' : undefined}
                    className="block rounded-lg px-2.5 py-2 text-sm text-text-primary hover:bg-bg-hover aria-[current=true]:bg-bg-hover">
                    <Check className={cn('mr-2 inline h-3.5 w-3.5 text-accent', (historyId || otherSheet) && 'invisible')} />Current scene sheet
                  </Link>
                  {(history ?? []).map((h) => (
                    <Link key={h.id} href={keepRev(`/projects/${projectId}/assets/${assetId}/continuity?history=${h.id}`)} replace={revReplace}
                      prefetch={false} onClick={e=>{if (historyId === h.id && !e.metaKey && !e.ctrlKey) e.preventDefault()}} aria-current={historyId === h.id ? 'true' : undefined}
                      className="block rounded-lg px-2.5 py-2 text-sm text-text-primary hover:bg-bg-hover aria-[current=true]:bg-bg-hover">
                      <Check className={cn('mr-2 inline h-3.5 w-3.5 text-accent',historyId !== h.id && 'invisible')} />
                      v{h.version_number ?? '?'}&apos;s cut
                      <span className="block text-[11px] text-text-tertiary">
                        {h.scenes} scenes{h.built_at ? ` · built ${new Date(h.built_at).toLocaleDateString()}` : ''}
                      </span>
                    </Link>
                  ))}
                  {otherCuts.length > 0 && (
                    <>
                      <p className="px-2 pb-1 pt-2 text-[11px] uppercase tracking-wider text-text-tertiary">Other cuts</p>
                      {otherCuts.map((c) => (
                        <Link key={c.id} href={keepRev(`/projects/${projectId}/assets/${c.asset_id}/continuity`)} replace={revReplace} prefetch={false}
                          className="block rounded-lg px-2.5 py-2 text-sm text-text-primary hover:bg-white/5">
                          <span className="block truncate">{cutLabel(c).title}</span>
                          <span className="block truncate text-[11px] text-text-tertiary">{cutLabel(c).detail}</span>
                        </Link>
                      ))}
                    </>
                  )}
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
    ) : undefined

  if (!scriptView) {
    return (
      <div className="absolute inset-0 flex flex-col overflow-y-auto bg-bg-primary print:static print:block">
        <div className="mx-auto flex min-h-0 w-full flex-1 flex-col px-4 py-2 print:block">
          <div className="ff-tool-head flex flex-wrap items-center gap-2">
            <h1 className="text-lg font-semibold text-text-primary print:text-black">Continuity</h1>
            <div className="flex-1" />
            <PresenceBar people={people} />
            <div className="ff-tool-actions ml-auto">
              {doc && !!doc.rows.length && <Turnover project={projectId} area="Continuity" column="Story day"
                cut={[shownName || asset?.name || assetId, doc.version_number ? "v" + doc.version_number : ""].filter(Boolean).join(" · ")}
                build={() => {
                  const { shown, statusOf } = continuityTotals(doc, hideOmitted, rate)
                  const stamp = (t: number | null) => t === null ? '' : timecode((doc.import?.start_frame ?? 0) + Math.round(t * rate), rate)
                  return shown.map(o => {
                    const r = o.row
                    const status = statusOf(o)
                    const flags = ['new','reshoot','moved','unplaced'].includes(status) ? ['Check '+status+' scene'] : []
                    if (r.start !== null && !r.edit.story_day?.trim()) flags.push('Missing story day')
                    return {
                      id: r.key, title: [r.edit.number ?? r.number, r.edit.heading ?? r.heading].filter(Boolean).join(' · ') || 'Untitled scene',
                      group: r.edit.story_day || 'Unassigned', status: status.replaceAll('_',' '), flags,
                      start: stamp(r.start), end: stamp(r.end), detail: r.edit.notes || '',
                      locate: doc.version_id && r.start !== null ? () => {
                        monitor.current?.video()?.pause()
                        monitor.current?.seek(Number(r.start) + 0.5 / rate)
                      } : undefined,
                    }
                  })
                }}/>}
              <InfoTip label="About this tool">The cut, scene by scene, from the AAF and the script: Claude proposes the rows, you adjust them. Click a scene to play it; Shift- or ⌘-click to pick several, right-click to combine or split. Changes are marked against the cut before.</InfoTip>
              <ToolbarMenu label="Share & export" icon={<Share2 className="h-3.5 w-3.5" />}>
                {canEdit && <ShareAsLink projectId={projectId} assetId={assetId} cutName={asset?.name} tab="include_continuity" extra={{ allow_cut: true }} />}
                <MenuAction icon={<Printer className="h-4 w-4" />} onClick={() => window.print()}>Print / PDF</MenuAction>
              </ToolbarMenu>
            </div>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <CutBadge projectId={projectId} assetId={assetId} name={shownName || asset?.name} showCurrent={!otherSheet} older={!!historyId} history={cutHistory} />
          </div>
          <ContinuitySheet projectId={projectId} assetId={assetId} canEdit={canEdit}
            requestedVersion={search.get('sheetVersion')} requestedNumber={Number(search.get('number'))}
            history={history} />
        </div>
      </div>
    )
  }

  return (
    <div className="absolute inset-0 flex flex-col overflow-y-auto bg-bg-primary print:static print:block">
      <div className="mx-auto flex min-h-0 w-full flex-1 flex-col px-4 py-2 print:block">
        <TrackerPicture player={monitor} assetId={assetId} versionId={doc?.version_id ?? undefined}
          paused={!!look} onEdge={sceneEdge} fps={rate} picked={null}
          tc={(t) => timecode((doc?.import?.start_frame ?? 0) + Math.floor(t * rate), rate)}
          ranges={playable.map(r => ({ id: r.key, label: r.heading, t_in: r.start!, t_out: r.end ?? r.start! }))}
          onPick={(id) => {
            const row = playable.find(r => r.key === id)
            if (row) locate(row)
          }}>
        <div className="mb-3 flex flex-wrap items-center gap-2 print:hidden">
          <div className="flex-1" />
          <PresenceBar people={people} />
          {/* The scene list (fork): each script's, where numbers, headings,
              summaries and story days live for every cut built from it. */}
          {(doc?.scripts ?? []).map((s) => (
            <Link
              key={s.id}
              href={`/projects/${projectId}/scripts/${s.id}/breakdown`}
              title={`${s.name}: its scenes, numbers, headings, summaries and story days, for every cut built from it`}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-bg-secondary px-3 text-sm text-text-primary hover:bg-bg-hover"
            >
              <ListTree className="h-3.5 w-3.5" /> Scene list{(doc?.scripts?.length ?? 0) > 1 ? ` · ${s.name}` : ''}
            </Link>
          ))}
          {doc && doc.rows.length > 0 && (
            <label className="flex items-center gap-1.5 text-sm text-text-secondary">
              <input type="checkbox" className="accent-[var(--accent)]" checked={hideOmitted} onChange={(e) => setHideOmitted(e.target.checked)} />
              Hide omitted
            </label>
          )}
          {canEdit && doc?.can_build && (
            <>
              {doc.ai && (
                <label className="flex items-center gap-1.5 text-sm text-text-secondary" title="Claude writes the one-line summaries (about a cent for a feature)">
                  <input type="checkbox" className="accent-[var(--accent)]" checked={withAi} onChange={(e) => setWithAi(e.target.checked)} />
                  AI summaries
                </label>
              )}
              {doc.ai && doc.rows.length > 0 && (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  title="Claude writes every scene's summary again, from the script, what's said in the cut, its clip names and your notes. Summaries you typed stay."
                  onClick={() => void build(true)}
                >
                  Rewrite summaries
                </Button>
              )}
              <Button size="sm" onClick={() => void build()} disabled={busy}>
                {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Sparkles className="mr-1.5 h-3.5 w-3.5" />}
                {busy ? 'Building…' : doc.rows.length ? 'Rebuild' : 'Build continuity'}
              </Button>
            </>
          )}
          {doc && doc.rows.length > 0 && !historyId && (
            <ExportMenu run={(format, thumbs) => exportAsset(assetId, 'continuity', format, thumbs)} />
          )}
          {doc && doc.rows.length > 0 && (
            <Button variant="secondary" size="sm" onClick={() => window.print()}>
              <Printer className="mr-1.5 h-3.5 w-3.5" /> Print / PDF
            </Button>
          )}
        </div>

        <div className="ff-tool-head flex flex-wrap items-center gap-2">
          <h1 className="text-lg font-semibold text-text-primary print:text-black">Continuity</h1>
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <CutBadge projectId={projectId} assetId={assetId} name={shownName || asset?.name} showCurrent={!otherSheet} older={!!historyId} history={cutHistory} />
        </div>
        {doc && <ContinuitySummary doc={doc} />}
        {historyId && <p className="mt-2 text-sm text-amber-300 print:hidden">An earlier version&apos;s continuity: read only.</p>}
        {doc?.compared_to && !historyId && (
          <p className="mt-1 text-xs text-text-tertiary print:hidden">
            Changes marked against version {doc.compared_to.version_number ?? '?'}&apos;s continuity.
          </p>
        )}
        {error && <p className="mt-2 text-sm text-status-error">{error}</p>}
        {placedBy && <p className="mt-2 text-xs text-text-tertiary">{placedBy}</p>}

        {!doc && <p className="mt-8 text-sm text-text-tertiary">Loading…</p>}
        {doc && doc.rows.length === 0 && (
          <div className="mt-8 rounded-xl border border-dashed border-border p-8 text-sm text-text-tertiary">
            {doc.missing === 'transcript' ? (
              <>Transcribe this cut first: open it and use the <Link href={viewer} className="text-accent hover:underline">Transcript tab</Link>.</>
            ) : doc.missing === 'scripts' ? (
              <>Pick the scripts (the original first, then any reshoot or new-scene scripts) in the cut&apos;s <Link href={viewer} className="text-accent hover:underline">Transcript tab</Link>.</>
            ) : canEdit ? (
              'Build the continuity: scenes from the scripts, placed in the cut by matching the transcript to their dialogue.'
            ) : (
              'No continuity yet.'
            )}
          </div>
        )}

        </TrackerPicture>
        {doc && doc.rows.length > 0 && (
          <ContinuityTable
            monitor={monitor}
            onLocate={(t) => { monitor.current?.video()?.pause(); monitor.current?.seek(t + 0.5 / rate) }}
            lookup={{ projectId, assetId }}
            doc={doc}
            canEdit={canEdit}
            hideOmitted={hideOmitted}
            viewer={viewer}
            historyView={!!historyId}
            edit={edit}
            thumb={doc.version_id ? (t) => <VfxThumb assetId={assetId} versionId={doc.version_id ?? undefined} seconds={t} className="h-full w-full" /> : undefined}
            onPlay={doc.version_id ? (r) => setLook(r) : undefined}
            onCombine={async (keys) => {
              try {
                await api.post(`/assets/${assetId}/continuity/groups`, { keys })
              } catch (err) {
                setError(err instanceof ApiError ? err.detail : "Couldn't combine those")
              }
              void mutate()
            }}
            onUncombine={async (id) => {
              try {
                await api.delete(`/assets/${assetId}/continuity/groups/${id}`)
              } catch (err) {
                setError(err instanceof ApiError ? err.detail : "Couldn't uncombine that")
              }
              void mutate()
            }}
          />
        )}
        {look && look.start !== null && doc?.version_id && (
          <ShotPreview
            assetId={assetId}
            versionId={doc.version_id}
            fps={doc.import?.fps || 24}
            pad={2}
            simple
            note="Scene · 2 s either side"
            shot={{
              key: look.key,
              title: `${look.number ? `${look.number} ` : ''}${look.heading}`,
              subtitle: look.edit.summary ?? look.summary ?? undefined,
              start: look.start,
              end: look.end ?? look.start + 5,
            }}
            onPickFrame={canEdit ? (t) => void edit(look, { thumb_t: t.toFixed(2) }).then(() => setLook(null)) : undefined}
            pickLabel="Use as the scene’s thumbnail"
            onPrev={() => { const i = playable.findIndex((x) => x.key === look.key); if (i > 0) setLook(playable[i - 1]) }}
            onNext={() => { const i = playable.findIndex((x) => x.key === look.key); if (i >= 0 && i < playable.length - 1) setLook(playable[i + 1]) }}
            onClose={() => setLook(null)}
          />
        )}
        {doc && doc.rows.length > 0 && (
          <p className="mt-2 text-xs text-text-tertiary print:hidden">
            Scenes are placed where their dialogue plays; scenes without dialogue can&apos;t be, so set their status by hand.
            Summaries, story days, notes and status you set are kept when it&apos;s rebuilt.
            {doc.built_at && ` Built ${new Date(doc.built_at).toLocaleString()}.`}
          </p>
        )}
      </div>
    </div>
  )
}
