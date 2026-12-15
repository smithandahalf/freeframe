'use client'

/** "Get the Mac app" in the account menu (fork): the newest Review for Mac
 *  build, from the server when it keeps one, else its page on GitHub. In the
 *  app itself it says when a newer build is out. */
import * as React from 'react'
import useSWR from 'swr'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { Laptop } from 'lucide-react'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'

type MacApp = { version: string | null; built_at: string | null; download: string | null; page: string }

function installed(): string | null {
  if (typeof window === 'undefined') return null
  const v = (window as unknown as { __reviewAppVersion?: string }).__reviewAppVersion
  return v || null
}

export function newer(a: string, b: string): boolean {
  const x = a.split('.').map(Number)
  const y = b.split('.').map(Number)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0)
  }
  return false
}

export function MacAppItem({ className }: { className: string }) {
  const { data } = useSWR<MacApp>('/mac-app', (k: string) => api.get<MacApp>(k), { revalidateOnFocus: false, shouldRetryOnError: false })
  const have = installed()
  if (!data) return null
  const update = !!(have && data.version && newer(data.version, have))
  if (have && !update) return null // the newest is already running
  const go = () => {
    const url = data.download ?? data.page
    if (data.download && have) window.location.href = url // the app saves it to Downloads
    else window.open(url, '_blank', 'noopener')
  }
  return (
    <DropdownMenu.Item onSelect={go} className={cn(className, update && 'text-accent')}>
      <Laptop className="h-4 w-4" />
      <span className="flex-1">{update ? 'Update the Mac app' : 'Get the Mac app'}</span>
      {data.version && <span className="text-[10px] text-text-tertiary">{data.version}</span>}
    </DropdownMenu.Item>
  )
}
