'use client'

/** Opticals moved into the Cut list (fork): old links land there. */
import * as React from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { keepReview } from '@/components/editorial/keep-review'
import { FROM_REVIEW } from '@/lib/review-tools'

export default function OpticalsRedirect({ params }: { params: Promise<{ id: string; assetId: string }> }) {
  const { id: projectId, assetId } = React.use(params)
  const router = useRouter()
  const search = useSearchParams()
  const cut = search.get('cut')
  const fromReview = search.get(FROM_REVIEW) === '1'
  React.useEffect(() => {
    router.replace(keepReview(`/projects/${projectId}/assets/${assetId}/sync?view=opticals${cut ? `&cut=${cut}` : ''}`, fromReview))
  }, [router, projectId, assetId, cut, fromReview])
  return null
}
