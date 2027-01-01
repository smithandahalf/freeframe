'use client'

import * as React from 'react'
import { useSearchParams } from 'next/navigation'
import { useTrackerCrumbs } from '@/components/editorial/use-tracker-crumbs'
import { ScriptMapView } from '@/components/review/script-map-view'

export default function ScriptMapPage({ params }: { params: Promise<{ id: string; assetId: string }> }) {
  const { id: projectId, assetId } = React.use(params)
  useTrackerCrumbs(projectId)
  const search = useSearchParams()
  const versionId = search.get('v') ?? ''
  const scriptIds = (search.get('s') ?? '').split(',').filter(Boolean)
  return <ScriptMapView key={versionId} projectId={projectId} assetId={assetId} versionId={versionId} scriptIds={scriptIds} />
}
