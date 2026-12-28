/**
 * An editorial page's shape while its first answer is on its way (fork): the
 * picture and list, or the table, where they'll be, instead of an empty page.
 */
import { cn } from '@/lib/utils'

const bar = 'rounded bg-bg-tertiary'

function Rows({ count, className }: { count: number; className?: string }) {
  return (
    <div className={cn('overflow-hidden rounded-xl border border-border', className)}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex items-center gap-3 border-b border-border px-3 py-1.5 last:border-b-0">
          <span className={cn(bar, 'h-10 w-[71px] shrink-0 rounded-md')} />
          <span className={cn(bar, 'h-3 w-24 shrink-0')} />
          <span className={cn(bar, 'h-3 max-w-[40%] flex-1')} />
        </div>
      ))}
    </div>
  )
}

export function WorkspaceLoading({ layout }: { layout: 'player' | 'table' }) {
  return (
    <div role="status" aria-label="Loading" className={cn('ff-tool-loading print:hidden', layout === 'player' ? 'mt-3 flex min-h-0 flex-1 flex-col gap-3 lg:flex-row' : 'mt-4')}>
      {layout === 'player' ? (
        <>
          <div className="min-w-0 lg:flex-1">
            <div className="aspect-video max-h-[34vh] w-full rounded-lg bg-black lg:max-h-[calc(100vh-22rem)]" />
          </div>
          <div className="min-h-0 flex-1 overflow-hidden lg:w-[440px] lg:flex-none">
            <span className={cn(bar, 'mb-2 block h-4 w-40')} />
            <Rows count={12} />
          </div>
        </>
      ) : (
        <Rows count={10} />
      )}
    </div>
  )
}
