'use client'

/** A project's screenplays (fork): open, start a new one, import Fountain or
 *  Final Draft, delete. */
import * as React from 'react'
import { useTrackerCrumbs } from '@/components/editorial/use-tracker-crumbs'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import useSWR from 'swr'
import * as Popover from '@radix-ui/react-popover'
import { ArrowLeft, FileInput, FileText, Loader2, Plus, Trash2, Upload } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { effectiveProjectRole } from '@/lib/project-role'
import { useAuthStore } from '@/stores/auth-store'
import { Button } from '@/components/ui/button'
import { ProgressLine } from '@/components/shared/progress-line'
import { CopyToProject } from '@/components/shared/copy-to-project'
import { readProjectScript, readScreenplayFile, type ScreenplaySummary } from '@/lib/screenplay'
import { useRemembered } from '@/lib/use-remembered'
import { useAiStatus } from '@/components/review/smart-cleanup'

type Member = { user_id: string; role: string }

export default function ScriptsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: projectId } = React.use(params)
  useTrackerCrumbs(projectId) // Projects › {project} › … (fork)
  const router = useRouter()
  const { user, isSuperAdmin } = useAuthStore()
  const { data: members } = useSWR<Member[]>(`/projects/${projectId}/members`, (k: string) => api.get<Member[]>(k))
  const { data: project } = useSWR<{ name: string; is_workspace?: boolean }>(`/projects/${projectId}`, (k: string) => api.get<{ name: string; is_workspace?: boolean }>(k))
  const role = effectiveProjectRole(members?.find((m) => m.user_id === user?.id)?.role, isSuperAdmin) ?? 'viewer'
  const canEdit = role === 'owner' || role === 'editor'
  const key = `/projects/${projectId}/screenplays`
  const { data: plays, mutate } = useSWR<ScreenplaySummary[]>(key, (k: string) => api.get<ScreenplaySummary[]>(k))
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const fileRef = React.useRef<HTMLInputElement>(null)
  const [note, setNote] = React.useState<{ label: string; fraction: number | null } | null>(null)
  // Script PDFs already in the project (the ones the Transcript tab uses).
  const { data: assets } = useSWR<{ id: string; name: string; asset_type: string }[]>(
    canEdit ? `/projects/${projectId}/assets` : null,
    (k: string) => api.get<{ id: string; name: string; asset_type: string }[]>(k),
  )
  const pdfs = (Array.isArray(assets) ? assets : []).filter((a) => a.asset_type === 'document')
  const [pickOpen, setPickOpen] = React.useState(false)
  // PDFs read by Claude from the page pictures: watermarks, scans and odd
  // layouts come out clean. Remembered per browser.
  const { data: ai } = useAiStatus()
  const [withClaude, setWithClaude] = useRemembered('ff-script-read-claude', false)

  const fail = (err: unknown) => {
    setBusy(false)
    setNote(null)
    setError(
      err instanceof ApiError
        ? err.detail
        : err instanceof Error && err.message.startsWith('OCR')
          ? err.message
          : "Couldn't read that file. Fountain (.fountain, .txt), Final Draft (.fdx) and PDF work.",
    )
  }

  const fromProject = async (a: { id: string; name: string }) => {
    setPickOpen(false)
    setBusy(true)
    setError(null)
    try {
      const doc = await readProjectScript(projectId, a, (label, fraction) => setNote(label ? { label, fraction: fraction ?? null } : null), withClaude && ai?.enabled ? 'claude' : 'auto')
      await create(doc.title_page.title || a.name.replace(/\.pdf$/i, ''), doc)
    } catch (err) {
      fail(err)
    }
  }

  const create = async (title: string, doc?: unknown) => {
    setBusy(true)
    setError(null)
    try {
      const s = await api.post<ScreenplaySummary>(key, { title, doc })
      router.push(`/projects/${projectId}/scripts/${s.id}`)
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Couldn't create the screenplay")
      setBusy(false)
    }
  }

  return (
    <div className="absolute inset-0 overflow-auto bg-bg-primary">
      <div className="mx-auto max-w-4xl px-4 py-5 sm:px-6">
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Link href={project?.is_workspace ? '/workspace' : `/projects/${projectId}`} className="inline-flex items-center gap-1.5 text-sm text-text-secondary hover:text-text-primary">
            <ArrowLeft className="h-4 w-4" /> {project?.name ?? 'Project'}
          </Link>
          <div className="flex-1" />
          {canEdit && (
            <>
              <input
                ref={fileRef}
                type="file"
                accept=".fountain,.spmd,.txt,.fdx,.pdf"
                className="hidden"
                onChange={async (e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  if (!f) return
                  setBusy(true)
                  setError(null)
                  try {
                    const doc = await readScreenplayFile(projectId, f, (label, fraction) => setNote(label ? { label, fraction: fraction ?? null } : null), withClaude && ai?.enabled ? 'claude' : 'auto')
                    await create(doc.title_page.title || f.name, doc)
                  } catch (err) {
                    fail(err)
                  }
                }}
              />
              {ai?.enabled && (
                <label
                  className="mr-1 inline-flex cursor-pointer items-center gap-1.5 text-xs text-text-secondary"
                  title="Claude reads PDF pages from their pictures: best for watermarked or scanned scripts. Sends the page images to Anthropic; about a cent a page."
                >
                  <input type="checkbox" checked={withClaude} onChange={(e) => setWithClaude(e.target.checked)} className="accent-[var(--accent)]" />
                  Read PDFs with Claude
                </label>
              )}
              <Button variant="secondary" size="sm" onClick={() => fileRef.current?.click()} disabled={busy}>
                <Upload className="mr-1.5 h-3.5 w-3.5" /> Import
              </Button>
              <Popover.Root open={pickOpen} onOpenChange={setPickOpen}>
                <Popover.Trigger asChild>
                  <Button variant="secondary" size="sm" disabled={busy} title="Open a script PDF that's already in this project, e.g. one the Transcript tab uses">
                    <FileInput className="mr-1.5 h-3.5 w-3.5" /> From project
                  </Button>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content
                    align="end"
                    sideOffset={6}
                    className="z-50 max-h-80 w-80 overflow-y-auto rounded-lg border border-border bg-bg-elevated p-1 shadow-xl"
                  >
                    <p className="px-2.5 pb-1 pt-1.5 text-[11px] text-text-tertiary">
                      Script PDFs in this project (the ones the Transcript tab matches against). Opens a copy to edit here.
                    </p>
                    {!assets && <p className="px-2.5 py-2 text-xs text-text-tertiary">Loading…</p>}
                    {assets && pdfs.length === 0 && (
                      <p className="px-2.5 py-2 text-xs text-text-tertiary">No script PDFs in this project yet.</p>
                    )}
                    {pdfs.map((a) => (
                      <button
                        key={a.id}
                        type="button"
                        onClick={() => void fromProject(a)}
                        className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm text-text-primary hover:bg-bg-hover"
                      >
                        <FileText className="h-4 w-4 shrink-0 text-text-tertiary" />
                        <span className="min-w-0 flex-1 truncate">{a.name}</span>
                      </button>
                    ))}
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
              <Button size="sm" onClick={() => create('Untitled')} disabled={busy}>
                {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Plus className="mr-1.5 h-3.5 w-3.5" />}
                New screenplay
              </Button>
            </>
          )}
        </div>
        <h1 className="text-lg font-semibold text-text-primary">Scripts</h1>
        <p className="mt-0.5 text-sm text-text-tertiary">
          Written here, in screenplay format. Any of them can be picked as the script in a video&apos;s Transcript tab.
        </p>
        {note && <ProgressLine className="mt-3" label={note.label} fraction={note.fraction} />}
        {error && <p className="mt-3 text-sm text-status-error">{error}</p>}
        {!plays && <p className="mt-8 text-sm text-text-tertiary">Loading…</p>}
        {plays && plays.length === 0 && (
          <div className="mt-8 rounded-xl border border-dashed border-border p-10 text-center text-sm text-text-tertiary">
            No screenplays yet. Start a new one, or import a Fountain or Final Draft file.
          </div>
        )}
        <ul className="mt-5 divide-y divide-border rounded-xl border border-border">
          {(plays ?? []).map((p) => (
            <li key={p.id} className="flex items-center gap-3 px-4 py-3 hover:bg-white/[0.02]">
              <FileText className="h-5 w-5 shrink-0 text-text-tertiary" />
              <Link href={`/projects/${projectId}/scripts/${p.id}`} className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-text-primary">{p.title}</span>
                <span className="block text-xs text-text-tertiary">
                  {p.pages} page{p.pages === 1 ? '' : 's'} · {p.scenes} scene{p.scenes === 1 ? '' : 's'}
                  {p.updated_at && ` · edited ${new Date(p.updated_at).toLocaleString()}`}
                </span>
              </Link>
              <Link
                href={`/projects/${projectId}/scripts/${p.id}/breakdown`}
                className="hidden rounded-md px-2 py-1 text-xs text-text-secondary hover:bg-white/10 hover:text-text-primary sm:inline"
              >
                Breakdown
              </Link>
              <CopyToProject
                compact
                currentProjectId={projectId}
                label={`Copy “${p.title}” to a project`}
                onCopy={async (pid) => {
                  await api.post(`/screenplays/${p.id}/copy`, { project_id: pid })
                }}
              />
              {canEdit && (
                <button
                  type="button"
                  title="Delete"
                  aria-label={`Delete ${p.title}`}
                  onClick={async () => {
                    if (!window.confirm(`Delete “${p.title}”?`)) return
                    await api.delete(`/screenplays/${p.id}`)
                    void mutate()
                  }}
                  className="rounded-md p-2 text-text-tertiary hover:bg-white/10 hover:text-status-error"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
