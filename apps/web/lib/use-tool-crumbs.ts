/**
 * A cut's tool pages (fork): the header reads Projects › {project} › {tool}.
 * Registers the project's name for the trail and clears an asset page's
 * folder crumbs.
 */
import * as React from 'react'
import useSWR from 'swr'
import { api } from '@/lib/api'
import { useBreadcrumbStore } from '@/stores/breadcrumb-store'

export function useToolCrumbs(projectId: string) {
  const { data } = useSWR<{ name: string }>(`/projects/${projectId}`, (k: string) => api.get<{ name: string }>(k), {
    revalidateOnFocus: false,
  })
  const setLabel = useBreadcrumbStore((s) => s.setLabel)
  const setExtraCrumbs = useBreadcrumbStore((s) => s.setExtraCrumbs)
  const name = data?.name
  React.useEffect(() => {
    setExtraCrumbs([])
    if (name) setLabel(projectId, name)
  }, [projectId, name, setLabel, setExtraCrumbs])
}
