'use client'

/**
 * Picture sync for one cut, on its own (fork). Where the AAF says the picture
 * cuts, the video should cut too. The server checks that on its own; this
 * page shows it: every picture cut in the AAF, each opening in the quick look
 * with the frames either side, so anyone can see whether a cut lands on its
 * frame, nudge the sync a frame either way, and save it for every tracker.
 */
import * as React from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import useSWR from 'swr'
import { ArrowLeft, Play } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { effectiveProjectRole } from '@/lib/project-role'
import { useAuthStore } from '@/stores/auth-store'
import { useTrackerCrumbs } from '@/components/editorial/use-tracker-crumbs'
import { CutBadge } from '@/components/editorial/cut-badge'
import { PictureSync } from '@/components/editorial/sync-check'
import { BrowserSyncCheck } from '@/components/editorial/browser-sync-check'
import { ShotPreview } from '@/components/editorial/shot-preview'
import { ImportAafButton } from '@/components/editorial/edit-import-controls'
import { frameToSeconds, timecode } from '@/lib/cue-sheet'
import { shotSeconds, useSourceBase, useVfx, type VfxList } from '@/lib/vfx'
import { originOf, type ZoomOrigin } from '@/lib/zoom-origin'

type Member = { user_id: string; role: string }
type AssetInfo = { id: string; name: string; latest_version?: { id: string } | null }

/** Cuts shown at a time: a feature has a thousand or more. */
const PAGE = 60

