'use client'

/**
 * A cut's tools share a strip of tabs across the top (fork); Review uses the same strip with its own version-aware targets. Each tool page fills the space under the tabs, as it
 * filled the page before.
 */
import * as React from 'react'
import { usePathname } from 'next/navigation'
import { WorkspaceHost } from '@/components/editorial/workspace-player'
import { ToolTabs, TOOL_TABS } from '@/components/editorial/tool-tabs'

export default function CutLayout({
  children,
  params,
}: {
  children: React.ReactNode
  params: Promise<{ id: string; assetId: string }>
}) {
  const { id: projectId, assetId } = React.use(params)
  const pathname = usePathname()
  const seg = pathname.split('/').pop() ?? ''
  if (seg === 'opticals' || !TOOL_TABS.some((t) => t.seg === seg)) return <>{children}</>
  return (
    <div className="absolute inset-0 flex flex-col print:static print:block">
      <React.Suspense fallback={null}>
        <ToolTabs projectId={projectId} assetId={assetId} />
      </React.Suspense>
      <div className="relative min-h-0 flex-1 overflow-y-auto print:static print:overflow-visible">
        {seg === 'changes' ? children : <WorkspaceHost key={assetId}>{children}</WorkspaceHost>}
      </div>
    </div>
  )
}
