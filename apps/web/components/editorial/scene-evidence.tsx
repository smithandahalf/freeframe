import type { Identity } from '@/lib/scene-identity'

export function SceneEvidence({ match, accept }: { match?: Identity | null; accept?: () => void }) {
  if (!match) return null
  if (match.source === 'Continuity') return <span className="text-xs text-text-secondary">Continuity · {match.number}</span>
  return <details className="mt-1 text-[11px] text-text-secondary print:hidden" onClick={event => event.stopPropagation()}>
    <summary className="cursor-pointer text-accent">
      {match.number ? 'AAF ' + match.number + (match.confidence === 'strong' ? ' · strong' : ' · check') : 'Mixed AAF clips'}
    </summary>
    <div className="mt-1 max-w-sm space-y-1 break-words">
      <p>{match.detail}</p>
      <p className="font-mono">{match.clips.slice(0, 4).join(' · ')}{match.clips.length > 4 ? ' …' : ''}</p>
      {accept && match.number && <button type="button" className="rounded border border-border px-2 py-1 text-accent"
        onClick={accept}>Use {match.number}</button>}
    </div>
  </details>
}