export default function SyncPage({ params }: { params: Promise<{ id: string; assetId: string }> }) {
  const { id: projectId, assetId } = React.use(params)
  useTrackerCrumbs(projectId)
  const { user, isSuperAdmin } = useAuthStore()
  const { data: asset } = useSWR<AssetInfo>(`/assets/${assetId}`, (k: string) => api.get<AssetInfo>(k))
  const { data: members } = useSWR<Member[]>(`/projects/${projectId}/members`, (k: string) => api.get<Member[]>(k))
  const role = effectiveProjectRole(members?.find((m) => m.user_id === user?.id)?.role, isSuperAdmin) ?? 'viewer'
  const canEdit = role === 'owner' || role === 'editor'
  const cutId = useSearchParams().get('cut')
  const { list: currentList, mutate, isLoading: loadingCurrent } = useVfx(assetId)
  const { data: older, mutate: mutateOlder, isLoading: loadingOlder } = useSWR<VfxList>(
    cutId ? `/edit-history/${cutId}/vfx` : null,
    (k: string) => api.get<VfxList>(k),
  )
  const list = cutId ? older : currentList
  const isLoading = cutId ? loadingOlder : loadingCurrent
  const imp = list?.import ?? null
  const mediaAsset = cutId ? older?.cut?.asset_id ?? assetId : assetId
  const mediaVersion = cutId
    ? older?.cut?.version_id ?? undefined
    : imp?.newer_video_without_aaf
      ? imp.version_id
      : asset?.latest_version?.id
  const sourceBase = useSourceBase(mediaAsset, mediaVersion, imp)
  const fps = imp?.fps || 24
  const [shown, setShown] = React.useState(PAGE)
  const [look, setLook] = React.useState<number | null>(null)
  const [origin, setOrigin] = React.useState<ZoomOrigin>(null)
  const [error, setError] = React.useState<string | null>(null)

  // Each stretch between two picture cuts, as the quick look plays it.
  const cuts = React.useMemo(() => imp?.cut_points ?? [], [imp?.cut_points])
  const offset = imp?.frame_offset ?? 0

  const saveOffset = async (frames: number) => {
    const url = cutId ? `/edit-history/${cutId}/frame-offset` : `/assets/${assetId}/frame-offset`
    const fix = (cur?: VfxList) => (cur && cur.import ? { ...cur, import: { ...cur.import, frame_offset: frames } } : cur)
    if (cutId) void mutateOlder(fix, { revalidate: false })
    else void mutate(fix, { revalidate: false })
    try {
      await api.put(url, { frames })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't save picture sync")
    }
  }

  const at = look === null ? null : cuts[look]
  const until = look === null ? null : cuts[look + 1] ?? (at ?? 0) + fps * 4
  return (
    <div className="absolute inset-0 overflow-y-auto bg-bg-primary">
      <div className="mx-auto w-full max-w-[1100px] px-3 py-5 sm:px-6">
        <Link href={`/projects/${projectId}/assets/${assetId}`} className="mb-3 inline-flex items-center gap-1 text-xs text-text-tertiary hover:text-text-primary">
          <ArrowLeft className="h-3.5 w-3.5" /> Back to the cut
        </Link>
        <h1 className="text-lg font-semibold text-text-primary">Picture sync</h1>
        <CutBadge
          className="mt-1.5"
          projectId={projectId}
          assetId={assetId}
          name={cutId ? older?.cut?.version_name || older?.cut?.asset_name || asset?.name : asset?.name}
          href={`/projects/${projectId}/assets/${assetId}`}
          aaf={imp?.sequence_name}
          older={!!cutId}
        />
        <p className="mt-3 max-w-3xl text-sm text-text-secondary">
          Where the AAF cuts, the picture should cut on the same frame. Open any cut below: with <b>TC</b> on, press{' '}
          <b>I</b> to go to the cut&apos;s first frame. If you still see the shot before, the picture runs late; if
          you&apos;re already a frame or more into the next shot, it runs early. The quick look&apos;s −1f / +1f saves
          the correction for every tracker, the viewer and exports.
        </p>

        {!imp && !isLoading && (
          <div className="mt-6 rounded-xl border border-dashed border-border p-8 text-center text-sm text-text-tertiary">
            <p>No AAF for this cut yet. Import the AAF it was exported with to check its picture sync.</p>
            {canEdit && (
              <div className="mt-4 flex justify-center">
                <ImportAafButton assetId={assetId} hasImport={false} onDone={() => void mutate()} />
              </div>
            )}
          </div>
        )}

        {imp && (
          <>
            <div className="mt-4 rounded-xl border border-border bg-bg-secondary px-4 py-3">
              <PictureSync
                key={mediaVersion ?? 'newest'}
                syncUrl={cutId ? `/edit-history/${cutId}/picture-sync` : `/assets/${assetId}/picture-sync`}
                offset={imp.frame_offset ?? null}
                canEdit={canEdit}
                onSave={saveOffset}
                onFound={() => void (cutId ? mutateOlder() : mutate())}
              />
              <div className="mt-2 border-t border-border/60 pt-2">
                <BrowserSyncCheck
                  assetId={mediaAsset}
                  versionId={mediaVersion}
                  cuts={cuts.map((c) => frameToSeconds(c, imp, sourceBase))}
                  fps={fps}
                  canEdit={canEdit}
                  onUse={(n) => void saveOffset(n)}
                />
              </div>
            </div>
            {error && <p className="mt-2 text-xs text-status-error">{error}</p>}

            <h2 className="mt-6 text-sm font-semibold text-text-primary">
              Picture cuts <span className="font-normal text-text-tertiary">· {cuts.length.toLocaleString()} in the AAF</span>
            </h2>
            {cuts.length === 0 ? (
              <p className="mt-2 text-sm text-text-tertiary">The AAF has no picture cuts to check against (one clip, or only titles).</p>
            ) : (
              <div className="mt-2 overflow-hidden rounded-xl border border-border">
                {cuts.slice(0, shown).map((frame, i) => (
                  <button
                    key={frame}
                    type="button"
                    data-cut-row={i}
                    onClick={(e) => {
                      setOrigin(originOf(e.currentTarget))
                      setLook(i)
                    }}
                    className="flex w-full items-center gap-3 border-b border-border/60 px-4 py-2 text-left text-sm last:border-b-0 hover:bg-bg-hover"
                  >
                    <Play className="h-3.5 w-3.5 shrink-0 text-accent" />
                    <span className="w-10 shrink-0 text-xs text-text-tertiary">{i + 1}</span>
                    <span className="font-mono text-xs text-text-primary">{timecode(frame, fps)}</span>
                    <span className="flex-1" />
                    <span className="text-xs text-text-tertiary">
                      {cuts[i + 1] ? `${cuts[i + 1] - frame} frames to the next cut` : 'last cut'}
                    </span>
                  </button>
                ))}
                {shown < cuts.length && (
                  <button type="button" onClick={() => setShown((n) => n + PAGE)} className="w-full py-2.5 text-sm text-accent hover:bg-bg-hover">
                    Show more ({(cuts.length - shown).toLocaleString()} left)
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {imp && look !== null && at !== null && until !== null && (
        <ShotPreview
          assetId={mediaAsset}
          versionId={mediaVersion}
          shot={{
            key: `cut-${at}`,
            title: `Cut ${look + 1} of ${cuts.length}`,
            subtitle: `${timecode(at, fps)} · ${until - at}f to the next cut`,
            start: shotSeconds(at, imp, sourceBase),
            end: frameToSeconds(until, imp, sourceBase),
            frames: until - at,
          }}
          fps={fps}
          origin={origin}
          offset={offset}
          handles={8}
          recordIn={at}
          note="From this cut to the next · handles show the frames either side"
          onOffset={canEdit ? (n) => void saveOffset(n) : undefined}
          onPrev={look > 0 ? () => setLook(look - 1) : undefined}
          onNext={look < cuts.length - 1 ? () => setLook(look + 1) : undefined}
          onClose={() => setLook(null)}
        />
      )}
    </div>
  )
}
