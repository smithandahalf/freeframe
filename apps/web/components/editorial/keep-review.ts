'use client'

/**
 * A workspace opened from Review keeps saying so as you move about in it
 * (fork, Codex): Cut list ↔ Opticals, a cut picked from the history, a link
 * to another tool. `keep` adds the from-Review mark to an address inside
 * the workspaces; `replace` says to replace rather than stack history, so
 * Back to Review and the browser's Back stay one step. Outside a Review
 * visit both are no-ops: the workspaces behave as they always have.
 */
import { useSearchParams } from 'next/navigation'
import { FROM_REVIEW } from '@/lib/review-tools'

export function keepReview(href: string, fromReview: boolean): string {
  if (!fromReview) return href
  const [path, query = ''] = href.split('?')
  const q = new URLSearchParams(query)
  q.set(FROM_REVIEW, '1')
  return `${path}?${q.toString()}`
}

export function useKeepReview(): { fromReview: boolean; keep: (href: string) => string; replace: boolean } {
  const fromReview = useSearchParams().get(FROM_REVIEW) === '1'
  return { fromReview, keep: (href) => keepReview(href, fromReview), replace: fromReview }
}
