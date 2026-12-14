/**
 * Your own workspace (fork): a private place for scripts and titles that
 * aren't in a project yet. Technically a project of yours, kept out of the
 * projects list. See routers/projects.py my_workspace.
 */
import useSWR from 'swr'
import { api } from '@/lib/api'
import type { Project } from '@/types'

export type Workspace = Project & { is_workspace: true }

/** Your workspace, made the first time you open it. */
export function useWorkspace(create = true) {
  const key = create ? '/projects/workspace/mine' : '/projects/workspace/mine?create=false'
  const { data, error, isLoading } = useSWR<Workspace | null>(key, (k: string) => api.get<Workspace | null>(k), {
    revalidateOnFocus: false,
  })
  const ws = data && typeof data === 'object' && typeof data.id === 'string' ? data : null
  return { workspace: ws, error, isLoading }
}

export const WORKSPACE_HREF = '/workspace'
