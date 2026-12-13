import useSWR from 'swr'
import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth-store'

/** A commit of the fork as the app shows it (fork, services/fork_version.py). */
export type ForkCommit = {
  commit: string
  short: string
  pr: number | null
  title: string
  date: string | null
  branch?: string | null
  deployed_at?: string | null
}

export type UpdateCheck = {
  current: ForkCommit | null
  latest: ForkCommit | null
  behind: number | null
  changes: ForkCommit[]
  branch: string
  checked_at: string
  error: string | null
  diverged?: boolean
}

/** "#151" for a merged pull request, otherwise the short commit. */
export function versionName(v: ForkCommit | null | undefined): string {
  if (!v) return 'unknown'
  return v.pr ? `#${v.pr}` : v.short
}

export function versionDate(v: ForkCommit | null | undefined): string {
  if (!v?.date) return ''
  const d = new Date(v.date)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

/** The version this server runs. Checked every few minutes, so a page left
 *  open notices when the server has been updated under it. */
export function useServerVersion() {
  const { data } = useSWR<{ version: ForkCommit | null }>('/version', (k: string) => api.get<{ version: ForkCommit | null }>(k), {
    refreshInterval: 5 * 60 * 1000,
    revalidateOnFocus: true,
  })
  const v = data && typeof data === 'object' ? data.version : null
  return v && typeof v === 'object' && typeof v.commit === 'string' ? v : null
}

function asCheck(d: unknown): UpdateCheck | undefined {
  return d && typeof d === 'object' && Array.isArray((d as UpdateCheck).changes) ? (d as UpdateCheck) : undefined
}

/** Whether GitHub has newer than what runs here (superadmins only). */
export function useUpdateCheck() {
  const { isSuperAdmin } = useAuthStore()
  const swr = useSWR<UpdateCheck>(
    isSuperAdmin ? '/admin/update/check' : null,
    (k: string) => api.get<UpdateCheck>(k),
    { refreshInterval: 10 * 60 * 1000, revalidateOnFocus: false, shouldRetryOnError: false },
  )
  return { data: asCheck(swr?.data), isValidating: !!swr?.isValidating, mutate: swr?.mutate }
}
