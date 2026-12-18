'use client'

/** Opticals moved into the Cut list (fork): old links land there. */
import * as React from 'react'
import { useRouter, useSearchParams } from 'next/navigation'

export default function OpticalsRedirect({ params }: { params: Promise<{ id: string; assetId: string }> }) {
  const { id: projectId, assetId } = React.use(params)
  const router = useRouter()
  const cut = useSearchParams().get('cut')
  React.useEffect(() => {
    router.replace(`/projects/${projectId}/assets/${assetId}/sync?view=opticals${cut ? `&cut=${cut}` : ''}`)
  }, [router, projectId, assetId, cut])
  return null
}
