'use client'

/** The top bar on a tracker page (fork): Projects › {project} › VFX tracker,
 *  with the project's name for its crumb. */
import * as React from 'react'
import useSWR from 'swr'
import { api } from '@/lib/api'
import { useBreadcrumbStore } from '@/stores/breadcrumb-store'

export function useTrackerCrumbs(projectId: string) {
  const { data } = useSWR<{ name: string }>(`/projects/${projectId}`, (k: string) => api.get<{ name: string }>(k), {
    revalidateOnFocus: false,
  })
  const setLabel = useBreadcrumbStore((s) => s.setLabel)
  const name = data?.name
  React.useEffect(() => {
    if (name) setLabel(projectId, name)
  }, [name, projectId, setLabel])
}
